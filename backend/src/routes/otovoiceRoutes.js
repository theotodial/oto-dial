import express from 'express';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { buildGoogleAuthUrl, exchangeCodeForTokens, getGoogleRedirectUri } from '../services/otovoice/connectors/googleCalendar.js';
import { originateTestCall, settleAndAnalyzeCall } from '../services/otovoice/audio/fsBridge.js';
import authenticateUser from '../middleware/authenticateUser.js';
import {
  OtoVoiceAgent,
  OtoVoiceCall,
  OtoVoiceIntegration,
  OtoVoiceWallet,
  OtoVoiceUsageLog,
} from '../models/otovoice/index.js';
import { encryptSecret, decryptSecret, maskSecret } from '../services/otovoice/utils/crypto.js';
import { canStartCall, roundUpToFullMinute, enforceMaxDuration } from '../services/otovoice/utils/billingGuard.js';
import {
  generateReply,
  renderPromptTemplate,
  analyzePostCall,
  providerStatus,
  buildProviderStack,
  monthStartUtc,
  sumBilledMinutes,
} from '../services/otovoice/providers/index.js';
import { OTOVOICE_TOOLS, executeTool } from '../services/otovoice/tools/registry.js';
import { VOICE_CATALOG } from '../services/otovoice/providers/tts/index.js';

const router = express.Router();
router.use(authenticateUser);

const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

router.get('/overview', asyncHandler(async (req, res) => {
  const userId = req.userId;
  const integration = await OtoVoiceIntegration.findOne({ userId }).lean();
  const start = monthStartUtc();
  const [totalCalls, minutesAgg, activeAgents, recentCalls] = await Promise.all([
    OtoVoiceCall.countDocuments({ userId }),
    OtoVoiceCall.aggregate([
      { $match: { userId } },
      { $group: { _id: null, total: { $sum: '$durationSec' } } },
    ]),
    OtoVoiceAgent.countDocuments({ userId, isActive: true }),
    OtoVoiceCall.find({ userId }).sort({ startedAt: -1 }).limit(10).lean(),
  ]);
  const wallet = await OtoVoiceWallet.findOne({ userId }).lean() || { balanceUsd: 0 };
  const usageUserId = mongoose.isValidObjectId(userId) ? new mongoose.Types.ObjectId(String(userId)) : userId;
  const usageAgg = await OtoVoiceUsageLog.aggregate([
    { $match: { userId: usageUserId, createdAt: { $gte: start } } },
    { $group: { _id: null, total: { $sum: '$billedMinutes' } } },
  ]);
  let minutesUsedMonth = usageAgg[0]?.total || 0;
  if (await OtoVoiceUsageLog.countDocuments({ userId, createdAt: { $gte: start } }) === 0) {
    minutesUsedMonth = sumBilledMinutes(await OtoVoiceCall.find({ userId, createdAt: { $gte: start } }).select('billedMinutes').lean());
  }
  const providerStack = buildProviderStack(integration);
  res.json({
    totalCalls,
    totalMinutes: Math.round((minutesAgg[0]?.total || 0) / 60),
    activeAgents,
    wallet: { balanceUsd: wallet.balanceUsd ?? 0 },
    providerStatus: providerStatus(),
    recentCalls,
    minutesUsedMonth,
    providerStack,
    ready: providerStack.ready,
  });
}));

router.get('/status', asyncHandler(async (req, res) => {
  const integration = await OtoVoiceIntegration.findOne({ userId: req.userId }).lean();
  res.json(buildProviderStack(integration));
}));

router.get('/voices', (_req, res) => {
  res.json(VOICE_CATALOG);
});

router.get('/agents', asyncHandler(async (req, res) => {
  const userId = req.userId;
  let agents = await OtoVoiceAgent.find({ userId }).sort({ createdAt: -1 }).lean();
  if (agents.length === 0) {
    const starter = await OtoVoiceAgent.create({
      userId,
      name: 'Sarah — Appointment Setter',
      role: 'appointment_setter',
      systemPrompt: 'You are Sarah, a friendly appointment setter. Confirm date, time, and purpose before booking.',
      voice: process.env.OTOVOICE_EDGE_TTS_VOICE || 'en-US-AriaNeural',
      isActive: true,
    });
    agents = [starter.toObject ? starter.toObject() : starter];
  }
  res.json(agents);
}));

router.post('/agents', asyncHandler(async (req, res) => {
  const agent = await OtoVoiceAgent.create({ ...req.body, userId: req.userId });
  res.status(201).json(agent);
}));

router.put('/agents/:id', asyncHandler(async (req, res) => {
  const agent = await OtoVoiceAgent.findOneAndUpdate(
    { _id: req.params.id, userId: req.userId },
    req.body,
    { new: true }
  );
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  res.json(agent);
}));

router.delete('/agents/:id', asyncHandler(async (req, res) => {
  const agent = await OtoVoiceAgent.findOneAndDelete({
    _id: req.params.id,
    userId: req.userId,
  });
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  res.json({ ok: true });
}));

router.post('/test/chat', asyncHandler(async (req, res) => {
  const { agentId, messages, variables = {} } = req.body;
  if (!agentId || !Array.isArray(messages)) {
    return res.status(400).json({ error: 'agentId and messages are required' });
  }

  const start = process.hrtime.bigint();
  const agent = await OtoVoiceAgent.findById(agentId).lean();
  if (!agent || agent.userId.toString() !== req.userId) {
    return res.status(404).json({ error: 'Agent not found' });
  }

  const renderedSystemPrompt = renderPromptTemplate(agent.systemPrompt, variables);
  const llmResult = await generateReply({
    userId: req.userId,
    systemPrompt: renderedSystemPrompt,
    messages,
    tools: OTOVOICE_TOOLS,
    testMode: true,
  });

  const end = process.hrtime.bigint();
  const latencyMs = Number(end - start) / 1_000_000;

  let toolCalls = [];
  if (llmResult.toolCalls?.length) {
    toolCalls = await Promise.all(
      llmResult.toolCalls.map((tc) =>
        executeTool(tc.name, tc.arguments, { testMode: true, agentId })
      )
    );
  }

  res.json({
    reply: llmResult.reply,
    toolCalls,
    latencyMs: Math.round(latencyMs),
    ttftMs: llmResult.ttftMs ?? 0,
    provider: llmResult.provider,
    model: llmResult.model,
    mock: llmResult.mock ?? true,
    warning: llmResult.warning,
    renderedSystemPrompt,
  });
}));

router.get('/integrations', asyncHandler(async (req, res) => {
  // No saved integration yet is normal: return an empty config (200) instead of a 404 error object.
  const integration = (await OtoVoiceIntegration.findOne({ userId: req.userId }).lean()) || {};

  const masked = { ...integration };
  for (const key of Object.keys(masked)) {
    if (/key|secret|token/i.test(key)) {
      masked[key] = maskSecret(String(masked[key] || ''));
    }
  }

  res.json({
    ...masked,
    hasGroqEnv: !!process.env.GROQ_API_KEY,
    hasNvidiaEnv: !!process.env.NVIDIA_NIM_API_KEY,
    hasEncryptionKey: !!process.env.OTOVOICE_ENCRYPTION_KEY,
  });
}));

router.put('/integrations', asyncHandler(async (req, res) => {
  const userId = req.userId;
  const updates = { ...req.body };
  const secretFields = [
    'groqApiKey',
    'nvidiaApiKey',
    'deepgramApiKey',
    'elevenlabsApiKey',
    'smtpPass',
  ];

  for (const field of secretFields) {
    if (updates[field] === undefined) continue;
    if (updates[field] === '') continue;
    updates[`${field}Enc`] = encryptSecret(updates[field]);
    delete updates[field];
  }

  const integration = await OtoVoiceIntegration.findOneAndUpdate(
    { userId },
    updates,
    { new: true, upsert: true }
  );
  res.json(integration);
}));

router.get('/calls', asyncHandler(async (req, res) => {
  const calls = await OtoVoiceCall.find({ userId: req.userId })
    .sort({ startedAt: -1 })
    .limit(50)
    .lean();
  res.json(calls);
}));

router.post('/calls/:id/analyze', asyncHandler(async (req, res) => {
  const call = await OtoVoiceCall.findOne({
    _id: req.params.id,
    userId: req.userId,
  });
  if (!call) return res.status(404).json({ error: 'Call not found' });

  const result = await analyzePostCall(call.transcript || [], {
    model: process.env.OTOVOICE_NVIDIA_MODEL || 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  });

  call.summary = result.summary;
  call.outcome = result.outcome;
  call.outcomeJson = result.outcomeJson;
  call.actionItems = Array.isArray(result.actionItems) ? result.actionItems : [];
  call.emailDraft = result.emailDraft;
  await call.save();
  res.json(call);
}));

router.get('/wallet', asyncHandler(async (req, res) => {
  let wallet = await OtoVoiceWallet.findOne({ userId: req.userId });
  if (!wallet) {
    wallet = await OtoVoiceWallet.create({
      userId: req.userId,
      balanceUsd: 0,
      billingMode: 'payg',
    });
  }

  const recentUsage = await OtoVoiceUsageLog.find({ userId: req.userId })
    .sort({ createdAt: -1 })
    .limit(20)
    .lean();

  res.json({
    wallet: wallet.toObject ? wallet.toObject() : wallet,
    recentUsage,
    canStartCall: canStartCall(wallet.balanceUsd, 'sandbox'),
    billing: {
      mode: wallet.billingMode,
      minBalanceUsd: 0.50,
      roundUp: '60/60',
    },
  });
}));

router.put('/wallet/mode', asyncHandler(async (req, res) => {
  const { billingMode } = req.body;
  if (!['payg', 'subscription'].includes(billingMode)) {
    return res.status(400).json({ error: 'Invalid billingMode' });
  }
  const wallet = await OtoVoiceWallet.findOneAndUpdate(
    { userId: req.userId },
    { billingMode },
    { new: true, upsert: true }
  );
  res.json(wallet);
}));


// --- Phase 2: Google Calendar OAuth + Live Test Call + Hangup Hook ---

router.get('/connectors/google-calendar/auth-url', asyncHandler(async (req, res) => {
  const state = jwt.sign({ userId: String(req.userId), purpose: 'otovoice_gcal' }, process.env.JWT_SECRET || 'otovoice-state', { expiresIn: '15m' });
  const result = buildGoogleAuthUrl(state);
  res.json({ ...result, redirectUri: getGoogleRedirectUri() });
}));

router.post('/test/call-phone', asyncHandler(async (req, res) => {
  const { agentId, toNumber, callerId, timezone, adminDemoSkip } = req.body || {};
  if (!agentId || !toNumber) {
    return res.status(400).json({ ok: false, error: 'agentId and toNumber are required' });
  }
  const isAdmin = req.user?.role === 'admin' || req.user?.isAdmin === true || process.env.OTOVOICE_ALLOW_DEMO_SKIP === 'true';
  const skipWalletGate = Boolean(adminDemoSkip) && isAdmin;
  const result = await originateTestCall({
    userId: req.userId,
    agentId,
    toNumber,
    callerId,
    timezone: timezone || 'America/New_York',
    skipWalletGate,
  });
  if (!result.ok && result.blocked) {
    return res.status(402).json(result);
  }
  res.status(result.ok ? 200 : 503).json(result);
}));

router.post('/calls/:id/hangup-hook', asyncHandler(async (req, res) => {
  const call = await OtoVoiceCall.findOne({ _id: req.params.id, userId: req.userId }).lean();
  if (!call) return res.status(404).json({ error: 'Call not found' });
  const integration = await OtoVoiceIntegration.findOne({ userId: req.userId }).lean();
  const settled = await settleAndAnalyzeCall({
    callId: call._id,
    userId: req.userId,
    agentId: call.agentId,
    mode: call.mode || 'phone_outbound',
    rawDurationSeconds: Number(req.body?.rawDurationSeconds ?? call.rawDurationSeconds ?? 0),
    transcript: req.body?.transcript || call.transcript || [],
    toolCalls: req.body?.toolCalls || call.toolCalls || [],
    audioUrl: req.body?.audioUrl || call.audioUrl || null,
    integration,
  });
  res.json({ ok: true, ...settled });
}));

export async function googleCalendarCallbackHandler(req, res) {
  try {
    const { code, state, error } = req.query || {};
    if (error) return res.redirect('/otovoice/connectors?gcal=error&reason=' + encodeURIComponent(String(error)));
    if (!code || !state) return res.redirect('/otovoice/connectors?gcal=error&reason=missing_params');
    const decoded = jwt.verify(String(state), process.env.JWT_SECRET || 'otovoice-state');
    if (decoded?.purpose !== 'otovoice_gcal' || !decoded?.userId) {
      return res.redirect('/otovoice/connectors?gcal=error&reason=invalid_state');
    }
    const tokens = await exchangeCodeForTokens(String(code));
    const encryptedCredentials = encryptSecret(JSON.stringify(tokens));
    await OtoVoiceIntegration.findOneAndUpdate(
      { userId: decoded.userId },
      {
        $set: {
          'connectors.googleCalendar.status': 'connected',
          'connectors.googleCalendar.encryptedCredentials': encryptedCredentials,
        },
      },
      { upsert: true, new: true }
    );
    return res.redirect('/otovoice/connectors?gcal=connected');
  } catch (e) {
    console.warn('[otovoice] Google Calendar OAuth callback error:', e?.message);
    return res.redirect('/otovoice/connectors?gcal=error&reason=' + encodeURIComponent(e?.message || 'oauth_failed'));
  }
}

export default router;
