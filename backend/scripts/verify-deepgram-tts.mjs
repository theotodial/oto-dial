import "../loadEnv.js";
import { synthesizeStream } from "../src/services/otovoice/providers/tts/index.js";
import { transcribeStream } from "../src/services/otovoice/providers/stt/index.js";
import { generateReplyStream } from "../src/services/otovoice/providers/llm/streaming.js";
import { humanizeForSpeech } from "../src/services/otovoice/speech/shaping.js";
import { buildSystemPromptForTurn } from "../src/services/otovoice/flow/engine.js";
import { getProTemplateById } from "../src/services/otovoice/templates/proTemplates.js";
import { normalizeSpokenEmails } from "../src/services/otovoice/speech/emailNormalizer.js";

const replyLine = "Gotcha—john at gmail dot com, right?";

const directStart = Date.now();
const direct = await synthesizeStream(replyLine, "aura-2-thalia-en", {
  provider: "deepgram",
  encoding: "mp3",
  humanize: false,
  rawText: true,
});
const directTotal = Date.now() - directStart;
console.log(`DIRECT_TTS provider=${direct.provider} voice=${direct.voice} mime=${direct.mimeType} ttsMs=${direct.ttsMs} synthMs=${directTotal} bytes=${direct.audioBase64 ? Buffer.from(direct.audioBase64, "base64").length : 0} warning=${direct.warning || ""}`);

const warmStart = Date.now();
const warm = await synthesizeStream(replyLine, "aura-2-thalia-en", {
  provider: "deepgram",
  encoding: "mp3",
  humanize: false,
  rawText: true,
});
console.log(`WARM_TTS provider=${warm.provider} voice=${warm.voice} ttsMs=${warm.ttsMs} synthMs=${Date.now() - warmStart} warning=${warm.warning || ""}`);

const phone = await synthesizeStream(replyLine, "aura-2-thalia-en", {
  provider: "deepgram",
  encoding: "linear16",
  sampleRate: 16000,
  output: "phone",
  humanize: false,
  rawText: true,
});
const phoneBuf = phone.audioBase64 ? Buffer.from(phone.audioBase64, "base64") : Buffer.alloc(0);
console.log(`PHONE_TTS provider=${phone.provider} mime=${phone.mimeType} ttsMs=${phone.ttsMs} wav=${phoneBuf.subarray(0, 4).toString("ascii")} bytes=${phoneBuf.length} warning=${phone.warning || ""}`);

const caller = await synthesizeStream("My email is john at gmail dot com.", "aura-2-orion-en", {
  provider: "deepgram",
  encoding: "mp3",
  humanize: false,
  rawText: true,
});
const stt = await transcribeStream(Buffer.from(caller.audioBase64, "base64"), {
  mimeType: caller.mimeType || "audio/mpeg",
  language: "en",
});
const normalized = normalizeSpokenEmails(stt.text || "");
const tpl = getProTemplateById("professional-outbound-qualifier");
const { systemPrompt } = buildSystemPromptForTurn({ agent: tpl, variables: { first_name: "Sam" } });
const llm = await generateReplyStream(
  [
    { role: "system", content: systemPrompt },
    { role: "assistant", content: tpl.firstMessage },
    { role: "user", content: normalized || stt.text || "My email is john@gmail.com" },
  ],
  [],
  { provider: "groq_gpt_oss_20b", timeoutMs: 20000, maxTokens: 160, maxSentences: 2 },
);
const spokenReply = humanizeForSpeech(llm.text || replyLine, { maxSentences: 2 }) || replyLine;
const tts = await synthesizeStream(spokenReply, "aura-2-thalia-en", { provider: "deepgram", encoding: "mp3" });
const sttMs = stt.sttMs || 0;
const llmMs = llm.totalMs ?? llm.llmMs ?? 0;
const ttsMs = tts.ttsMs || 0;
const totalMs = sttMs + llmMs + ttsMs;
console.log(`TURN provider=${tts.provider} voice=${tts.voice} sttMs=${sttMs} llmMs=${llmMs} ttsMs=${ttsMs} totalMs=${totalMs}`);
console.log(`TURN_TEXT stt=${normalized || stt.text || ""} reply=${spokenReply}`);
if (direct.provider !== "deepgram" || tts.provider !== "deepgram") {
  console.error("Deepgram was not the active TTS provider");
  process.exit(1);
}
if (!direct.audioBase64 || !tts.audioBase64) {
  console.error("Deepgram TTS returned no audio");
  process.exit(1);
}
