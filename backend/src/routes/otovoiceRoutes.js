import express from 'express';
import { engineHealth, ENGINE_OFFER_PATH, iceServersFor, handleEngineOffer, handleEngineIcePatch } from '../services/otovoice/engine/engineProxy.js';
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
import { canStartCall, roundUpToFullMinute, enforceMaxDuration, isTestModeEnabled, isTestModeAllowed } from '../services/otovoice/utils/billingGuard.js';
import {
  generateReply,
  renderPromptTemplate,
  analyzePostCall,
  sanitizeAnalysisFields,
  providerStatus,
  buildProviderStack,
  monthStartUtc,
  sumBilledMinutes,
} from '../services/otovoice/providers/index.js';
import { OTOVOICE_TOOLS, executeTool } from '../services/otovoice/tools/registry.js';
import { getVoiceCatalog, isKnownVoice, synthesizeStream, mapVoiceToDeepgram, CARTESIA_EMOTION_OPTIONS, cartesiaEnabled } from '../services/otovoice/providers/tts/index.js';
import PhoneNumber from '../models/PhoneNumber.js';
import OtoVoiceKbSuggestion from '../models/otovoice/OtoVoiceKbSuggestion.js';

import otovoicePhase3Routes from './otovoicePhase3Routes.js';
import otovoiceWebhooksAndTemplatesRoutes from './otovoiceWebhooksAndTemplatesRoutes.js';
import otovoiceCampaignRoutes from './otovoiceCampaignRoutes.js';
import otovoiceAnalyticsRoutes from './otovoiceAnalyticsRoutes.js';
import { dispatchCallWebhook } from '../services/otovoice/webhooks/dispatcher.js';
import { retrieveKnowledgeChunks, formatKnowledgeContext } from '../services/otovoice/knowledge/index.js';
import { buildSystemPromptForTurn, filterToolsForAgent, evaluateFlowTransition } from '../services/otovoice/flow/engine.js';
import { getCallerMemory, detectTimezoneFromPhone, updateCallerMemoryAfterCall } from '../services/otovoice/memory/contacts.js';
import { humanizeForSpeech } from '../services/otovoice/speech/shaping.js';
import { evaluatePostCallQA } from '../services/otovoice/qa/evaluator.js';
import { startPhoneCall, hangupPhoneCall, phoneStatus } from '../services/otovoice/phone/telnyxPhone.js';
import { assertPublicUrl } from '../services/otovoice/utils/safeUrl.js';
import { otovoiceLimits } from '../services/otovoice/utils/rateLimits.js';
import { saveUploadedVoicemail, prepareVoicemailAudio } from '../services/otovoice/phone/voicemailDrop.js';
import { publicCustomTools } from '../services/otovoice/tools/customTools.js';
import { normalizeCompliance } from '../services/otovoice/compliance/compliance.js';
import { numberTrust } from '../services/otovoice/numbers/provisioning.js';
import otovoiceCustomToolsRoutes from './otovoiceCustomToolsRoutes.js';
import otovoiceNumbersRoutes from './otovoiceNumbersRoutes.js';
import otovoiceAbTestRoutes from './otovoiceAbTestRoutes.js';
import otovoiceWidgetRoutes from './otovoiceWidgetRoutes.js';
import otovoiceCrmRoutes from './otovoiceCrmRoutes.js';
import otovoiceFollowupsRoutes from './otovoiceFollowupsRoutes.js';
import OtoVoiceNumber from '../models/otovoice/OtoVoiceNumber.js';
import OtoVoiceCampaign from '../models/otovoice/OtoVoiceCampaign.js';
import { findAgentReferences, deleteAgentSafely } from '../services/otovoice/agents/agentReferences.js';
import { normalizeHandoffTargets, ownedHandoffTargets } from '../services/otovoice/handoff/handoff.js';
const stateSecret = () => {
  const s = process.env.JWT_SECRET;
  if (!s) throw Object.assign(new Error('Server auth secret is not configured'), { status: 503 });
  return s;
};
const publicUrlOrEmpty = async (v) => {
  const s = String(v || '').trim();
  if (!s) return '';
  await assertPublicUrl(s);
  return s;
};

const router = express.Router();
router.use(authenticateUser);

const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

const serializeAgent = (doc) => {
  const obj = doc && typeof doc.toObject === 'function' ? doc.toObject() : doc;
  if (!obj) return obj;
  const { versions, ...rest } = obj;
  return {
    ...rest,
    ...(versions ? { versions: versions.map(({ snapshot, ...v }) => v) } : {}),
    customTools: publicCustomTools(obj.customTools || []),
    calApiKey: obj.calApiKeyEnc ? "********" : "",
    bookingWebhookSecret: obj.bookingWebhookSecretEnc ? "********" : "",
    calApiKeyEnc: undefined,
    bookingWebhookSecretEnc: undefined,
    id: String(obj._id),
  };
};

const clip = (v, n) => String(v ?? '').trim().slice(0, n);
export const sanitizeProfileFields = (list) => (Array.isArray(list) ? list : [])
  .filter((f) => f && /^\w{1,40}$/.test(String(f.key || '')))
  .slice(0, 20)
  .map((f) => ({ key: String(f.key), label: clip(f.label || f.key, 60), placeholder: clip(f.placeholder, 160), multiline: Boolean(f.multiline) }));
export const sanitizeFaqs = (list) => (Array.isArray(list) ? list : [])
  .filter((f) => f && (String(f.question || '').trim() || String(f.answer || '').trim()))
  .slice(0, 80)
  .map((f, i) => ({
    id: clip(f.id || `faq-${i + 1}`, 60),
    topic: clip(f.topic, 80),
    question: clip(f.question, 300),
    answer: clip(f.answer, 700),
    source: ['template', 'manual', 'self_learning'].includes(f.source) ? f.source : 'manual',
  }));

const normalizeAgentInput = (body, { isUpdate = false } = {}) => {
  const data = {};

  const providedName = body.name !== undefined ? String(body.name).trim() : undefined;
  if (providedName !== undefined) {
    if (!providedName) return { error: 'Agent name is required' };
    data.name = providedName;
  } else if (!isUpdate) {
    return { error: 'Agent name is required' };
  }

  data.voice = body.voice ?? body.voiceId ?? undefined;
  data.silenceThresholdMs = body.silenceThresholdMs ?? body.endpointingThreshold ?? undefined;
  data.maxDurationMinutes = body.maxDurationMinutes ?? body.maxCallDuration ?? undefined;
  data.amdEnabled = body.amdEnabled ?? body.amd ?? undefined;
  if (body.memoryEnabled !== undefined) data.memoryEnabled = Boolean(body.memoryEnabled);
  data.comfortNoise = body.comfortNoise ?? body.backgroundNoise ?? undefined;
  if (body.comfortNoiseDb !== undefined) {
    const db = Number(body.comfortNoiseDb);
    if (!Number.isFinite(db) || db < -40 || db > -35) return { error: 'Comfort noise must be between -40 and -35 dB' };
    data.comfortNoiseDb = Math.round(db);
  }
  if (body.speechRate !== undefined) {
    const rate = Number(body.speechRate);
    if (!Number.isFinite(rate) || rate < -10 || rate > 15) return { error: 'Speech rate must be between -10 and 15 percent' };
    data.speechRate = Math.round(rate);
  }
  if (body.speechPitch !== undefined) {
    const pitch = Number(body.speechPitch);
    if (!Number.isFinite(pitch) || pitch < -8 || pitch > 8) return { error: 'Speech pitch must be between -8 and 8 Hz' };
    data.speechPitch = Math.round(pitch);
  }
  data.active = body.active ?? body.isActive ?? undefined;
  data.callType = body.callType ?? body.goal ?? undefined;

  const scalarFields = ['workspaceId', 'language', 'firstMessage', 'systemPrompt', 'description'];

  if (body.mode !== undefined) {
    if (!['single_prompt', 'conversation_flow'].includes(body.mode)) return { error: 'Invalid mode' };
    data.mode = body.mode;
  }
  if (body.guardrails !== undefined) data.guardrails = body.guardrails;
  if (body.flowSteps !== undefined) data.flowSteps = body.flowSteps;
  if (body.knowledgeBaseIds !== undefined) data.knowledgeBaseIds = body.knowledgeBaseIds;
  if (body.speechShaping !== undefined) data.speechShaping = body.speechShaping;
  if (body.voicemailAction !== undefined) {
    if (!['hangup', 'leave_tts', 'leave_audio'].includes(body.voicemailAction)) return { error: 'Invalid voicemail action' };
    data.voicemailAction = body.voicemailAction;
  }
  if (body.voicemailMessage !== undefined) data.voicemailMessage = clip(body.voicemailMessage, 600);
  if (body.voicemailAudioUrl !== undefined) {
    const u = clip(body.voicemailAudioUrl, 500);
    if (u && !/^https:\/\/[^\s]+$/i.test(u)) return { error: 'Voicemail recording must be an https:// link to an MP3 or WAV file' };
    data.voicemailAudioUrl = u;
  }
  if (body.qaRubric !== undefined) data.qaRubric = body.qaRubric;
  if (body.scenarios !== undefined) data.scenarios = body.scenarios;
  if (body.bargeIn !== undefined) data.bargeIn = body.bargeIn;
  if (body.templateId !== undefined) data.templateId = String(body.templateId || '').slice(0, 80);
  if (body.profileFields !== undefined) data.profileFields = sanitizeProfileFields(body.profileFields);
  if (body.faqs !== undefined) data.faqs = sanitizeFaqs(body.faqs);
  if (body.humanStyle !== undefined) {
    if (!['subtle', 'natural', 'expressive'].includes(body.humanStyle)) return { error: 'Invalid human style' };
    data.humanStyle = body.humanStyle;
  }
  if (body.selfLearning !== undefined) data.selfLearning = { enabled: Boolean(body.selfLearning?.enabled) };
  if (body.llmModel !== undefined) {
    if (!['openai/gpt-oss-120b', 'openai/gpt-oss-20b'].includes(body.llmModel)) return { error: 'Invalid live model' };
    data.llmModel = body.llmModel;
  }
  if (body.voiceEmotion !== undefined) {
    if (!CARTESIA_EMOTION_OPTIONS.some((o) => o.value === body.voiceEmotion)) return { error: 'Invalid voice emotion' };
    data.voiceEmotion = body.voiceEmotion;
  }

  for (const f of scalarFields) {
    if (body[f] !== undefined) data[f] = body[f];
  }

  if (body.variables !== undefined) data.variables = body.variables;
  if (body.variableDefaults !== undefined) {
    data.variableDefaults = body.variableDefaults && typeof body.variableDefaults === 'object' && !Array.isArray(body.variableDefaults)
      ? body.variableDefaults
      : {};
  }
  if (body.tools !== undefined) data.tools = body.tools;
  if (body.sheets !== undefined) data.sheets = body.sheets;
  if (body.postCall !== undefined) data.postCall = body.postCall;
  if (body.interruptionSensitivity !== undefined) {
    if (!['low', 'medium', 'high'].includes(body.interruptionSensitivity)) return { error: 'Invalid interruption sensitivity' };
    data.interruptionSensitivity = body.interruptionSensitivity;
  }
  if (body.transferNumber !== undefined) {
    const t = String(body.transferNumber || '').replace(/[^\d+]/g, '');
    const nanp = /^\+1[2-9]\d{9}$/.test(t) ? t : /^[2-9]\d{9}$/.test(t) ? '+1' + t : /^1[2-9]\d{9}$/.test(t) ? '+' + t : '';
    // US/Canada only: transfers dial out at OTO Voice's cost (international/premium destinations are blocked).
    const e164 = nanp;
    if (t && !e164) return { error: 'Transfer number must be a US/Canada phone number' };
    data.transferNumber = e164;
  }
  if (body.transferEnabled !== undefined) data.transferEnabled = Boolean(body.transferEnabled);
  if (body.transferConditions !== undefined) data.transferConditions = clip(body.transferConditions, 500);
  if (body.compliance !== undefined) data.compliance = normalizeCompliance(body.compliance);
  if (body.transferMode !== undefined) {
    const mode = body.transferMode === 'warm_whisper' ? 'warm_whisper' : body.transferMode;
    if (!['cold', 'warm', 'warm_whisper'].includes(mode)) return { error: 'Invalid transfer mode' };
    data.transferMode = mode;
  }
  if (body.postCallSmsEnabled !== undefined) data.postCallSmsEnabled = Boolean(body.postCallSmsEnabled);
  if (body.postCallSmsTemplate !== undefined) data.postCallSmsTemplate = clip(body.postCallSmsTemplate, 800);
  if (body.postCallEmailEnabled !== undefined) data.postCallEmailEnabled = Boolean(body.postCallEmailEnabled);
  if (body.replyToEmail !== undefined) {
    const em = clip(body.replyToEmail, 120);
    if (em && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) return { error: 'Reply-to email is invalid' };
    data.replyToEmail = em;
  }
  if (body.calendarProvider !== undefined) {
    if (!['none', 'calcom', 'webhook'].includes(body.calendarProvider)) return { error: 'Invalid calendar provider' };
    data.calendarProvider = body.calendarProvider;
  }
  if (body.calEventTypeId !== undefined) data.calEventTypeId = clip(body.calEventTypeId, 40);
  if (body.bookingLink !== undefined) data.bookingLink = clip(body.bookingLink, 300);
  if (body.calApiKey !== undefined) {
    const key = String(body.calApiKey || '').trim();
    if (key && key !== '********' && !key.includes('...')) data.calApiKeyEnc = encryptSecret(key);
    if (!key) data.calApiKeyEnc = '';
  }
  if (body.bookingWebhookUrl !== undefined) data.bookingWebhookUrl = clip(body.bookingWebhookUrl, 500);
  if (body.bookingWebhookSecret !== undefined) {
    const key = String(body.bookingWebhookSecret || '').trim();
    if (key && key !== '********' && !key.includes('...')) data.bookingWebhookSecretEnc = encryptSecret(key);
    if (!key) data.bookingWebhookSecretEnc = '';
  }
  if (body.transferFallback !== undefined) {
    if (!['resume_ai', 'end_call'].includes(body.transferFallback)) return { error: 'Invalid transfer fallback' };
    data.transferFallback = body.transferFallback;
  }
  if (body.transferWhisper !== undefined) data.transferWhisper = clip(body.transferWhisper, 300);
  if (body.transferDestinations !== undefined) {
    const list = Array.isArray(body.transferDestinations) ? body.transferDestinations.slice(0, 8) : [];
    const out = [];
    for (const [i, d] of list.entries()) {
      const name = clip(d?.name, 40);
      const raw = String(d?.number || '').replace(/[^\d+]/g, '');
      const nanp = /^\+1[2-9]\d{9}$/.test(raw) ? raw : /^[2-9]\d{9}$/.test(raw) ? '+1' + raw : /^1[2-9]\d{9}$/.test(raw) ? '+' + raw : '';
      const num = nanp || (/^\+[1-9]\d{7,14}$/.test(raw) ? raw : '');
      if (!name && !raw) continue;
      if (!name) return { error: 'Every routing destination needs a name (e.g. Billing)' };
      if (!num) return { error: `"${name}" needs a valid E.164 phone number` };
      if (out.some((x) => x.name.toLowerCase() === name.toLowerCase())) return { error: `Duplicate destination "${name}"` };
      out.push({ id: clip(d?.id, 40) || `dest-${i + 1}`, name, number: num, description: clip(d?.description, 200) });
    }
    data.transferDestinations = out;
  }
  if (body.transferTimeoutSecs !== undefined) {
    const v = Number(body.transferTimeoutSecs);
    if (!Number.isFinite(v) || v < 10 || v > 40) return { error: 'Transfer ring time must be between 10 and 40 seconds' };
    data.transferTimeoutSecs = Math.round(v);
  }
  if (body.analysisFields !== undefined) data.analysisFields = sanitizeAnalysisFields(body.analysisFields);
  if (body.handoffTargets !== undefined) data.handoffTargets = normalizeHandoffTargets(body.handoffTargets);

  if (data.silenceThresholdMs !== undefined) {
    const v = Number(data.silenceThresholdMs);
    if (!Number.isFinite(v) || v < 100 || v > 3000) return { error: 'Endpointing threshold must be between 100 and 3000 ms' };
    data.silenceThresholdMs = v;
  }

  if (data.maxDurationMinutes !== undefined) {
    const v = Number(data.maxDurationMinutes);
    if (!Number.isFinite(v) || v < 1 || v > 60) return { error: 'Max call duration must be between 1 and 60 minutes' };
    data.maxDurationMinutes = v;
  }

  if (data.callType !== undefined && !['inbound', 'outbound', 'appointment_setter', 'support', 'custom'].includes(data.callType)) {
    return { error: 'Invalid call type' };
  }

  const clean = {};
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined) clean[k] = v;
  }
  return { data: clean };
};

router.get('/overview', asyncHandler(async (req, res) => {
  const userId = req.userId;
  const integration = await OtoVoiceIntegration.findOne({ userId }).lean();
  const start = monthStartUtc();
  const [totalCalls, minutesAgg, activeAgents, recentCalls] = await Promise.all([
    OtoVoiceCall.countDocuments({ userId }),
    OtoVoiceCall.aggregate([
      { $match: { userId } },
      { $group: { _id: null, total: { $sum: '$rawDurationSeconds' } } },
    ]),
    OtoVoiceAgent.countDocuments({ userId, active: { $ne: false } }),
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
    concurrency: await import('../services/otovoice/billing/concurrency.js').then((m) => m.concurrencySnapshot(userId)).catch(() => null),
    providerStack,
    ready: providerStack.ready,
    testMode: isTestModeEnabled(wallet),
    testModeAllowed: isTestModeAllowed(),
  });
}));

router.get('/status', asyncHandler(async (req, res) => {
  const [integration, wallet] = await Promise.all([
    OtoVoiceIntegration.findOne({ userId: req.userId }).lean(),
    OtoVoiceWallet.findOne({ userId: req.userId }).select('testMode').lean(),
  ]);
  res.json({ ...buildProviderStack(integration), testMode: isTestModeEnabled(wallet), testModeAllowed: isTestModeAllowed() });
}));

// Static in-memory edge-tts catalog; allow private browser caching so it is not refetched constantly.
router.get('/engine/status', asyncHandler(async (_req, res) => {
  const h = await engineHealth();
  res.json({ enabled: h.enabled, healthy: h.healthy, transport: 'webrtc', offerPath: ENGINE_OFFER_PATH });
}));

// WebRTC Test Lab: fresh ICE servers (Google STUN + our coturn with short-lived credentials) per call.
router.get('/engine/ice', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ iceServers: iceServersFor(String(req.userId)) });
});
// SDP offer (new call or renegotiation) and trickle ICE, proxied to the engine on 127.0.0.1.
router.post('/engine/offer', asyncHandler((req, res) => handleEngineOffer(req, res)));
router.patch('/engine/offer', asyncHandler((req, res) => handleEngineIcePatch(req, res)));

router.get('/voices', (_req, res) => {
  res.set('Cache-Control', 'private, max-age=3600');
  res.json(getVoiceCatalog());
});

router.get('/agents', asyncHandler(async (req, res) => {
  const agents = await OtoVoiceAgent.find({ userId: req.userId }).sort({ createdAt: -1 }).lean();
  res.json(agents.map(serializeAgent));
}));

async function agentUrlsSafe(data) {
  try {
    if (data?.postCall && typeof data.postCall === 'object' && data.postCall.webhookUrl) await publicUrlOrEmpty(data.postCall.webhookUrl);
    if (data?.bookingWebhookUrl) await publicUrlOrEmpty(data.bookingWebhookUrl);
    return true;
  } catch {
    return false;
  }
}

router.post('/agents', asyncHandler(async (req, res) => {
  const result = normalizeAgentInput(req.body);
  if (result.error) return res.status(400).json({ error: result.error });
  if (!(await agentUrlsSafe(result.data))) return res.status(400).json({ error: 'Webhook URL must be a public http(s) address' });
  if (result.data.handoffTargets) result.data.handoffTargets = await ownedHandoffTargets(result.data.handoffTargets, { userId: req.userId, AgentModel: OtoVoiceAgent });
  const agent = await OtoVoiceAgent.create({ ...result.data, voice: result.data.voice || 'aura-2-thalia-en', userId: req.userId });
  res.status(201).json(serializeAgent(agent));
}));

router.put('/agents/:id', asyncHandler(async (req, res) => {
  const result = normalizeAgentInput(req.body, { isUpdate: true });
  if (result.error) return res.status(400).json({ error: result.error });
  if (!(await agentUrlsSafe(result.data))) return res.status(400).json({ error: 'Webhook URL must be a public http(s) address' });
  if (result.data.handoffTargets) {
    result.data.handoffTargets = await ownedHandoffTargets(result.data.handoffTargets.filter((t) => t.agentId !== String(req.params.id)), { userId: req.userId, AgentModel: OtoVoiceAgent });
  }
  const agent = await OtoVoiceAgent.findOneAndUpdate(
    { _id: req.params.id, userId: req.userId },
    { $set: result.data },
    { new: true }
  );
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  res.json(serializeAgent(agent));
}));

// --- Versioning: publish freezes a snapshot; real phone calls run the published version, Test Lab runs the draft.
// Traffic split, widget and SIP settings are deployment settings, not agent behaviour: never frozen into a version.
const SNAPSHOT_OMIT = new Set(['_id', 'id', 'userId', 'versions', 'publishedVersion', 'createdAt', 'updatedAt', '__v', 'abTest', 'widget', 'sipUri']);
const agentSnapshot = (obj) => Object.fromEntries(Object.entries(obj || {}).filter(([k]) => !SNAPSHOT_OMIT.has(k)));

router.post('/agents/:id/publish', asyncHandler(async (req, res) => {
  const wallet = await OtoVoiceWallet.findOne({ userId: req.userId }).lean();
  const { hasOtoVoiceLiveAccess, otoVoiceLockPayload } = await import('../services/productAccessService.js');
  if (!hasOtoVoiceLiveAccess(wallet)) return res.status(402).json(otoVoiceLockPayload(wallet));
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Agent not found' });
  const agent = await OtoVoiceAgent.findOne({ _id: req.params.id, userId: req.userId }).lean();
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  const version = Math.max(Number(agent.publishedVersion) || 0, ...(agent.versions || []).map((v) => Number(v.version) || 0)) + 1;
  const entry = { version, note: clip(req.body?.note, 200), publishedAt: new Date(), snapshot: agentSnapshot(agent) };
  const updated = await OtoVoiceAgent.findOneAndUpdate(
    { _id: agent._id, userId: req.userId },
    { $set: { publishedVersion: version }, $push: { versions: { $each: [entry], $slice: -20 } } },
    { new: true }
  ).lean();
  res.json({ ok: true, publishedVersion: version, versions: (updated.versions || []).map(({ snapshot, ...v }) => v).reverse() });
}));

// --- Voicemail drop: upload a recording (MP3/WAV <= 3 MB) or preview the message rendered in the agent's voice.
router.post('/agents/:id/voicemail-audio', otovoiceLimits.preview, asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Agent not found' });
  const agent = await OtoVoiceAgent.findOne({ _id: req.params.id, userId: req.userId }).select('_id').lean();
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  const saved = await saveUploadedVoicemail({ userId: req.userId, agentId: agent._id, audioBase64: req.body?.audioBase64 });
  if (saved.error) return res.status(400).json({ error: saved.error, message: saved.message || (saved.error === 'audio_too_large' ? 'Recording must be 3 MB or smaller.' : 'Upload an MP3 or WAV file.') });
  await OtoVoiceAgent.updateOne({ _id: agent._id, userId: req.userId }, { $set: { voicemailAudioUrl: saved.url, voicemailAction: 'leave_audio' } });
  res.json({ ok: true, voicemailAudioUrl: saved.url, voicemailAction: 'leave_audio', bytes: saved.bytes, mimeType: saved.mimeType });
}));

router.post('/agents/:id/voicemail-preview', otovoiceLimits.preview, asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Agent not found' });
  const agent = await OtoVoiceAgent.findOne({ _id: req.params.id, userId: req.userId }).lean();
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  const message = clip(req.body?.message ?? agent.voicemailMessage, 600);
  if (!message) return res.status(400).json({ error: 'message_required', message: 'Write the voicemail message first.' });
  const url = await prepareVoicemailAudio({ agent: { ...agent, voicemailAction: 'leave_tts', voicemailMessage: message }, userId: req.userId }).catch(() => '');
  if (!url) return res.status(503).json({ error: 'render_failed', message: 'Could not render this message in the agent voice right now; the carrier voice will be used as a fallback.' });
  res.json({ ok: true, url });
}));

router.get('/agents/:id/versions', asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Agent not found' });
  const agent = await OtoVoiceAgent.findOne({ _id: req.params.id, userId: req.userId }).select('versions publishedVersion updatedAt').lean();
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  res.json({ publishedVersion: agent.publishedVersion || 0, draftUpdatedAt: agent.updatedAt, versions: (agent.versions || []).map(({ snapshot, ...v }) => v).reverse() });
}));

router.post('/agents/:id/versions/:version/restore', asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Agent not found' });
  const agent = await OtoVoiceAgent.findOne({ _id: req.params.id, userId: req.userId }).lean();
  const v = (agent?.versions || []).find((x) => Number(x.version) === Number(req.params.version));
  if (!agent || !v?.snapshot) return res.status(404).json({ error: 'Version not found' });
  const updated = await OtoVoiceAgent.findOneAndUpdate({ _id: agent._id, userId: req.userId }, { $set: agentSnapshot(v.snapshot) }, { new: true });
  res.json(serializeAgent(updated));
}));

// Self-learning suggestions (pending knowledge gaps from real calls; owner approves into the agent's KB).
router.get('/agents/:id/kb-suggestions', asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: 'Invalid agent id' });
  const agent = await OtoVoiceAgent.findOne({ _id: req.params.id, userId: req.userId }).select('_id selfLearning').lean();
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  const suggestions = await OtoVoiceKbSuggestion.find({ userId: req.userId, agentId: agent._id, status: 'pending' })
    .sort({ createdAt: -1 }).limit(50).lean();
  const approvedCount = await OtoVoiceKbSuggestion.countDocuments({ userId: req.userId, agentId: agent._id, status: 'approved' });
  res.json({
    enabled: Boolean(agent.selfLearning?.enabled),
    nimConfigured: Boolean(process.env.NVIDIA_NIM_API_KEY),
    approvedCount,
    suggestions: suggestions.map((s) => ({ id: String(s._id), kind: s.kind, question: s.question, answer: s.answer, callId: s.callId ? String(s.callId) : null, createdAt: s.createdAt })),
  });
}));

router.post('/kb-suggestions/:sid/approve', asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.sid)) return res.status(400).json({ error: 'Invalid suggestion id' });
  const s = await OtoVoiceKbSuggestion.findOne({ _id: req.params.sid, userId: req.userId, status: 'pending' });
  if (!s) return res.status(404).json({ error: 'Suggestion not found' });
  if (s.kind !== 'kb_update') return res.status(400).json({ error: 'Only knowledge updates can be added' });
  const question = String(req.body?.question ?? s.question).trim().slice(0, 300);
  const answer = String(req.body?.answer ?? s.answer).trim().slice(0, 700);
  if (!question || !answer) return res.status(400).json({ error: 'Question and answer are required' });
  if (/\[[^\]]{1,40}\]/.test(answer)) return res.status(400).json({ error: 'Fill in the [bracketed] details before approving' });
  const agent = await OtoVoiceAgent.findOneAndUpdate(
    { _id: s.agentId, userId: req.userId },
    { $push: { faqs: { id: `learned-${s._id}`, topic: 'Learned from calls', question, answer, source: 'self_learning' } } },
    { new: true }
  );
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  s.status = 'approved';
  s.question = question;
  s.answer = answer;
  s.decidedAt = new Date();
  await s.save();
  res.json({ ok: true, agent: serializeAgent(agent) });
}));

router.post('/kb-suggestions/:sid/dismiss', asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.sid)) return res.status(400).json({ error: 'Invalid suggestion id' });
  const s = await OtoVoiceKbSuggestion.findOneAndUpdate(
    { _id: req.params.sid, userId: req.userId, status: 'pending' },
    { $set: { status: 'dismissed', decidedAt: new Date() } },
    { new: true }
  );
  if (!s) return res.status(404).json({ error: 'Suggestion not found' });
  res.json({ ok: true });
}));

router.post('/agents/migrate-deepgram', asyncHandler(async (req, res) => {
  const agents = await OtoVoiceAgent.find({ userId: req.userId });
  let updated = 0;
  for (const agent of agents) {
    const mapped = mapVoiceToDeepgram(agent.voice) || 'aura-2-thalia-en';
    if (agent.voice !== mapped) {
      agent.voice = mapped;
      await agent.save();
      updated += 1;
    }
  }
  await OtoVoiceIntegration.findOneAndUpdate(
    { userId: req.userId },
    { $set: { 'providers.tts.provider': 'deepgram', 'providers.tts.voice': 'aura-2-thalia-en' } },
    { upsert: true }
  );
  res.json({ ok: true, updated, voice: 'aura-2-thalia-en', provider: 'deepgram' });
}));

router.post('/agents/:id/duplicate', asyncHandler(async (req, res) => {
  const src = await OtoVoiceAgent.findOne({ _id: req.params.id, userId: req.userId }).lean();
  if (!src) return res.status(404).json({ error: 'Agent not found' });
  const { _id, __v, createdAt, updatedAt, ...clone } = src;
  const copy = await OtoVoiceAgent.create({ ...clone, userId: req.userId, name: `${src.name} (Copy)` });
  res.status(201).json(serializeAgent(copy));
}));

const agentRefModels = () => ({ Agent: OtoVoiceAgent, Number: OtoVoiceNumber, Campaign: OtoVoiceCampaign, Integration: OtoVoiceIntegration });

// What still uses this agent (numbers, number routes, campaigns, other agents' handoffs); shown in the delete dialog.
router.get('/agents/:id/references', asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(String(req.params.id))) return res.status(404).json({ error: 'Agent not found' });
  const agentId = new mongoose.Types.ObjectId(String(req.params.id));
  const userId = new mongoose.Types.ObjectId(String(req.userId));
  const agent = await OtoVoiceAgent.findOne({ _id: agentId, userId }).select('_id').lean();
  if (!agent) return res.status(404).json({ error: 'Agent not found' });
  res.json(await findAgentReferences({ userId, agentId, models: agentRefModels() }));
}));

// Tenant-scoped delete: 409 while a running/paused campaign uses the agent; otherwise unassigns numbers/routes/handoffs.
router.delete('/agents/:id', asyncHandler(async (req, res) => {
  const valid = mongoose.isValidObjectId(String(req.params.id));
  const result = await deleteAgentSafely({
    userId: new mongoose.Types.ObjectId(String(req.userId)),
    agentId: valid ? new mongoose.Types.ObjectId(String(req.params.id)) : null,
    models: agentRefModels(),
    isValidId: () => valid,
  });
  res.status(result.status).json(result.body);
}));

router.post('/test/chat', otovoiceLimits.chat, asyncHandler(async (req, res) => {
  const { agentId, messages, variables = {}, callerPhone = '', timezone = '', stepIndex = 0 } = req.body;
  if (!agentId || !Array.isArray(messages)) {
    return res.status(400).json({ error: 'agentId and messages are required' });
  }

  const start = process.hrtime.bigint();
  const agent = await OtoVoiceAgent.findById(agentId).lean();
  if (!agent || agent.userId.toString() !== req.userId) {
    return res.status(404).json({ error: 'Agent not found' });
  }

  const mem = callerPhone
    ? await getCallerMemory({ userId: req.userId, workspaceId: agent.workspaceId || '', phone: callerPhone })
    : { contact: null, callerMemoryText: '', lastCallSummary: '', timezone: '' };
  const tz = timezone || mem.timezone || detectTimezoneFromPhone(callerPhone, mem.contact) || 'America/New_York';

  const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user');
  let kbHits = [];
  let knowledgeContext = '';
  if (agent.knowledgeBaseIds?.length && lastUserMsg?.content) {
    kbHits = await retrieveKnowledgeChunks({
      userId: req.userId,
      kbIds: agent.knowledgeBaseIds,
      query: String(lastUserMsg.content),
      topK: 3,
    });
    knowledgeContext = formatKnowledgeContext(kbHits);
  }

  const { systemPrompt: renderedSystemPrompt } = buildSystemPromptForTurn({
    agent,
    stepIndex: Number(stepIndex) || 0,
    variables,
    knowledgeContext,
    callerMemoryText: mem.callerMemoryText,
    lastCallSummary: mem.lastCallSummary,
    timezone: tz,
  });

  const allowedTools = filterToolsForAgent(agent, OTOVOICE_TOOLS, Number(stepIndex) || 0);
  const llmMessages = [
    { role: 'system', content: renderedSystemPrompt },
    ...messages.map((m) => ({ role: m.role, content: String(m.content || '') })),
  ];
  const llmResult = await generateReply(llmMessages, allowedTools, { provider: 'groq_gpt_oss_20b' });

  const end = process.hrtime.bigint();
  const latencyMs = Number(end - start) / 1_000_000;

  let toolCalls = [];
  if (llmResult.toolCalls?.length) {
    toolCalls = await Promise.all(
      llmResult.toolCalls.map(async (tc) => {
        const func = tc.function || {};
        let parsedArgs = {};
        try {
          parsedArgs = JSON.parse(func.arguments ?? '{}');
        } catch {
          parsedArgs = {};
        }
        return executeTool(func.name || tc.name, parsedArgs, { testMode: true, agentId });
      })
    );
  }

  const trans = evaluateFlowTransition({
    agent,
    currentStepIndex: Number(stepIndex) || 0,
    userText: String(lastUserMsg?.content || ''),
    assistantReply: llmResult.text || '',
    toolCalls,
  });

  const reply = agent.speechShaping?.enabled !== false
    ? humanizeForSpeech(trans.cleanReply, { maxSentences: agent.speechShaping?.maxSentences ?? 2 })
    : trans.cleanReply;

  res.json({
    reply,
    toolCalls,
    latencyMs: Math.round(latencyMs),
    ttftMs: llmResult.ttftMs ?? 0,
    provider: llmResult.provider,
    model: llmResult.model,
    mock: Boolean(llmResult.mock),
    warning: llmResult.warning,
    renderedSystemPrompt,
    kbHits,
    currentStepIndex: Number(stepIndex) || 0,
    nextStepIndex: trans.nextStepIndex,
    transitioned: trans.transitioned,
    timezone: tz,
    hasCallerMemory: Boolean(mem.callerMemoryText),
  });
}));

const CONNECTOR_FIELDS = {
  googleCalendar: { plain: ['checkAvailability', 'bookSlot', 'reschedule'], secret: ['credentials', 'encryptedCredentials'] },
  email: { plain: ['mode', 'fromAddress'], secret: ['credentials', 'encryptedCredentials'] },
  sms10dlc: { plain: ['enabled'], secret: null },
  webhook: { plain: ['url'], secret: ['secret', 'encryptedSecret'] },
  googleSheets: { plain: ['spreadsheetId', 'csvUrl', 'range', 'gid', 'appendEnabled'], secret: null },
};
const PROVIDER_FIELDS = {
  liveLlm: ['provider', 'model', 'baseUrl'],
  postCallLlm: ['provider', 'model', 'baseUrl'],
  stt: ['provider'],
  tts: ['provider', 'voice'],
};

// Never ship ciphertext to the browser: replace encrypted fields with a boolean + masked hint.
function publicIntegration(integration = {}) {
  const connectors = {};
  for (const [name, spec] of Object.entries(CONNECTOR_FIELDS)) {
    const src = integration.connectors?.[name] || {};
    const out = { status: src.status || (name === 'sms10dlc' ? 'coming_soon' : 'not_configured') };
    for (const f of spec.plain) if (src[f] !== undefined) out[f] = src[f];
    if (spec.secret) out.hasSecret = Boolean(src[spec.secret[1]]);
    connectors[name] = out;
  }
  const providers = {};
  for (const [role, fields] of Object.entries(PROVIDER_FIELDS)) {
    const src = integration.providers?.[role] || {};
    const out = {};
    for (const f of fields) if (src[f] !== undefined) out[f] = src[f];
    out.hasApiKey = Boolean(src.encryptedApiKey);
    providers[role] = out;
  }
  return { connectors, providers };
}

router.get('/integrations', asyncHandler(async (req, res) => {
  const integration = (await OtoVoiceIntegration.findOne({ userId: req.userId }).lean()) || {};
  res.json({
    ...publicIntegration(integration),
    hasGroqEnv: !!process.env.GROQ_API_KEY,
    hasNvidiaEnv: !!process.env.NVIDIA_NIM_API_KEY,
    hasEncryptionKey: !!process.env.OTOVOICE_ENCRYPTION_KEY,
    hasCartesiaEnv: cartesiaEnabled(),
    cartesiaEmotions: cartesiaEnabled() ? CARTESIA_EMOTION_OPTIONS : [],
  });
}));

router.put('/integrations', asyncHandler(async (req, res) => {
  const body = req.body || {};
  try {
    await publicUrlOrEmpty(body.connectors?.webhook?.url);
    await publicUrlOrEmpty(body.connectors?.googleSheets?.csvUrl);
    for (const role of Object.keys(PROVIDER_FIELDS)) await publicUrlOrEmpty(body.providers?.[role]?.baseUrl);
  } catch {
    return res.status(400).json({ error: 'URLs must be public http(s) addresses' });
  }
  const $set = {};
  const $unset = {};

  for (const [name, spec] of Object.entries(CONNECTOR_FIELDS)) {
    const src = body.connectors?.[name];
    if (!src || typeof src !== 'object') continue;
    for (const f of spec.plain) {
      const v = src[f];
      if (typeof v === 'string') $set[`connectors.${name}.${f}`] = v.slice(0, 2000);
      else if (typeof v === 'boolean' || typeof v === 'number') $set[`connectors.${name}.${f}`] = v;
    }
    if (spec.secret) {
      const [inField, storeField] = spec.secret;
      if (typeof src[inField] === 'string' && src[inField].trim()) {
        $set[`connectors.${name}.${storeField}`] = encryptSecret(src[inField].trim());
        if (name !== 'googleCalendar') $set[`connectors.${name}.status`] = 'connected';
      } else if (src.clearSecret === true) {
        $unset[`connectors.${name}.${storeField}`] = '';
        $set[`connectors.${name}.status`] = 'not_configured';
      }
    }
    if (name === 'googleSheets') {
      const id = String(src.spreadsheetId || $set['connectors.googleSheets.spreadsheetId'] || '').trim();
      const csv = String(src.csvUrl || $set['connectors.googleSheets.csvUrl'] || '').trim();
      $set['connectors.googleSheets.status'] = id || csv ? 'connected' : 'not_configured';
    }
  }

  for (const [role, fields] of Object.entries(PROVIDER_FIELDS)) {
    const src = body.providers?.[role];
    if (!src || typeof src !== 'object') continue;
    for (const f of fields) if (typeof src[f] === 'string') $set[`providers.${role}.${f}`] = src[f];
    if (typeof src.apiKey === 'string' && src.apiKey.trim()) {
      $set[`providers.${role}.encryptedApiKey`] = encryptSecret(src.apiKey.trim());
    } else if (src.clearApiKey === true) {
      $set[`providers.${role}.encryptedApiKey`] = '';
    }
  }

  const update = {};
  if (Object.keys($set).length) update.$set = $set;
  if (Object.keys($unset).length) update.$unset = $unset;
  const integration = Object.keys(update).length
    ? await OtoVoiceIntegration.findOneAndUpdate({ userId: req.userId }, update, { new: true, upsert: true }).lean()
    : (await OtoVoiceIntegration.findOne({ userId: req.userId }).lean()) || {};
  res.json({ ...publicIntegration(integration), hasCartesiaEnv: cartesiaEnabled(), cartesiaEmotions: cartesiaEnabled() ? CARTESIA_EMOTION_OPTIONS : [] });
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

  const agent = call.agentId ? await OtoVoiceAgent.findById(call.agentId).lean() : null;

  call.summary = result.summary;
  call.outcome = result.outcome;
  call.outcomeJson = result.outcomeJson;
  call.actionItems = Array.isArray(result.actionItems) ? result.actionItems : [];
  call.emailDraft = result.emailDraft;
  call.qaResult = await evaluatePostCallQA({
    transcript: call.transcript || [],
    agent,
    analysis: result,
  });
  await call.save();

  if (call.callerPhone) {
    updateCallerMemoryAfterCall({
      userId: req.userId,
      workspaceId: agent?.workspaceId || '',
      phone: call.callerPhone,
      transcript: call.transcript || [],
      analysis: result,
    }).catch(() => {});
  }

  dispatchCallWebhook({ userId: req.userId, call, agent }).catch(() => {});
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
    testMode: isTestModeEnabled(wallet),
    testModeAllowed: isTestModeAllowed(),
  });
}));

router.put('/wallet/test-mode', asyncHandler(async (req, res) => {
  const { enabled } = req.body || {};
  if (typeof enabled !== 'boolean') {
    return res.status(400).json({ error: 'enabled must be a boolean' });
  }
  if (enabled && !isTestModeAllowed()) {
    return res.status(403).json({ error: 'Test mode is disabled on this server', testMode: false, testModeAllowed: false });
  }
  const wallet = await OtoVoiceWallet.findOneAndUpdate(
    { userId: req.userId },
    { $set: { testMode: enabled }, $setOnInsert: { balanceUsd: 0, billingMode: 'payg' } },
    { new: true, upsert: true }
  ).lean();
  res.json({ testMode: isTestModeEnabled(wallet), testModeAllowed: isTestModeAllowed() });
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

router.post('/voices/preview', otovoiceLimits.preview, asyncHandler(async (req, res) => {
  const { voice, text, rate, pitch, provider, emotion } = req.body || {};
  if (voice !== undefined && voice !== null && voice !== '' && !isKnownVoice(String(voice))) {
    return res.status(400).json({ error: 'Unknown voice' });
  }
  const integration = await OtoVoiceIntegration.findOne({ userId: req.userId }).lean();
  let apiKey = '';
  if (integration?.providers?.tts?.encryptedApiKey) {
    try { apiKey = decryptSecret(integration.providers.tts.encryptedApiKey); } catch { apiKey = ''; }
  }
  const chosen = voice || 'aura-2-thalia-en';
  const result = await synthesizeStream(
    String(text || 'Hi, this is your OTO Voice agent. I can help you book a time that works.').slice(0, 280),
    chosen,
    {
      provider: provider || integration?.providers?.tts?.provider || 'deepgram',
      rate: rate ?? 4,
      pitch: pitch ?? 0,
      apiKey,
      encoding: 'mp3',
      allowCartesia: true,
      emotion,
    }
  );
  res.json({
    audioBase64: result.audioBase64,
    mimeType: result.mimeType,
    useBrowserSpeech: result.useBrowserSpeech,
    voice: result.voice ?? chosen,
    provider: result.provider,
    spokenText: result.spokenText,
    mock: result.mock ?? true,
    warning: result.warning,
  });
}));

router.get('/numbers', asyncHandler(async (req, res) => {
  const userId = req.userId;
  const purchased = await PhoneNumber.find({ userId, status: 'active', isActive: { $ne: false } }).sort({ createdAt: -1 }).lean();
  const integration = await OtoVoiceIntegration.findOne({ userId }).lean() || {};
  const routes = integration.numberRoutes || [];
  const agents = await OtoVoiceAgent.find({ userId }).select('_id name').lean();
  const ovNumbers = await OtoVoiceNumber.find({ userId, status: { $in: ['active', 'past_due'] } }).select('phoneNumber source status numberType callerName callerNameStatus callerNameUpdatedAt').lean();
  const ovMap = new Map(ovNumbers.map((n) => [n.phoneNumber, n]));
  const agentMap = new Map();
  for (const a of agents) agentMap.set(String(a._id), a.name);

  const numbers = purchased.map((n) => {
    const matchedRoute = routes.find((r) => r.phoneNumber === n.phoneNumber);
    let matchedAgentName = null;
    if (matchedRoute?.agentId) matchedAgentName = agentMap.get(String(matchedRoute.agentId)) || null;
    return {
      id: String(n._id),
      phoneNumber: n.phoneNumber,
      country: n.country || '',
      region: n.region || '',
      friendlyName: n.friendlyName || n.label || '',
      status: n.status,
      otovoice: ovMap.has(n.phoneNumber) ? { id: String(ovMap.get(n.phoneNumber)._id), source: ovMap.get(n.phoneNumber).source, status: ovMap.get(n.phoneNumber).status, numberType: ovMap.get(n.phoneNumber).numberType, trust: numberTrust(ovMap.get(n.phoneNumber)) } : null,
      assignment: matchedRoute ? {
        agentId: matchedRoute.agentId ? String(matchedRoute.agentId) : null,
        agentName: matchedAgentName,
        direction: matchedRoute.direction || 'both',
        enabled: matchedRoute.enabled !== false,
      } : null,
    };
  });

  const wallet = await OtoVoiceWallet.findOne({ userId }).select('testMode').lean();
  res.json({ numbers, testMode: isTestModeEnabled(wallet) });
}));

router.put('/numbers/assign', asyncHandler(async (req, res) => {
  const { phoneNumber, agentId, direction = 'both', enabled = true } = req.body || {};
  if (typeof phoneNumber !== 'string' || !phoneNumber.trim()) {
    return res.status(400).json({ error: 'phoneNumber is required' });
  }

  const owned = await PhoneNumber.findOne({ userId: req.userId, phoneNumber, status: 'active', isActive: { $ne: false } }).lean();
  if (!owned) return res.status(404).json({ error: 'Number not found' });

  let resolvedAgentId = null;
  if (agentId !== undefined && agentId !== null && agentId !== '') {
    const agent = await OtoVoiceAgent.findOne({ _id: agentId, userId: req.userId }).lean();
    if (!agent) return res.status(404).json({ error: 'Agent not found' });
    resolvedAgentId = agentId;
  }

  const updateEnabled = enabled !== false;
  const updateDirection = direction || 'both';

  await OtoVoiceIntegration.findOneAndUpdate(
    { userId: req.userId },
    { $pull: { numberRoutes: { phoneNumber } } },
    { upsert: true, new: true }
  );

  if (resolvedAgentId) {
    await OtoVoiceIntegration.findOneAndUpdate(
      { userId: req.userId },
      { $push: { numberRoutes: { phoneNumber, agentId: resolvedAgentId, direction: updateDirection, enabled: updateEnabled, updatedAt: new Date() } } },
      { upsert: true, new: true }
    );
  }

  res.json({ ok: true, phoneNumber, agentId: resolvedAgentId || null, direction: updateDirection, enabled: updateEnabled });
}));

// --- Phase 2: Google Calendar OAuth + Live Test Call + Hangup Hook ---

router.get('/connectors/google-calendar/auth-url', asyncHandler(async (req, res) => {
  const state = jwt.sign({ userId: String(req.userId), purpose: 'otovoice_gcal' }, stateSecret(), { expiresIn: '15m' });
  const result = buildGoogleAuthUrl(state);
  res.json({ ...result, redirectUri: getGoogleRedirectUri() });
}));

router.get('/phone/status', (_req, res) => {
  res.json(phoneStatus());
});

// Real PSTN test call on the same Pipecat engine as the Test Lab (Telnyx media stream). Caller ID must be a
// number on this account; test mode is free with a daily cap, live mode needs wallet balance.
router.post('/test/call-phone', otovoiceLimits.phone, asyncHandler(async (req, res) => {
  const { agentId, toNumber, fromNumber, callerId, timezone, variables } = req.body || {};
  if (!agentId || !toNumber) {
    return res.status(400).json({ ok: false, error: 'agentId and toNumber are required' });
  }
  const result = await startPhoneCall({
    userId: req.userId,
    agentId: String(agentId),
    toNumber: String(toNumber),
    fromNumber: String(fromNumber || callerId || ''),
    timezone: typeof timezone === 'string' ? timezone : '',
    variables: variables && typeof variables === 'object' ? variables : {},
    kind: 'test',
  });
  const { status = 200, ...body } = result;
  res.status(status).json(body);
}));

router.get('/calls/:id', asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Call not found' });
  const call = await OtoVoiceCall.findOne({ _id: req.params.id, userId: req.userId }).lean();
  if (!call) return res.status(404).json({ error: 'Call not found' });
  res.json({ call: { ...call, id: String(call._id) } });
}));

router.post('/calls/:id/hangup', asyncHandler(async (req, res) => {
  const out = await hangupPhoneCall({ userId: req.userId, callId: req.params.id });
  const { status = 200, ...body } = out;
  res.status(status).json(body);
}));

router.post('/calls/:id/hangup-hook', asyncHandler(async (req, res) => {
  const call = await OtoVoiceCall.findOne({ _id: req.params.id, userId: req.userId }).lean();
  if (!call) return res.status(404).json({ error: 'Call not found' });
  if (call.status === 'completed' && (call.billedMinutes || call.rawDurationSeconds)) {
    return res.status(409).json({ error: 'Call already settled' });
  }
  const integration = await OtoVoiceIntegration.findOne({ userId: req.userId }).lean();
  const settled = await settleAndAnalyzeCall({
    callId: call._id,
    userId: req.userId,
    agentId: call.agentId,
    mode: call.mode || 'phone_outbound',
    // Billing uses the server's own clock, never a client-supplied duration.
    rawDurationSeconds: Math.max(0, Math.round(((call.endedAt ? new Date(call.endedAt).getTime() : Date.now()) - new Date(call.startedAt || call.createdAt || Date.now()).getTime()) / 1000)),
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
    const decoded = jwt.verify(String(state), stateSecret());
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

router.use(otovoicePhase3Routes);
router.use(otovoiceWebhooksAndTemplatesRoutes);
router.use(otovoiceCampaignRoutes);
router.use(otovoiceAnalyticsRoutes);
router.use(otovoiceCustomToolsRoutes);
router.use(otovoiceNumbersRoutes);
router.use(otovoiceAbTestRoutes);
router.use(otovoiceWidgetRoutes);
router.use(otovoiceCrmRoutes);
router.use(otovoiceFollowupsRoutes);

export default router;
