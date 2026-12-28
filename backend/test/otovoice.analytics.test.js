import test from "node:test";
import assert from "node:assert/strict";
import { summarizeCalls } from "../src/routes/otovoiceAnalyticsRoutes.js";

test("analytics summarises real calls only: success, latency percentiles, cost per call, per agent", () => {
  const now = Date.parse("2026-12-28T12:00:00Z");
  const calls = [
    { mode: "phone_outbound", status: "completed", outcome: "booked", rawDurationSeconds: 120, billedMinutes: 2, costUsd: 0.16, latency: { totalTurnLatencyMs: 700 }, agentId: "a1", agentName: "Dental", startedAt: new Date(now) },
    { mode: "phone_inbound", status: "completed", outcome: "not_interested", rawDurationSeconds: 60, billedMinutes: 1, costUsd: 0.08, latency: { totalTurnLatencyMs: 900 }, agentId: "a1", startedAt: new Date(now) },
    { mode: "phone_outbound", status: "no_answer", outcome: "unknown", endReason: "timeout", agentId: "a2", agentName: "Sales", startedAt: new Date(now - 86400000) },
    { mode: "webrtc_test", status: "completed", outcome: "callback", rawDurationSeconds: 30, latency: { totalMs: 600 }, agentId: "a2", transcript: [{ role: "user" }], startedAt: new Date(now) },
  ];
  const s = summarizeCalls(calls, { days: 7, now });
  assert.equal(s.totals.calls, 4);
  assert.equal(s.totals.phoneCalls, 3);
  assert.equal(s.totals.connected, 3);
  assert.equal(s.totals.successRate, 0.5);
  assert.equal(s.totals.costUsd, 0.24);
  assert.equal(s.totals.costPerCallUsd, 0.08);
  assert.equal(s.totals.avgLatencyMs, 733);
  assert.equal(s.totals.p50LatencyMs, 700);
  assert.equal(s.endReasons.timeout, 1);
  assert.equal(s.series.length, 7);
  assert.equal(s.series[6].calls, 3);
  assert.equal(s.agents.find((a) => a.agentId === "a1").calls, 2);
  assert.deepEqual(summarizeCalls([], { days: 3, now }).totals.successRate, null);
});
