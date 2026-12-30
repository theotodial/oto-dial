import express from 'express';
import mongoose from 'mongoose';
import { OtoVoiceIntegration, OtoVoiceCall, OtoVoiceAgent } from '../models/otovoice/index.js';
import { publicHubspot, saveHubspotToken, verifyHubspotToken, pushCallToHubspot } from '../services/otovoice/connectors/hubspot.js';
import { decryptSecret } from '../services/otovoice/utils/crypto.js';

const router = express.Router();
const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// --- HubSpot CRM connector. The token is encrypted at rest and never returned.
router.get('/integrations/hubspot', asyncHandler(async (req, res) => {
  const integration = await OtoVoiceIntegration.findOne({ userId: req.userId }).select('connectors.hubspot').lean();
  res.json({ hubspot: publicHubspot(integration) });
}));

router.put('/integrations/hubspot', asyncHandler(async (req, res) => {
  const body = req.body || {};
  if (typeof body.token === 'string' && body.token.trim()) {
    const out = await saveHubspotToken({ userId: req.userId, token: body.token });
    if (!out.ok) return res.status(out.status || 400).json({ error: out.error });
  }
  if (typeof body.pushCalls === 'boolean') {
    await OtoVoiceIntegration.updateOne({ userId: req.userId }, { $set: { 'connectors.hubspot.pushCalls': body.pushCalls } });
  }
  const integration = await OtoVoiceIntegration.findOne({ userId: req.userId }).select('connectors.hubspot').lean();
  res.json({ hubspot: publicHubspot(integration) });
}));

router.delete('/integrations/hubspot', asyncHandler(async (req, res) => {
  await OtoVoiceIntegration.updateOne({ userId: req.userId }, {
    $set: { 'connectors.hubspot.status': 'not_configured', 'connectors.hubspot.encryptedToken': '', 'connectors.hubspot.tokenHint': '', 'connectors.hubspot.lastError': '' },
  });
  res.json({ hubspot: publicHubspot(null) });
}));

router.post('/integrations/hubspot/test', asyncHandler(async (req, res) => {
  const integration = await OtoVoiceIntegration.findOne({ userId: req.userId }).select('connectors.hubspot').lean();
  const enc = integration?.connectors?.hubspot?.encryptedToken;
  if (!enc) return res.status(400).json({ error: 'Connect HubSpot first.' });
  let token = '';
  try { token = decryptSecret(enc); } catch { token = ''; }
  const check = token ? await verifyHubspotToken(token) : { ok: false, error: 'Stored token could not be read. Paste it again.' };
  if (!check.ok) return res.status(400).json({ error: check.error });
  res.json({ ok: true });
}));

// Re-send one finished call to the CRM (e.g. after fixing the token).
router.post('/calls/:id/crm-push', asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Call not found' });
  const call = await OtoVoiceCall.findOne({ _id: req.params.id, userId: req.userId }).lean();
  if (!call) return res.status(404).json({ error: 'Call not found' });
  if (call.mode === 'webrtc_test') return res.status(400).json({ error: 'Test Lab calls are not sent to the CRM.' });
  const agent = call.agentId ? await OtoVoiceAgent.findOne({ _id: call.agentId, userId: req.userId }).select('name').lean() : null;
  const result = await pushCallToHubspot({ userId: req.userId, call, agent });
  if (!result) return res.status(400).json({ error: 'Connect HubSpot (with call push on) first.' });
  res.json({ crmSync: result });
}));

export default router;
