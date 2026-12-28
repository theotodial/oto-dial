// OTO Voice streaming engine client (Pipecat worker behind /api/otovoice/engine/ws).
// One persistent WebSocket per call: mic PCM16 mono 16 kHz goes up continuously,
// agent PCM16 audio + JSON events come back. No per-turn uploads.

import { createPcmPlayer, STREAM_RATE } from "./pcmPlayer.js";

const IN_RATE = 16000;
const OUT_RATE = STREAM_RATE;

export const ENGINE_WS_PATH = "/api/otovoice/engine/ws";

// Agent audio is played by pcmPlayer.js: pre-buffer cushion, 1:1 sample-rate lock, a continuous timeline of
// AudioBufferSourceNodes tracked in activeSources[], short clips as one contiguous buffer, and an instant
// 5 ms fade + stop of every scheduled node on barge-in.
export { PREBUFFER_MS as CUSHION_MS, FADE_S } from "./pcmPlayer.js";

// Mic constraints: forced on so the agent's own voice from the phone speaker never re-triggers barge-in.
export const MIC_CONSTRAINTS = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
};

// Local barge-in detector (on top of the browser's echo cancellation): sustained caller speech while the
// agent is talking ducks the agent at once; the engine's clear_audio then stops every queued node.
export const LOCAL_VAD_RMS = 0.045;
export const LOCAL_VAD_FRAMES = 3;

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
  let ready = false;
  let stopped = false;
  let fellBack = false;
  let lastPlayLagMs = 0;
  let loudFrames = 0;

  const emit = (evt) => {
    try { onEvent?.(evt); } catch {}
  };

  const clearPlayback = (reason = "barge_in") => {
    if (!player) return null;
    const res = player.flush(reason);
    emit({ type: "client_flush", clientFlushedMs: res.clientFlushedMs, stoppedSources: res.stoppedSources, reason });
    return res;
  };

  const playPcm = (buf) => {
    if (!player || !buf?.byteLength) return;
    player.push(buf);
  };

  const startMic = async () => {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { ...MIC_CONSTRAINTS } });
    // Re-apply on the live track too (some mobile builds drop constraints after a device switch).
    for (const track of stream.getAudioTracks()) {
      try { await track.applyConstraints({ echoCancellation: true, noiseSuppression: true, autoGainControl: true }); } catch {}
      try {
        const st = track.getSettings?.() || {};
        emit({ type: "mic_settings", echoCancellation: st.echoCancellation, noiseSuppression: st.noiseSuppression, autoGainControl: st.autoGainControl });
      } catch {}
    }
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
      if (player?.isPlaying()) {
        let sum = 0;
        for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
        const rms = Math.sqrt(sum / Math.max(1, input.length));
        loudFrames = rms > LOCAL_VAD_RMS ? loudFrames + 1 : 0;
        if (loudFrames === LOCAL_VAD_FRAMES) player.duck();
      } else loudFrames = 0;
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
    try { player?.destroy(); } catch {}
    try { processor?.disconnect(); } catch {}
    try { source?.disconnect(); } catch {}
    stream?.getTracks().forEach((t) => t.stop());
    if (micCtx && micCtx.state !== "closed") micCtx.close().catch(() => {});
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
      player = createPcmPlayer({
        ctx: playCtx,
        rate: OUT_RATE,
        onEvent: (e) => {
          if (e.type === "started") lastPlayLagMs = e.lagMs + Math.round(Number(playCtx?.outputLatency || playCtx?.baseLatency || 0) * 1000);
          if (e.type === "clip" || e.type === "started" || e.type === "ducked") emit({ ...e, type: "player_" + e.type });
        },
      });
      emit({ type: "audio_info", ctxRate: playCtx.sampleRate, streamRate: OUT_RATE, resampled: playCtx.sampleRate !== OUT_RATE });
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
        if (evt.type === "ready") {
          ready = true;
          if (evt.outRate) player?.setRate(evt.outRate);
          emit({ type: "audio_info", ctxRate: playCtx?.sampleRate, streamRate: evt.outRate || OUT_RATE, resampled: playCtx?.sampleRate !== (evt.outRate || OUT_RATE) });
        }
        if (evt.type === "clear_audio" || evt.type === "barge_in") clearPlayback("server_" + evt.type);
        if (evt.type === "wait_filler" || ((evt.type === "reply_check" || evt.type === "speak_hint") && evt.short)) player?.markShort();
        if (evt.type === "bot_stopped") player?.endOfTurn();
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
      clearPlayback("local");
    },
  };
}
