import { test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { OtoVoiceCall } from "../src/models/otovoice/OtoVoiceCall.js";
import { analyzePostCall } from "../src/services/otovoice/providers/llm/index.js";
import { settleAndAnalyzeCall } from "../src/services/otovoice/audio/fsBridge.js";

function stubFetch(payload) {
  return async () => ({
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
  });
}

test("OtoVoiceCall schema declares actionItems as an array of strings and casting keeps it", () => {
  const path = OtoVoiceCall.schema.path("actionItems");
  assert.ok(path, "actionItems schema path should exist");
  assert.strictEqual(path.instance, "Array");
  assert.strictEqual(path.caster.instance, "String");

  const doc = new OtoVoiceCall({
    userId: new mongoose.Types.ObjectId(),
    actionItems: ["Send proposal", "Call back Friday"],
    summary: "Interested",
    outcome: "booked",
    emailDraft: { to: "c@example.com", subject: "Follow-up", body: "Thanks" },
  });
  const err = doc.validateSync();
  assert.strictEqual(err, undefined);
  assert.deepStrictEqual([...doc.actionItems], ["Send proposal", "Call back Friday"]);
  const plain = doc.toObject();
  assert.deepStrictEqual(plain.actionItems, ["Send proposal", "Call back Friday"]);
  assert.strictEqual(plain.emailDraft.body, "Thanks");
  assert.strictEqual(plain.outcome, "booked");
});

test("analyzePostCall returns actionItems, normalized emailDraft, and valid outcome from LLM JSON", async () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = process.env.NVIDIA_NIM_API_KEY;
  process.env.NVIDIA_NIM_API_KEY = "test";
  try {
    globalThis.fetch = stubFetch({
      summary: "The client is interested.",
      outcome: "booked",
      actionItems: ["Send proposal", "Call back Friday", ""],
      emailDraft: "Thanks for your time.",
    });
    const result = await analyzePostCall([{ role: "agent", text: "Hello" }], {
      provider: "nvidia_nemotron_3_ultra",
      model: "test-model",
    });
    assert.deepStrictEqual(result.actionItems, ["Send proposal", "Call back Friday"]);
    assert.strictEqual(result.outcome, "booked");
    assert.strictEqual(result.summary, "The client is interested.");
    assert.deepStrictEqual(result.emailDraft, { to: "", subject: "", body: "Thanks for your time." });
  } finally {
    globalThis.fetch = originalFetch;
    if (originalEnv === undefined) delete process.env.NVIDIA_NIM_API_KEY;
    else process.env.NVIDIA_NIM_API_KEY = originalEnv;
  }
});

test("analyzePostCall fallback (no API key) returns actionItems [] and outcome failed", async () => {
  const originalEnv = process.env.NVIDIA_NIM_API_KEY;
  delete process.env.NVIDIA_NIM_API_KEY;
  try {
    const result = await analyzePostCall([{ role: "user", text: "Call me Friday" }], {
      provider: "nvidia_nemotron_3_ultra",
    });
    assert.strictEqual(result.mock, true);
    assert.deepStrictEqual(result.actionItems, []);
    assert.strictEqual(result.outcome, "failed");
    assert.match(result.summary, /Call me Friday/);
    assert.strictEqual(typeof result.emailDraft.body, "string");
  } finally {
    if (originalEnv !== undefined) process.env.NVIDIA_NIM_API_KEY = originalEnv;
  }
});

test("settleAndAnalyzeCall post-call hook persists actionItems, summary, outcome and emailDraft", async () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = process.env.NVIDIA_NIM_API_KEY;
  process.env.NVIDIA_NIM_API_KEY = "test";
  const updates = [];
  const fakeModels = {
    OtoVoiceCall: {
      findByIdAndUpdate: async (id, update) => {
        updates.push(update);
        return { _id: id, ...update };
      },
    },
  };
  try {
    globalThis.fetch = stubFetch({
      summary: "Great call.",
      outcome: "booked",
      actionItems: ["Send proposal"],
      emailDraft: { to: "a@b.com", subject: "Hi", body: "Bye" },
    });
    await settleAndAnalyzeCall({
      callId: new mongoose.Types.ObjectId(),
      userId: new mongoose.Types.ObjectId(),
      agentId: new mongoose.Types.ObjectId(),
      mode: "webrtc_test",
      transcript: [{ role: "agent", text: "Hi" }],
      models: fakeModels,
    });
    for (let i = 0; i < 40 && !updates.some((u) => u.actionItems !== undefined); i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const analysisUpdate = updates.find((u) => u.actionItems !== undefined);
    assert.ok(analysisUpdate, "expected an analysis update containing actionItems");
    assert.deepStrictEqual(analysisUpdate.actionItems, ["Send proposal"]);
    assert.strictEqual(analysisUpdate.summary, "Great call.");
    assert.strictEqual(analysisUpdate.outcome, "booked");
    assert.deepStrictEqual(analysisUpdate.emailDraft, { to: "a@b.com", subject: "Hi", body: "Bye" });

    // The update must survive schema casting (strict mode drops unknown paths).
    const doc = new OtoVoiceCall({ userId: new mongoose.Types.ObjectId() });
    doc.set(analysisUpdate);
    assert.deepStrictEqual([...doc.actionItems], ["Send proposal"]);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalEnv === undefined) delete process.env.NVIDIA_NIM_API_KEY;
    else process.env.NVIDIA_NIM_API_KEY = originalEnv;
  }
});
