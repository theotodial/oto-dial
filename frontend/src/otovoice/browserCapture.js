const TARGET_RATE = 16000;

function writeString(view, offset, str) {
  for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
}

export function encodeWav(floatSamples, sampleRate = TARGET_RATE) {
  const pcm = new Int16Array(floatSamples.length);
  for (let i = 0; i < floatSamples.length; i++) {
    const s = Math.max(-1, Math.min(1, floatSamples[i]));
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const buffer = new ArrayBuffer(44 + pcm.length * 2);
  const view = new DataView(buffer);
  writeString(view, 0, "RIFF");
  view.setUint32(4, 36 + pcm.length * 2, true);
  writeString(view, 8, "WAVE");
  writeString(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(view, 36, "data");
  view.setUint32(40, pcm.length * 2, true);
  new Uint8Array(buffer, 44).set(new Uint8Array(pcm.buffer));
  return new Blob([buffer], { type: "audio/wav" });
}

function resample(input, fromRate, toRate) {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const src = i * ratio;
    const i0 = Math.floor(src);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const frac = src - i0;
    out[i] = input[i0] + (input[i1] - input[i0]) * frac;
  }
  return out;
}

function rmsOf(samples) {
  if (!samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

export function createBrowserCapture({ onUtterance, onSpeechStart, onBargeIn, endpointMs = 520, speechThreshold = 0.016, bargeMsLimit = 420, bargeThreshold = 0.044 } = {}) {
  let stream = null;
  let ctx = null;
  let processor = null;
  let source = null;
  let mode = "handsfree";
  let armed = false;
  let holding = false;
  let speaking = false;
  let speechMs = 0;
  let silenceMs = 0;
  let chunks = [];
  let preroll = [];
  let prerollMs = 0;
  let aiSpeaking = false;
  let bargeMs = 0;
  let barged = false;
  let inputRate = 48000;
  let bargeLimit = bargeMsLimit;
  let bargeLevel = bargeThreshold;
  const PREROLL_MS = 220;

  const resetTurn = () => {
    speaking = false;
    speechMs = 0;
    silenceMs = 0;
    chunks = [];
    bargeMs = 0;
    barged = false;
  };

  const pushPreroll = (frame, frameMs) => {
    preroll.push(frame);
    prerollMs += frameMs;
    while (prerollMs > PREROLL_MS && preroll.length > 1) {
      const dropped = preroll.shift();
      prerollMs -= (dropped.length / inputRate) * 1000;
    }
  };

  const flush = () => {
    if (!chunks.length) {
      resetTurn();
      return;
    }
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const merged = new Float32Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    resetTurn();
    const resampled = resample(merged, inputRate, TARGET_RATE);
    const durationMs = (resampled.length / TARGET_RATE) * 1000;
    if (durationMs < 160 || rmsOf(resampled) < 0.007) {
      onUtterance?.(null, { silent: true });
      return;
    }
    onUtterance?.(encodeWav(resampled, TARGET_RATE), { silent: false, durationMs });
  };

  const onAudio = (event) => {
    const input = event.inputBuffer.getChannelData(0);
    const frame = new Float32Array(input);
    const level = rmsOf(frame);
    const frameMs = (frame.length / inputRate) * 1000;
    pushPreroll(frame, frameMs);

    if (holding) {
      chunks.push(frame);
      return;
    }

    if (aiSpeaking && !barged) {
      const activeBargeThreshold = Math.max(speechThreshold, bargeLevel);
      if (level >= activeBargeThreshold) bargeMs += frameMs;
      else bargeMs = Math.max(0, bargeMs - frameMs * 1.5);
      if (bargeMs >= bargeLimit) {
        barged = true;
        aiSpeaking = false;
        armed = true;
        speaking = true;
        silenceMs = 0;
        chunks = preroll.map((c) => new Float32Array(c));
        onBargeIn?.();
        onSpeechStart?.();
      }
      return;
    }

    if (!armed) return;

    if (level >= speechThreshold) {
      if (!speaking) {
        speechMs += frameMs;
        if (!chunks.length) chunks = preroll.map((c) => new Float32Array(c));
        else chunks.push(frame);
        if (speechMs > 0 && speechMs - frameMs <= 0) onSpeechStart?.();
        if (speechMs >= 120) {
          speaking = true;
          silenceMs = 0;
        }
      } else {
        silenceMs = 0;
        chunks.push(frame);
      }
    } else if (speaking) {
      chunks.push(frame);
      silenceMs += frameMs;
      if (silenceMs >= endpointMs) flush();
    } else {
      speechMs = 0;
      chunks = [];
    }
  };

  return {
    async start() {
      if (stream) return;
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      inputRate = ctx.sampleRate || 48000;
      source = ctx.createMediaStreamSource(stream);
      processor = ctx.createScriptProcessor(4096, 1, 1);
      processor.onaudioprocess = onAudio;
      const mute = ctx.createGain();
      mute.gain.value = 0;
      source.connect(processor);
      processor.connect(mute);
      mute.connect(ctx.destination);
      if (ctx.state === "suspended") await ctx.resume();
    },
    setBargeProfile({ bargeMs: nextMs, bargeThreshold: nextThreshold } = {}) {
      if (Number.isFinite(nextMs)) bargeLimit = nextMs;
      if (Number.isFinite(nextThreshold)) bargeLevel = nextThreshold;
    },
    setMode(next) {
      mode = next === "hold" ? "hold" : "handsfree";
      if (mode === "handsfree") holding = false;
    },
    getMode() {
      return mode;
    },
    arm() {
      armed = mode === "handsfree";
      aiSpeaking = false;
      if (!armed) resetTurn();
    },
    disarm() {
      armed = false;
      holding = false;
      aiSpeaking = false;
      resetTurn();
    },
    setAiSpeaking(next) {
      aiSpeaking = Boolean(next);
      if (aiSpeaking) {
        armed = false;
        bargeMs = 0;
        barged = false;
      }
    },
    beginHold() {
      mode = "hold";
      armed = false;
      holding = true;
      resetTurn();
      holding = true;
    },
    endHold() {
      if (!holding) return;
      holding = false;
      flush();
    },
    sendTurn() {
      if (holding || speaking || chunks.length) flush();
      else onUtterance?.(null, { silent: true, manual: true });
    },
    stop() {
      armed = false;
      holding = false;
      aiSpeaking = false;
      preroll = [];
      prerollMs = 0;
      resetTurn();
      try { processor?.disconnect(); } catch {}
      try { source?.disconnect(); } catch {}
      stream?.getTracks().forEach((t) => t.stop());
      if (ctx && ctx.state !== "closed") ctx.close().catch(() => {});
      stream = null;
      ctx = null;
      processor = null;
      source = null;
    },
  };
}

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result || "").split(",")[1] || "");
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
