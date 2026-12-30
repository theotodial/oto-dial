import express from 'express';
import mongoose from 'mongoose';
import { OtoVoiceCall, OtoVoiceAgent } from '../models/otovoice/index.js';
import { summarizeQa } from '../services/otovoice/qa/qaTrends.js';

const router = express.Router();
const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export const SUCCESS_OUTCOMES = ['booked', 'callback', 'transferred', 'qualified', 'resolved'];

/** Pure aggregation over call docs (unit-tested); the route only loads the user's own calls. */
export function summarizeCalls(calls = [], { days = 30, now = Date.now() } = {}) {
  const dayKey = (d) => new Date(d).toISOString().slice(0, 10);
  const series = new Map();
  for (let i = days - 1; i >= 0; i -= 1) series.set(dayKey(now - i * 86400000), { date: dayKey(now - i * 86400000), calls: 0, phone: 0, minutes: 0, costUsd: 0 });
  const outcomes = {};
  const endReasons = {};
  const byAgent = new Map();
  let phone = 0, connected = 0, success = 0, seconds = 0, cost = 0, latSum = 0, latN = 0, inbound = 0, outbound = 0, tests = 0;
  const lat = [];
  for (const c of calls) {
    const isPhone = c.mode === 'phone_outbound' || c.mode === 'phone_inbound';
    const secs = Number(c.rawDurationSeconds) || 0;
    const ok = c.status === 'completed' && (secs > 0 || (c.transcript || []).length > 0);
    const outcome = String(c.outcome || 'unknown').toLowerCase();
    const k = dayKey(c.startedAt || c.createdAt || now);
    const day = series.get(k);
    if (day) { day.calls += 1; if (isPhone) day.phone += 1; day.minutes += Number(c.billedMinutes) || 0; day.costUsd += Number(c.costUsd) || 0; }
    if (isPhone) phone += 1;
    if (c.mode === 'phone_inbound') inbound += 1;
    if (c.mode === 'phone_outbound') outbound += 1;
    if (c.testCall || c.mode === 'webrtc_test') tests += 1;
    if (ok) connected += 1;
    if (SUCCESS_OUTCOMES.includes(outcome) || c.qaResult?.goalAchieved) success += 1;
    seconds += secs;
    cost += Number(c.costUsd) || 0;
    outcomes[outcome] = (outcomes[outcome] || 0) + 1;
    if (isPhone) {
      const r = String(c.endReason || c.status || 'unknown').split(':')[0];
      endReasons[r] = (endReasons[r] || 0) + 1;
    }
    const l = Number(c.latency?.totalTurnLatencyMs || c.latency?.totalMs) || 0;
    if (l > 0 && l < 20000) { latSum += l; latN += 1; lat.push(l); }
    const a = byAgent.get(String(c.agentId || '')) || { agentId: String(c.agentId || ''), name: c.agentName || 'Agent', calls: 0, success: 0, seconds: 0, costUsd: 0, latSum: 0, latN: 0 };
    a.calls += 1; a.seconds += secs; a.costUsd += Number(c.costUsd) || 0;
    if (SUCCESS_OUTCOMES.includes(outcome) || c.qaResult?.goalAchieved) a.success += 1;
    if (l > 0 && l < 20000) { a.latSum += l; a.latN += 1; }
    byAgent.set(a.agentId, a);
  }
  lat.sort((x, y) => x - y);
  const pct = (p) => (lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * lat.length))] : null);
  const round2 = (n) => Math.round(n * 100) / 100;
  return {
    days,
    totals: {
      calls: calls.length, phoneCalls: phone, inbound, outbound, testCalls: tests, connected,
      successRate: calls.length ? round2(success / calls.length) : null,
      avgDurationSec: connected ? Math.round(seconds / connected) : null,
      totalMinutes: round2(seconds / 60),
      costUsd: round2(cost),
      costPerCallUsd: phone ? round2(cost / phone) : null,
      avgLatencyMs: latN ? Math.round(latSum / latN) : null,
      p50LatencyMs: pct(0.5), p90LatencyMs: pct(0.9),
    },
    outcomes, endReasons,
    series: [...series.values()].map((d) => ({ ...d, costUsd: round2(d.costUsd) })),
    agents: [...byAgent.values()].map((a) => ({ agentId: a.agentId, name: a.name, calls: a.calls, successRate: a.calls ? round2(a.success / a.calls) : null, avgDurationSec: a.calls ? Math.round(a.seconds / a.calls) : 0, costUsd: round2(a.costUsd), avgLatencyMs: a.latN ? Math.round(a.latSum / a.latN) : null })).sort((x, y) => y.calls - x.calls),
  };
}

router.get('/analytics', asyncHandler(async (req, res) => {
  const days = Math.min(90, Math.max(1, Number(req.query.days) || 30));
  const since = new Date(Date.now() - days * 86400000);
  const userId = new mongoose.Types.ObjectId(String(req.userId));
  const calls = await OtoVoiceCall.find({ userId, createdAt: { $gte: since } })
    .select('mode status outcome rawDurationSeconds billedMinutes costUsd latency agentId agentName startedAt createdAt endReason testCall qaResult.goalAchieved transcript.role')
    .limit(20000)
    .lean();
  const agents = await OtoVoiceAgent.find({ userId }).select('_id name').lean();
  const names = new Map(agents.map((a) => [String(a._id), a.name]));
  const out = summarizeCalls(calls, { days });
  out.agents = out.agents.map((a) => ({ ...a, name: names.get(a.agentId) || a.name }));
  res.json(out);
}));

// QA trends: scores over time, per agent, per criterion, lowest-scoring calls. real=1 leaves out Test Lab and test calls.
router.get('/analytics/qa', asyncHandler(async (req, res) => {
  const days = Math.min(90, Math.max(1, Number(req.query.days) || 30));
  const userId = new mongoose.Types.ObjectId(String(req.userId));
  // Only calls the AI QA actually scored: the schema defaults qaResult.score to 0, so unscored calls (no transcript,
  // failed, still running) would otherwise count as 0-point calls and fill "Lowest-scoring calls".
  const q = {
    userId,
    createdAt: { $gte: new Date(Date.now() - days * 86400000) },
    'qaResult.score': { $type: 'number' },
    $or: [{ 'qaResult.evaluatedAt': { $exists: true, $ne: null } }, { 'qaResult.checklist.0': { $exists: true } }],
  };
  if (req.query.agentId && mongoose.isValidObjectId(String(req.query.agentId))) q.agentId = new mongoose.Types.ObjectId(String(req.query.agentId));
  if (String(req.query.real || '') === '1') { q.mode = { $ne: 'webrtc_test' }; q.testCall = { $ne: true }; }
  const calls = await OtoVoiceCall.find(q)
    .select('agentId agentName mode outcome summary startedAt createdAt qaResult.score qaResult.goalAchieved qaResult.checklist.criterion qaResult.checklist.passed')
    .sort({ createdAt: -1 })
    .limit(5000)
    .lean();
  const agents = await OtoVoiceAgent.find({ userId }).select('_id name').lean();
  const names = new Map(agents.map((a) => [String(a._id), a.name]));
  const out = summarizeQa(calls, { days });
  out.agents = out.agents.map((a) => ({ ...a, name: names.get(a.agentId) || a.name }));
  out.lowest = out.lowest.map((c) => ({ ...c, agentName: names.get(c.agentId) || c.agentName }));
  res.json(out);
}));

export default router;
