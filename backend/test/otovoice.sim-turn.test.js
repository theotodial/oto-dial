import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "../loadEnv.js";

import { pcm16ToWav, trimWavSilence } from "../src/services/otovoice/audio/vad.js";
import { transcribeStream } from "../src/services/otovoice/providers/stt/index.js";
import { generateReplyStream } from "../src/services/otovoice/providers/llm/streaming.js";
import { synthesizeStream } from "../src/services/otovoice/providers/tts/index.js";
import { humanizeForSpeech } from "../src/services/otovoice/speech/shaping.js";
import { buildSystemPromptForTurn } from "../src/services/otovoice/flow/engine.js";
import { getProTemplateById } from "../src/services/otovoice/templates/proTemplates.js";
import { normalizeSpokenEmails } from "../src/services/otovoice/speech/emailNormalizer.js";

function toneWav({ seconds = 0.6, sampleRate = 16000, amplitude = 0.2, padSeconds = 0.4 } = {}) {
  const pad = Math.round(sampleRate * padSeconds);
  const tone = Math.round(sampleRate * seconds);
  const pcm = Buffer.alloc((pad * 2 + tone) * 2);
  for (let i = 0; i < tone; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * 220 * i) / sampleRate) * amplitude * 32767);
    pcm.writeInt16LE(sample, (pad + i) * 2);
  }
  return pcm16ToWav(pcm, sampleRate, 1);
}

describe("OTO Voice browser simulation turn", () => {
  it("trims leading and trailing silence from wav before STT", () => {
    const wav = toneWav();
    const trimmed = trimWavSilence(wav);
    assert.equal(trimmed.silent, false);
    assert.ok(trimmed.speechMs >= 400, `speechMs ${trimmed.speechMs}`);
    assert.ok(trimmed.wav.length < wav.length);
  });

  it("returns empty text for silent audio without throwing", async () => {
    const silent = pcm16ToWav(Buffer.alloc(16000), 16000, 1);
    const result = await transcribeStream(silent, { mimeType: "audio/wav" });
    assert.equal(result.text, "");
    assert.equal(result.silent, true);
  });

  it("keeps the professional template prompt and one-question flow", () => {
    const tpl = getProTemplateById("professional-outbound-qualifier");
    assert.ok(tpl);
    assert.match(tpl.firstMessage, /Got a quick 30 seconds/);
    const built = buildSystemPromptForTurn({
      agent: tpl,
      stepIndex: 1,
      variables: { first_name: "Sam" },
    });
    assert.match(built.systemPrompt, /Ask only one question/);
    assert.match(built.systemPrompt, /OTO Dial/);
    assert.match(built.systemPrompt, /One discovery question/);
    assert.match(built.systemPrompt, /Do not ask the caller for their timezone/);
    assert.doesNotMatch(tpl.systemPrompt, /ask the caller for their timezone/i);
  });

  it("normalizes spoken emails before the LLM sees them", () => {
    assert.equal(normalizeSpokenEmails("john at gmail dot com"), "john@gmail.com");
    assert.equal(normalizeSpokenEmails("my email is john dot smith at outlook dot com"), "my email is john.smith@outlook.com");
    assert.equal(normalizeSpokenEmails("jane underscore lee at yahoo dot com"), "jane_lee@yahoo.com");
    assert.equal(normalizeSpokenEmails("j o h n at gmail dot com"), "john@gmail.com");
  });

  it("runs audio to STT to LLM to TTS and returns audio bytes", async () => {
    const spoken = humanizeForSpeech("Yes, I have thirty seconds. What is this about?", { maxSentences: 2 });
    const caller = await synthesizeStream(spoken, "en-US-GuyNeural", { rate: 4, pitch: 0, humanize: false, rawText: true });
    assert.ok(caller.audioBase64, caller.warning || "caller audio missing");
    const callerBuf = Buffer.from(caller.audioBase64, "base64");
    assert.ok(callerBuf.length > 500);

    const stt = await transcribeStream(callerBuf, { mimeType: caller.mimeType || "audio/mpeg", language: "en" });
    assert.equal(stt.mock, false, stt.warning || "STT fell back to mock");
    assert.ok(String(stt.text || "").trim().length > 0, "STT returned empty text");

    const tpl = getProTemplateById("professional-outbound-qualifier");
    const { systemPrompt } = buildSystemPromptForTurn({ agent: tpl, variables: { first_name: "Sam" } });
    const sentences = [];
    const llm = await generateReplyStream(
      [
        { role: "system", content: systemPrompt },
        { role: "assistant", content: tpl.firstMessage },
        { role: "user", content: stt.text },
      ],
      [],
      { provider: "groq_gpt_oss_20b", timeoutMs: 15000, maxTokens: 160, maxSentences: 2 },
      async (sentence) => { sentences.push(sentence); },
    );
    assert.equal(llm.mock, false, llm.warning || "LLM fell back to mock");
    const reply = humanizeForSpeech(llm.text || sentences.join(" "), { maxSentences: 2 });
    assert.ok(reply.length > 0);

    const tts = await synthesizeStream(reply, "aura-2-thalia-en", { rate: 4, pitch: 0, provider: "deepgram" });
    assert.ok(tts.audioBase64 && tts.audioBase64.length > 100, tts.warning || "TTS returned no audio");
    const audio = Buffer.from(tts.audioBase64, "base64");
    assert.ok(audio.length > 500);
    const llmMs = llm.totalMs ?? 0;
    const totalMs = (stt.sttMs || 0) + llmMs + (tts.ttsMs || 0);
    console.log(`SIM_LATENCY sttMs=${stt.sttMs} llmMs=${llmMs} ttsMs=${tts.ttsMs} totalMs=${totalMs} reply=${reply}`);
  });

  it("transcribes a spoken email with English Whisper hints", async () => {
    const caller = await synthesizeStream("My email is john at gmail dot com.", "en-US-GuyNeural", { rate: 4, pitch: 0, humanize: false, rawText: true });
    assert.ok(caller.audioBase64, caller.warning || "email audio missing");
    const stt = await transcribeStream(Buffer.from(caller.audioBase64, "base64"), {
      mimeType: caller.mimeType || "audio/mpeg",
      language: "en",
    });
    console.log(`EMAIL_STT raw=${stt.rawText || ""} normalized=${stt.text || ""} sttMs=${stt.sttMs}`);
    assert.equal(stt.mock, false, stt.warning || "STT fell back to mock");
    assert.match(String(stt.text || "").toLowerCase(), /john@gmail\.com|john at gmail|gmail/);
  });
});
