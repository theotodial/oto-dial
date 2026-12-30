import test from "node:test";
import assert from "node:assert/strict";
import { summarizeQa } from "../src/services/otovoice/qa/qaTrends.js";

const NOW = Date.parse("2026-12-30T12:00:00Z");
const day = (n) => new Date(NOW - n * 86400000).toISOString();
const call = (id, agentId, score, n, checklist = [], extra = {}) => ({ _id: id, agentId, agentName: "A" + agentId, startedAt: day(n), qaResult: { score, checklist, goalAchieved: score >= 80 }, ...extra });

test("summarizeQa: daily averages, per-agent trend, weakest criteria and lowest calls", () => {
  const calls = [
    call("c1", "1", 90, 1, [{ criterion: "Greets the caller", passed: true }, { criterion: "Confirms the booking", passed: true }]),
    call("c2", "1", 50, 1, [{ criterion: "greets the caller ", passed: false }, { criterion: "Confirms the booking", passed: false }], { summary: "Caller hung up." }),
    call("c3", "1", 60, 10, [{ criterion: "Confirms the booking", passed: false }]),
    call("c4", "2", 100, 0, [{ criterion: "Greets the caller", passed: true }]),
    { _id: "c5", agentId: "2", startedAt: day(0), qaResult: null },
    call("c6", "2", 30, 40),
  ];
  const out = summarizeQa(calls, { days: 30, now: NOW });
  assert.equal(out.totals.scoredCalls, 5);
  assert.equal(out.totals.avgScore, 66);
  assert.equal(out.totals.below70, 3);
  assert.equal(out.series.length, 30);
  assert.deepEqual(out.series.find((d) => d.date === day(1).slice(0, 10)), { date: day(1).slice(0, 10), avgScore: 70, calls: 2 });
  assert.equal(out.series.find((d) => d.date === day(5).slice(0, 10)).avgScore, null);
  const a1 = out.agents.find((a) => a.agentId === "1");
  assert.equal(a1.calls, 3);
  assert.equal(a1.avgScore, 66.7);
  assert.equal(a1.last7Avg, 70);
  assert.equal(a1.change, 10);
  assert.deepEqual(a1.weakest, { criterion: "Confirms the booking", passRate: 33 });
  const greet = out.criteria.find((c) => c.criterion === "Greets the caller");
  assert.equal(greet.checks, 3);
  assert.equal(greet.passRate, 67);
  assert.equal(greet.agents, 2);
  assert.equal(out.criteria[0].criterion, "Confirms the booking");
  assert.equal(out.lowest[0].callId, "c6");
  assert.equal(out.lowest[1].callId, "c2");
  assert.deepEqual(out.lowest[1].failed, ["greets the caller", "Confirms the booking"]);
  assert.equal(out.lowest[1].summary, "Caller hung up.");
});

test("summarizeQa: empty input", () => {
  const out = summarizeQa([], { days: 7, now: NOW });
  assert.equal(out.totals.avgScore, null);
  assert.equal(out.series.length, 7);
  assert.deepEqual(out.lowest, []);
});
