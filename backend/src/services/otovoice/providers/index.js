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
  const ttsProvider = integration?.providers?.tts?.provider || "edge_tts";
  const warnings = [];
  if (liveProvider === "groq_gpt_oss_20b" && !hasGroqEnv && !integration?.providers?.liveLlm?.encryptedApiKey) {
    warnings.push("GROQ_API_KEY is not configured — Live LLM & Whisper STT will run in sandbox/mock mode.");
  }
  if (postProvider === "nvidia_nemotron_3_ultra" && !hasNvidiaEnv && !integration?.providers?.postCallLlm?.encryptedApiKey) {
    warnings.push("NVIDIA_NIM_API_KEY is not configured — Post-call Nemotron analysis will run in sandbox/mock mode.");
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
    tts: { provider: ttsProvider, ready: true },
    warnings,
  };
}
