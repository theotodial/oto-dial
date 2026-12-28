import express from 'express';
import { assertPublicUrl } from '../services/otovoice/utils/safeUrl.js';
import {
  OtoVoiceAgent,
  OtoVoiceCall,
  OtoVoiceContact,
  OtoVoiceIntegration,
  OtoVoiceWebhookDelivery,
  OtoVoiceApiKey,
} from '../models/otovoice/index.js';
import {
  PRO_AGENT_TEMPLATES,
  getProTemplateById,
  buildAgentFromTemplate,
} from '../services/otovoice/templates/proTemplates.js';
import { encryptSecret } from '../services/otovoice/utils/crypto.js';
import { sendTestWebhook } from '../services/otovoice/webhooks/dispatcher.js';
import {
  generateWorkspaceApiKey,
  authenticateWorkspaceApiKey,
} from '../services/otovoice/utils/apiKeys.js';
import { isWithinCallingWindow, markContactDnc } from '../services/otovoice/campaigns/runner.js';
import { normalizePhone, detectTimezoneFromPhone } from '../services/otovoice/memory/contacts.js';
import { startPhoneCall } from '../services/otovoice/phone/telnyxPhone.js';

const router = express.Router();

export async function isAllowedWebhookUrl(url) {
  try {
    await assertPublicUrl(String(url));
    return true;
  } catch {
    return false;
  }
}

export async function triggerOutboundCallHandler(req, res) {
  try {
    const auth = await authenticateWorkspaceApiKey(req);
    if (!auth) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const {
      agentId,
      phone,
      first_name,
      company,
      email,
      timezone,
      variables = {},
      simulate = true,
      ignoreWindow = false,
    } = req.body || {};

    const normalizedPhone = normalizePhone(phone);
    if (!normalizedPhone || !agentId) {
      return res.status(400).json({ error: 'agentId and phone are required' });
    }

    const agent = await OtoVoiceAgent.findOne({ _id: agentId, userId: auth.userId });
    if (!agent) {
      return res.status(404).json({ error: 'Agent not found' });
    }

    const dncContact = await OtoVoiceContact.findOne({
      userId: auth.userId,
      phone: normalizedPhone,
      dnc: true,
    });
    if (dncContact) {
      return res.status(409).json({ error: 'Contact is on global DNC list', dnc: true });
    }

    const tz = timezone || detectTimezoneFromPhone(normalizedPhone);
    // Calling-hours (TCPA) window can only be skipped for simulated calls.
    if ((simulate === false || !ignoreWindow) && !isWithinCallingWindow({}, tz)) {
      return res.status(409).json({ error: 'Outside calling window', timezone: tz });
    }

    const activeCalls = await OtoVoiceCall.countDocuments({
      userId: auth.userId,
      status: 'active',
    });
    if (activeCalls >= 2) {
      return res.status(429).json({ error: 'Concurrency limit reached (max 2)' });
    }

    if (simulate !== false) {
      const call = await OtoVoiceCall.create({
        userId: auth.userId,
        agentId: agent._id,
        agentName: agent.name,
        toNumber: normalizedPhone,
        callerPhone: normalizedPhone,
        direction: 'outbound',
        mode: 'webrtc_test',
        status: 'completed',
        outcome: 'triggered_simulated',
        summary: 'Instant trigger call simulated',
      });
      return res.status(201).json({
        ok: true,
        mode: 'simulated',
        callId: String(call._id),
        phone: normalizedPhone,
        timezone: tz,
      });
    }

    // Live calls are wallet-gated, caller-ID checked and DNC/concurrency limited inside startPhoneCall.
    const live = await startPhoneCall({
      userId: auth.userId,
      agentId: String(agent._id),
      toNumber: normalizedPhone,
      fromNumber: typeof req.body?.from === 'string' ? req.body.from : '',
      timezone: typeof tz === 'string' ? tz : '',
      variables: { ...(variables && typeof variables === 'object' ? variables : {}), first_name, company, email },
      kind: 'outbound',
    });
    const { status: liveStatus = 201, ...liveBody } = live;
    return res.status(live.ok ? 201 : liveStatus).json({ ...liveBody, mode: 'live', phone: normalizedPhone, timezone: tz });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

router.get('/templates', (_req, res) => {
  res.json(PRO_AGENT_TEMPLATES);
});

router.post('/templates/:id/clone', async (req, res) => {
  try {
    const tpl = getProTemplateById(req.params.id);
    if (!tpl) {
      return res.status(404).json({ error: 'Template not found' });
    }
    const agent = await OtoVoiceAgent.create(
      buildAgentFromTemplate(tpl, req.userId, req.body?.name ? { name: req.body.name } : {})
    );
    return res.status(201).json({ ...agent.toObject(), id: String(agent._id) });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/webhooks/config', async (req, res) => {
  try {
    const integration = await OtoVoiceIntegration.findOne({ userId: req.userId });
    const url = integration?.connectors?.webhook?.url || null;
    const secret = integration?.connectors?.webhook?.secret || null;
    return res.json({
      url,
      hasSecret: !!secret,
      status: url ? 'connected' : 'not_configured',
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.put('/webhooks/config', async (req, res) => {
  try {
    const { url, secret } = req.body || {};
    if (url && !(await isAllowedWebhookUrl(url))) {
      return res.status(400).json({ error: 'Webhook URL must be a public http(s) address' });
    }
    const integration = await OtoVoiceIntegration.findOneAndUpdate(
      { userId: req.userId },
      {
        $set: {
          'connectors.webhook.url': url || null,
          ...(secret ? { 'connectors.webhook.secret': encryptSecret(secret) } : {}),
          status: url ? 'connected' : 'not_configured',
        },
      },
      { upsert: true, new: true }
    );
    return res.json({
      url: integration.connectors.webhook.url,
      hasSecret: !!integration.connectors.webhook.secret,
      status: integration.status,
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/webhooks/deliveries', async (req, res) => {
  try {
    const deliveries = await OtoVoiceWebhookDelivery.find({ userId: req.userId })
      .sort({ createdAt: -1 })
      .limit(50);
    return res.json(deliveries);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/webhooks/test', async (req, res) => {
  try {
    await sendTestWebhook({
      userId: req.userId,
      url: req.body?.url,
      secret: req.body?.secret,
    });
    return res.json({ ok: true });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/api-keys', async (req, res) => {
  try {
    const keys = await OtoVoiceApiKey.find({ userId: req.userId }).select('-keyHash');
    return res.json(keys);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/api-keys', async (req, res) => {
  try {
    const result = await generateWorkspaceApiKey({
      userId: req.userId,
      label: req.body?.label,
    });
    return res.status(201).json({ rawKey: result.rawKey, key: result.key });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/api-keys/:id/rotate', async (req, res) => {
  try {
    const existing = await OtoVoiceApiKey.findOne({ _id: req.params.id, userId: req.userId });
    if (!existing) {
      return res.status(404).json({ error: 'API key not found' });
    }
    await OtoVoiceApiKey.findOneAndUpdate(
      { _id: req.params.id, userId: req.userId },
      { $set: { revoked: true, rotatedAt: new Date() } }
    );
    const result = await generateWorkspaceApiKey({
      userId: req.userId,
      label: existing.label,
    });
    return res.status(201).json({ rawKey: result.rawKey, key: result.key });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.delete('/api-keys/:id', async (req, res) => {
  try {
    await OtoVoiceApiKey.findOneAndUpdate(
      { _id: req.params.id, userId: req.userId },
      { $set: { revoked: true } }
    );
    return res.json({ ok: true });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/contacts/:phone/dnc', async (req, res) => {
  try {
    await markContactDnc(req.userId, req.params.phone);
    return res.json({ ok: true });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
