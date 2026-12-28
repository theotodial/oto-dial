// Cartesia Sonic (expressive TTS). Only offered when CARTESIA_API_KEY is set; every failure falls back to Aura-2.
// Voice ids are stored on agents as "cartesia:<uuid>". Emotions follow docs.cartesia.ai generation_config.emotion.

export const CARTESIA_MODEL = process.env.OTOVOICE_CARTESIA_MODEL || "sonic-3.6";
export const CARTESIA_VERSION = "2025-04-16";

const v = (uuid, name, gender, description, fallback) => ({
  id: `cartesia:${uuid}`,
  uuid,
  name,
  label: `${name} (Cartesia Sonic, ${gender} · ${description})`,
  description,
  lang: "en-US",
  language: "en-US",
  languageName: "Cartesia Sonic · expressive",
  gender,
  accent: "United States",
  provider: "cartesia",
  natural: true,
  expressive: true,
  fallbackVoice: fallback,
});

// Cartesia's most emotive voices (best emotion response per Cartesia docs), checked against the live API.
export const CARTESIA_VOICES = [
  v("6ccbfb76-1fc6-48f7-b71d-91ac6298247b", "Tessa", "Female", "kind, warm, conversational", "aura-2-helena-en"),
  v("cbaf8084-f009-4838-a096-07ee2e6612b1", "Maya", "Female", "easygoing, friendly", "aura-2-andromeda-en"),
  v("cc00e582-ed66-4004-8336-0175b85c85f6", "Dana", "Female", "calm, balanced", "aura-2-athena-en"),
  v("26403c37-80c1-4a1a-8692-540551ca2ae5", "Marian", "Female", "mature, calm authority", "aura-2-hera-en"),
  v("c961b81c-a935-4c17-bfb3-ba2239de8c2f", "Kyle", "Male", "approachable, warm", "aura-2-aries-en"),
  v("0834f3df-e650-4766-a20c-5a93a43aa6e3", "Leo", "Male", "genuine, friendly", "aura-2-aries-en"),
  v("6776173b-fd72-460d-89b3-d85812ee518d", "Jace", "Male", "chill, easygoing", "aura-2-apollo-en"),
  v("f4a3a8e4-694c-4c45-9ca0-27caf97901b5", "Gavin", "Male", "casual, relaxed", "aura-2-odysseus-en"),
];
const BY_ID = new Map(CARTESIA_VOICES.map((x) => [x.id, x]));

// UI emotion presets -> Cartesia emotion values. "auto" = the caller's mood steers it (pain -> sympathetic,
// nervous -> calm, upset -> apologetic, joking -> happy) and Sonic reads the words otherwise.
export const CARTESIA_EMOTION_OPTIONS = [
  { value: "auto", label: "Auto (follows the caller's mood)" },
  { value: "content", label: "Warm" },
  { value: "happy", label: "Friendly" },
  { value: "sympathetic", label: "Sympathetic" },
  { value: "calm", label: "Calm" },
  { value: "enthusiastic", label: "Enthusiastic" },
  { value: "affectionate", label: "Caring" },
  { value: "confident", label: "Confident" },
];
export const CARTESIA_EMOTIONS = new Set(CARTESIA_EMOTION_OPTIONS.map((o) => o.value));

export function cartesiaApiKey() {
  return String(process.env.CARTESIA_API_KEY || "").trim();
}

export function cartesiaEnabled() {
  return Boolean(cartesiaApiKey());
}

export function isCartesiaVoice(id) {
  return String(id || "").startsWith("cartesia:");
}

export function cartesiaVoice(id) {
  return BY_ID.get(String(id || "")) || null;
}

export function cartesiaVoiceUuid(id) {
  const s = String(id || "");
  return isCartesiaVoice(s) ? s.slice("cartesia:".length) : "";
}

/** Aura-2 voice that stands in for a Cartesia voice (no key, outage, phone/legacy paths). */
export function cartesiaFallbackVoice(id) {
  const entry = cartesiaVoice(id);
  if (entry) return entry.fallbackVoice;
  return "aura-2-helena-en";
}

export function normalizeEmotion(value) {
  const e = String(value || "auto").trim().toLowerCase();
  return CARTESIA_EMOTIONS.has(e) ? e : "auto";
}

/** One-shot Cartesia synthesis (voice previews). Throws on any failure so callers can fall back to Aura-2. */
export async function synthesizeCartesia(text, voiceId, opts = {}) {
  const key = cartesiaApiKey();
  if (!key) throw new Error("CARTESIA_API_KEY is not set");
  const uuid = cartesiaVoiceUuid(voiceId) || String(voiceId || "");
  if (!/^[0-9a-f-]{36}$/i.test(uuid)) throw new Error("Unknown Cartesia voice");
  const emotion = normalizeEmotion(opts.emotion);
  const body = {
    model_id: CARTESIA_MODEL,
    transcript: String(text || "").slice(0, 500),
    voice: { mode: "id", id: uuid },
    output_format: { container: "mp3", sample_rate: 44100, bit_rate: 128000 },
    language: "en",
    generation_config: { speed: 1.0, ...(emotion !== "auto" ? { emotion } : {}) },
  };
  const started = Date.now();
  const res = await fetch("https://api.cartesia.ai/tts/bytes", {
    method: "POST",
    headers: { "X-API-Key": key, "Cartesia-Version": CARTESIA_VERSION, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: opts.signal || AbortSignal.timeout(opts.timeoutMs || 8000),
  });
  if (!res.ok) throw new Error(`Cartesia HTTP ${res.status}`);
  const audio = Buffer.from(await res.arrayBuffer());
  if (!audio.length) throw new Error("Cartesia returned no audio");
  return { audio, mimeType: "audio/mpeg", ttsMs: Date.now() - started };
}
