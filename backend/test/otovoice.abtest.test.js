import test from "node:test";
import assert from "node:assert/strict";
import { normalizeAbTest, pickVariant, summarizeVariants, zScore } from "../src/services/otovoice/abtest/abtest.js";
import { liveAgent } from "../src/services/otovoice/phone/telnyxPhone.js";

const agent = {
  _id: "a1", userId: "u1", name: "Draft", systemPrompt: "draft", publishedVersion: 3,
  versions: [
    { version: 2, snapshot: { name: "Tessa v2", systemPrompt: "v2 prompt" } },
    { version: 3, snapshot: { name: "Tessa v3", systemPrompt: "v3 prompt" } },
  ],
};

test("A/B config: needs 2-4 published versions, shares 1-99% totalling 100", () => {
  assert.match(normalizeAbTest({ enabled: true, variants: [{ version: 2, weight: 50 }] }, agent).error, /at least two/);
  assert.match(normalizeAbTest({ enabled: true, variants: [{ version: 2, weight: 50 }, { version: 9, weight: 50 }] }, agent).error, /not a published version/);
  assert.match(normalizeAbTest({ enabled: true, variants: [{ version: 2, weight: 60 }, { version: 3, weight: 50 }] }, agent).error, /add up to 100/);
  assert.match(normalizeAbTest({ enabled: true, variants: [{ version: 2, weight: 50 }, { version: 2, weight: 50 }] }, agent).error, /only be used once/);
  const ok = normalizeAbTest({ enabled: true, variants: [{ version: 2, weight: 30 }, { version: 3, weight: 70 }] }, agent);
  assert.equal(ok.abTest.enabled, true);
  assert.ok(ok.abTest.startedAt instanceof Date);
  const stop = normalizeAbTest({ enabled: false, variants: ok.abTest.variants }, { ...agent, abTest: ok.abTest });
  assert.equal(stop.abTest.enabled, false);
  assert.ok(stop.abTest.stoppedAt instanceof Date);
});

test("traffic split: weighted pick; live calls get the snapshot and record the variant; tests use the published version", () => {
  const withTest = { ...agent, abTest: { enabled: true, variants: [{ version: 2, weight: 30 }, { version: 3, weight: 70 }] } };
  assert.equal(pickVariant(withTest, () => 0.1).version, 2);
  assert.equal(pickVariant(withTest, () => 0.5).version, 3);
  let twos = 0;
  let seed = 7;
  const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 4000; i += 1) if (pickVariant(withTest, rng).version === 2) twos += 1;
  assert.ok(twos > 1000 && twos < 1400, "about 30% of calls: " + twos);
  const live = liveAgent(withTest, { ab: true, rng: () => 0.1 });
  assert.equal(live.systemPrompt, "v2 prompt");
  assert.equal(live.abVariant, 2);
  assert.equal(live._id, "a1");
  const test = liveAgent(withTest, { ab: false });
  assert.equal(test.systemPrompt, "v3 prompt");
  assert.equal(test.abVariant, undefined);
  assert.equal(pickVariant({ ...agent, abTest: { enabled: false, variants: withTest.abTest.variants } }), null);
});

test("per-variant metrics and significance", () => {
  const calls = [];
  for (let i = 0; i < 40; i += 1) calls.push({ abVariant: 2, status: "completed", rawDurationSeconds: 60, outcome: i < 10 ? "booked" : "neutral", qaResult: { evaluatedAt: new Date(), score: 70 }, latency: { totalTurnLatencyMs: 900 }, costUsd: 0.09 });
  for (let i = 0; i < 40; i += 1) calls.push({ abVariant: 3, status: "completed", rawDurationSeconds: 90, outcome: i < 26 ? "booked" : "neutral", qaResult: { evaluatedAt: new Date(), score: 88 }, latency: { totalTurnLatencyMs: 800 }, costUsd: 0.18, transfer: i === 0 ? { status: "bridged" } : null });
  const r = summarizeVariants(calls, [{ version: 2, weight: 50 }, { version: 3, weight: 50 }]);
  const [a, b] = r.variants;
  assert.equal(a.calls, 40);
  assert.equal(a.successRate, 0.25);
  assert.equal(b.successRate, 0.65);
  assert.equal(b.avgQaScore, 88);
  assert.equal(b.avgDurationSec, 90);
  assert.equal(b.transferRate, 0.03);
  assert.equal(r.leader, 3);
  assert.equal(r.confident, true);
  assert.ok(b.zVsFirst > 1.96);
  assert.equal(zScore(1, 2, 1, 2), 0);
  const small = summarizeVariants(calls.slice(0, 5), [{ version: 2, weight: 50 }, { version: 3, weight: 50 }]);
  assert.equal(small.confident, false);
  assert.match(small.note, /30 calls/);
});
