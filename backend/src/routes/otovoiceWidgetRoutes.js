import express from 'express';
import mongoose from 'mongoose';
import { OtoVoiceAgent, OtoVoiceCall } from '../models/otovoice/index.js';
import { normalizeWidget, newWidgetKey, embedSnippet, publicBase } from '../services/otovoice/widget/widget.js';
import { normalizeSip, newSipUser, sipAddress, sipSubdomain } from '../services/otovoice/phone/sipUri.js';
import { phoneStatus } from '../services/otovoice/phone/telnyxPhone.js';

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

// --- BYO SIP inbound address (per agent). Unguessable user part; rotate to cut off an old trunk config.
function sipView(agent) {
  const s = agent.sipUri || null;
  const sub = sipSubdomain();
  return {
    sipUri: s,
    address: s?.user ? sipAddress(s.user) : '',
    available: Boolean(sub) && phoneStatus().enabled,
    published: Number(agent.publishedVersion || 0) > 0,
  };
}

router.get('/agents/:id/sip', asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Agent not found' });
  const agent = await OtoVoiceAgent.findOne({ _id: req.params.id, userId: req.userId }).select('sipUri publishedVersion').lean();
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  res.json(sipView(agent));
}));

router.put('/agents/:id/sip', asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Agent not found' });
  const agent = await OtoVoiceAgent.findOne({ _id: req.params.id, userId: req.userId }).select('sipUri publishedVersion').lean();
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  if (req.body?.enabled && !sipSubdomain()) return res.status(409).json({ error: 'SIP calling is not switched on for this server yet.' });
  const { sipUri } = normalizeSip(req.body || {}, agent.sipUri);
  const updated = await OtoVoiceAgent.findOneAndUpdate({ _id: agent._id, userId: req.userId }, { $set: { sipUri } }, { new: true }).select('sipUri publishedVersion').lean();
  res.json(sipView(updated));
}));

router.post('/agents/:id/sip/rotate', asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Agent not found' });
  const agent = await OtoVoiceAgent.findOne({ _id: req.params.id, userId: req.userId }).select('sipUri publishedVersion').lean();
  if (!agent?.sipUri) return res.status(404).json({ error: 'SIP address not set up' });
  const updated = await OtoVoiceAgent.findOneAndUpdate({ _id: agent._id, userId: req.userId }, { $set: { 'sipUri.user': newSipUser() } }, { new: true }).select('sipUri publishedVersion').lean();
  res.json(sipView(updated));
}));

export default router;
