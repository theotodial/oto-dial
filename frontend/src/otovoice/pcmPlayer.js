// OTO Voice agent audio player (Test Lab / browser calls).
//
// - Sample-rate lock: PCM16 mono arrives at the engine's exact output rate (24 kHz for both Cartesia
//   Sonic and Deepgram Aura-2). Every AudioBuffer is created at that rate, 1:1, and the AudioContext is
//   opened at the same rate; if a browser refuses that rate it resamples natively (no JS resampling).
// - Pre-buffer cushion: a new utterance doesn't start on its first chunk. It waits until PREBUFFER_MS of
//   audio is queued, or until the clip ends (end-of-turn / idle) for very short clips like "Got it.".
// - Short clips / fillers ("Got it.", "Mhm.", "One sec...") are collected whole and played as ONE
//   contiguous AudioBuffer instead of many tiny fragments.
// - Continuous timeline: nextPlayTime = max(nextPlayTime, currentTime + START_LEAD_S). Queued chunks are
//   merged into larger buffers and scheduled back to back on exact sample boundaries: no overlaps, no gaps.
// - Barge-in: every scheduled AudioBufferSourceNode lives in activeSources[]. flush() ramps the master gain
//   to 0 over 5 ms (no click), stops every node, clears the array and resets nextPlayTime = 0.

export const STREAM_RATE = 24000;
export const PREBUFFER_MS = 140;
export const REBUFFER_MS = 100;
export const START_LEAD_S = 0.04;
export const FADE_S = 0.005;
// TTS providers deliver a clip in bursts (Cartesia: ~200 ms of audio, then a ~180 ms pause), so a short
// clip is only considered complete after a longer quiet gap.
export const SHORT_IDLE_MS = 230;
export const SHORT_MAX_MS = 1100;
// A short-clip hint only applies to audio that starts soon after it (a hint for a reply that never produced
// audio must not delay the next, longer reply).
export const SHORT_HINT_TTL_MS = 1500;
export const SHORT_MAX_WAIT_MS = 900;
// Real utterances are never shorter than the cushion, so a quiet gap here is network jitter: keep waiting.
// Only a genuinely tiny clip that stays quiet this long (or gets end-of-turn) is played as is.
export const TAIL_IDLE_MS = 260;
export const COALESCE_MS = 120;
export const LOW_WATER_S = 0.12;

function int16ToFloat(buf) {
  const bytes = buf instanceof ArrayBuffer ? buf : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const even = bytes.byteLength % 2 ? bytes.slice(0, bytes.byteLength - 1) : bytes;
  const pcm = new Int16Array(even);
  const f = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) f[i] = pcm[i] / 0x8000;
  return f;
}

export function createPcmPlayer({
  ctx,
  rate = STREAM_RATE,
  destination,
  now = () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
  onEvent = () => {},
} = {}) {
  const master = ctx.createGain();
  master.gain.value = 1;
  master.connect(destination || ctx.destination);

  let streamRate = rate;
  let activeSources = [];
  let nextPlayTime = 0;
  let pending = [];
  let pendingSamples = 0;
  let pendingChunks = 0;
  let playing = false; // an utterance is scheduled / playing
  let shortHint = false; // the next clip is a short filler / short reply: collect it whole
  let shortHintAt = 0;
  let firstChunkAt = 0;
  let timer = null;
  let duckTimer = null;
  let utteranceClips = 0;
  let stats = { clips: 0, chunks: 0, underruns: 0, flushes: 0 };

  const pendingMs = () => (pendingSamples / streamRate) * 1000;
  const cancelTimer = () => { if (timer != null) { clearTimer(timer); timer = null; } };
  const arm = (ms, why) => { cancelTimer(); timer = setTimer(() => { timer = null; schedule(why); }, ms); };

  function schedule(reason) {
    cancelTimer();
    if (!pendingSamples) return;
    const merged = new Float32Array(pendingSamples);
    let off = 0;
    for (const p of pending) { merged.set(p, off); off += p.length; }
    const chunks = pendingChunks;
    pending = []; pendingSamples = 0; pendingChunks = 0;

    const t0 = ctx.currentTime;
    const fromSilence = nextPlayTime <= t0;
    if (fromSilence) {
      // Starting from silence: 3 ms fade-in so the first sample never clicks.
      const n = Math.min(merged.length, Math.round(streamRate * 0.003));
      for (let i = 0; i < n; i++) merged[i] *= i / n;
    }
    const buffer = ctx.createBuffer(1, merged.length, streamRate);
    if (buffer.copyToChannel) buffer.copyToChannel(merged, 0);
    else buffer.getChannelData(0).set(merged);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(master);
    const startAt = Math.max(nextPlayTime, t0 + START_LEAD_S);
    src.start(startAt);
    nextPlayTime = startAt + merged.length / streamRate;
    activeSources.push(src);
    src.onended = () => {
      activeSources = activeSources.filter((s) => s !== src);
      if (!activeSources.length && !pendingSamples && ctx.currentTime >= nextPlayTime - 0.005) {
        playing = false;
        shortHint = false;
        onEvent({ type: "drained", clips: utteranceClips });
        utteranceClips = 0;
      }
    };
    const ms = Math.round((merged.length / streamRate) * 1000);
    stats.clips += 1;
    utteranceClips += 1;
    const ev = { type: "clip", reason, ms, chunks, single: fromSilence, startInMs: Math.round((startAt - t0) * 1000), queuedAheadMs: Math.round((nextPlayTime - t0) * 1000) };
    if (fromSilence) ev.waitedMs = Math.round(now() - firstChunkAt);
    onEvent(ev);
    if (!playing) {
      playing = true;
      onEvent({ type: "started", lagMs: Math.round(now() - firstChunkAt + (startAt - t0) * 1000), clipMs: ms, chunks, short: reason === "short_clip" });
    }
  }

  function push(buf, sampleRate) {
    if (sampleRate && sampleRate !== streamRate) streamRate = sampleRate;
    const f = buf instanceof Float32Array ? buf : int16ToFloat(buf);
    if (!f.length) return;
    const t0 = ctx.currentTime;
    if (playing && nextPlayTime <= t0 && !pendingSamples) {
      // Starved mid-utterance (network hiccup): re-buffer a little instead of playing chunk by chunk.
      stats.underruns += 1;
      playing = false;
    }
    if (!pendingSamples && !playing) firstChunkAt = now();
    pending.push(f);
    pendingSamples += f.length;
    pendingChunks += 1;
    stats.chunks += 1;

    if (!playing) {
      if (shortHint && pendingChunks === 1 && now() - shortHintAt > SHORT_HINT_TTL_MS) shortHint = false;
      if (shortHint) {
        // Short filler / short reply: wait for the whole clip (idle gap) and play it as one buffer.
        if (pendingMs() >= SHORT_MAX_MS || now() - firstChunkAt >= SHORT_MAX_WAIT_MS) schedule("short_clip");
        else arm(SHORT_IDLE_MS, "short_clip");
        return;
      }
      const need = stats.underruns && utteranceClips ? REBUFFER_MS : PREBUFFER_MS;
      if (pendingMs() >= need) schedule("prebuffer");
      else arm(TAIL_IDLE_MS, "clip_end"); // a tiny clip that never reaches the cushion still plays, whole
      return;
    }
    // Playing: merge chunks into larger buffers; schedule early if the queue ahead runs low.
    const ahead = nextPlayTime - t0;
    if (ahead < LOW_WATER_S || pendingMs() >= COALESCE_MS) schedule("stream");
    else arm(Math.max(10, Math.min(COALESCE_MS, (ahead - LOW_WATER_S) * 1000)), "stream");
  }

  function endOfTurn() {
    // Server says the agent finished sending: play whatever is still held (short clips included).
    if (pendingSamples) schedule(shortHint ? "short_clip" : "end_of_turn");
  }

  function flush(reason = "barge_in") {
    cancelTimer();
    if (duckTimer != null) { clearTimer(duckTimer); duckTimer = null; }
    const t0 = ctx.currentTime;
    const queuedMs = Math.max(0, Math.round((nextPlayTime - t0) * 1000)) + Math.round(pendingMs());
    const stopped = activeSources.length;
    const g = master.gain;
    try {
      g.cancelScheduledValues(t0);
      g.setValueAtTime(g.value, t0);
      g.linearRampToValueAtTime(0, t0 + FADE_S);
    } catch { g.value = 0; }
    for (const s of activeSources) {
      try { s.onended = null; s.stop(t0 + FADE_S + 0.001); } catch {}
    }
    activeSources = [];
    pending = []; pendingSamples = 0; pendingChunks = 0;
    nextPlayTime = 0;
    playing = false;
    shortHint = false;
    utteranceClips = 0;
    // Restore the gain right after the ramp; new audio is never scheduled sooner than START_LEAD_S.
    try { g.setValueAtTime(1, t0 + FADE_S + 0.002); } catch { g.value = 1; }
    stats.flushes += 1;
    const ev = { type: "flushed", reason, stoppedSources: stopped, clientFlushedMs: queuedMs };
    onEvent(ev);
    return ev;
  }

  function duck(level = 0.2, restoreMs = 700) {
    // Local VAD heard the caller over the agent: drop the volume within 5 ms right away. The server's
    // clear_audio (barge-in confirmed) then stops everything; if it never comes, volume comes back.
    if (!playing || !activeSources.length) return false;
    const t0 = ctx.currentTime;
    const g = master.gain;
    try { g.cancelScheduledValues(t0); g.setValueAtTime(g.value, t0); g.linearRampToValueAtTime(level, t0 + FADE_S); } catch { g.value = level; }
    if (duckTimer != null) clearTimer(duckTimer);
    duckTimer = setTimer(() => {
      duckTimer = null;
      const t1 = ctx.currentTime;
      try { g.cancelScheduledValues(t1); g.setValueAtTime(g.value, t1); g.linearRampToValueAtTime(1, t1 + 0.03); } catch { g.value = 1; }
    }, restoreMs);
    onEvent({ type: "ducked" });
    return true;
  }

  return {
    push,
    flush,
    duck,
    endOfTurn,
    markShort() { if (!playing) { shortHint = true; shortHintAt = now(); } },
    setRate(r) { if (r > 0) streamRate = r; },
    isPlaying: () => playing && activeSources.length > 0,
    get activeSources() { return activeSources; },
    get nextPlayTime() { return nextPlayTime; },
    get streamRate() { return streamRate; },
    get stats() { return { ...stats }; },
    destroy() { flush("stop"); try { master.disconnect(); } catch {} },
  };
}
