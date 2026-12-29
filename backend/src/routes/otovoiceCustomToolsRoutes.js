import express from 'express';
import mongoose from 'mongoose';
import { OtoVoiceAgent } from '../models/otovoice/index.js';
import { sanitizeCustomTools, publicCustomTools, executeCustomTool } from '../services/otovoice/tools/customTools.js';
import { otovoiceLimits } from '../services/otovoice/utils/rateLimits.js';

// Custom function tools per agent (mounted inside /api/otovoice behind authenticateUser).
const router = express.Router();
const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const own = (req) => (mongoose.isValidObjectId(req.params.id) ? OtoVoiceAgent.findOne({ _id: req.params.id, userId: req.userId }) : null);

router.get('/agents/:id/custom-tools', h(async (req, res) => {
  const agent = await own(req)?.select('customTools publishedVersion').lean();
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  res.json({ tools: publicCustomTools(agent.customTools || []) });
}));

router.put('/agents/:id/custom-tools', h(async (req, res) => {
  const agent = await own(req)?.select('customTools').lean();
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  const out = sanitizeCustomTools(req.body?.tools, agent.customTools || []);
  if (out.error) return res.status(400).json({ error: out.error });
  await OtoVoiceAgent.updateOne({ _id: agent._id, userId: req.userId }, { $set: { customTools: out.tools } });
  res.json({ ok: true, tools: publicCustomTools(out.tools) });
}));

router.post('/agents/:id/custom-tools/:toolId/test', otovoiceLimits.preview, h(async (req, res) => {
  const agent = await own(req)?.select('customTools').lean();
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  const tool = (agent.customTools || []).find((t) => t.id === req.params.toolId);
  if (!tool) return res.status(404).json({ error: 'Save the tool first, then test it.' });
  const out = await executeCustomTool(tool, req.body?.args || {}, { callId: 'test', agentId: String(agent._id), test: true });
  res.json(out);
}));

export default router;
