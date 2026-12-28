export * from "./llm/index.js";
export * from "./stt/index.js";
export * from "./tts/index.js";
import { isUsingFallbackKey } from "../utils/crypto.js";

export function providerStatus(integration = null) {
  const hasGroqEnv = Boolean(process.env.GROQ_API_KEY);
  const hasNvidiaEnv = Boolean(process.env.NVIDIA_NIM_API_KEY);
  const hasEncryptionKey = !isUsingFallbackKey();
  const liveProvider = integration?.providers?.liveLlm?.provider || "groq_gpt_oss_20b";
  const postProvider = integration?.providers?.postCallLlm?.provider || "nvidia_nemotron_3_ultra";
  const sttProvider = integration?.providers?.stt?.provider || "groq_whisper_turbo";
  const ttsProvider = integration?.providers?.tts?.provider || "deepgram";
  const warnings = [];
  if (ttsProvider === "google_chirp3_hd" && !process.env.GOOGLE_TTS_API_KEY && !integration?.providers?.tts?.encryptedApiKey) {
    warnings.push("GOOGLE_TTS_API_KEY is not configured — Chirp 3 HD will fall back to Edge TTS.");
  }
  if (ttsProvider === "cartesia" && !process.env.CARTESIA_API_KEY) {
    warnings.push("CARTESIA_API_KEY is not configured — Cartesia Sonic falls back to Deepgram Aura-2.");
  }
  if (ttsProvider === "kokoro_local") {
    warnings.push("Kokoro is optional. If the local Kokoro service is not running, calls fall back to Edge TTS.");
  }
  if ((ttsProvider === "deepgram" || ttsProvider === "deepgram_byok") && !process.env.DEEPGRAM_API_KEY && !integration?.providers?.tts?.encryptedApiKey) {
    warnings.push("DEEPGRAM_API_KEY is not configured — Deepgram Aura-2 will fall back to Edge TTS.");
  }
  if (liveProvider === "groq_gpt_oss_20b" && !hasGroqEnv && !integration?.providers?.liveLlm?.encryptedApiKey) {
    warnings.push("GROQ_API_KEY is not configured — Live LLM & Whisper STT will use fallback replies.");
  }
  if (postProvider === "nvidia_nemotron_3_ultra" && !hasNvidiaEnv && !integration?.providers?.postCallLlm?.encryptedApiKey) {
    warnings.push("NVIDIA_NIM_API_KEY is not configured — Post-call Nemotron analysis will use fallback summaries.");
  }
  if (!hasEncryptionKey) {
    warnings.push("OTOVOICE_ENCRYPTION_KEY is not set — using derived fallback key.");
  }
  return {
    hasGroqEnv,
    hasNvidiaEnv,
    hasEncryptionKey,
    liveLlm: { provider: liveProvider, ready: hasGroqEnv || Boolean(integration?.providers?.liveLlm?.encryptedApiKey) },
    postCallLlm: { provider: postProvider, ready: hasNvidiaEnv || Boolean(integration?.providers?.postCallLlm?.encryptedApiKey) },
    stt: { provider: sttProvider, ready: hasGroqEnv || Boolean(integration?.providers?.stt?.encryptedApiKey) },
    tts: { provider: ttsProvider, ready: ttsProvider === "edge_tts" || ttsProvider === "kokoro_local" || Boolean(process.env.DEEPGRAM_API_KEY) || Boolean(integration?.providers?.tts?.encryptedApiKey) || ttsProvider === "google_chirp3_hd" },
    warnings,
  };
}

function keyVarFor(provider) {
  if (provider.startsWith("groq")) return "GROQ_API_KEY";
  if (provider.startsWith("nvidia")) return "NVIDIA_NIM_API_KEY";
  if (provider === "deepgram_byok" || provider === "deepgram") return "DEEPGRAM_API_KEY";
  if (provider === "elevenlabs_byok") return "ELEVENLABS_API_KEY";
  if (provider === "google_chirp3_hd") return "GOOGLE_TTS_API_KEY";
  if (provider === "cartesia") return "CARTESIA_API_KEY";
  return null;
}

function keyNotRequired(provider) {
  return provider === "edge_tts" || provider === "browser_tts" || provider === "kokoro_local";
}

export function buildProviderStack(integration = null) {
  const defaults = {
    liveLlm: "groq_gpt_oss_20b",
    postCallLlm: "nvidia_nemotron_3_ultra",
    stt: "groq_whisper_turbo",
    tts: "deepgram",
  };
  const names = {
    liveLlm: "Live LLM",
    postCallLlm: "Post-Call LLM",
    stt: "STT",
    tts: "TTS",
  };
  const roles = ["liveLlm", "postCallLlm", "stt", "tts"];
  const providers = roles.map((role) => {
    const provider = integration?.providers?.[role]?.provider || defaults[role];
    const keyVar = keyVarFor(provider);
    const noKey = keyNotRequired(provider) || (role === "tts" && (provider === "deepgram" || provider === "deepgram_byok"));
    const byok = Boolean(integration?.providers?.[role]?.encryptedApiKey);
    const envSet = keyVar ? Boolean(process.env[keyVar]) : false;
    const configured = envSet || byok;
    let status = "missing_key";
    let keyStatus = "UNSET";
    if (noKey) {
      status = "live";
      keyStatus = "NOT_REQUIRED";
    } else if (configured) {
      status = "live";
      keyStatus = "SET";
    } else if (!keyVar || /mock|sandbox/i.test(provider)) {
      status = "mock";
    }
    return {
      role,
      name: names[role],
      provider,
      keyVar: noKey ? null : keyVar,
      keyStatus,
      status,
      byok,
    };
  });
  const ready = providers[0].status === "live" && providers[2].status === "live" && providers[3].status === "live";
  return { providers, ready };
}

export function monthStartUtc(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export function sumBilledMinutes(logs) {
  return (logs || []).reduce((sum, log) => sum + (Number(log?.billedMinutes) || 0), 0);
}
