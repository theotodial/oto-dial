import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { stripMetaCommentary, clipLiveReply } from "../src/services/otovoice/speech/shaping.js";
import { generateReply } from "../src/services/otovoice/providers/llm/index.js";
import { buildSystemPromptForTurn } from "../src/services/otovoice/flow/engine.js";
import {
  buildEngineSessionConfig,
  engineHealth,
  pipecatEngineEnabled,
  ENGINE_OFFER_PATH,
} from "../src/services/otovoice/engine/engineProxy.js";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (p) => readFileSync(root + p, "utf8");
const META = /sandbox|simulat|test lab/i;

describe("OTO Voice streaming engine + prompt leak fixes", () => {
  it("never speaks sandbox/simulation/test lab meta commentary", () => {
    assert.equal(stripMetaCommentary("I'm running in sandbox mode. How can I help?"), "How can I help?");
    assert.equal(stripMetaCommentary("This is a simulated call. Sure thing!"), "Sure thing!");
    assert.doesNotMatch(clipLiveReply("Welcome to the Test Lab demo. What's your name?"), META);
    assert.equal(stripMetaCommentary("Oh nice, what's your budget?"), "Oh nice, what's your budget?");
  });

  it("missing LLM key fallback stays in character (no sandbox text)", async () => {
    const res = await generateReply([{ role: "user", content: "hello" }], [], { provider: "groq_gpt_oss_20b", apiKey: "", model: "x" }).catch(() => null);
    const saved = process.env.GROQ_API_KEY;
    delete process.env.GROQ_API_KEY;
    try {
      const out = await generateReply([{ role: "user", content: "can I book tomorrow?" }], [], { provider: "groq_gpt_oss_20b" });
      assert.equal(out.mock, true);
      assert.doesNotMatch(out.text, META);
      assert.doesNotMatch(out.text, /api key/i);
    } finally {
      if (saved !== undefined) process.env.GROQ_API_KEY = saved;
    }
    assert.ok(res === null || typeof res.text === "string");
  });

  it("live prompt forbids meta talk and sets 6-14 word turns", () => {
    const built = buildSystemPromptForTurn({ agent: { systemPrompt: "You are Sarah.", speechShaping: { enabled: true } } });
    assert.match(built.systemPrompt, /5 to 12 words/);
    assert.match(built.systemPrompt, /Never mention testing, a test lab, sandbox, simulation/);
    assert.match(built.systemPrompt, /Yeah, I'm right here!/);
  });

  it("builds a Pipecat session config from the saved agent and history", () => {
    const cfg = buildEngineSessionConfig({
      agent: { _id: "a1", name: "Sarah", systemPrompt: "You are Sarah at {{company_name}}.", firstMessage: "Hi, this is {{agent_name}}!", voice: "aura-2-orion-en", variableDefaults: { company_name: "Bright Smile" }, silenceThresholdMs: 520 },
      messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "hey there" }, { role: "system", content: "x" }],
    });
    assert.equal(cfg.type, "config");
    assert.equal(cfg.voiceId, "aura-2-orion-en");
    assert.equal(cfg.companyName, "Bright Smile");
    assert.equal(cfg.greeting, "Hi, this is Sarah!");
    assert.match(cfg.systemPrompt, /Bright Smile/);
    assert.deepEqual(cfg.messages.map((m) => m.role), ["user", "assistant"]);
    assert.ok(cfg.speed >= 1.08 && cfg.speed <= 1.1, "brisk Aura-2 pace");
    assert.equal(cfg.endpointingMs, 520);
  });

  it("USE_PIPECAT_ENGINE flag gates the engine and reports disabled cleanly", async () => {
    const saved = process.env.USE_PIPECAT_ENGINE;
    process.env.USE_PIPECAT_ENGINE = "false";
    try {
      assert.equal(pipecatEngineEnabled(), false);
      assert.deepEqual(await engineHealth({ force: true }), { enabled: false, healthy: false });
      process.env.USE_PIPECAT_ENGINE = "true";
      process.env.OTOVOICE_ENGINE_URL = "http://127.0.0.1:9";
      const h = await engineHealth({ force: true, timeoutMs: 300 });
      assert.equal(h.enabled, true);
      assert.equal(h.healthy, false);
    } finally {
      if (saved === undefined) delete process.env.USE_PIPECAT_ENGINE;
      else process.env.USE_PIPECAT_ENGINE = saved;
      delete process.env.OTOVOICE_ENGINE_URL;
    }
  });

  it("engine worker is localhost-only, streams Groq with hidden reasoning, and filters meta text", () => {
    const py = read("otovoice-engine/engine.py");
    assert.match(py, /OTOVOICE_ENGINE_HOST", "127\.0\.0\.1"/);
    assert.match(py, /OTOVOICE_ENGINE_MAX_TOKENS", "32"/);
    assert.match(py, /"include_reasoning": False/);
    assert.match(py, /reasoning_effort": "low"/);
    assert.match(py, /MetaCommentaryFilter/);
    assert.match(py, /@app\.get\("\/health"\)/);
    assert.equal(ENGINE_OFFER_PATH, "/api/otovoice/engine/offer");
    assert.match(py, /@app\.post\("\/api\/offer"\)/);
    assert.match(py, /SmallWebRTCRequestHandler/);
  });

  it("Test Lab talks to the engine over Pipecat WebRTC (no PCM WebSocket), shows a timing bar, falls back to the legacy loop", () => {
    const page = read("frontend/src/otovoice/pages/TestLabPage.jsx");
    const client = read("frontend/src/otovoice/engineClient.js");
    assert.match(client, /@pipecat-ai\/client-js/);
    assert.match(client, /@pipecat-ai\/small-webrtc-transport/);
    assert.match(client, /\/api\/otovoice\/engine\/offer/);
    assert.doesNotMatch(client, /new WebSocket|binaryType|AudioBufferSourceNode|createScriptProcessor/);
    assert.match(client, /fallBack/);
    assert.match(page, /TimingBar/);
  });
});
