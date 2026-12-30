import express from 'express';
import mongoose from 'mongoose';
import { OtoVoiceAgent, OtoVoiceCall } from '../models/otovoice/index.js';
import { normalizeWidget, newWidgetKey, embedSnippet, publicBase } from '../services/otovoice/widget/widget.js';

const router = express.Router();
const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

async function widgetView(agent) {
  const w = agent.widget || null;
  const since = new Date(Date.now() - 86400000);
  const today = w ? await OtoVoiceCall.countDocuments({ userId: agent.userId, agentId: agent._id, mode: 'web_widget', startedAt: { $gte: since } }) : 0;
  return {
    widget: w,
    embed: w?.publicKey ? embedSnippet(w.publicKey) : '',
    previewUrl: w?.publicKey ? publicBase() + '/otovoice-widget-demo.html?key=' + w.publicKey : '',
    published: Number(agent.publishedVersion || 0) > 0,
    callsLast24h: today,
  };
}

// --- Website call widget settings (per agent). The public key is safe to put in a web page; rotate it to cut off old embeds.
router.get('/agents/:id/widget', asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Agent not found' });
  const agent = await OtoVoiceAgent.findOne({ _id: req.params.id, userId: req.userId }).select('userId widget publishedVersion').lean();
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  res.json(await widgetView(agent));
}));

router.put('/agents/:id/widget', asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Agent not found' });
  const agent = await OtoVoiceAgent.findOne({ _id: req.params.id, userId: req.userId }).select('userId widget publishedVersion').lean();
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  const out = normalizeWidget(req.body || {}, agent.widget);
  if (out.error) return res.status(400).json({ error: out.error });
  const updated = await OtoVoiceAgent.findOneAndUpdate({ _id: agent._id, userId: req.userId }, { $set: { widget: out.widget } }, { new: true }).select('userId widget publishedVersion').lean();
  res.json(await widgetView(updated));
}));

router.post('/agents/:id/widget/rotate', asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Agent not found' });
  const agent = await OtoVoiceAgent.findOne({ _id: req.params.id, userId: req.userId }).select('userId widget publishedVersion').lean();
  if (!agent?.widget) return res.status(404).json({ error: 'Widget not set up' });
  const updated = await OtoVoiceAgent.findOneAndUpdate({ _id: agent._id, userId: req.userId }, { $set: { 'widget.publicKey': newWidgetKey() } }, { new: true }).select('userId widget publishedVersion').lean();
  res.json(await widgetView(updated));
}));

export default router;
