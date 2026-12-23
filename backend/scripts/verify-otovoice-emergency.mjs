import "../loadEnv.js";
import { synthesizeStream } from "../src/services/otovoice/providers/tts/index.js";
import { transcribeStream } from "../src/services/otovoice/providers/stt/index.js";
import { generateReplyStream } from "../src/services/otovoice/providers/llm/streaming.js";
import { humanizeForSpeech } from "../src/services/otovoice/speech/shaping.js";
import { buildSystemPromptForTurn } from "../src/services/otovoice/flow/engine.js";
import { getProTemplateById } from "../src/services/otovoice/templates/proTemplates.js";
import { getCachedFillerClip } from "../src/services/otovoice/speech/fillerCache.js";
import { canArmSilenceTimer, idleTimeoutMs } from "../src/services/otovoice/audio/silenceGuard.js";
import { needsKnowledge } from "../src/services/otovoice/speech/turnIntent.js";

const billLines = [];
const origLog = console.log;
console.log = (...args) => {
  const line = args.map(String).join(" ");
  if (line.startsWith("[Deepgram Bill Check]")) billLines.push(line);
  origLog(...args);
};

const tpl = getProTemplateById("pro-receptionist-lead-qualifier");
const greeting = "Hi, thanks for calling OTO Dial. This is Ava. How can I help you today?";
const voice = "aura-2-thalia-en";

const firstGreeting = await getCachedFillerClip(greeting, voice, (text, v) =>
  synthesizeStream(text, v, { provider: "deepgram", encoding: "mp3", humanize: false, rawText: true, reason: "greeting" })
);
const secondGreeting = await getCachedFillerClip(greeting, voice, (text, v) =>
  synthesizeStream(text, v, { provider: "deepgram", encoding: "mp3", humanize: false, rawText: true, reason: "greeting" })
);
const idleFirst = await getCachedFillerClip("Are you still there?", voice, (text, v) =>
  synthesizeStream(text, v, { provider: "deepgram", encoding: "mp3", humanize: false, rawText: true, reason: "idle" })
);
const idleSecond = await getCachedFillerClip("Are you still there?", voice, (text, v) =>
  synthesizeStream(text, v, { provider: "deepgram", encoding: "mp3", humanize: false, rawText: true, reason: "idle" })
);
const filler = await getCachedFillerClip("Got it.", voice, (text, v) =>
  synthesizeStream(text, v, { provider: "deepgram", encoding: "mp3", humanize: false, rawText: true, reason: "filler" })
);

origLog(`CACHE greeting1=${firstGreeting.cached} greeting2=${secondGreeting.cached} idle1=${idleFirst.cached} idle2=${idleSecond.cached} filler=${Boolean(filler.audioBase64)}`);

const turns = [
  "Hi, I need someone to answer calls after hours.",
  "Mostly missed calls and booking questions.",
  "Tomorrow afternoon would be better.",
  "My email is alex at example dot com.",
];

const history = [
  { role: "system", content: buildSystemPromptForTurn({ agent: { ...tpl, mode: "single_prompt", flowSteps: [] }, variables: tpl.variableDefaults }).systemPrompt },
  { role: "assistant", content: greeting },
];

const summaries = [];
for (const userText of turns) {
  const turnStart = Date.now();
  const ragStart = Date.now();
  const ragOrToolMs = needsKnowledge(userText) ? Date.now() - ragStart : 0;
  const llmStart = Date.now();
  const llm = await generateReplyStream(
    [...history, { role: "user", content: userText }],
    [],
    { provider: "groq_gpt_oss_20b", model: "openai/gpt-oss-20b", maxTokens: 100, maxSentences: 2, reasoningEffort: "low" },
    async () => {}
  );
  const llmMs = llm.totalMs ?? Date.now() - llmStart;
  const spoken = humanizeForSpeech(llm.text || "Got it. What day works for you?", { maxSentences: 2 });
  const ttsStart = Date.now();
  const tts = await synthesizeStream(spoken, voice, {
    provider: "deepgram",
    encoding: "mp3",
    humanize: false,
    rawText: true,
    reason: "reply",
  });
  const ttsMs = tts.ttsMs ?? Date.now() - ttsStart;
  const totalMs = Date.now() - turnStart;
  history.push({ role: "user", content: userText }, { role: "assistant", content: spoken });
  summaries.push({ userText, reply: spoken, sttMs: 0, llmMs, ttsMs, ragOrToolMs, totalMs, chars: spoken.length, provider: tts.provider, bytes: tts.audioBase64 ? Buffer.from(tts.audioBase64, "base64").length : 0 });
  origLog(`TURN sttMs=0 llmMs=${llmMs} ttsMs=${ttsMs} ragOrToolMs=${ragOrToolMs} totalMs=${totalMs} reply=${JSON.stringify(spoken)}`);
}

const silenceDuringPlayback = canArmSilenceTimer({ agent: tpl, awaitingPlayback: true });
const silenceDuringSpeech = canArmSilenceTimer({ agent: tpl, callerSpeaking: true });
const silenceListening = canArmSilenceTimer({ agent: tpl });

const billedChars = billLines.reduce((n, line) => {
  const m = line.match(/chars=(\d+)/);
  return n + (m ? Number(m[1]) : 0);
}, 0);

origLog("BILL_LINES");
for (const line of billLines) origLog(line);
origLog(`SUMMARY billedChars=${billedChars} billCalls=${billLines.length} idleMs=${idleTimeoutMs(8)} silenceDuringPlayback=${silenceDuringPlayback} silenceDuringSpeech=${silenceDuringSpeech} silenceListening=${silenceListening} greetingBytes=${firstGreeting.audioBase64 ? Buffer.from(firstGreeting.audioBase64, "base64").length : 0}`);
for (const row of summaries) {
  origLog(`TIMING sttMs=${row.sttMs} llmMs=${row.llmMs} ttsMs=${row.ttsMs} ragOrToolMs=${row.ragOrToolMs} totalMs=${row.totalMs} chars=${row.chars}`);
}

if (billedChars > 1200) {
  origLog("FAIL billed character count is too high");
  process.exitCode = 1;
}
if (silenceDuringPlayback || silenceDuringSpeech || !silenceListening) {
  origLog("FAIL silence timer armed in the wrong state");
  process.exitCode = 1;
}
if (summaries.some((row) => !row.bytes || row.bytes < 800)) {
  origLog("FAIL a reply clip was truncated or empty");
  process.exitCode = 1;
}
