import crypto from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";
import {
  OtoVoiceAgent,
  OtoVoiceCall,
  OtoVoiceContact,
  OtoVoiceIntegration,
  OtoVoiceWallet,
} from "../../../models/otovoice/index.js";
import PhoneNumber from "../../../models/PhoneNumber.js";
import { isTestModeEnabled } from "../utils/billingGuard.js";
import { affordableSeconds, preCallCheck, voiceTierFor } from "../billing/metering.js";
import {
  buildEngineSessionConfig,
  engineBaseUrl,
  engineHealth,
  prepareEngineLiveData,
  resolveCallTimezone,
} from "../engine/engineProxy.js";
import { settleAndAnalyzeCall } from "../audio/fsBridge.js";
import { dispatchCallWebhook } from "../webhooks/dispatcher.js";
import { verifyTelnyxSignature } from "../../../middleware/verifyTelnyxWebhook.js";
import { amdDialParams, isMachineResult, prepareVoicemailAudio, voicemailAction } from "./voicemailDrop.js";
import { engineToolSchemas, executeCustomTool } from "../tools/customTools.js";
import { getCallerMemory } from "../memory/contacts.js";
import OtoVoiceNumber from "../../../models/otovoice/OtoVoiceNumber.js";
import { sipUserFromTo, sipCaller, allowSipCall } from "./sipUri.js";
import { pickVariant } from "../abtest/abtest.js";
import * as fsPhone from "./fsPhone.js";
import { MAX_HANDOFFS_PER_CALL, handoffEngineConfig, handoffPromptLine, handoffToolSpec, publicHandoff, resolveHandoffTarget, takeoverNote } from "../handoff/handoff.js";
import { BUSY_CALLBACK_MESSAGE, releaseSlot, tryAcquireTenantLine } from "../billing/concurrency.js";
import { bookAppointment, calendarProviderOf, checkAvailableSlots } from "../followups/calendarBooking.js";
import { markBookingOnCall } from "../followups/followups.js";

/**
 * Cross-call memory + caller-ID match: tell the agent what happened on earlier calls with this number,
 * and whether the number belongs to a known contact (a hint, never proof of identity).
 */
export async function addCallerContext(sessionCfg, { agent, userId, phone, inbound }, deps = {}) {
  if (agent?.memoryEnabled === false || !phone) return sessionCfg;
  try {
    const mem = await (deps.getCallerMemory || getCallerMemory)({ userId, workspaceId: agent?.workspaceId || "", phone });
    const lines = [];
    const name = String(mem?.contact?.name || "").trim();
    if (name && inbound) lines.push("Caller ID matches a saved contact: " + name.slice(0, 80) + ". Greet them by first name if it fits, but this is NOT identity verification; still follow any verification rule before sharing private details.");
    if (mem?.callerMemoryText) lines.push("Notes from earlier calls with this number (use them naturally; don't re-ask what you already know, and don't read these notes out):\n" + String(mem.callerMemoryText).slice(0, 1500));
    if (lines.length) sessionCfg.systemPrompt = String(sessionCfg.systemPrompt || "") + "\n\nCALLER CONTEXT:\n" + lines.join("\n");
  } catch (err) {
    console.warn("[OtoVoice Phone] caller memory unavailable: " + err.message);
  }
  return sessionCfg;
}

/**
 * Real PSTN calls on the Pipecat engine via Telnyx Call Control media streaming.
 *
 * Dial:  Node validates (agent owner, caller ID owned by the user, E.164 US/CA, DNC, wallet/test cap,
 *        concurrency) -> registers the session config with the engine over loopback (one-time token)
 *        -> POST /v2/calls on the dedicated "otovoice-ai" Call Control app with a bidirectional stream_url.
 * Media: Telnyx opens wss://<site>/api/otovoice-phone/stream/<token>; Node checks the token and pipes the
 *        socket to ws://127.0.0.1:8765/ws/phone/<token> (engine). PCMU 8 kHz both ways, native barge-in.
 * End:   Telnyx call.hangup (signed webhook) + engine post-call report -> settle (bill unless test call),
 *        post-call analysis, webhooks. Existing human-dialer numbers, connections and dialplans are untouched.
 */

export const PHONE_STREAM_PREFIX = "/api/otovoice-phone/stream/";
export const PHONE_EVENTS_PATH = "/api/otovoice-phone/webhooks/telnyx";
export const PHONE_REPORT_PATH = "/api/otovoice-engine-internal/phone-report";
export const PHONE_ACTION_PATH = "/api/otovoice-engine-internal/phone-action";
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const sessions = new Map(); // token -> session
const byCallControl = new Map(); // call_control_id -> token
const transferLegs = new Map(); // warm-transfer human leg call_control_id -> caller session token

export function phoneConfig(env = process.env) {
  const apiKey = String(env.TELNYX_API_KEY || "").trim();
  const connectionId = String(env.OTOVOICE_TELNYX_CONNECTION_ID || "").trim();
  const publicBase = String(env.OTOVOICE_PUBLIC_BASE_URL || "https://otodial.com").trim().replace(/\/+$/, "");
  return {
    apiKey,
    connectionId,
    publicBase,
    enabled: Boolean(apiKey && connectionId && /^https:\/\//.test(publicBase)),
    maxConcurrent: Math.max(1, Number(env.OTOVOICE_MAX_CONCURRENT_CALLS || 5)),
    testCallsPerDay: Math.max(0, Number(env.OTOVOICE_TEST_CALLS_PER_DAY || 25)),
    maxSeconds: Math.min(3600, Math.max(60, Number(env.OTOVOICE_PHONE_MAX_SECONDS || 900))),
  };
}

export function phoneStatus(env = process.env) {
  const c = phoneConfig(env);
  return {
    enabled: c.enabled,
    reason: c.enabled ? "" : !c.apiKey ? "carrier_key_missing" : !c.connectionId ? "ai_connection_missing" : "public_url_missing",
    maxConcurrent: c.maxConcurrent,
    testCallsPerDay: c.testCallsPerDay,
  };
}

/** Live calls run the published version when one exists (Test Lab keeps using the draft). */
export function liveAgent(agent, { ab = false, rng } = {}) {
  // A/B test running: this call gets one of the published versions by traffic share (recorded as abVariant).
  const pick = ab ? pickVariant(agent, rng) : null;
  if (pick) return { ...agent, ...pick.snapshot, _id: agent._id, userId: agent.userId, publishedVersion: pick.version, abVariant: pick.version, abTest: agent.abTest };
  const v = Number(agent?.publishedVersion) || 0;
  const snap = v ? (agent.versions || []).find((x) => Number(x.version) === v)?.snapshot : null;
  return snap ? { ...agent, ...snap, _id: agent._id, userId: agent.userId, publishedVersion: v } : agent;
}

function phoneSessionConfig(agent, base, cfg) {
  base.maxSeconds = Math.min(Number(base.maxSeconds) || cfg.maxSeconds, cfg.maxSeconds);
  base.channel = "phone";
  base.bargeInMs = agent.bargeIn === false ? 600 : ({ low: 600, medium: 400, high: 250 }[agent.interruptionSensitivity] || 400);
  const destinations = transferDestinations(agent);
  const transferOn = transferEnabledFor(agent) && Boolean((agent.transferNumber && isTransferTarget(agent.transferNumber)) || destinations.length);
  const calOn = calendarProviderOf(agent) !== "none" || Boolean(agent.tools?.calendar);
  base.phoneTools = {
    endCall: true,
    transfer: transferOn,
    destinations: destinations.map((d) => ({ name: d.name, description: d.description || "" })),
    dtmf: Boolean(agent.tools?.dtmf),
    custom: engineToolSchemas(agent.customTools),
    handoff: handoffToolSpec(agent),
    calendar: calOn,
  };
  const warm = agent.transferMode === "warm" || agent.transferMode === "warm_whisper";
  const conditions = String(agent.transferConditions || "").trim();
  base.systemPrompt = String(base.systemPrompt || "") + "\n\nThis is a real phone call. When the caller is finished, say one short goodbye and then call end_call." +
    (base.phoneTools.transfer
      ? (warm
        ? " If the caller asks for a person or needs something you cannot do, tell them you'll get someone on the line and ask them to hold, then call transfer_to_human (or transfer_call) with a one-sentence summary of who the caller is and what they need (the human hears it before you connect them)."
        : " If the caller asks for a person or needs something you cannot do, say you're connecting them and call transfer_to_human or transfer_call.")
      : " If the caller asks for a person, offer to take a message; you cannot transfer this call.") +
    (conditions && base.phoneTools.transfer ? " Transfer when: " + conditions.slice(0, 400) + "." : "") +
    (destinations.length ? " Departments you can transfer to (pass the name as destination): " + destinations.map((d) => d.name + (d.description ? " (" + d.description + ")" : "")).join("; ") + "." : "") +
    (base.phoneTools.calendar ? " To book, call check_available_slots with a date (YYYY-MM-DD), offer open times, then call book_appointment with the caller's name, phone, email, start time and notes. Confirm the booked time out loud." : "") +
    (base.phoneTools.dtmf ? " If you reach an automated phone menu, listen to the options and call press_digits with the right key(s); never press keys while a person is talking." : "") +
    (base.phoneTools.custom.length ? " You also have these business tools: " + base.phoneTools.custom.map((t) => t.name).join(", ") + ". Use them when the caller needs that information or action, and answer from what they return; never invent results." : "") +
    handoffPromptLine(agent);
  return base;
}

export function isTransferTarget(raw) {
  // Cost guard: live transfers dial out on OTO Voice's bill, so only US/Canada (NANP) targets are allowed.
  const e164 = toE164(raw) || String(raw || "");
  return /^\+1[2-9]\d{9}$/.test(e164);
}

export function transferEnabledFor(agent) {
  const hasTarget = Boolean(agent?.transferNumber || (agent?.transferDestinations || []).length);
  if (agent?.transferEnabled === true) return hasTarget;
  // Legacy agents never stored transferEnabled; a saved number still enables transfer.
  if (agent?.transferEnabled == null) return hasTarget;
  return false;
}

/** Valid named routing destinations (AI IVR / dispatch). */
export function transferDestinations(agent) {
  return (Array.isArray(agent?.transferDestinations) ? agent.transferDestinations : []).filter((d) => d && d.name && isTransferTarget(d.number)).slice(0, 8);
}

/** Pick the transfer target: the named destination the agent asked for, else the default transfer number. */
export function resolveTransferTarget(agent, destination = "") {
  const list = transferDestinations(agent);
  const want = String(destination || "").trim().toLowerCase();
  const hit = want ? list.find((d) => d.name.toLowerCase() === want) || list.find((d) => d.name.toLowerCase().includes(want) || want.includes(d.name.toLowerCase())) : null;
  if (hit) return { number: hit.number, name: hit.name };
  if (isTransferTarget(agent?.transferNumber)) return { number: toE164(agent.transferNumber) || String(agent.transferNumber), name: "" };
  return list[0] ? { number: list[0].number, name: list[0].name } : null;
}

export function toE164(raw) {
  const s = String(raw || "").replace(/[^\d+]/g, "");
  if (/^\+[1-9]\d{7,14}$/.test(s)) return s;
  const d = s.replace(/\D/g, "");
  if (d.length === 10) return "+1" + d;
  if (d.length === 11 && d.startsWith("1")) return "+" + d;
  return "";
}

// Telnyx outbound profile for AI calls is US/Canada only (same as the rest of OTODIAL voice).
export function isNanp(e164) {
  return /^\+1[2-9]\d{2}[2-9]\d{6}$/.test(String(e164 || ""));
}

function prune(now = Date.now()) {
  for (const [token, s] of sessions) {
    if (now - s.createdAt > SESSION_TTL_MS) {
      sessions.delete(token);
      if (s.callControlId) byCallControl.delete(s.callControlId);
    }
  }
}

async function telnyx(method, path, body, { apiKey, fetchImpl = fetch } = {}) {
  const res = await fetchImpl("https://api.telnyx.com/v2" + path, {
    method,
    headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, ok: res.ok, data };
}

function telnyxError(data) {
  const e = Array.isArray(data?.errors) ? data.errors[0] : null;
  return e ? String(e.detail || e.title || e.code || "carrier_error").slice(0, 200) : "carrier_error";
}

/**
 * Carrier operations on one live call. Telnyx Call Control (default) or self-hosted FreeSWITCH (fsPhone.js),
 * chosen per session (s.carrier), so the call state machine below is shared by both transports.
 */
export function callOps(s, deps = {}) {
  if (s?.carrier === "freeswitch") return (deps.fsOps || fsPhone.fsOps)(s, deps);
  const cfg = deps.config || phoneConfig();
  const o = { apiKey: cfg.apiKey, fetchImpl: deps.fetchImpl };
  const act = (id, action, body = {}) => telnyx("POST", "/calls/" + encodeURIComponent(id) + "/actions/" + action, body, o);
  return {
    hangup: () => act(s.callControlId, "hangup"),
    stopStream: () => act(s.callControlId, "streaming_stop"),
    muteForVoicemail: () => act(s.callControlId, "streaming_stop"),
    playUrl: (url, loop = false) => act(s.callControlId, "playback_start", loop ? { audio_url: url, loop: "infinity" } : { audio_url: url }),
    stopPlayback: () => act(s.callControlId, "playback_stop"),
    speak: (text) => act(s.callControlId, "speak", { payload: text, voice: "female", language: "en-US" }),
    sendDtmf: (digits) => act(s.callControlId, "send_dtmf", { digits, duration_millis: 250 }),
    coldTransfer: ({ to, from }) => act(s.callControlId, "transfer", { to, from: from || undefined, timeout_secs: 30 }),
    startStream: (token) => act(s.callControlId, "streaming_start", {
      stream_url: cfg.publicBase.replace(/^https:/, "wss:") + PHONE_STREAM_PREFIX + token,
      stream_track: "inbound_track",
      stream_bidirectional_mode: "rtp",
      stream_bidirectional_codec: "PCMU",
    }),
    dialLeg: async ({ to, from, timeoutSecs }) => {
      const dial = await telnyx("POST", "/calls", {
        connection_id: cfg.connectionId,
        to,
        from,
        timeout_secs: timeoutSecs,
        time_limit_secs: cfg.maxSeconds,
        answering_machine_detection: "detect",
        webhook_url: cfg.publicBase + PHONE_EVENTS_PATH,
        webhook_url_method: "POST",
        client_state: Buffer.from(JSON.stringify({ ov: s.callId, leg: "transfer" })).toString("base64"),
      }, o);
      const legId = dial?.data?.data?.call_control_id;
      return { ok: Boolean(dial.ok && legId), legId: legId ? String(legId) : "", error: dial.ok ? "" : telnyxError(dial.data) };
    },
    hangupLeg: (legId) => act(legId, "hangup"),
    speakOnLeg: (legId, text) => act(legId, "speak", { payload: text, voice: "female", language: "en-US" }),
    gatherOnLeg: (legId, text) => act(legId, "gather_using_speak", { payload: text, voice: "female", language: "en-US", minimum_digits: 1, maximum_digits: 1, timeout_millis: 8000, valid_digits: "1" }),
    bridge: (legId) => act(s.callControlId, "bridge", { call_control_id: legId }),
  };
}

/** OTOVOICE_PHONE_TRANSPORT=freeswitch|telnyx (default telnyx). FreeSWITCH falls back to Telnyx when not ready. */
export function activeTransport(deps = {}) {
  if (deps.transport) return deps.transport;
  if (fsPhone.phoneTransport(deps.env) !== "freeswitch") return "telnyx";
  return (deps.fsReady || fsPhone.fsReady)() ? "freeswitch" : "telnyx";
}

async function forwardPrepare(body, fetchImpl = fetch) {
  const res = await fetchImpl(engineBaseUrl() + "/api/phone/prepare", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data };
}

function reportUrl(path = PHONE_REPORT_PATH) {
  const port = Number(process.env.PORT || 5000);
  return "http://127.0.0.1:" + port + path;
}

/** Ownership-checked caller ID: an active number on this user's account (explicit, agent default, or first). */
export async function resolveCallerId({ userId, requested = "", agent = null, PhoneModel = PhoneNumber }) {
  const owned = await PhoneModel.find({ userId, status: "active", isActive: { $ne: false } }).select("phoneNumber").lean();
  const list = owned.map((n) => String(n.phoneNumber || "")).filter(Boolean);
  const want = toE164(requested) || toE164(agent?.callerId || "");
  if (want) return list.includes(want) ? want : "";
  return list.find((n) => isNanp(n)) || "";
}

/**
 * Place a real call from an OTO Voice agent.
 * mode: "test" (Call my phone; free in test mode, daily cap) | "outbound" (API/campaign; wallet-gated).
 */
export async function startPhoneCall({
  userId,
  agentId,
  toNumber,
  fromNumber = "",
  timezone = "",
  variables = {},
  kind = "test",
  campaignId = null,
  campaignLeadId = null,
} = {}, deps = {}) {
  const cfg = deps.config || phoneConfig();
  if (!cfg.enabled) return { ok: false, status: 503, error: "phone_calls_not_configured", detail: phoneStatus().reason };
  const Agent = deps.OtoVoiceAgent || OtoVoiceAgent;
  const Call = deps.OtoVoiceCall || OtoVoiceCall;
  const Wallet = deps.OtoVoiceWallet || OtoVoiceWallet;
  const Contact = deps.OtoVoiceContact || OtoVoiceContact;
  const fetchImpl = deps.fetchImpl || fetch;

  const to = toE164(toNumber);
  if (!to) return { ok: false, status: 400, error: "invalid_to_number" };
  if (!isNanp(to)) return { ok: false, status: 400, error: "us_canada_only" };
  if (!/^[a-f0-9]{24}$/i.test(String(agentId || ""))) return { ok: false, status: 400, error: "agent_required" };
  const draft = await Agent.findOne({ _id: agentId, userId }).lean();
  if (!draft) return { ok: false, status: 404, error: "agent_not_found" };
  const agent = liveAgent(draft, { ab: kind !== "test", rng: deps.rng });

  const from = await resolveCallerId({ userId, requested: fromNumber, agent, PhoneModel: deps.PhoneNumber || PhoneNumber });
  if (!from) return { ok: false, status: 400, error: fromNumber ? "caller_id_not_owned" : "no_number_on_account" };

  const dnc = await Contact.findOne({ userId, phone: { $in: [to, to.replace(/^\+1/, "")] }, dnc: true }).lean();
  if (dnc) return { ok: false, status: 409, error: "number_on_dnc" };

  const now = Date.now();
  const live = await Call.countDocuments({
    userId,
    mode: { $in: ["phone_outbound", "phone_inbound"] },
    status: { $in: ["queued", "ringing", "active"] },
    startedAt: { $gte: new Date(now - 60 * 60 * 1000) },
  });
  if (live >= cfg.maxConcurrent) return { ok: false, status: 429, error: "concurrency_limit", limit: cfg.maxConcurrent };

  const wallet = await Wallet.findOne({ userId }).lean();
  const testMode = isTestModeEnabled(wallet);
  const free = kind === "test" && testMode;
  if (free) {
    const today = await Call.countDocuments({ userId, testCall: true, startedAt: { $gte: new Date(now - 24 * 60 * 60 * 1000) } });
    if (today >= cfg.testCallsPerDay) return { ok: false, status: 429, error: "daily_test_call_limit", limit: cfg.testCallsPerDay };
  } else {
    const gate = preCallCheck(wallet, voiceTierFor(agent, null));
    if (!gate.allowed) return { ok: false, status: 402, error: gate.reason, blocked: true, balanceUsd: gate.balanceUsd, requiredUsd: gate.requiredUsd, message: gate.message, topUpUrl: gate.topUpUrl };
  }

  const health = await (deps.engineHealth || engineHealth)({ force: true });
  if (!health.healthy) return { ok: false, status: 503, error: "engine_down" };
  const transport = activeTransport(deps);
  if (fsPhone.phoneTransport(deps.env) === "freeswitch" && transport !== "freeswitch") console.warn("[OtoVoice Phone] FreeSWITCH not ready; this call uses Telnyx Call Control");

  const tz = resolveCallTimezone(agent, String(timezone || ""));
  const liveData = await (deps.prepareLive || prepareEngineLiveData)({ agent, userId, timezone: tz });
  const sessionCfg = await addCallerContext(phoneSessionConfig(agent, buildEngineSessionConfig({ agent, variables: variables && typeof variables === "object" ? variables : {}, timezone: tz, messages: [], live: liveData }), cfg), { agent, userId, phone: to, inbound: false }, deps);

  const call = await Call.create({
    userId,
    agentId: agent._id,
    agentName: agent.name,
    agentVersion: Number(agent.publishedVersion || agent.version || 0),
    ...(agent.abVariant ? { abVariant: agent.abVariant } : {}),
    mode: "phone_outbound",
    direction: "outbound",
    status: "queued",
    testCall: free,
    toNumber: to,
    fromNumber: from,
    callerPhone: to,
    campaignId,
    campaignLeadId,
    startedAt: new Date(),
    carrier: { provider: transport },
  });
  const callId = String(call._id);
  const tenantGate = await tryAcquireTenantLine({ userId, callId, Wallet, Call });
  if (!tenantGate.ok) {
    await Call.findByIdAndUpdate(callId, { status: "busy", endedAt: new Date(), endReason: "concurrency_limit_hit", concurrencyLimitHit: true });
    return { ok: false, status: 429, error: "concurrency_limit", event: "concurrency_limit_hit", limit: tenantGate.max, active: tenantGate.active, message: BUSY_CALLBACK_MESSAGE, callId };
  }
  const token = crypto.randomBytes(32).toString("hex");
  const reportToken = crypto.randomBytes(32).toString("hex");

  const prep = await (deps.forwardPrepare || forwardPrepare)({
    token,
    config: sessionCfg,
    meta: { sessionId: callId, callbackUrl: reportUrl(), callbackToken: reportToken, actionUrl: reportUrl(PHONE_ACTION_PATH) },
  }, fetchImpl).catch(() => ({ status: 502, data: null }));
  if (prep.status !== 200 || !prep.data?.ok) {
    releaseSlot(userId, callId);
    await Call.findByIdAndUpdate(callId, { status: "failed", endedAt: new Date(), endReason: prep.data?.error || "engine_unreachable" });
    return { ok: false, status: 503, error: prep.data?.error || "engine_unreachable", callId };
  }

  prune();
  const session = { sessionCfg, token, reportToken, callId, userId: String(userId), agent, ourNumber: from, remoteNumber: to, integration: liveData.integration || null, free, createdAt: now, callControlId: "", reported: false, hungUp: false, answeredAt: 0, endedAt: 0, report: null, settled: false, carrier: transport, amdEnabled: Boolean(agent.amdEnabled) };
  sessions.set(token, session);

  if (transport === "freeswitch") {
    // Self-hosted FreeSWITCH over the Telnyx SIP trunk (no Call Control). Answering-machine detection runs on the media.
    const fsd = await (deps.fsDial || fsPhone.fsDial)(session, { to, from, maxSeconds: cfg.maxSeconds }, deps).catch((err) => ({ ok: false, error: err.message }));
    if (!fsd.ok) {
      sessions.delete(token);
      releaseSlot(userId, callId);
      await Call.findByIdAndUpdate(callId, { status: "failed", endedAt: new Date(), endReason: "carrier_rejected: " + String(fsd.error || "freeswitch").slice(0, 120) });
      console.warn("[OtoVoice Phone] FreeSWITCH dial rejected reason=" + fsd.error);
      return { ok: false, status: 502, error: "carrier_rejected", detail: fsd.error, callId };
    }
    session.callControlId = fsd.uuid;
    byCallControl.set(session.callControlId, token);
    await Call.findByIdAndUpdate(callId, { status: "ringing", "carrier.callControlId": fsd.uuid });
    console.log("[OtoVoice Phone] dialing (freeswitch) callId=" + callId + " agent=" + agent._id + " test=" + free + " tts=" + sessionCfg.ttsProvider);
    return { ok: true, status: 200, callId, toNumber: to, fromNumber: from, agentName: agent.name, testCall: free, transport };
  }

  // Branded caller name: the CNAM listing covers US carriers; from_display_name covers Canada / SIP display.
  const branded = await Promise.resolve((deps.OtoVoiceNumber || OtoVoiceNumber).findOne?.({ phoneNumber: from, userId, status: "active" })?.select?.("callerName")?.lean?.()).catch(() => null);
  const dial = await telnyx("POST", "/calls", {
    connection_id: cfg.connectionId,
    to,
    from,
    ...(branded?.callerName ? { from_display_name: String(branded.callerName).slice(0, 15) } : {}),
    timeout_secs: 40,
    time_limit_secs: cfg.maxSeconds,
    stream_url: cfg.publicBase.replace(/^https:/, "wss:") + PHONE_STREAM_PREFIX + token,
    stream_track: "inbound_track",
    stream_bidirectional_mode: "rtp",
    stream_bidirectional_codec: "PCMU",
    webhook_url: cfg.publicBase + PHONE_EVENTS_PATH,
    webhook_url_method: "POST",
    client_state: Buffer.from(JSON.stringify({ ov: callId })).toString("base64"),
    // Answering-machine detection runs on test calls too, so voicemail drop can be verified from the Test Lab.
    ...amdDialParams(agent),
  }, { apiKey: cfg.apiKey, fetchImpl }).catch((err) => ({ ok: false, status: 0, data: { errors: [{ detail: err.message }] } }));

  if (!dial.ok || !dial.data?.data?.call_control_id) {
    sessions.delete(token);
    releaseSlot(userId, callId);
    const reason = telnyxError(dial.data);
    await Call.findByIdAndUpdate(callId, { status: "failed", endedAt: new Date(), endReason: "carrier_rejected: " + reason });
    console.warn("[OtoVoice Phone] dial rejected status=" + dial.status + " reason=" + reason);
    return { ok: false, status: 502, error: "carrier_rejected", detail: reason, callId };
  }
  session.callControlId = String(dial.data.data.call_control_id);
  byCallControl.set(session.callControlId, token);
  await Call.findByIdAndUpdate(callId, { status: "ringing", "carrier.callControlId": session.callControlId });
  console.log("[OtoVoice Phone] dialing callId=" + callId + " agent=" + agent._id + " test=" + free + " tts=" + sessionCfg.ttsProvider);
  return { ok: true, status: 200, callId, toNumber: to, fromNumber: from, agentName: agent.name, testCall: free };
}

export async function hangupPhoneCall({ userId, callId }, deps = {}) {
  const cfg = deps.config || phoneConfig();
  const s = [...sessions.values()].find((x) => x.callId === String(callId) && x.userId === String(userId));
  if (!s || !s.callControlId) return { ok: false, status: 404, error: "call_not_live" };
  const r = await callOps(s, { ...deps, config: cfg }).hangup();
  return { ok: r.ok || r.status === 422, status: 200 };
}

const GUARD_MARGIN_SECONDS = 3;
const GUARD_MAX_INTERVAL_MS = 15000;

/** Zero-bleed guard for billable live calls: hang up just before talk time exceeds what plan minutes + wallet cover. */
export function startBillingGuard(s, deps = {}) {
  if (!s || s.free || s.guardTimer || s.hungUp) return;
  const Wallet = deps.OtoVoiceWallet || OtoVoiceWallet;
  const tier = voiceTierFor(s.agent, s.integration);
  const tick = async () => {
    s.guardTimer = null;
    if (s.hungUp || s.settled) return;
    const wallet = await Wallet.findOne({ userId: s.userId }).lean();
    const limit = affordableSeconds(wallet, tier);
    const elapsed = (Date.now() - (s.answeredAt || Date.now())) / 1000;
    const left = limit - GUARD_MARGIN_SECONDS - elapsed;
    if (left <= 0) {
      s.endReasonOverride = "wallet_exhausted";
      console.log("[OtoVoice Phone] billing guard hangup callId=" + s.callId + " limitSec=" + limit + " tier=" + tier);
      if (s.callControlId) {
        await callOps(s, deps).hangup().catch(() => {});
      }
      return;
    }
    s.guardTimer = setTimeout(() => tick().catch(() => {}), Math.max(1000, Math.min(GUARD_MAX_INTERVAL_MS, left * 1000)));
    s.guardTimer.unref?.();
  };
  s.guardTimer = setTimeout(() => tick().catch(() => {}), 0);
  s.guardTimer.unref?.();
}

export function stopBillingGuard(s) {
  if (s?.guardTimer) clearTimeout(s.guardTimer);
  if (s) s.guardTimer = null;
}

async function maybeSettle(s, deps = {}) {
  if (s.settled || !s.hungUp) return;
  if (!s.reported && Date.now() - s.endedAt < 8000) return; // give the engine report a moment
  s.settled = true;
  sessions.delete(s.token);
  if (s.callControlId) byCallControl.delete(s.callControlId);
  releaseSlot(s.userId, s.callId);
  const Call = deps.OtoVoiceCall || OtoVoiceCall;
  const answered = s.answeredAt > 0;
  const seconds = answered ? Math.max(0, Math.round((s.endedAt - s.answeredAt) / 1000)) : 0;
  if (s.transfer?.legCcid) transferLegs.delete(s.transfer.legCcid);
  if (s.transfer?.timer) clearTimeout(s.transfer.timer);
  const transcript = [...(s.priorReports || []).flatMap((r) => r?.transcript || []), ...(s.report?.transcript || [])].slice(0, 400)
    .filter((t) => t && (t.role === "user" || t.role === "assistant") && String(t.text || "").trim())
    .map((t) => ({ role: t.role, text: String(t.text).slice(0, 2000), ts: new Date(Number(t.ts) || Date.now()) }));
  if (!answered) {
    const status = /busy/i.test(s.hangupCause) ? "busy" : /timeout|no_answer|originator_cancel|unallocated/i.test(s.hangupCause) ? "no_answer" : "failed";
    await Call.findByIdAndUpdate(s.callId, { status, endedAt: new Date(s.endedAt), endReason: s.hangupCause || status, "carrier.hangupCause": s.hangupCause });
    import("../followups/followups.js").then((m) => m.runPostCallFollowups({ callId: s.callId, userId: s.userId, agentId: s.agent?._id })).catch(() => {});
    return;
  }
  const timings = [...(s.priorReports || []).flatMap((r) => r?.timings || []), ...(s.report?.timings || [])].filter((t) => t && typeof t === "object").slice(0, 200);
  const ttfas = timings.map((t) => Number(t.ttfaMs)).filter((n) => n > 0);
  const avg = ttfas.length ? Math.round(ttfas.reduce((a, b) => a + b, 0) / ttfas.length) : undefined;
  await Call.findByIdAndUpdate(s.callId, {
    endReason: s.endReasonOverride || s.hangupCause || "hangup",
    "carrier.hangupCause": s.hangupCause,
    turnLatencies: timings.map((t, i) => ({ turn: i + 1, totalTurnLatencyMs: Number(t.ttfaMs) || undefined, ts: new Date() })),
  });
  const owner = s.originAgent || s.agent;
  const tiers = [owner, ...(s.handoffAgents || [])].filter(Boolean).map((a) => voiceTierFor(a, s.integration));
  try {
    const settled = await (deps.settle || settleAndAnalyzeCall)({
      callId: s.callId,
      userId: s.userId,
      agentId: owner?._id,
      ...(s.handoffAgents?.length ? { tier: tiers.includes("cartesia") ? "cartesia" : "standard" } : {}),
      mode: s.free ? "phone_test" : s.inbound ? "phone_inbound" : "phone_outbound",
      rawDurationSeconds: seconds,
      transcript,
      toolCalls: (s.toolCalls || []).slice(0, 50),
      latencies: avg ? { totalTurnLatencyMs: avg, totalMs: avg } : {},
      integration: s.integration,
      forcedOutcome: s.forcedOutcome || null,
      complianceAgent: owner || null,
      contactPhone: s.inbound ? s.callerNumber : s.remoteNumber,
      liveAgent: owner || null,
    });
    if (!deps.skipWebhook) {
      // Post-call analysis runs in the background: wait (max ~30 s) so the webhook carries summary + extracted fields.
      (async () => {
        let call = null;
        for (let i = 0; i < 10; i += 1) {
          await new Promise((r) => setTimeout(r, 3000));
          call = await Call.findById(s.callId).lean();
          if (call?.summary || (call?.outcome && !["neutral", "unknown"].includes(call.outcome))) break;
        }
        if (call) await dispatchCallWebhook({ userId: s.userId, call, agent: owner });
      })().catch(() => {});
    }
    console.log("[OtoVoice Phone] settled callId=" + s.callId + " seconds=" + seconds + " billedMin=" + settled.billedMinutes + " turns=" + timings.length);
  } catch (err) {
    console.warn("[OtoVoice Phone] settle failed: " + err.message);
  }
}

/**
 * Answering-machine detection result. On a machine the agent is muted at once (media stream stopped) so it
 * never talks over the greeting; then either hang up or wait for the beep and drop the voicemail.
 */
export async function onMachineDetection(s, result, deps = {}) {
  const Call = deps.OtoVoiceCall || OtoVoiceCall;
  const ops = callOps(s, deps);
  await Call.findByIdAndUpdate(s.callId, { "carrier.amdResult": result });
  if (!isMachineResult(result) || s.voicemail?.detected) return;
  const action = String(result).toLowerCase() === "fax_detected" ? "hangup" : voicemailAction(s.agent);
  s.voicemail = { detected: true, action, left: false, leaving: false, via: "", beep: "" };
  s.forcedOutcome = "voicemail";
  await Call.findByIdAndUpdate(s.callId, { outcome: "voicemail", voicemail: { detected: true, action, left: false, result, at: new Date() } });
  await ops.muteForVoicemail(action).catch(() => {});
  if (action === "hangup") {
    s.endReasonOverride = "voicemail_hangup";
    await ops.hangup();
    return;
  }
  // Render (or fetch the cached) voicemail audio while the greeting plays.
  s.voicemail.audio = (deps.prepareVoicemail || prepareVoicemailAudio)({ agent: s.agent, userId: s.userId }).catch((err) => {
    console.warn("[OtoVoice Phone] voicemail audio render failed: " + err.message);
    return "";
  });
  // No beep event (long greeting, no beep): leave the message anyway after a while.
  s.voicemail.timer = setTimeout(() => leaveVoicemail(s, "timeout", deps).catch(() => {}), deps.voicemailTimeoutMs ?? 25000);
  s.voicemail.timer.unref?.();
}

/** Beep heard (or greeting over / timed out): play the recording or agent-voice message, else carrier TTS. */
export async function leaveVoicemail(s, beepResult, deps = {}) {
  const v = s.voicemail;
  if (!v?.detected || v.action === "hangup" || v.leaving || v.left || s.hungUp) return;
  if (v.timer) clearTimeout(v.timer);
  v.leaving = true;
  v.beep = String(beepResult || "");
  const Call = deps.OtoVoiceCall || OtoVoiceCall;
  const ops = callOps(s, deps);
  const url = await Promise.race([v.audio || Promise.resolve(""), new Promise((r) => setTimeout(() => r(""), deps.voicemailRenderWaitMs ?? 6000))]);
  let ok = false;
  if (url) {
    const r = await ops.playUrl(url).catch(() => ({ ok: false }));
    ok = Boolean(r.ok);
    if (ok) v.via = v.action === "leave_audio" ? "recording" : "agent_voice";
  }
  const text = String(s.agent?.voicemailMessage || "").trim();
  if (!ok && text) {
    const r = await ops.speak(text.slice(0, 600)).catch(() => ({ ok: false }));
    ok = Boolean(r.ok);
    if (ok) v.via = s.carrier === "freeswitch" ? "agent_voice" : "carrier_tts";
  }
  await Call.findByIdAndUpdate(s.callId, { "voicemail.beep": v.beep, "voicemail.via": v.via }).catch(() => {});
  if (!ok) {
    v.leaving = false;
    s.endReasonOverride = "voicemail_drop_failed";
    await ops.hangup().catch(() => {});
  }
}

/** POST /api/otovoice-phone/webhooks/telnyx — signed Call Control events for the AI connection only. */
export async function handlePhoneEvent(req, res, deps = {}) {
  const v = (deps.verify || verifyTelnyxSignature)({
    rawBody: req.rawBody,
    signature: req.get?.("telnyx-signature-ed25519") || req.headers?.["telnyx-signature-ed25519"],
    timestamp: req.get?.("telnyx-timestamp") || req.headers?.["telnyx-timestamp"],
  });
  if (!v.ok) return res.status(401).json({ error: "invalid_signature" });
  res.status(200).json({ ok: true });
  await processCallEvent(req.body?.data || {}, deps);
}

/**
 * One call state machine for both carriers: Telnyx webhooks (above) and FreeSWITCH ESL events translated by
 * fsPhone.js into the same shapes (call.answered, call.hangup, call.playback.ended, call.speak.ended,
 * call.machine.detection.ended, call.machine.greeting.ended).
 */
export async function processCallEvent(ev, deps = {}) {
  const p = ev.payload || {};
  if (ev.event_type === "call.initiated" && p.direction === "incoming") {
    await answerInboundCall(p, deps).catch((err) => console.warn("[OtoVoice Phone] inbound error: " + err.message));
    return;
  }
  const legToken = transferLegs.get(String(p.call_control_id || ""));
  if (legToken) {
    const owner = sessions.get(legToken);
    if (owner) await onTransferLegEvent(owner, ev, deps).catch((err) => console.warn("[OtoVoice Phone] transfer leg error " + ev.event_type + ": " + err.message));
    return;
  }
  const token = byCallControl.get(String(p.call_control_id || ""));
  const s = token ? sessions.get(token) : null;
  if (!s) return;
  const Call = deps.OtoVoiceCall || OtoVoiceCall;
  const at = Date.parse(ev.occurred_at || "") || Date.now();
  try {
    if (ev.event_type === "call.answered") {
      s.answeredAt = at;
      await Call.findByIdAndUpdate(s.callId, { status: "active", "carrier.answeredAt": new Date(at) });
      if (!deps.skipBillingGuard) startBillingGuard(s, deps);
    } else if (ev.event_type === "call.machine.detection.ended" || ev.event_type === "call.machine.premium.detection.ended") {
      await onMachineDetection(s, String(p.result || ""), deps);
    } else if (ev.event_type === "call.machine.greeting.ended" || ev.event_type === "call.machine.premium.greeting.ended") {
      await leaveVoicemail(s, String(p.result || "ended"), deps);
    } else if (ev.event_type === "call.speak.ended" && s.hangupAfterSpeak) {
      await callOps(s, deps).hangup();
    } else if ((ev.event_type === "call.playback.ended" || ev.event_type === "call.speak.ended") && s.voicemail?.leaving) {
      s.voicemail.leaving = false;
      s.voicemail.left = true;
      s.endReasonOverride = "voicemail_left";
      await Call.findByIdAndUpdate(s.callId, { "voicemail.left": true, "voicemail.via": s.voicemail.via || "" }).catch(() => {});
      await callOps(s, deps).hangup();
    } else if (ev.event_type === "call.hangup") {
      s.hungUp = true;
      if (s.voicemail?.timer) clearTimeout(s.voicemail.timer);
      if (s.transfer?.legCcid && !["bridged"].includes(s.transfer.status) && !s.transfer.fallbackDone) {
        // Caller gave up while the human leg was ringing / being briefed: drop that leg too.
        s.transfer.fallbackDone = true;
        s.transfer.status = "caller_hung_up";
        if (s.transfer.timer) clearTimeout(s.transfer.timer);
        await callOps(s, deps).hangupLeg(s.transfer.legCcid).catch(() => {});
        await Call.findByIdAndUpdate(s.callId, { transfer: publicTransfer(s.transfer) }).catch(() => {});
      }
      stopBillingGuard(s);
      s.endedAt = at;
      s.hangupCause = String(p.hangup_cause || "");
      await maybeSettle(s, deps);
      if (!s.settled) setTimeout(() => maybeSettle(s, deps).catch(() => {}), 9000).unref?.();
    }
  } catch (err) {
    console.warn("[OtoVoice Phone] event error " + ev.event_type + ": " + err.message);
  }
}

/**
 * Inbound: a number pointed at the AI Call Control connection rings here. Answer only when the number is
 * active on an account AND routed to one of that account's agents (inbound/both, enabled); else reject.
 */
export async function answerInboundCall(p, deps = {}) {
  const cfg = deps.config || phoneConfig();
  const ccid = String(p.call_control_id || "");
  const viaFs = p.carrier === "freeswitch";
  // FreeSWITCH inbound arrives only for numbers listed in the generated AI-DID dialplan (see fsPhone.syncInboundDids).
  if (!ccid || (viaFs ? !fsPhone.isUuid(ccid) : !cfg.enabled || String(p.connection_id || "") !== cfg.connectionId)) return;
  const Call = deps.OtoVoiceCall || OtoVoiceCall;
  const reject = (cause) => (viaFs
    ? (deps.fsReject || fsPhone.fsReject)(ccid, cause).catch(() => {})
    : telnyx("POST", "/calls/" + encodeURIComponent(ccid) + "/actions/reject", { cause }, { apiKey: cfg.apiKey, fetchImpl: deps.fetchImpl }).catch(() => {}));
  // BYO SIP: a SIP URI on our AI app's subdomain routes straight to the agent that owns it. Checked BEFORE toE164,
  // because the random SIP user contains digits that could otherwise look like a phone number. (Telnyx path only.)
  const sipUser = viaFs ? "" : sipUserFromTo(p.to, deps.env);
  let to, from, userId, integration, draft, transferFrom = "";
  if (sipUser) {
    draft = await (deps.OtoVoiceAgent || OtoVoiceAgent).findOne({ "sipUri.user": sipUser, "sipUri.enabled": true }).lean();
    if (!draft || draft.active === false) return reject("CALL_REJECTED");
    if (!allowSipCall(String(draft._id), draft.sipUri?.callsPerHour || 30)) return reject("USER_BUSY");
    userId = String(draft.userId);
    to = "sip:" + sipUser;
    from = sipCaller(p.from, toE164);
    integration = await (deps.OtoVoiceIntegration || OtoVoiceIntegration).findOne({ userId }).lean();
    // Transfers from a SIP call need a real caller ID: use one of the owner's active numbers when there is one.
    try {
      const q = (deps.PhoneNumber || PhoneNumber).findOne({ userId: draft.userId, status: "active", isActive: { $ne: false } });
      const own = await (q?.select ? q.select("phoneNumber").lean() : q?.lean ? q.lean() : q);
      transferFrom = own?.phoneNumber || "";
    } catch {
      transferFrom = "";
    }
  } else {
    to = toE164(p.to);
    from = toE164(p.from) || String(p.from || "").slice(0, 32);
    const num = await (deps.PhoneNumber || PhoneNumber).findOne({ phoneNumber: to, status: "active", isActive: { $ne: false } }).lean();
    if (!num) return reject("CALL_REJECTED");
    userId = String(num.userId);
    integration = await (deps.OtoVoiceIntegration || OtoVoiceIntegration).findOne({ userId }).lean();
    const route = (integration?.numberRoutes || []).find((r) => r.phoneNumber === to && r.enabled !== false && r.agentId && ["inbound", "both"].includes(r.direction || "both"));
    if (!route) return reject("CALL_REJECTED");
    draft = await (deps.OtoVoiceAgent || OtoVoiceAgent).findOne({ _id: route.agentId, userId }).lean();
    if (!draft) return reject("CALL_REJECTED");
  }
  const agent = liveAgent(draft, { ab: true, rng: deps.rng });
  const wallet = await (deps.OtoVoiceWallet || OtoVoiceWallet).findOne({ userId }).lean();
  const free = isTestModeEnabled(wallet);
  if (!free && !preCallCheck(wallet, voiceTierFor(agent, integration)).allowed) return reject("USER_BUSY");
  const health = await (deps.engineHealth || engineHealth)({ force: true });
  if (!health.healthy) return reject("USER_BUSY");
  const inboundGate = await tryAcquireTenantLine({ userId, Wallet: deps.OtoVoiceWallet || OtoVoiceWallet, Call });
  if (!inboundGate.ok) {
    await Call.create({
      userId, agentId: agent._id, agentName: agent.name, mode: "phone_inbound", direction: "inbound",
      status: "busy", callerPhone: from, fromNumber: from, toNumber: to, startedAt: new Date(), endedAt: new Date(),
      endReason: "concurrency_limit_hit", concurrencyLimitHit: true, outcome: "callback",
    }).catch(() => {});
    const speakBusy = viaFs ? null : telnyx("POST", "/calls/" + encodeURIComponent(ccid) + "/actions/answer", {}, { apiKey: cfg.apiKey, fetchImpl: deps.fetchImpl });
    if (speakBusy) {
      await speakBusy.catch(() => {});
      await telnyx("POST", "/calls/" + encodeURIComponent(ccid) + "/actions/speak", { payload: BUSY_CALLBACK_MESSAGE, voice: "female", language: "en-US" }, { apiKey: cfg.apiKey, fetchImpl: deps.fetchImpl }).catch(() => {});
      setTimeout(() => telnyx("POST", "/calls/" + encodeURIComponent(ccid) + "/actions/hangup", {}, { apiKey: cfg.apiKey, fetchImpl: deps.fetchImpl }).catch(() => {}), 8000).unref?.();
    } else {
      await reject("USER_BUSY");
    }
    return;
  }

  const tz = resolveCallTimezone(agent, "");
  const liveData = await (deps.prepareLive || prepareEngineLiveData)({ agent, userId, timezone: tz });
  const sessionCfg = await addCallerContext(phoneSessionConfig(agent, buildEngineSessionConfig({ agent, variables: { caller_phone: from }, timezone: tz, messages: [], live: liveData }), cfg), { agent, userId, phone: from, inbound: true }, deps);
  const call = await Call.create({
    userId, agentId: agent._id, agentName: agent.name, agentVersion: Number(agent.publishedVersion || 0), ...(agent.abVariant ? { abVariant: agent.abVariant } : {}),
    mode: "phone_inbound", direction: "inbound", status: "ringing",
    testCall: free, toNumber: to, fromNumber: from, callerPhone: from, startedAt: new Date(),
    carrier: viaFs ? { provider: "freeswitch", callControlId: ccid } : { provider: "telnyx", callControlId: ccid, ...(sipUser ? { channel: "sip" } : {}) },
  });
  const callId = String(call._id);
  const inboundSlot = await tryAcquireTenantLine({ userId, callId, Wallet: deps.OtoVoiceWallet || OtoVoiceWallet, Call });
  if (!inboundSlot.ok) {
    await Call.findByIdAndUpdate(callId, { status: "busy", endedAt: new Date(), endReason: "concurrency_limit_hit", concurrencyLimitHit: true });
    return reject("USER_BUSY");
  }
  const token = crypto.randomBytes(32).toString("hex");
  const reportToken = crypto.randomBytes(32).toString("hex");
  const prep = await (deps.forwardPrepare || forwardPrepare)({ token, config: sessionCfg, meta: { sessionId: callId, callbackUrl: reportUrl(), callbackToken: reportToken, actionUrl: reportUrl(PHONE_ACTION_PATH) } }, deps.fetchImpl || fetch)
    .catch(() => ({ status: 502, data: null }));
  if (prep.status !== 200 || !prep.data?.ok) {
    releaseSlot(userId, callId);
    await Call.findByIdAndUpdate(callId, { status: "failed", endedAt: new Date(), endReason: "engine_unavailable" });
    return reject("USER_BUSY");
  }
  prune();
  const s = { sessionCfg, callerNumber: from, token, reportToken, callId, userId, agent, ourNumber: to, integration: liveData.integration || null, free, createdAt: Date.now(), callControlId: ccid, reported: false, hungUp: false, answeredAt: 0, endedAt: 0, report: null, settled: false, inbound: true, carrier: viaFs ? "freeswitch" : "telnyx", ...(sipUser ? { sip: true, transferFrom } : {}) };
  sessions.set(token, s);
  byCallControl.set(ccid, token);
  if (viaFs) {
    const ok = await (deps.fsAnswer || fsPhone.fsAnswerToStream)(s, { maxSeconds: cfg.maxSeconds, env: deps.env }).catch(() => ({ ok: false }));
    if (!ok.ok) {
      sessions.delete(token);
      byCallControl.delete(ccid);
      releaseSlot(userId, callId);
      await Call.findByIdAndUpdate(callId, { status: "failed", endedAt: new Date(), endReason: "answer_failed: freeswitch" });
      await reject("NORMAL_TEMPORARY_FAILURE");
      return;
    }
    console.log("[OtoVoice Phone] inbound answered (freeswitch) callId=" + callId + " agent=" + agent._id);
    return;
  }
  const ans = await telnyx("POST", "/calls/" + encodeURIComponent(ccid) + "/actions/answer", {
    stream_url: cfg.publicBase.replace(/^https:/, "wss:") + PHONE_STREAM_PREFIX + token,
    stream_track: "inbound_track",
    stream_bidirectional_mode: "rtp",
    stream_bidirectional_codec: "PCMU",
    time_limit_secs: cfg.maxSeconds,
  }, { apiKey: cfg.apiKey, fetchImpl: deps.fetchImpl });
  if (!ans.ok) {
    sessions.delete(token);
    byCallControl.delete(ccid);
    releaseSlot(userId, callId);
    await Call.findByIdAndUpdate(callId, { status: "failed", endedAt: new Date(), endReason: "answer_failed: " + telnyxError(ans.data) });
    return;
  }
  console.log("[OtoVoice Phone] inbound answered callId=" + callId + " agent=" + agent._id);
}

/** POST /api/otovoice-engine-internal/phone-report — engine's transcript + timings, loopback + one-time token. */
export async function handlePhoneReport(req, res, deps = {}) {
  const addr = String(req.socket?.remoteAddress || "");
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(addr) || req.headers["x-forwarded-for"] || req.headers["x-real-ip"]) {
    return res.status(404).end();
  }
  const body = req.body || {};
  const s = [...sessions.values()].find((x) => x.callId === String(body.sessionId || ""));
  const given = Buffer.from(String(body.token || ""));
  // A warm-transfer fallback restarts the agent on a new engine session; the first session's report may land late.
  const prevIdx = (s?.prevReportTokens || []).findIndex((t) => t.length === given.length && crypto.timingSafeEqual(Buffer.from(t), given));
  if (s && prevIdx >= 0) {
    s.prevReportTokens.splice(prevIdx, 1);
    (s.priorReports ||= []).push({ transcript: Array.isArray(body.transcript) ? body.transcript : [], timings: Array.isArray(body.timings) ? body.timings : [] });
    return res.json({ ok: true });
  }
  const want = Buffer.from(s?.reportToken || "");
  if (!s || s.reported || !want.length || given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
    return res.status(403).json({ error: "invalid_session" });
  }
  s.reported = true;
  s.report = { transcript: Array.isArray(body.transcript) ? body.transcript : [], timings: Array.isArray(body.timings) ? body.timings : [] };
  res.json({ ok: true });
  // The agent was stopped on purpose (voicemail drop in progress, warm/cold transfer dialing or bridged): keep the call.
  const agentStopped = Boolean(s.voicemail?.detected) || Boolean(s.transfer && (s.transfer.status === "bridged" || !s.transfer.fallbackDone));
  if (!s.hungUp && s.callControlId && !agentStopped) {
    // Engine ended the conversation (goodbye / idle / max length): end the carrier leg too.
    s.hungUp = true;
    s.endedAt = Date.now();
    s.hangupCause = "agent_ended";
    callOps(s, deps).hangup().catch(() => {});
  }
  await maybeSettle(s, deps);
}

/**
 * POST /api/otovoice-engine-internal/phone-action — the agent's own tools on a live phone call:
 * end_call (hang up after the goodbye plays) and transfer_call (to the agent's configured human number).
 */
// ---------------------------------------------------------------------------------------------------------
// Live warm transfer: hold the caller, dial the human, brief (whisper) them with the AI's summary, then bridge.
// Nobody answers (no answer, busy, voicemail, 45 s) -> the AI comes back to take a message, or ends politely.
// ---------------------------------------------------------------------------------------------------------
export function holdAudioUrl(env = process.env) {
  const own = String(env.OTOVOICE_HOLD_AUDIO_URL || "").trim();
  if (/^https:\/\//.test(own)) return own;
  return phoneConfig(env).publicBase + "/otovoice-assets/hold.mp3";
}

export function publicTransfer(t) {
  if (!t) return null;
  const { timer, legCcid, fallbackDone, ...rest } = t;
  return { ...rest, ...(legCcid ? { legCallControlId: legCcid } : {}) };
}

export function whisperText(s) {
  const t = s.transfer || {};
  const custom = String(s.agent?.transferWhisper || "").trim();
  const name = String(s.callerName || "").trim();
  if (s.agent?.transferMode === "warm_whisper" || t.mode === "warm_whisper") {
    const who = name || (s.inbound && s.callerNumber ? "caller " + String(s.callerNumber) : "a caller");
    const reason = String(t.summary || t.reason || "they asked for a person").replace(/[<>]/g, "");
    return ("Incoming transfer from " + who + ". Reason: " + reason + ". Press 1 to connect.").slice(0, 900);
  }
  const intro = custom || ("Call transfer from your A I receptionist " + String(s.agent?.name || "").slice(0, 60) + ".");
  const caller = s.inbound && s.callerNumber ? " The caller's number is " + String(s.callerNumber).replace(/^\+1/, "").split("").join(" ") + "." : "";
  const about = t.summary || t.reason ? " " + String(t.summary || t.reason).replace(/[<>]/g, "") : "";
  return (intro + caller + about + " Connecting you now.").slice(0, 900);
}

export async function startWarmTransfer(s, { target, reason = "", summary = "", cold = false }, deps = {}) {
  const Call = deps.OtoVoiceCall || OtoVoiceCall;
  const ops = callOps(s, deps);
  const mode = cold ? "cold" : (s.agent?.transferMode === "warm_whisper" ? "warm_whisper" : "warm");
  s.transfer = { mode, to: target, status: "dialing", reason, summary, at: new Date(), legCcid: "" };
  await Call.findByIdAndUpdate(s.callId, { transfer: publicTransfer(s.transfer) }).catch(() => {});
  // Mute the agent and play hold music to the caller while the human is dialled.
  await ops.stopStream().catch(() => {});
  await ops.playUrl(deps.holdUrl || holdAudioUrl(), true).catch(() => {});
  const timeoutSecs = cold ? 30 : Math.min(40, Math.max(10, Number(s.agent?.transferTimeoutSecs) || 25));
  const dial = await ops.dialLeg({ to: target, from: s.sip ? s.transferFrom : s.ourNumber, timeoutSecs }).catch(() => ({ ok: false, error: "dial_error" }));
  if (!dial.ok || !dial.legId) {
    console.warn("[OtoVoice Phone] transfer dial failed callId=" + s.callId + " reason=" + (dial?.error || "carrier_error"));
    return transferFallback(s, "failed", deps);
  }
  const legCcid = dial.legId;
  s.transfer.legCcid = String(legCcid);
  transferLegs.set(s.transfer.legCcid, s.token);
  s.transfer.timer = setTimeout(async () => {
    if (!s.transfer || s.transfer.fallbackDone || s.transfer.status === "bridged") return;
    await ops.hangupLeg(s.transfer.legCcid).catch(() => {});
    await transferFallback(s, "no_answer", deps).catch(() => {});
  }, deps.transferTimeoutMs ?? (timeoutSecs + 20) * 1000);
  s.transfer.timer.unref?.();
  console.log("[OtoVoice Phone] warm transfer dialing callId=" + s.callId);
  return { ok: true, legCcid };
}

export async function onTransferLegEvent(s, ev, deps = {}) {
  const t = s.transfer;
  if (!t || t.fallbackDone && t.status !== "bridged") return;
  const ops = callOps(s, deps);
  const Call = deps.OtoVoiceCall || OtoVoiceCall;
  const p = ev.payload || {};
  if (ev.event_type === "call.answered" && t.status === "dialing") {
    t.status = "briefing";
    t.answeredAt = new Date();
    await Call.findByIdAndUpdate(s.callId, { transfer: publicTransfer(t) }).catch(() => {});
    if (t.mode === "cold") return bridgeTransfer(s, deps);
    const whisper = whisperText(s);
    const r = (t.mode === "warm_whisper" && ops.gatherOnLeg)
      ? await ops.gatherOnLeg(t.legCcid, whisper).catch(() => ({ ok: false }))
      : await ops.speakOnLeg(t.legCcid, whisper).catch(() => ({ ok: false }));
    if (!r.ok) await bridgeTransfer(s, deps); // could not whisper: connect anyway
  } else if ((ev.event_type === "call.gather.ended" || ev.event_type === "call.dtmf.received") && t.status === "briefing") {
    const digits = String(p.digits || p.digit || "");
    if (t.mode === "warm_whisper" && digits && digits !== "1") {
      await ops.hangupLeg(t.legCcid).catch(() => {});
      await transferFallback(s, "missed", deps);
      return;
    }
    await bridgeTransfer(s, deps);
  } else if (ev.event_type === "call.machine.detection.ended" && t.status !== "bridged") {
    if (isMachineResult(p.result)) {
      t.humanVoicemail = true;
      await ops.hangupLeg(t.legCcid).catch(() => {});
      await transferFallback(s, "no_answer", deps);
    }
  } else if (ev.event_type === "call.speak.ended" && t.status === "briefing") {
    await bridgeTransfer(s, deps);
  } else if (ev.event_type === "call.hangup") {
    transferLegs.delete(t.legCcid);
    if (t.status !== "bridged") await transferFallback(s, /busy/i.test(String(p.hangup_cause || "")) ? "busy" : "no_answer", deps);
  }
}

export async function bridgeTransfer(s, deps = {}) {
  const t = s.transfer;
  if (!t || t.status === "bridged" || t.fallbackDone) return;
  const ops = callOps(s, deps);
  const Call = deps.OtoVoiceCall || OtoVoiceCall;
  await ops.stopPlayback().catch(() => {});
  const r = await ops.bridge(t.legCcid).catch(() => ({ ok: false }));
  if (!r.ok) {
    await ops.hangupLeg(t.legCcid).catch(() => {});
    return transferFallback(s, "failed", deps);
  }
  t.status = "bridged";
  t.bridgedAt = new Date();
  if (t.timer) clearTimeout(t.timer);
  s.forcedOutcome = "transferred";
  s.endReasonOverride = t.mode === "cold" ? "transferred" : "transferred_warm";
  await Call.findByIdAndUpdate(s.callId, { outcome: "transferred", transfer: publicTransfer(t) }).catch(() => {});
  console.log("[OtoVoice Phone] warm transfer bridged callId=" + s.callId);
}

/** Restart the agent on the caller's leg with a fresh engine session that knows the transfer failed. */
export async function resumeAgentAfterTransfer(s, deps = {}) {
  if (!s.sessionCfg || s.hungUp) return false;
  const recent = (s.report?.transcript || []).filter((x) => x && (x.role === "user" || x.role === "assistant")).slice(-12)
    .map((x) => (x.role === "user" ? "Caller: " : "You: ") + String(x.text || "").slice(0, 300)).join("\n");
  const config = {
    ...s.sessionCfg,
    greeting: "Sorry about the wait, I couldn't reach anyone just now. Can I take a message so they can call you back?",
    phoneTools: { ...(s.sessionCfg.phoneTools || {}), transfer: false },
    systemPrompt: String(s.sessionCfg.systemPrompt || "") + "\n\nA transfer to a human was just attempted and nobody answered. Do not offer or try another transfer. Take a message (name, best callback number, reason), confirm it back briefly, then say goodbye and call end_call." + (recent ? "\n\nConversation so far:\n" + recent : ""),
  };
  const token = crypto.randomBytes(32).toString("hex");
  const reportToken = crypto.randomBytes(32).toString("hex");
  const prep = await (deps.forwardPrepare || forwardPrepare)({ token, config, meta: { sessionId: s.callId, callbackUrl: reportUrl(), callbackToken: reportToken, actionUrl: reportUrl(PHONE_ACTION_PATH) } }, deps.fetchImpl || fetch)
    .catch(() => ({ status: 502, data: null }));
  if (prep.status !== 200 || !prep.data?.ok) return false;
  if (!s.reported) (s.prevReportTokens ||= []).push(s.reportToken);
  else (s.priorReports ||= []).push(s.report);
  sessions.delete(s.token);
  s.token = token;
  s.reportToken = reportToken;
  s.reported = false;
  s.report = null;
  s.streamOpened = false;
  sessions.set(token, s);
  byCallControl.set(s.callControlId, token);
  const r = await callOps(s, deps).startStream(token).catch(() => ({ ok: false }));
  return Boolean(r.ok);
}

export async function transferFallback(s, why, deps = {}) {
  const t = s.transfer;
  if (!t || t.fallbackDone || t.status === "bridged") return;
  t.fallbackDone = true;
  if (t.timer) clearTimeout(t.timer);
  if (t.legCcid) transferLegs.delete(t.legCcid);
  t.status = why === "no_answer" || why === "busy" || why === "failed" ? why : (why === "missed" ? "missed" : why);
  const ops = callOps(s, deps);
  const Call = deps.OtoVoiceCall || OtoVoiceCall;
  if (["no_answer", "busy", "failed", "missed"].includes(t.status)) {
    import("../followups/followups.js").then((m) => m.upsertFollowUpFromCall({
      userId: s.userId, callerPhone: s.inbound ? s.callerNumber : s.remoteNumber, agentId: s.agent?._id, agentName: s.agent?.name,
      _id: s.callId, outcome: "callback", transfer: t, endedAt: new Date(),
    })).catch(() => {});
  }
  if (s.hungUp) {
    await Call.findByIdAndUpdate(s.callId, { transfer: publicTransfer(t) }).catch(() => {});
    return;
  }
  await ops.stopPlayback().catch(() => {});
  let resumed = false;
  if (s.agent?.transferFallback !== "end_call") resumed = await resumeAgentAfterTransfer(s, deps);
  t.fallback = resumed ? "agent_took_message" : "ended_politely";
  if (!resumed) {
    s.hangupAfterSpeak = true;
    s.endReasonOverride = "transfer_no_answer";
    const r = await ops.speak("Sorry, nobody is available to take your call right now. We'll get back to you as soon as we can. Goodbye.").catch(() => ({ ok: false }));
    if (!r.ok) await ops.hangup().catch(() => {});
  }
  await Call.findByIdAndUpdate(s.callId, { transfer: publicTransfer(t) }).catch(() => {});
  console.log("[OtoVoice Phone] warm transfer fallback callId=" + s.callId + " why=" + why + " -> " + t.fallback);
}

/**
 * Agent-to-agent handoff on a live phone call: same carrier leg, same engine session. Node builds the target
 * agent's published config (its prompt, voice, tools, live data, caller memory) and the engine swaps it in.
 */
export async function performPhoneHandoff(s, { name = "", summary = "" } = {}, deps = {}) {
  if ((s.handoffs || []).length >= MAX_HANDOFFS_PER_CALL) return { ok: false, error: "handoff_limit" };
  const t = resolveHandoffTarget(s.agent, name);
  if (!t) return { ok: false, error: "unknown_target" };
  const Agent = deps.OtoVoiceAgent || OtoVoiceAgent;
  const Call = deps.OtoVoiceCall || OtoVoiceCall;
  const draft = await Agent.findOne({ _id: t.agentId, userId: s.userId }).lean();
  if (!draft || draft.active === false) return { ok: false, error: "target_not_found" };
  const target = liveAgent(draft, { ab: false });
  const cfg = deps.config || phoneConfig();
  const tz = resolveCallTimezone(target, "");
  const liveData = await (deps.prepareLive || prepareEngineLiveData)({ agent: target, userId: s.userId, timezone: tz });
  const vars = s.inbound && s.callerNumber ? { caller_phone: s.callerNumber } : {};
  const next = await addCallerContext(
    phoneSessionConfig(target, buildEngineSessionConfig({ agent: target, variables: vars, timezone: tz, messages: [], live: liveData }), cfg),
    { agent: target, userId: s.userId, phone: s.inbound ? s.callerNumber : s.remoteNumber, inbound: Boolean(s.inbound) },
    deps,
  );
  next.systemPrompt = String(next.systemPrompt || "") + takeoverNote({ fromAgent: s.agent, target, summary, label: t.name });
  const rec = publicHandoff({ fromAgentId: s.agent?._id, fromName: s.agent?.name, toAgentId: target._id, toName: target.name, label: t.name, summary, at: new Date() });
  s.originAgent ||= s.agent;
  (s.handoffAgents ||= []).push(target);
  s.agent = target;
  s.sessionCfg = next;
  (s.handoffs ||= []).push(rec);
  (s.toolCalls ||= []).push({ name: "handoff_to_agent", mode: "phone", args: { to: t.name }, result: { ok: true, agent: target.name }, ts: new Date() });
  await Call.findByIdAndUpdate(s.callId, { handoffs: s.handoffs }).catch(() => {});
  return { ok: true, agentName: target.name, config: handoffEngineConfig(next) };
}

export async function handlePhoneAction(req, res, deps = {}) {
  const addr = String(req.socket?.remoteAddress || "");
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(addr) || req.headers["x-forwarded-for"] || req.headers["x-real-ip"]) {
    return res.status(404).end();
  }
  const body = req.body || {};
  const s = [...sessions.values()].find((x) => x.callId === String(body.sessionId || ""));
  const given = Buffer.from(String(body.token || ""));
  const want = Buffer.from(s?.reportToken || "");
  if (!s || !want.length || given.length !== want.length || !crypto.timingSafeEqual(given, want) || !s.callControlId || s.hungUp) {
    return res.status(403).json({ ok: false, error: "invalid_session" });
  }
  const ops = callOps(s, deps);
  const Call = deps.OtoVoiceCall || OtoVoiceCall;
  const delay = (ms) => new Promise((r) => setTimeout(r, deps.noDelay ? 0 : ms));
  if (body.action === "end_call") {
    res.json({ ok: true });
    await delay(3500);
    s.endReasonOverride = "agent_ended";
    await ops.hangup().catch(() => {});
    return;
  }
  if (body.action === "custom_tool") {
    const tool = (s.agent?.customTools || []).find((t) => t && t.enabled !== false && t.name === String(body.tool || ""));
    if (!tool) return res.json({ ok: false, error: "unknown_tool" });
    const out = await (deps.executeTool || executeCustomTool)(tool, body.args || {}, { callId: s.callId, agentId: s.agent?._id, from: s.inbound ? s.callerNumber : s.ourNumber, to: s.inbound ? s.ourNumber : "", test: Boolean(s.free) });
    (s.toolCalls ||= []).push({ name: tool.name, mode: "custom", args: out.args, result: out.ok ? out.result : { error: out.error || "http_" + out.status }, ms: out.ms, ts: new Date() });
    if (s.toolCalls.length > 50) s.toolCalls.shift();
    return res.json({ ok: out.ok, status: out.status, result: out.ok ? out.result : null, error: out.ok ? undefined : out.error || "http_" + out.status });
  }
  if (body.action === "handoff") {
    const out = await performPhoneHandoff(s, { name: body.agent, summary: String(body.summary || "").slice(0, 400) }, deps).catch((err) => ({ ok: false, error: "handoff_failed", detail: err.message }));
    console.log("[OtoVoice Phone] handoff callId=" + s.callId + " ok=" + Boolean(out.ok) + (out.ok ? " to=" + out.agentName : " error=" + out.error));
    return res.json(out);
  }
  if (body.action === "send_dtmf") {
    const digits = String(body.digits || "").replace(/\s+/g, "");
    if (!s.agent?.tools?.dtmf || !/^[0-9*#wW]{1,32}$/.test(digits)) return res.json({ ok: false, error: "invalid_digits" });
    const r = await ops.sendDtmf(digits).catch(() => ({ ok: false }));
    (s.toolCalls ||= []).push({ name: "press_digits", mode: "phone", args: { digits }, result: { ok: Boolean(r.ok) }, ts: new Date() });
    return res.json({ ok: Boolean(r.ok) });
  }
  if (body.action === "check_available_slots" || body.action === "check_calendar_availability") {
    const date = String(body.date || body.args?.date || "").slice(0, 10) || new Date().toISOString().slice(0, 10);
    const out = await checkAvailableSlots({ agent: s.agent, date, timezone: body.timezone || "America/New_York", fetchImpl: deps.fetchImpl }).catch((err) => ({ ok: false, error: err.message, slots: [] }));
    (s.toolCalls ||= []).push({ name: "check_available_slots", mode: "phone", args: { date }, result: out, ts: new Date() });
    return res.json(out);
  }
  if (body.action === "book_appointment" || body.action === "book_calendar_slot") {
    const args = body.args && typeof body.args === "object" ? body.args : body;
    const out = await bookAppointment({
      agent: s.agent,
      callerName: args.caller_name || args.callerName || args.name || "",
      callerPhone: args.caller_phone || args.callerPhone || s.callerNumber || s.remoteNumber || "",
      callerEmail: args.caller_email || args.callerEmail || args.email || "",
      startTime: args.start_time || args.startTime || args.startDateTime || "",
      notes: args.notes || "",
      fetchImpl: deps.fetchImpl,
    }).catch((err) => ({ ok: false, error: err.message }));
    (s.toolCalls ||= []).push({ name: "book_appointment", mode: "phone", args, result: out, ts: new Date() });
    if (out.ok) {
      s.forcedOutcome = "booked";
      await markBookingOnCall(s.callId, out);
    }
    return res.json(out);
  }
  if (body.action === "transfer_call" || body.action === "transfer_to_human") {
    const picked = resolveTransferTarget(s.agent, body.destination);
    const target = picked?.number || "";
    if (!isTransferTarget(target) || !transferEnabledFor(s.agent)) return res.json({ ok: false, error: "transfer_not_configured" });
    const reason = (picked?.name ? "[" + picked.name + "] " : "") + String(body.reason || "").slice(0, 200);
    const summary = String(body.summary || "").slice(0, 400);
    if (s.agent?.transferMode === "warm" || s.agent?.transferMode === "warm_whisper") {
      if (s.transfer && !s.transfer.fallbackDone) return res.json({ ok: false, error: "transfer_in_progress" });
      if (s.transfer?.fallbackDone) return res.json({ ok: false, error: "nobody_available" });
      res.json({ ok: true, to: target, mode: "warm" });
      await delay(2500);
      await startWarmTransfer(s, { target, reason, summary }, deps);
      return;
    }
    if (s.carrier === "freeswitch") {
      // FreeSWITCH: dial the target on the SIP trunk while the caller hears hold music, bridge on answer;
      // nobody answers -> the agent comes back (same fallback as warm transfer, without the whisper).
      if (s.transfer && !s.transfer.fallbackDone) return res.json({ ok: false, error: "transfer_in_progress" });
      if (s.transfer?.fallbackDone) return res.json({ ok: false, error: "nobody_available" });
      res.json({ ok: true, to: target });
      await delay(2500);
      await startWarmTransfer(s, { target, reason, summary, cold: true }, deps);
      return;
    }
    res.json({ ok: true, to: target });
    await delay(2500);
    const r = await ops.coldTransfer({ to: target, from: (s.sip ? s.transferFrom : s.ourNumber) || undefined }).catch(() => ({ ok: false }));
    if (r.ok) s.forcedOutcome = "transferred";
    s.transfer = { mode: "cold", to: target, status: r.ok ? "transferred" : "failed", reason, summary, at: new Date() };
    await Call.findByIdAndUpdate(s.callId, { endReason: r.ok ? "transferred" : "transfer_failed", transfer: publicTransfer(s.transfer), ...(r.ok ? { outcome: "transferred" } : {}) }).catch(() => {});
    console.log("[OtoVoice Phone] transfer callId=" + s.callId + " ok=" + Boolean(r.ok));
    return;
  }
  return res.status(400).json({ ok: false, error: "unknown_action" });
}

/** WebSocket bridge: Telnyx media stream (public, via nginx /api) -> engine /ws/phone/<token> (loopback). */
export function attachPhoneStreamProxy(httpServer, { engineWsBase } = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
  httpServer.on("upgrade", (req, socket, head) => {
    let path = "";
    try {
      path = new URL(req.url, "http://localhost").pathname;
    } catch {
      return;
    }
    if (!path.startsWith(PHONE_STREAM_PREFIX)) return;
    const token = path.slice(PHONE_STREAM_PREFIX.length);
    const s = /^[a-f0-9]{64}$/.test(token) ? sessions.get(token) : null;
    if (!s || s.streamOpened) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    s.streamOpened = true;
    wss.handleUpgrade(req, socket, head, (client) => {
      const base = engineWsBase || engineBaseUrl().replace(/^http/, "ws");
      const upstream = new WebSocket(base + "/ws/phone/" + token, { maxPayload: 1 << 20 });
      const pending = [];
      upstream.on("open", () => {
        for (const m of pending.splice(0)) upstream.send(m.data, { binary: m.binary });
      });
      client.on("message", (data, isBinary) => {
        if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
        else if (pending.length < 400) pending.push({ data, binary: isBinary });
      });
      upstream.on("message", (data, isBinary) => {
        if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary });
      });
      const closeBoth = () => {
        try { client.close(); } catch {}
        try { upstream.close(); } catch {}
      };
      client.on("close", closeBoth);
      upstream.on("close", closeBoth);
      client.on("error", closeBoth);
      upstream.on("error", closeBoth);
      console.log("[OtoVoice Phone] media stream open callId=" + s.callId);
    });
  });
  return wss;
}

fsPhone.setFsHooks({
  onEvent: (ev) => processCallEvent(ev).catch((err) => console.warn("[OtoVoice Phone] fs event error " + ev?.event_type + ": " + err.message)),
  onInbound: (p) => answerInboundCall(p).catch((err) => console.warn("[OtoVoice Phone] fs inbound error: " + err.message)),
  sessionByToken: (token) => sessions.get(token) || null,
});

export const __test = { sessions, byCallControl, transferLegs, maybeSettle };
