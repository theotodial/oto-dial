export const FILLER_PHRASE = "One second, let me check that for you...";

const VOICEMAIL_PATTERNS = [
  "leave a message",
  "after the beep",
  "at the tone",
  "not available",
  "reached the voicemail",
  "mailbox is full",
  "please record your message",
];

export function detectVoicemailGreeting(text) {
  if (typeof text !== "string") return { isVoicemail: false, matched: null };
  const lower = text.toLowerCase();
  for (const phrase of VOICEMAIL_PATTERNS) {
    if (lower.includes(phrase)) {
      return { isVoicemail: true, matched: phrase };
    }
  }
  return { isVoicemail: false, matched: null };
}

export function splitIntoSentences(text) {
  if (typeof text !== "string" || text.length === 0) return [];
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function resamplePcm16(pcmBuffer, fromRate = 16000, toRate = 8000) {
  if (!Buffer.isBuffer(pcmBuffer)) pcmBuffer = Buffer.from(pcmBuffer);
  if (fromRate === toRate) return pcmBuffer;
  const samples = pcmBuffer.length / 2;
  const ratio = fromRate / toRate;
  const outSamples = Math.floor(samples / ratio);
  const out = Buffer.alloc(outSamples * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < outSamples; i++) {
    const srcPos = i * ratio;
    const idx0 = Math.floor(srcPos);
    const idx1 = Math.min(idx0 + 1, samples - 1);
    const frac = srcPos - idx0;
    const s0 = pcmBuffer.readInt16LE(idx0 * 2);
    const s1 = pcmBuffer.readInt16LE(idx1 * 2);
    const value = Math.round(s0 + (s1 - s0) * frac);
    view.setInt16(i * 2, value, true);
  }
  return out;
}

export function pcm16ToWav(pcmBuffer, sampleRate = 8000, channels = 1) {
  if (!Buffer.isBuffer(pcmBuffer)) pcmBuffer = Buffer.from(pcmBuffer);
  const byteRate = sampleRate * channels * 2;
  const blockAlign = channels * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcmBuffer.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcmBuffer.length, 40);
  return Buffer.concat([header, pcmBuffer]);
}

function readWavPcm(wavBuffer) {
  if (!Buffer.isBuffer(wavBuffer) || wavBuffer.length < 44) return null;
  if (wavBuffer.subarray(0, 4).toString("ascii") !== "RIFF") return null;
  if (wavBuffer.subarray(8, 12).toString("ascii") !== "WAVE") return null;
  let offset = 12;
  let sampleRate = 16000;
  let channels = 1;
  let bits = 16;
  let dataStart = -1;
  let dataBytes = 0;
  while (offset + 8 <= wavBuffer.length) {
    const id = wavBuffer.subarray(offset, offset + 4).toString("ascii");
    const size = wavBuffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt " && body + 16 <= wavBuffer.length) {
      channels = wavBuffer.readUInt16LE(body + 2) || 1;
      sampleRate = wavBuffer.readUInt32LE(body + 4) || 16000;
      bits = wavBuffer.readUInt16LE(body + 14) || 16;
    } else if (id === "data") {
      dataStart = body;
      dataBytes = Math.min(size, wavBuffer.length - body);
      break;
    }
    offset = body + size + (size % 2);
  }
  if (dataStart < 0 || bits !== 16 || channels < 1) return null;
  return {
    sampleRate,
    channels,
    pcm: wavBuffer.subarray(dataStart, dataStart + dataBytes),
  };
}

function frameRms(pcm, startSample, count) {
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const s = pcm.readInt16LE((startSample + i) * 2);
    sum += s * s;
  }
  return Math.sqrt(sum / Math.max(1, count)) / 32768;
}

/** Drop leading and trailing silence from a 16-bit WAV so Whisper sees mostly speech. */
export function trimWavSilence(wavBuffer, opts = {}) {
  const parsed = readWavPcm(wavBuffer);
  if (!parsed) return { wav: wavBuffer, trimmed: false, speechMs: 0, silent: false };
  const { pcm, sampleRate, channels } = parsed;
  const frame = Math.max(1, Math.round(sampleRate * 0.02));
  const totalSamples = Math.floor(pcm.length / (2 * channels));
  if (totalSamples < frame) return { wav: wavBuffer, trimmed: false, speechMs: 0, silent: true };

  const threshold = opts.threshold ?? 0.012;
  const padMs = opts.padMs ?? 200;
  const padFrames = Math.max(1, Math.round(padMs / 20));
  const frames = Math.floor(totalSamples / frame);
  let first = -1;
  let last = -1;
  for (let f = 0; f < frames; f++) {
    const rms = frameRms(pcm, f * frame * channels, frame);
    if (rms >= threshold) {
      if (first < 0) first = f;
      last = f;
    }
  }
  if (first < 0) {
    return { wav: pcm16ToWav(Buffer.alloc(0), sampleRate, 1), trimmed: true, speechMs: 0, silent: true };
  }
  const startFrame = Math.max(0, first - padFrames);
  const endFrame = Math.min(frames - 1, last + padFrames);
  const startSample = startFrame * frame;
  const endSample = Math.min(totalSamples, (endFrame + 1) * frame);
  let mono = Buffer.alloc((endSample - startSample) * 2);
  for (let i = startSample; i < endSample; i++) {
    let mixed = 0;
    for (let c = 0; c < channels; c++) mixed += pcm.readInt16LE((i * channels + c) * 2);
    mono.writeInt16LE(Math.round(mixed / channels), (i - startSample) * 2);
  }
  const speechMs = Math.round(((endSample - startSample) / sampleRate) * 1000);
  return {
    wav: pcm16ToWav(mono, sampleRate, 1),
    trimmed: startFrame > 0 || endFrame < frames - 1 || channels !== 1,
    speechMs,
    silent: speechMs < (opts.minSpeechMs ?? 180),
  };
}

const fillerCache = new Map();

export async function getCachedFillerAudio(voice, synthesizeFn) {
  if (!voice || !synthesizeFn) throw new Error("voice and synthesizeFn are required");
  if (fillerCache.has(voice)) return fillerCache.get(voice);
  const audio = await synthesizeFn(FILLER_PHRASE, { voice });
  if (fillerCache.size >= 20) {
    const firstKey = fillerCache.keys().next().value;
    fillerCache.delete(firstKey);
  }
  fillerCache.set(voice, audio);
  return audio;
}

export function createVadDetector(opts = {}) {
  const {
    sampleRate = 8000,
    speechThreshold = 0.02,
    endpointingMs = 500,
    amdInitialWindowMs = 6000,
    minSpeechMs = 120,
    onSpeechStart,
    onSpeechEnd,
    onInitialDeadAir,
    sileroScoreFn,
  } = opts;

  let speaking = false;
  let hasDetectedHumanSpeech = false;
  let startedAt = null;
  let speechStartMs = null;
  let speechStartTs = null;
  let silenceStartMs = null;
  let endpointTimer = null;
  let deadAirTimer = null;
  let deadAirFired = false;
  const frames = [];

  function rms(pcmBuffer) {
    if (!pcmBuffer || pcmBuffer.length < 2) return 0;
    const len = pcmBuffer.length / 2;
    let sum = 0;
    for (let i = 0; i < len; i++) {
      const s = pcmBuffer.readInt16LE(i * 2);
      sum += s * s;
    }
    return Math.sqrt(sum / len) / 32768;
  }

  function clearEndpointTimer() {
    if (endpointTimer) {
      clearTimeout(endpointTimer);
      endpointTimer = null;
    }
  }

  function reset() {
    clearEndpointTimer();
    if (deadAirTimer) clearTimeout(deadAirTimer);
    speaking = false;
    speechStartMs = null;
    speechStartTs = null;
    silenceStartMs = null;
    frames.length = 0;
  }

  function stop() {
    reset();
    hasDetectedHumanSpeech = false;
    startedAt = null;
    deadAirFired = false;
  }

  function processFrame(pcmBuffer, nowMs = Date.now()) {
    if (startedAt === null) startedAt = nowMs;

    const score = sileroScoreFn ? Number(sileroScoreFn(pcmBuffer, sampleRate)) : rms(pcmBuffer);
    const isSpeech = score >= speechThreshold;

    if (!deadAirFired && !hasDetectedHumanSpeech && startedAt && nowMs - startedAt >= amdInitialWindowMs) {
      deadAirFired = true;
      if (deadAirTimer) clearTimeout(deadAirTimer);
      if (onInitialDeadAir) {
        onInitialDeadAir({ reason: "initial_dead_air", waitedMs: nowMs - startedAt });
      }
    }

    if (isSpeech) {
      if (speechStartMs === null) speechStartMs = nowMs;
      if (!speaking && speechStartTs === null && nowMs - speechStartMs >= minSpeechMs) {
        speaking = true;
        hasDetectedHumanSpeech = true;
        speechStartTs = nowMs;
        clearEndpointTimer();
        frames.length = 0;
        if (onSpeechStart) onSpeechStart({ ts: nowMs, rms: score });
      }
      silenceStartMs = null;
      if (speaking) frames.push(Buffer.from(pcmBuffer));
      clearEndpointTimer();
    } else {
      if (!speaking) {
        speechStartMs = null;
        speechStartTs = null;
      } else {
        const fireEnd = (tsVal) => {
          clearEndpointTimer();
          if (!speaking) return;
          speaking = false;
          silenceStartMs = null;
          const pcmBufferOut = Buffer.concat(frames);
          const durationMs = Math.round((pcmBufferOut.length / 2) / sampleRate * 1000);
          frames.length = 0;
          speechStartTs = null;
          if (onSpeechEnd) onSpeechEnd({ pcmBuffer: pcmBufferOut, durationMs, ts: tsVal });
        };
        if (silenceStartMs === null) silenceStartMs = nowMs;
        if (nowMs - silenceStartMs >= endpointingMs) {
          fireEnd(nowMs);
        } else if (!endpointTimer) {
          endpointTimer = setTimeout(() => fireEnd(Date.now()), endpointingMs);
          if (endpointTimer && typeof endpointTimer.unref === "function") endpointTimer.unref();
        }
      }
    }
  }

  return {
    processFrame,
    reset,
    stop,
    get isSpeaking() { return speaking; },
    get hasDetectedHumanSpeech() { return hasDetectedHumanSpeech; },
  };
}
