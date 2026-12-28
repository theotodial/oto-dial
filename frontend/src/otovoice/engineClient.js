// OTO Voice streaming engine client (Pipecat worker behind /api/otovoice/engine/ws).
// One persistent WebSocket per call: mic PCM16 mono 16 kHz goes up continuously,
// agent PCM16 audio + JSON events come back. No per-turn uploads.

const IN_RATE = 16000;
const OUT_RATE = 24000;

export const ENGINE_WS_PATH = "/api/otovoice/engine/ws";

// Gapless playback: agent PCM goes into a ring buffer inside an AudioWorklet. Playback starts after an
// ~80 ms cushion so network jitter never starves it, chunks stitch sample-by-sample (no per-chunk sources,
// no clicks), and every stop (underrun, end of speech, barge-in) is a short gain ramp instead of a hard cut.
export const CUSHION_MS = 80;
export const FADE_MS = 4;

const PLAYER_WORKLET = `
class OtoPcmPlayer extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.size = Math.round(sampleRate * 30);
    this.buf = new Float32Array(this.size);
    this.r = 0; this.w = 0; this.avail = 0;
    this.cushion = Math.round(sampleRate * (o.cushionMs || 80) / 1000);
    this.fadeLen = Math.max(1, Math.round(sampleRate * (o.fadeMs || 4) / 1000));
    this.playing = false; this.gain = 0; this.flushing = false;
    this.port.onmessage = (e) => {
      const d = e.data || {};
      if (d.type === 'pcm' && !this.flushing) this.push(d.samples);
      else if (d.type === 'clear') {
        // Barge-in: report how much agent audio was still queued, then ramp out and drop it all.
        this.port.postMessage({ type: 'cleared', droppedMs: Math.round(this.avail / sampleRate * 1000) });
        this.flushing = this.playing || this.avail > 0;
      }
    };
  }
  push(s) {
    const n = Math.min(s.length, this.size - this.avail);
    for (let i = 0; i < n; i++) { this.buf[this.w] = s[i]; this.w = (this.w + 1) % this.size; }
    this.avail += n;
  }
  process(inputs, outputs) {
    const out = outputs[0][0];
    const step = 1 / this.fadeLen;
    if (!this.playing && !this.flushing && this.avail >= this.cushion) {
      this.playing = true;
      this.port.postMessage({ type: 'started' });
    }
    for (let i = 0; i < out.length; i++) {
      let v = 0;
      if (this.playing && this.avail > 0) { v = this.buf[this.r]; this.r = (this.r + 1) % this.size; this.avail--; }
      const target = this.flushing ? 0 : (this.playing ? Math.min(1, this.avail / this.fadeLen) : 0);
      if (this.gain < target) this.gain = Math.min(target, this.gain + step);
      else if (this.gain > target) this.gain = Math.max(target, this.gain - step);
      out[i] = v * this.gain;
      if (this.flushing && this.gain === 0) { this.r = this.w; this.avail = 0; this.playing = false; this.flushing = false; this.port.postMessage({ type: 'flushed' }); }
    }
    if (this.playing && this.avail === 0) { this.playing = false; this.port.postMessage({ type: 'drained' }); }
    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(out);
    return true;
  }
}
registerProcessor('oto-pcm-player', OtoPcmPlayer);
`;

function int16ToFloat(buf) {
  const pcm = new Int16Array(buf.byteLength % 2 ? buf.slice(0, buf.byteLength - 1) : buf);
  const f = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) f[i] = pcm[i] / 0x8000;
  return f;
}

function resampleLinear(input, fromRate, toRate) {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const outLen = Math.floor(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const t = pos - i0;
    out[i] = input[i0] * (1 - t) + input[i1] * t;
  }
  return out;
}

async function createWorkletPlayer(ctx) {
  if (!ctx.audioWorklet || typeof AudioWorkletNode === "undefined") return null;
  const url = URL.createObjectURL(new Blob([PLAYER_WORKLET], { type: "application/javascript" }));
  try {
    await ctx.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
  const node = new AudioWorkletNode(ctx, "oto-pcm-player", {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    processorOptions: { cushionMs: CUSHION_MS, fadeMs: FADE_MS },
  });
  node.connect(ctx.destination);
  return node;
}

function engineUrl(token) {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}${ENGINE_WS_PATH}?token=${encodeURIComponent(token || "")}`;
}

function downsampleToInt16(input, fromRate) {
  const ratio = fromRate / IN_RATE;
  const outLen = Math.floor(input.length / ratio);
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    const s = Math.max(-1, Math.min(1, sum / Math.max(1, end - start)));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

export function createEngineCall({ token, agentId, variables = {}, timezone = "", messages = [], onEvent, onFallback, onEnded, onError } = {}) {
  let ws = null;
  let stream = null;
  let micCtx = null;
  let processor = null;
  let source = null;
  let playCtx = null;
  let player = null;
  let nextPlayTime = 0;
  let sources = new Set();
  let ready = false;
  let stopped = false;
  let fellBack = false;
  let lastPlayLagMs = 0;
  let awaitingFirstAudio = true;

  const emit = (evt) => {
    try { onEvent?.(evt); } catch {}
  };

  const clearPlayback = () => {
    if (player) {
      try { player.port.postMessage({ type: "clear" }); } catch {}
      awaitingFirstAudio = true;
      return;
    }
    let droppedMs = 0;
    if (playCtx && nextPlayTime > playCtx.currentTime) droppedMs = Math.round((nextPlayTime - playCtx.currentTime) * 1000);
    emit({ type: "client_flush", clientFlushedMs: droppedMs });
    for (const s of sources) {
      try { s.stop(); } catch {}
    }
    sources = new Set();
    nextPlayTime = 0;
    awaitingFirstAudio = true;
  };

  const playPcm = (buf) => {
    if (!playCtx || !buf?.byteLength) return;
    if (player) {
      const samples = resampleLinear(int16ToFloat(buf), OUT_RATE, playCtx.sampleRate);
      if (awaitingFirstAudio) {
        const outLat = Number(playCtx.outputLatency || playCtx.baseLatency || 0) * 1000;
        lastPlayLagMs = Math.round(CUSHION_MS + outLat);
        awaitingFirstAudio = false;
      }
      player.port.postMessage({ type: "pcm", samples }, [samples.buffer]);
      return;
    }
    const pcm = new Int16Array(buf.byteLength % 2 ? buf.slice(0, buf.byteLength - 1) : buf);
    const audioBuf = playCtx.createBuffer(1, pcm.length, OUT_RATE);
    const ch = audioBuf.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
    const src = playCtx.createBufferSource();
    src.buffer = audioBuf;
    src.connect(playCtx.destination);
    const now = playCtx.currentTime;
    const startAt = Math.max(now + (awaitingFirstAudio ? CUSHION_MS / 1000 : 0.015), nextPlayTime);
    if (awaitingFirstAudio || nextPlayTime < now) {
      lastPlayLagMs = Math.round((startAt - now) * 1000);
      awaitingFirstAudio = false;
    }
    src.start(startAt);
    nextPlayTime = startAt + audioBuf.duration;
    sources.add(src);
    src.onended = () => sources.delete(src);
  };

  const startMic = async () => {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    const Ctx = window.AudioContext || window.webkitAudioContext;
    try {
      micCtx = new Ctx({ sampleRate: IN_RATE });
    } catch {
      micCtx = new Ctx();
    }
    if (micCtx.state === "suspended") await micCtx.resume();
    source = micCtx.createMediaStreamSource(stream);
    processor = micCtx.createScriptProcessor(1024, 1, 1);
    const rate = micCtx.sampleRate || 48000;
    processor.onaudioprocess = (e) => {
      if (!ready || stopped || ws?.readyState !== 1) return;
      const input = e.inputBuffer.getChannelData(0);
      const pcm = rate === IN_RATE
        ? Int16Array.from(input, (v) => { const s = Math.max(-1, Math.min(1, v)); return s < 0 ? s * 0x8000 : s * 0x7fff; })
        : downsampleToInt16(input, rate);
      ws.send(pcm.buffer);
    };
    const mute = micCtx.createGain();
    mute.gain.value = 0;
    source.connect(processor);
    processor.connect(mute);
    mute.connect(micCtx.destination);
  };

  const cleanup = () => {
    stopped = true;
    ready = false;
    clearPlayback();
    try { processor?.disconnect(); } catch {}
    try { source?.disconnect(); } catch {}
    stream?.getTracks().forEach((t) => t.stop());
    if (micCtx && micCtx.state !== "closed") micCtx.close().catch(() => {});
    try { player?.disconnect(); } catch {}
    player = null;
    if (playCtx && playCtx.state !== "closed") playCtx.close().catch(() => {});
    micCtx = null;
    playCtx = null;
    stream = null;
  };

  return {
    async start() {
      // Unlock audio output inside the user's tap (required on mobile Chrome).
      const Ctx = window.AudioContext || window.webkitAudioContext;
      try {
        playCtx = new Ctx({ sampleRate: OUT_RATE, latencyHint: "interactive" });
      } catch {
        playCtx = new Ctx({ latencyHint: "interactive" });
      }
      if (playCtx.state === "suspended") await playCtx.resume().catch(() => {});
      try {
        player = await createWorkletPlayer(playCtx);
        if (player) {
          player.port.onmessage = (e) => {
            if (e.data?.type === "cleared") emit({ type: "client_flush", clientFlushedMs: e.data.droppedMs || 0 });
          };
        }
      } catch {
        player = null; // older browsers: scheduled buffer sources with a cushion
      }
      await startMic();
      ws = new WebSocket(engineUrl(token));
      ws.binaryType = "arraybuffer";
      ws.onopen = () => {
        ws.send(JSON.stringify({ type: "start", agentId, variables, timezone, messages }));
      };
      ws.onmessage = (ev) => {
        if (typeof ev.data !== "string") {
          playPcm(ev.data);
          return;
        }
        let evt;
        try { evt = JSON.parse(ev.data); } catch { return; }
        if (evt.type === "fallback") {
          fellBack = true;
          cleanup();
          onFallback?.(evt.reason || "engine_unavailable");
          return;
        }
        if (evt.type === "ready") ready = true;
        if (evt.type === "clear_audio") clearPlayback();
        if (evt.type === "bot_stopped") awaitingFirstAudio = true;
        if (evt.type === "timing") {
          evt.clientPlayLagMs = lastPlayLagMs;
          evt.audioPlayStartMs = (evt.audioPlayStartMs || 0) + lastPlayLagMs;
          evt.ttfaMs = evt.audioPlayStartMs;
        }
        emit(evt);
      };
      ws.onerror = () => {
        if (!ready && !fellBack) {
          fellBack = true;
          cleanup();
          onFallback?.("engine_unreachable");
        } else onError?.("Voice engine connection error");
      };
      ws.onclose = () => {
        if (fellBack) return;
        if (!ready) {
          fellBack = true;
          cleanup();
          onFallback?.("engine_closed");
          return;
        }
        cleanup();
        onEnded?.();
      };
    },
    stop() {
      try { if (ws?.readyState === 1) ws.send(JSON.stringify({ type: "stop" })); } catch {}
      try { ws?.close(); } catch {}
      cleanup();
    },
    interrupt() {
      clearPlayback();
    },
  };
}
