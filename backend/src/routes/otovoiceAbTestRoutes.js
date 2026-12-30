import express from 'express';
import mongoose from 'mongoose';
import { OtoVoiceAgent, OtoVoiceCall } from '../models/otovoice/index.js';
import { normalizeAbTest, summarizeVariants } from '../services/otovoice/abtest/abtest.js';

const router = express.Router();
const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const versionsOf = (agent) => (agent.versions || []).map(({ version, note, publishedAt }) => ({ version, note: note || '', publishedAt })).reverse();

// --- A/B test of published versions (live traffic split). Test Lab and "Call my phone" are never part of a test.
router.get('/agents/:id/ab-test', asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Agent not found' });
  const agent = await OtoVoiceAgent.findOne({ _id: req.params.id, userId: req.userId }).select('abTest versions.version versions.note versions.publishedAt publishedVersion').lean();
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  res.json({ abTest: agent.abTest || { enabled: false, variants: [] }, publishedVersion: agent.publishedVersion || 0, versions: versionsOf(agent) });
}));

router.put('/agents/:id/ab-test', asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Agent not found' });
  const agent = await OtoVoiceAgent.findOne({ _id: req.params.id, userId: req.userId }).select('abTest versions.version publishedVersion').lean();
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  const out = normalizeAbTest(req.body || {}, agent);
  if (out.error) return res.status(400).json({ error: out.error });
  await OtoVoiceAgent.updateOne({ _id: agent._id, userId: req.userId }, { $set: { abTest: out.abTest } });
  res.json({ ok: true, abTest: out.abTest });
}));

/** Per-variant results for every agent that has (or had) an A/B test, over the last N days. */
router.get('/analytics/ab', asyncHandler(async (req, res) => {
  const days = Math.min(90, Math.max(1, Number(req.query.days) || 30));
  const userId = new mongoose.Types.ObjectId(String(req.userId));
  const since = new Date(Date.now() - days * 86400000);
  const filter = { userId, abVariant: { $gt: 0 }, testCall: { $ne: true }, createdAt: { $gte: since } };
  if (req.query.agentId && mongoose.isValidObjectId(String(req.query.agentId))) filter.agentId = new mongoose.Types.ObjectId(String(req.query.agentId));
  const [calls, agents] = await Promise.all([
    OtoVoiceCall.find(filter).select('agentId createdAt abVariant status outcome rawDurationSeconds latency qaResult.score qaResult.goalAchieved qaResult.evaluatedAt transfer.status costUsd').limit(20000).lean(),
    OtoVoiceAgent.find({ userId, $or: [{ 'abTest.enabled': true }, { 'abTest.variants.0': { $exists: true } }] }).select('_id name abTest').lean(),
  ]);
  const byAgent = new Map();
  for (const c of calls) {
    const k = String(c.agentId || '');
    if (!byAgent.has(k)) byAgent.set(k, []);
    byAgent.get(k).push(c);
  }
  const ids = new Set([...agents.map((a) => String(a._id)), ...byAgent.keys()]);
  const names = new Map(agents.map((a) => [String(a._id), a]));
  const missing = [...ids].filter((id) => !names.has(id) && mongoose.isValidObjectId(id));
  if (missing.length) {
    for (const a of await OtoVoiceAgent.find({ _id: { $in: missing }, userId }).select('_id name abTest').lean()) names.set(String(a._id), a);
  }
  const tests = [...ids].filter((id) => names.has(id)).map((id) => {
    const a = names.get(id);
    const t = a.abTest || {};
    const startedAt = t.startedAt ? new Date(t.startedAt) : null;
    // A running test is judged on its own calls only (since it started); a stopped one shows its whole window.
    const inRun = (byAgent.get(id) || []).filter((c) => !t.enabled || !startedAt || !c.createdAt || new Date(c.createdAt) >= startedAt);
    return { agentId: id, name: a.name, enabled: Boolean(t.enabled), startedAt: t.startedAt || null, stoppedAt: t.stoppedAt || null, ...summarizeVariants(inRun, t.enabled ? t.variants || [] : []) };
  });
  res.json({ days, tests });
}));

export default router;
