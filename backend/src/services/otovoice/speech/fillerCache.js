import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { synthesizeStream } from "../providers/tts/index.js";

export const RECOVERY_PHRASE = "Sorry, I missed that—could you say it again?";
export const COMMON_FILLERS = [
  "Mhm.",
  "Got it.",
  "Hmm...",
  "Right.",
  "Yeah, totally.",
  "One sec...",
  "One second...",
  "Just a second...",
  "Let me check that for you...",
  "Let me check that real quick...",
  "Are you still there?",
  "Hey, are you still there?",
  RECOVERY_PHRASE,
];

export function isStaticSpeakClip(text, { allowGreeting = false } = {}) {
  const spoken = String(text || "").trim();
  if (!spoken) return false;
  if (COMMON_FILLERS.includes(spoken)) return true;
  if (allowGreeting && !/\{\{\w+\}\}/.test(spoken) && spoken.length <= 280) return true;
  return false;
}

const memoryCache = new Map();

export function getCacheDir() {
  return process.env.OTOVOICE_FILLER_CACHE_DIR || path.join(os.tmpdir(), "otovoice-filler-cache");
}

function makeKey(voice, text, format = "mp3") {
  return crypto.createHash("sha1").update(`${voice}|${format}|${text}`).digest("hex");
}

function cacheHit(entry, start) {
  return {
    audioBase64: entry.audioBase64,
    mimeType: entry.mimeType || "audio/mpeg",
    cached: true,
    ttsMs: Date.now() - start,
  };
}

export async function getCachedFillerClip(text, voice = "aura-2-thalia-en", synthesizeFn = synthesizeStream, format = "mp3") {
  const start = Date.now();
  const key = makeKey(voice, text, format);

  if (memoryCache.has(key)) {
    return cacheHit(memoryCache.get(key), start);
  }

  try {
    const cacheDir = getCacheDir();
    await fs.mkdir(cacheDir, { recursive: true }).catch(() => {});
    const filePath = path.join(cacheDir, `${key}.audio`);
    const mimePath = path.join(cacheDir, `${key}.mime`);

    try {
      const buf = await fs.readFile(filePath);
      let mimeType = format === "wav" || format === "linear16" ? "audio/wav" : "audio/mpeg";
      try {
        mimeType = String(await fs.readFile(mimePath, "utf8")).trim() || mimeType;
      } catch {
        // older cache files have no mime sidecar
      }
      const entry = { audioBase64: buf.toString("base64"), mimeType };
      memoryCache.set(key, entry);
      return cacheHit(entry, start);
    } catch {
      // not cached on disk yet
    }

    const result = await synthesizeFn(text, voice, { reason: COMMON_FILLERS.includes(String(text || "").trim()) ? "filler" : "greeting" });
    const audioBase64 = result && typeof result === "object" ? result.audioBase64 : result;
    const mimeType = result && typeof result === "object" ? (result.mimeType || "audio/mpeg") : "audio/mpeg";

    if (audioBase64) {
      await fs.writeFile(filePath, Buffer.from(audioBase64, "base64")).catch(() => {});
      await fs.writeFile(mimePath, mimeType).catch(() => {});
      memoryCache.set(key, { audioBase64, mimeType });
      return {
        audioBase64,
        mimeType,
        cached: false,
        ttsMs: Date.now() - start,
      };
    }

    return { audioBase64: "", cached: false, mock: true };
  } catch {
    return { audioBase64: "", cached: false, mock: true };
  }
}

export function prewarmCommonFillers(voice = "aura-2-thalia-en", synthesizeFn = synthesizeStream, format = "mp3") {
  (async () => {
    for (const text of COMMON_FILLERS) {
      try {
        await getCachedFillerClip(text, voice, synthesizeFn, format);
      } catch {
        // ignore prewarm failures
      }
    }
  })();
}
