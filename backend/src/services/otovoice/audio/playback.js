import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { synthesizeStream } from "../providers/tts/index.js";
import { pcm16ToWav } from "./vad.js";

export const DEFAULT_HOST_TTS_DIR = process.env.OTOVOICE_TTS_HOST_DIR || "/opt/freeswitch-lab/data/otovoice-tts";
export const DEFAULT_FS_TTS_DIR = process.env.OTOVOICE_TTS_FS_DIR || "/var/lib/freeswitch/otovoice-tts";
export const DEFAULT_PLAYBACK_RATE = Number(process.env.OTOVOICE_PLAYBACK_SAMPLE_RATE) || 16000;

export function validateWavBuffer(buf) {
  const result = {
    valid: false,
    audioFormat: undefined,
    channels: undefined,
    sampleRate: undefined,
    bitsPerSample: undefined,
    dataBytes: undefined,
    durationMs: undefined,
    error: undefined,
  };

  if (!Buffer.isBuffer(buf) || buf.length < 12) {
    result.error = "buffer too small";
    return result;
  }
  if (buf.subarray(0, 4).toString("ascii") !== "RIFF") {
    result.error = "missing RIFF header";
    return result;
  }
  if (buf.subarray(8, 12).toString("ascii") !== "WAVE") {
    result.error = "missing WAVE header";
    return result;
  }

  let offset = 12;
  let fmtFound = false;
  let dataFound = false;

  while (offset + 8 <= buf.length) {
    const id = buf.subarray(offset, offset + 4).toString("ascii");
    const size = buf.readUInt32LE(offset + 4);
    const dataStart = offset + 8;

    if (dataStart + size > buf.length) {
      result.error = "chunk exceeds buffer";
      return result;
    }

    if (id === "fmt ") {
      if (size < 16) {
        result.error = "fmt chunk too small";
        return result;
      }
      result.audioFormat = buf.readUInt16LE(dataStart);
      result.channels = buf.readUInt16LE(dataStart + 2);
      result.sampleRate = buf.readUInt32LE(dataStart + 4);
      result.bitsPerSample = buf.readUInt16LE(dataStart + 14);
      fmtFound = true;
    } else if (id === "data") {
      result.dataBytes = size;
      dataFound = true;
    }

    offset = dataStart + size + (size & 1);
  }

  if (!fmtFound) {
    result.error = "fmt chunk not found";
    return result;
  }
  if (!dataFound) {
    result.error = "data chunk not found";
    return result;
  }
  if (result.audioFormat !== 1) {
    result.error = "audioFormat is not PCM";
    return result;
  }
  if (result.channels !== 1) {
    result.error = "channels is not 1";
    return result;
  }
  if (result.bitsPerSample !== 16) {
    result.error = "bitsPerSample is not 16";
    return result;
  }
  if (!result.sampleRate || result.sampleRate <= 0) {
    result.error = "invalid sampleRate";
    return result;
  }
  if (!result.dataBytes || result.dataBytes <= 0) {
    result.error = "no audio data";
    return result;
  }

  result.durationMs = Math.round(
    (result.dataBytes / (result.sampleRate * result.channels * (result.bitsPerSample / 8))) * 1000
  );
  result.valid = true;
  return result;
}

export async function transcodeMp3ToWav(mp3Buffer, { sampleRate = DEFAULT_PLAYBACK_RATE } = {}) {
  return new Promise((resolve, reject) => {
    const args = [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      "pipe:0",
      "-ac",
      "1",
      "-ar",
      String(sampleRate),
      "-acodec",
      "pcm_s16le",
      "-f",
      "s16le",
      "pipe:1",
    ];

    const child = spawn("ffmpeg", args, { stdio: ["pipe", "pipe", "pipe"] });
    const stdoutChunks = [];
    const stderrChunks = [];

    child.stdout.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk) => stderrChunks.push(chunk));

    child.stdin.write(mp3Buffer);
    child.stdin.end();

    child.on("close", (code) => {
      const stderr = Buffer.concat(stderrChunks).toString().trim();
      if (code !== 0) {
        reject(new Error(stderr || `ffmpeg exited with code ${code}`));
        return;
      }

      const pcmBuffer = Buffer.concat(stdoutChunks);
      const wavBuffer = pcm16ToWav(pcmBuffer, sampleRate, 1);
      const meta = validateWavBuffer(wavBuffer);
      if (!meta.valid) {
        reject(new Error(meta.error || "invalid wav output"));
        return;
      }

      resolve({
        wavBuffer,
        audioFormat: meta.audioFormat,
        channels: meta.channels,
        sampleRate: meta.sampleRate,
        bitsPerSample: meta.bitsPerSample,
        dataBytes: meta.dataBytes,
        durationMs: meta.durationMs,
      });
    });

    child.on("error", reject);
  });
}

const synthesisCache = new Map();
const MAX_SYNTHESIS_CACHE = 50;

export async function synthesizeToWav(text, {
  voice = "en-US-AriaNeural",
  sampleRate = DEFAULT_PLAYBACK_RATE,
  synthesizeFn = synthesizeStream,
  cacheGreetingKey = null,
  rate,
  pitch,
  provider,
  apiKey,
  humanize,
  signal,
} = {}) {
  if (cacheGreetingKey && synthesisCache.has(cacheGreetingKey)) {
    const entry = synthesisCache.get(cacheGreetingKey);
    return { ...entry, cached: true, ttsMs: 0 };
  }

  const res = await synthesizeFn(text, voice, { provider: provider || "deepgram", rate, pitch, apiKey, humanize, encoding: "linear16", sampleRate, output: "phone", signal });
  const audioBase64 = res.audioBase64 || res.audio || "";
  const audioBuffer = Buffer.from(audioBase64, "base64");

  let wavBuffer;
  let meta;

  if (String(res.mimeType || "").toLowerCase() === "audio/wav") {
    meta = validateWavBuffer(audioBuffer);
    if (!meta.valid) {
      throw new Error(meta.error || "invalid wav from tts");
    }
    wavBuffer = audioBuffer;
  } else {
    const transcoded = await transcodeMp3ToWav(audioBuffer, { sampleRate });
    wavBuffer = transcoded.wavBuffer;
    meta = {
      audioFormat: transcoded.audioFormat,
      channels: transcoded.channels,
      sampleRate: transcoded.sampleRate,
      bitsPerSample: transcoded.bitsPerSample,
      dataBytes: transcoded.dataBytes,
      durationMs: transcoded.durationMs,
    };
  }

  const out = {
    wavBuffer,
    ...meta,
    ttsMs: res.ttsMs || 0,
    cached: false,
  };

  if (cacheGreetingKey) {
    if (synthesisCache.size >= MAX_SYNTHESIS_CACHE) {
      const firstKey = synthesisCache.keys().next().value;
      synthesisCache.delete(firstKey);
    }
    synthesisCache.set(cacheGreetingKey, { wavBuffer, ...meta });
  }

  return out;
}

export function createCallPlaybackQueue({
  callId,
  fsUuid,
  eslApi,
  sampleRate = DEFAULT_PLAYBACK_RATE,
  hostDir = DEFAULT_HOST_TTS_DIR,
  fsDir = DEFAULT_FS_TTS_DIR,
  synthesizeFn = synthesizeStream,
  logger = console,
} = {}) {
  let resolvedHostDir = hostDir;
  let resolvedFsDir = fsDir;

  const readyPromise = (async () => {
    try {
      await fs.mkdir(hostDir, { recursive: true });
    } catch (err) {
      if (err.code === "EACCES" || err.code === "EROFS" || err.code === "EPERM") {
        resolvedHostDir = path.join(os.tmpdir(), "otovoice-tts");
        resolvedFsDir = resolvedHostDir;
        await fs.mkdir(resolvedHostDir, { recursive: true });
      } else {
        throw err;
      }
    }
  })();

  const queue = [];
  const createdFiles = new Set();
  let generation = 0;
  let speaking = false;
  let active = null;
  let activeHostPath = null;

  const makeLog = (log) => {
    if (log && typeof log.log === "function") return (msg) => log.log(msg);
    if (log && typeof log.info === "function") return (msg) => log.info(msg);
    return (msg) => console.log(msg);
  };
  const log = makeLog(logger);

  const unlinkFile = async (filePath) => {
    try {
      await fs.unlink(filePath);
    } catch {}
    createdFiles.delete(filePath);
  };

  const safeNameFor = (label) => {
    const safe = String(label).replace(/[^a-zA-Z0-9_-]/g, "_") || "reply";
    return `${crypto.randomBytes(8).toString("hex")}_${safe}.wav`;
  };

  const clear = (reason = "barge_in") => {
    generation += 1;
    const hostToUnlink = activeHostPath;

    if (active) {
      if (active.timer) clearTimeout(active.timer);
      active.stoppedReject?.(new Error(reason));
      active.resolve?.();
      active = null;
      speaking = false;
      activeHostPath = null;
    }

    while (queue.length > 0) {
      const item = queue.shift();
      item.resolve?.({ ok: false, aborted: true, reason });
      unlinkFile(item.hostPath);
    }

    if (fsUuid && eslApi) {
      Promise.resolve(eslApi(`uuid_break ${fsUuid} all`)).catch(() => {});
    }

    log(
      `[OtoVoice Playback] callId=${callId} uuid=${fsUuid} action=uuid_break reason=${reason} playbackMethod=uuid_broadcast_wav`
    );

    if (hostToUnlink) {
      setTimeout(() => unlinkFile(hostToUnlink), 200);
    }
  };

  const playItem = async (item) => {
    let errMsg = null;
    let reply;

    try {
      reply = await eslApi(`uuid_broadcast ${fsUuid} ${item.fsPath} aleg`);
    } catch (err) {
      errMsg = String(err);
      reply = undefined;
    }

    log(
      `[OtoVoice Playback] callId=${callId} uuid=${fsUuid} label=${item.label} playbackMethod=uuid_broadcast_wav sampleRate=${item.sampleRate} bytesSent=${item.wavBuffer.length} durationMs=${item.durationMs} cached=${Boolean(item.cached)} eslReply=${JSON.stringify(String(reply || "").trim())} playbackError=${errMsg}`
    );

    const waitMs = Math.max(80, item.durationMs + 80);

    await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve();
        }
      }, waitMs);
      item.timer = timer;

      const onAbort = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error("aborted"));
        }
      };
      if (item.signal) {
        item.signal.addEventListener("abort", onAbort, { once: true });
        item._playOnAbort = onAbort;
      }

      item.stoppedReject = (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      };
    });
  };

  const drain = async () => {
    if (speaking || active) return;

    while (queue.length > 0) {
      const item = queue.shift();

      if (item.signal?.aborted) {
        item.reject?.(new Error("aborted"));
        await unlinkFile(item.hostPath);
        continue;
      }

      active = item;
      activeHostPath = item.hostPath;
      speaking = true;

      let playOk = true;
      try {
        await playItem(item);
      } catch {
        playOk = false;
      } finally {
        speaking = false;
        active = null;
        activeHostPath = null;

        if (item.timer) clearTimeout(item.timer);
        if (item.signal && item._onAbort) {
          item.signal.removeEventListener("abort", item._onAbort);
        }
        if (item.signal && item._playOnAbort) {
          item.signal.removeEventListener("abort", item._playOnAbort);
        }

        await unlinkFile(item.hostPath);
        item.resolve?.({ ok: playOk });
      }
    }
  };

  const enqueueText = async (text, {
    voice,
    signal,
    cacheGreetingKey,
    label = "reply",
    rate,
    pitch,
    provider,
    apiKey,
    humanize,
  } = {}) => {
    await readyPromise;

    const genAtEnqueue = generation;
    if (signal?.aborted) throw new Error("aborted");

    const { wavBuffer, durationMs, cached } = await synthesizeToWav(text, {
      voice,
      sampleRate,
      synthesizeFn,
      cacheGreetingKey,
      rate,
      pitch,
      provider,
      apiKey,
      humanize,
      signal,
    });

    if (generation !== genAtEnqueue) throw new Error("cleared");
    if (signal?.aborted) throw new Error("aborted");

    const name = safeNameFor(label);
    const hostPath = path.join(resolvedHostDir, name);
    const fsPath = path.join(resolvedFsDir, name);

    await fs.writeFile(hostPath, wavBuffer, { mode: 0o644 });
    createdFiles.add(hostPath);

    let itemResolve;
    let itemReject;
    const promise = new Promise((res, rej) => {
      itemResolve = res;
      itemReject = rej;
    });

    const item = {
      hostPath,
      fsPath,
      wavBuffer,
      sampleRate,
      durationMs,
      cached,
      label,
      resolve: itemResolve,
      reject: itemReject,
      signal,
      timer: null,
      stoppedReject: null,
      gen: genAtEnqueue,
    };

    if (signal) {
      const onAbort = () => {
        itemReject(new Error("aborted"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      item._onAbort = onAbort;
    }

    queue.push(item);
    drain();
    return promise;
  };

  const isSpeaking = () => speaking || queue.length > 0;

  const cleanup = async () => {
    clear("call_ended");
    await Promise.all(
      Array.from(createdFiles).map((filePath) => fs.unlink(filePath).catch(() => {}))
    );
    createdFiles.clear();
  };

  return {
    enqueueText,
    drain,
    clear,
    isSpeaking,
    cleanup,
    sampleRate,
    resolvedHostDir,
    resolvedFsDir,
    ready: readyPromise,
  };
}
