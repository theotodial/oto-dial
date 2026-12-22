import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { synthesizeStream } from "../providers/tts/index.js";

export const RECOVERY_PHRASE = "Sorry, I missed that—could you say it again?";
export const COMMON_FILLERS = [
  "Mhm.",
  "Got it.",
  "Right.",
  "Yeah, totally.",
  "One sec...",
  "Just a second...",
  "Let me check that for you...",
  "Let me check that real quick...",
  "Hey, are you still there?",
  RECOVERY_PHRASE,
];

const memoryCache = new Map();

export function getCacheDir() {
  return process.env.OTOVOICE_FILLER_CACHE_DIR || path.join(os.tmpdir(), "otovoice-filler-cache");
}

function makeKey(voice, text) {
  return crypto.createHash("sha1").update(`${voice}|${text}`).digest("hex");
}

export async function getCachedFillerClip(text, voice = "en-US-AriaNeural", synthesizeFn = synthesizeStream) {
  const start = Date.now();
  const key = makeKey(voice, text);

  if (memoryCache.has(key)) {
    return {
      audioBase64: memoryCache.get(key),
      mimeType: "audio/mpeg",
      cached: true,
      ttsMs: Date.now() - start,
    };
  }

  try {
    const cacheDir = getCacheDir();
    await fs.mkdir(cacheDir, { recursive: true }).catch(() => {});
    const filePath = path.join(cacheDir, `${key}.mp3`);

    try {
      const buf = await fs.readFile(filePath);
      const audioBase64 = buf.toString("base64");
      memoryCache.set(key, audioBase64);
      return {
        audioBase64,
        mimeType: "audio/mpeg",
        cached: true,
        ttsMs: Date.now() - start,
      };
    } catch {
      // not cached on disk yet
    }

    const result = await synthesizeFn(text, voice);
    const audioBase64 = result && typeof result === "object" ? result.audioBase64 : result;
    const mimeType = result && typeof result === "object" ? (result.mimeType || "audio/mpeg") : "audio/mpeg";

    if (audioBase64) {
      await fs.writeFile(filePath, Buffer.from(audioBase64, "base64")).catch(() => {});
      memoryCache.set(key, audioBase64);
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

export function prewarmCommonFillers(voice = "en-US-AriaNeural", synthesizeFn = synthesizeStream) {
  (async () => {
    for (const text of COMMON_FILLERS) {
      try {
        await getCachedFillerClip(text, voice, synthesizeFn);
      } catch {
        // ignore prewarm failures
      }
    }
  })();
}
