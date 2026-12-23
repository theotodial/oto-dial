import "../loadEnv.js";
import { generateReplyStream } from "../src/services/otovoice/providers/llm/streaming.js";
import { buildSystemPromptForTurn } from "../src/services/otovoice/flow/engine.js";
import { getProTemplateById } from "../src/services/otovoice/templates/proTemplates.js";
import { clipLiveReply } from "../src/services/otovoice/speech/shaping.js";
import { rollingHistory, historyTurnCount, isMidCallHello } from "../src/services/otovoice/audio/sessionStore.js";

const tpl = getProTemplateById("pro-receptionist-lead-qualifier");
const greeting = "Hi, thanks for calling OTO Dial. This is Ava. How can I help you today?";
const sessionId = `verify_${Date.now()}`;
const systemPrompt = buildSystemPromptForTurn({
  agent: { ...tpl, mode: "single_prompt", flowSteps: [] },
  variables: tpl.variableDefaults,
}).systemPrompt;

const turns = [
  "Hi, I need someone to answer calls after hours.",
  "Mostly missed calls and booking questions.",
  "Tomorrow afternoon would be better.",
  "hello",
  "Yeah, Tuesday at 3 works.",
];

const history = [{ role: "assistant", content: greeting }];
const rows = [];
let failed = false;

for (const userText of turns) {
  history.push({ role: "user", content: userText });
  const rolling = rollingHistory(history, 16);
  const messages = [{ role: "system", content: systemPrompt }, ...rolling];
  if (isMidCallHello(userText, history.slice(0, -1))) {
    messages.push({
      role: "system",
      content: "The caller just said hello mid-conversation. Acknowledge naturally and continue the current topic. Never restart your greeting.",
    });
  }
  const historyTurns = historyTurnCount(history);
  console.log(`[OtoVoice Memory] sessionId=${sessionId} historyTurns=${historyTurns} historyMessages=${rolling.length}`);

  const llmStart = Date.now();
  const llm = await generateReplyStream(
    messages,
    [],
    {
      provider: "groq_gpt_oss_20b",
      model: "openai/gpt-oss-20b",
      temperature: 0.6,
      maxTokens: 60,
      maxSentences: 1,
      ttftTimeoutMs: 1500,
      reasoningEffort: "low",
    },
    async () => {},
  );
  const llmMs = llm.totalMs ?? Date.now() - llmStart;
  const spoken = clipLiveReply(llm.text || "Sorry, could you say that again?");
  history.push({ role: "assistant", content: spoken });
  rows.push({ userText, spoken, llmMs, chars: spoken.length, words: spoken.split(/\s+/).filter(Boolean).length, historyTurns });
  console.log(`TURN historyTurns=${historyTurns} llmMs=${llmMs} chars=${spoken.length} reply=${JSON.stringify(spoken)}`);
}

const expectedTurns = [1, 2, 3, 4, 5];
if (rows.some((row, i) => row.historyTurns !== expectedTurns[i])) {
  console.log("FAIL historyTurns did not increment 1 -> 2 -> 3 -> 4 -> 5");
  failed = true;
}

const helloReply = rows[3]?.spoken || "";
if (/how may i help|how can i help you today|thanks for calling/i.test(helloReply)) {
  console.log("FAIL turn 4 restarted the greeting");
  failed = true;
}
if (!/here|still|with me|yeah|hey|yep/i.test(helloReply)) {
  console.log("FAIL turn 4 did not acknowledge the mid-call hello");
  failed = true;
}

if (rows.some((row) => row.chars > 100 || row.words > 16)) {
  console.log("FAIL a reply exceeded the short-turn cap");
  failed = true;
}

const slow = rows.filter((row) => row.llmMs > 1000);
if (slow.length) {
  console.log(`WARN llmMs over 1000 on ${slow.length} turn(s): ${slow.map((r) => r.llmMs).join(",")}`);
  if (rows.every((row) => row.llmMs > 1000)) {
    console.log("FAIL llmMs was not under 1000ms");
    failed = true;
  }
}

console.log(`SUMMARY turns=${rows.length} hello=${JSON.stringify(helloReply)} maxChars=${Math.max(...rows.map((r) => r.chars))} maxLlmMs=${Math.max(...rows.map((r) => r.llmMs))}`);
if (failed) process.exitCode = 1;
