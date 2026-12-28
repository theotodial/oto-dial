import { pcm16ToWav } from "../../audio/vad.js";
import { isCartesiaVoice, cartesiaFallbackVoice } from "./cartesia.js";

export const DEFAULT_DEEPGRAM_VOICE = "aura-2-thalia-en";
export const DEEPGRAM_FALLBACK_WARNING = "[OtoVoice TTS] Deepgram unavailable, falling back to edge-tts";

export const DEEPGRAM_AURA_VOICES = [
  { id: "aura-2-helena-en", name: "Helena", label: "Helena (Aura-2, Female · warm, caring — recommended for OtoDental)", description: "warm, caring — recommended for OtoDental", lang: "en-US", language: "en-US", languageName: "Deepgram Aura-2", gender: "Female", accent: "United States", provider: "deepgram", natural: true, recommended: true },
  { id: "aura-2-andromeda-en", name: "Andromeda", label: "Andromeda (Aura-2, Female · casual, expressive)", description: "casual, expressive", lang: "en-US", language: "en-US", languageName: "Deepgram Aura-2", gender: "Female", accent: "United States", provider: "deepgram", natural: true, recommended: true },
  { id: "aura-2-aurora-en", name: "Aurora", label: "Aurora (Aura-2, Female · cheerful, bright)", description: "cheerful, bright", lang: "en-US", language: "en-US", languageName: "Deepgram Aura-2", gender: "Female", accent: "United States", provider: "deepgram", natural: true },
  { id: "aura-2-aries-en", name: "Aries", label: "Aries (Aura-2, Male · warm, friendly)", description: "warm, friendly", lang: "en-US", language: "en-US", languageName: "Deepgram Aura-2", gender: "Male", accent: "United States", provider: "deepgram", natural: true },
  { id: "aura-2-athena-en", name: "Athena", label: "Athena (Aura-2, Female · calm, professional)", description: "calm, professional", lang: "en-US", language: "en-US", languageName: "Deepgram Aura-2", gender: "Female", accent: "United States", provider: "deepgram", natural: true },
  { id: "aura-2-hera-en", name: "Hera", label: "Hera (Aura-2, Female · smooth, confident)", description: "smooth, confident", lang: "en-US", language: "en-US", languageName: "Deepgram Aura-2", gender: "Female", accent: "United States", provider: "deepgram", natural: true },
  { id: "aura-2-apollo-en", name: "Apollo", label: "Apollo (Aura-2, Male · casual, confident)", description: "casual, confident", lang: "en-US", language: "en-US", languageName: "Deepgram Aura-2", gender: "Male", accent: "United States", provider: "deepgram", natural: true },
  { id: "aura-2-odysseus-en", name: "Odysseus", label: "Odysseus (Aura-2, Male · calm, smooth)", description: "calm, smooth", lang: "en-US", language: "en-US", languageName: "Deepgram Aura-2", gender: "Male", accent: "United States", provider: "deepgram", natural: true },
  { id: "aura-2-thalia-en", name: "Thalia", label: "Thalia (Aura-2, Female)", lang: "en-US", language: "en-US", languageName: "Deepgram Aura-2", gender: "Female", accent: "United States", provider: "deepgram", natural: true },
  { id: "aura-2-asteria-en", name: "Asteria", label: "Asteria (Aura-2, Female)", lang: "en-US", language: "en-US", languageName: "Deepgram Aura-2", gender: "Female", accent: "United States", provider: "deepgram", natural: true },
  { id: "aura-2-luna-en", name: "Luna", label: "Luna (Aura-2, Female)", lang: "en-US", language: "en-US", languageName: "Deepgram Aura-2", gender: "Female", accent: "United States", provider: "deepgram", natural: true },
  { id: "aura-2-orion-en", name: "Orion", label: "Orion (Aura-2, Male)", lang: "en-US", language: "en-US", languageName: "Deepgram Aura-2", gender: "Male", accent: "United States", provider: "deepgram", natural: true },
  { id: "aura-2-arcas-en", name: "Arcas", label: "Arcas (Aura-2, Male)", lang: "en-US", language: "en-US", languageName: "Deepgram Aura-2", gender: "Male", accent: "United States", provider: "deepgram", natural: true },
  { id: "aura-2-zeus-en", name: "Zeus", label: "Zeus (Aura-2, Male)", lang: "en-US", language: "en-US", languageName: "Deepgram Aura-2", gender: "Male", accent: "United States", provider: "deepgram", natural: true },
];

const AURA_IDS = new Set(DEEPGRAM_AURA_VOICES.map((v) => v.id));

const LEGACY_VOICE_MAP = {
  "en-US-JennyNeural": "aura-2-thalia-en",
  "en-US-AriaNeural": "aura-2-asteria-en",
  "en-US-EmmaNeural": "aura-2-luna-en",
  "en-US-MichelleNeural": "aura-2-luna-en",
  "en-US-AvaNeural": "aura-2-asteria-en",
  "en-US-GuyNeural": "aura-2-orion-en",
  "en-US-DavisNeural": "aura-2-arcas-en",
  "en-US-AndrewNeural": "aura-2-arcas-en",
  "en-US-BrianNeural": "aura-2-zeus-en",
  "en-US-ChristopherNeural": "aura-2-zeus-en",
  "en-US-EricNeural": "aura-2-orion-en",
  "en-US-RogerNeural": "aura-2-arcas-en",
  "en-US-SteffanNeural": "aura-2-zeus-en",
  "en-GB-SoniaNeural": "aura-2-thalia-en",
  "en-GB-RyanNeural": "aura-2-orion-en",
  "en-GB-LibbyNeural": "aura-2-asteria-en",
  "en-GB-ThomasNeural": "aura-2-arcas-en",
  "en-AU-NatashaNeural": "aura-2-luna-en",
  "en-AU-WilliamNeural": "aura-2-orion-en",
};

let keepAliveAgent = null;

export function resetDeepgramKeepAlive() {
  const agent = keepAliveAgent;
  keepAliveAgent = null;
  if (agent && typeof agent.close === "function") {
    Promise.resolve(agent.close()).catch(() => {});
  }
}

async function getKeepAliveFetch() {
  try {
    const undici = await import("undici");
    if (!keepAliveAgent) {
      keepAliveAgent = new undici.Agent({
        connections: 8,
        keepAliveTimeout: 30_000,
        keepAliveMaxTimeout: 60_000,
        pipelining: 1,
      });
    }
    return { fetchImpl: undici.fetch, dispatcher: keepAliveAgent };
  } catch {
    return { fetchImpl: fetch, dispatcher: undefined };
  }
}

export function isTransientDeepgramError(err) {
  const text = [err?.name, err?.message, err?.code, err?.cause?.code, err?.cause?.message].filter(Boolean).join(" ");
  return /TimeoutError|timed out|fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR|socket hang up|network/i.test(text);
}

export function isCallerAbort(err, signal) {
  return Boolean(signal?.aborted) || /deepgram aborted|edge_tts aborted/i.test(err?.message || "");
}

export function isDeepgramVoice(voice) {
  return AURA_IDS.has(String(voice || "")) || String(voice || "").startsWith("aura-");
}

export function deepgramApiKey(opts = {}) {
  return String(opts.apiKey || process.env.DEEPGRAM_API_KEY || "").trim();
}

export function mapVoiceToDeepgram(voice) {
  const id = String(voice || "").trim();
  if (!id) return DEFAULT_DEEPGRAM_VOICE;
  if (isDeepgramVoice(id)) return id;
  // Phone / legacy paths speak Cartesia voices through their matching Aura-2 voice.
  if (isCartesiaVoice(id)) return cartesiaFallbackVoice(id);
  if (LEGACY_VOICE_MAP[id]) return LEGACY_VOICE_MAP[id];
  if (/^en-/i.test(id) && /Neural$/i.test(id)) {
    return /Guy|Davis|Andrew|Brian|Christopher|Eric|Roger|Steffan|Ryan|Thomas|William|Connor|Luke|Mitchell|Wayne|Prabhat|Liam/i.test(id)
      ? "aura-2-orion-en"
      : DEFAULT_DEEPGRAM_VOICE;
  }
  return null;
}

export function shouldPreferDeepgram(opts = {}) {
  const provider = String(opts.provider || process.env.OTOVOICE_TTS_PROVIDER || "deepgram");
  if (provider === "kokoro_local" || provider === "google_chirp3_hd" || provider === "elevenlabs_byok") return false;
  return true;
}

function combineSignals(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([signal, timeout]);
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal.reason || timeout.reason);
  if (signal.aborted || timeout.aborted) {
    controller.abort();
    return controller.signal;
  }
  signal.addEventListener("abort", onAbort, { once: true });
  timeout.addEventListener("abort", onAbort, { once: true });
  return controller.signal;
}

export async function synthesizeDeepgram(text, voice, opts = {}) {
  const apiKey = deepgramApiKey(opts);
  if (!apiKey) throw new Error("DEEPGRAM_API_KEY is not set");
  if (opts.signal?.aborted) throw new Error("deepgram aborted");

  const model = mapVoiceToDeepgram(voice) || DEFAULT_DEEPGRAM_VOICE;
  const phone = opts.encoding === "linear16" || opts.output === "phone";
  const sampleRate = Number(opts.sampleRate) === 8000 ? 8000 : 16000;
  const params = new URLSearchParams({ model });
  if (phone) {
    params.set("encoding", "linear16");
    params.set("sample_rate", String(sampleRate));
    params.set("container", "none");
  } else {
    params.set("encoding", "mp3");
  }

  const spoken = String(text || "").replace(/\[\[pause:\d+\]\]/g, "...").trim();
  if (!spoken) throw new Error("deepgram empty text");

  const reason = String(opts.reason || "reply");
  console.log(`[Deepgram Bill Check] chars=${spoken.length} voice=${model} reason=${reason}`);

  const started = Date.now();
  const { fetchImpl, dispatcher } = await getKeepAliveFetch();
  const res = await fetchImpl(`https://api.deepgram.com/v1/speak?${params.toString()}`, {
    method: "POST",
    headers: {
      Authorization: `Token ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ text: spoken }),
    signal: combineSignals(opts.signal, Number(opts.timeoutMs) || 15000),
    dispatcher,
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Deepgram HTTP ${res.status}${detail ? `: ${detail.slice(0, 180)}` : ""}`);
  }
  if (!res.body) throw new Error("Deepgram returned no audio stream");

  const reader = res.body.getReader();
  const chunks = [];
  let ttsMs = 0;
  while (true) {
    if (opts.signal?.aborted) {
      try { await reader.cancel(); } catch {}
      throw new Error("deepgram aborted");
    }
    let done;
    let value;
    try {
      ({ done, value } = await reader.read());
    } catch (err) {
      if (opts.signal?.aborted) throw new Error("deepgram aborted");
      throw err;
    }
    if (done) break;
    const buf = Buffer.from(value);
    if (!buf.length) continue;
    if (!ttsMs) ttsMs = Date.now() - started;
    chunks.push(buf);
    if (typeof opts.onChunk === "function") {
      opts.onChunk(buf, { ttsMs, mimeType: phone ? "audio/wav" : "audio/mpeg", sampleRate: phone ? sampleRate : undefined });
    }
  }

  const audio = Buffer.concat(chunks);
  if (audio.length < 64) throw new Error("Deepgram returned empty audio");
  if (!ttsMs) ttsMs = Date.now() - started;

  if (phone) {
    return {
      audio: pcm16ToWav(audio, sampleRate, 1),
      mimeType: "audio/wav",
      voice: model,
      ttsMs,
      sampleRate,
    };
  }

  return {
    audio,
    mimeType: "audio/mpeg",
    voice: model,
    ttsMs,
  };
}
