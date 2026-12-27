// OTO Voice streaming engine client (Pipecat worker behind /api/otovoice/engine/ws).
// One persistent WebSocket per call: mic PCM16 mono 16 kHz goes up continuously,
// agent PCM16 audio + JSON events come back. No per-turn uploads.

const IN_RATE = 16000;
const OUT_RATE = 24000;

export const ENGINE_WS_PATH = "/api/otovoice/engine/ws";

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
    for (const s of sources) {
      try { s.stop(); } catch {}
    }
    sources = new Set();
    nextPlayTime = 0;
    awaitingFirstAudio = true;
  };

  const playPcm = (buf) => {
    if (!playCtx || !buf?.byteLength) return;
    const pcm = new Int16Array(buf.byteLength % 2 ? buf.slice(0, buf.byteLength - 1) : buf);
    const audioBuf = playCtx.createBuffer(1, pcm.length, OUT_RATE);
    const ch = audioBuf.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
    const src = playCtx.createBufferSource();
    src.buffer = audioBuf;
    src.connect(playCtx.destination);
    const now = playCtx.currentTime;
    const startAt = Math.max(now + 0.015, nextPlayTime);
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
    if (playCtx && playCtx.state !== "closed") playCtx.close().catch(() => {});
    micCtx = null;
    playCtx = null;
    stream = null;
  };

  return {
    async start() {
      // Unlock audio output inside the user's tap (required on mobile Chrome).
      const Ctx = window.AudioContext || window.webkitAudioContext;
      playCtx = new Ctx();
      if (playCtx.state === "suspended") await playCtx.resume().catch(() => {});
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
