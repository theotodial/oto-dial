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
import { canStartCall, isTestModeEnabled } from "../utils/billingGuard.js";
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
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const sessions = new Map(); // token -> session
const byCallControl = new Map(); // call_control_id -> token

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

function reportUrl() {
  const port = Number(process.env.PORT || 5000);
  return "http://127.0.0.1:" + port + PHONE_REPORT_PATH;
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
  const agent = await Agent.findOne({ _id: agentId, userId }).lean();
  if (!agent) return { ok: false, status: 404, error: "agent_not_found" };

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
    const gate = canStartCall(wallet?.balanceUsd ?? 0, { mode: "phone_outbound" });
    if (!gate.allowed) return { ok: false, status: 402, error: "insufficient_balance", blocked: true, balanceUsd: gate.balanceUsd, requiredUsd: 0.5 };
  }

  const health = await (deps.engineHealth || engineHealth)({ force: true });
  if (!health.healthy) return { ok: false, status: 503, error: "engine_down" };

  const tz = resolveCallTimezone(agent, String(timezone || ""));
  const liveData = await (deps.prepareLive || prepareEngineLiveData)({ agent, userId, timezone: tz });
  const sessionCfg = buildEngineSessionConfig({ agent, variables: variables && typeof variables === "object" ? variables : {}, timezone: tz, messages: [], live: liveData });
  sessionCfg.maxSeconds = Math.min(Number(sessionCfg.maxSeconds) || cfg.maxSeconds, cfg.maxSeconds);
  sessionCfg.channel = "phone";

  const call = await Call.create({
    userId,
    agentId: agent._id,
    agentName: agent.name,
    agentVersion: Number(agent.publishedVersion || agent.version || 0),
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
    carrier: { provider: "telnyx" },
  });
  const callId = String(call._id);
  const token = crypto.randomBytes(32).toString("hex");
  const reportToken = crypto.randomBytes(32).toString("hex");

  const prep = await (deps.forwardPrepare || forwardPrepare)({
    token,
    config: sessionCfg,
    meta: { sessionId: callId, callbackUrl: reportUrl(), callbackToken: reportToken },
  }, fetchImpl).catch(() => ({ status: 502, data: null }));
  if (prep.status !== 200 || !prep.data?.ok) {
    await Call.findByIdAndUpdate(callId, { status: "failed", endedAt: new Date(), endReason: prep.data?.error || "engine_unreachable" });
    return { ok: false, status: 503, error: prep.data?.error || "engine_unreachable", callId };
  }

  prune();
  const session = { token, reportToken, callId, userId: String(userId), agent, integration: liveData.integration || null, free, createdAt: now, callControlId: "", reported: false, hungUp: false, answeredAt: 0, endedAt: 0, report: null, settled: false };
  sessions.set(token, session);

  const dial = await telnyx("POST", "/calls", {
    connection_id: cfg.connectionId,
    to,
    from,
    timeout_secs: 40,
    time_limit_secs: cfg.maxSeconds,
    stream_url: cfg.publicBase.replace(/^https:/, "wss:") + PHONE_STREAM_PREFIX + token,
    stream_track: "inbound_track",
    stream_bidirectional_mode: "rtp",
    stream_bidirectional_codec: "PCMU",
    webhook_url: cfg.publicBase + PHONE_EVENTS_PATH,
    webhook_url_method: "POST",
    client_state: Buffer.from(JSON.stringify({ ov: callId })).toString("base64"),
    ...(agent.voicemail?.detect !== false && kind !== "test" ? { answering_machine_detection: "detect" } : {}),
  }, { apiKey: cfg.apiKey, fetchImpl }).catch((err) => ({ ok: false, status: 0, data: { errors: [{ detail: err.message }] } }));

  if (!dial.ok || !dial.data?.data?.call_control_id) {
    sessions.delete(token);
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
  const r = await telnyx("POST", "/calls/" + encodeURIComponent(s.callControlId) + "/actions/hangup", {}, { apiKey: cfg.apiKey, fetchImpl: deps.fetchImpl });
  return { ok: r.ok || r.status === 422, status: 200 };
}

async function maybeSettle(s, deps = {}) {
  if (s.settled || !s.hungUp) return;
  if (!s.reported && Date.now() - s.endedAt < 8000) return; // give the engine report a moment
  s.settled = true;
  sessions.delete(s.token);
  if (s.callControlId) byCallControl.delete(s.callControlId);
  const Call = deps.OtoVoiceCall || OtoVoiceCall;
  const answered = s.answeredAt > 0;
  const seconds = answered ? Math.max(0, Math.round((s.endedAt - s.answeredAt) / 1000)) : 0;
  const transcript = (s.report?.transcript || []).slice(0, 400)
    .filter((t) => t && (t.role === "user" || t.role === "assistant") && String(t.text || "").trim())
    .map((t) => ({ role: t.role, text: String(t.text).slice(0, 2000), ts: new Date(Number(t.ts) || Date.now()) }));
  if (!answered) {
    const status = /busy/i.test(s.hangupCause) ? "busy" : /timeout|no_answer|originator_cancel|unallocated/i.test(s.hangupCause) ? "no_answer" : "failed";
    await Call.findByIdAndUpdate(s.callId, { status, endedAt: new Date(s.endedAt), endReason: s.hangupCause || status, "carrier.hangupCause": s.hangupCause });
    return;
  }
  const timings = (s.report?.timings || []).filter((t) => t && typeof t === "object").slice(0, 200);
  const ttfas = timings.map((t) => Number(t.ttfaMs)).filter((n) => n > 0);
  const avg = ttfas.length ? Math.round(ttfas.reduce((a, b) => a + b, 0) / ttfas.length) : undefined;
  await Call.findByIdAndUpdate(s.callId, {
    endReason: s.hangupCause || "hangup",
    "carrier.hangupCause": s.hangupCause,
    turnLatencies: timings.map((t, i) => ({ turn: i + 1, totalTurnLatencyMs: Number(t.ttfaMs) || undefined, ts: new Date() })),
  });
  try {
    const settled = await (deps.settle || settleAndAnalyzeCall)({
      callId: s.callId,
      userId: s.userId,
      agentId: s.agent?._id,
      mode: s.free ? "phone_test" : s.inbound ? "phone_inbound" : "phone_outbound",
      rawDurationSeconds: seconds,
      transcript,
      latencies: avg ? { totalTurnLatencyMs: avg, totalMs: avg } : {},
      integration: s.integration,
    });
    if (!deps.skipWebhook) {
      const call = await Call.findById(s.callId).lean();
      dispatchCallWebhook({ userId: s.userId, call, agent: s.agent }).catch(() => {});
    }
    console.log("[OtoVoice Phone] settled callId=" + s.callId + " seconds=" + seconds + " billedMin=" + settled.billedMinutes + " turns=" + timings.length);
  } catch (err) {
    console.warn("[OtoVoice Phone] settle failed: " + err.message);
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
  const ev = req.body?.data || {};
  const p = ev.payload || {};
  if (ev.event_type === "call.initiated" && p.direction === "incoming") {
    await answerInboundCall(p, deps).catch((err) => console.warn("[OtoVoice Phone] inbound error: " + err.message));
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
    } else if (ev.event_type === "call.machine.detection.ended") {
      const result = String(p.result || "");
      await Call.findByIdAndUpdate(s.callId, { "carrier.amdResult": result });
      if (result === "machine" && s.agent?.voicemail?.action !== "leave_message") {
        await Call.findByIdAndUpdate(s.callId, { outcome: "voicemail" });
        await telnyx("POST", "/calls/" + encodeURIComponent(s.callControlId) + "/actions/hangup", {}, { apiKey: phoneConfig().apiKey, fetchImpl: deps.fetchImpl });
      }
    } else if (ev.event_type === "call.hangup") {
      s.hungUp = true;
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
  if (!cfg.enabled || !ccid || String(p.connection_id || "") !== cfg.connectionId) return;
  const Call = deps.OtoVoiceCall || OtoVoiceCall;
  const reject = (cause) => telnyx("POST", "/calls/" + encodeURIComponent(ccid) + "/actions/reject", { cause }, { apiKey: cfg.apiKey, fetchImpl: deps.fetchImpl }).catch(() => {});
  const to = toE164(p.to);
  const from = toE164(p.from) || String(p.from || "").slice(0, 32);
  const num = await (deps.PhoneNumber || PhoneNumber).findOne({ phoneNumber: to, status: "active", isActive: { $ne: false } }).lean();
  if (!num) return reject("CALL_REJECTED");
  const userId = String(num.userId);
  const integration = await (deps.OtoVoiceIntegration || OtoVoiceIntegration).findOne({ userId }).lean();
  const route = (integration?.numberRoutes || []).find((r) => r.phoneNumber === to && r.enabled !== false && r.agentId && ["inbound", "both"].includes(r.direction || "both"));
  if (!route) return reject("CALL_REJECTED");
  const agent = await (deps.OtoVoiceAgent || OtoVoiceAgent).findOne({ _id: route.agentId, userId }).lean();
  if (!agent) return reject("CALL_REJECTED");
  const wallet = await (deps.OtoVoiceWallet || OtoVoiceWallet).findOne({ userId }).lean();
  const free = isTestModeEnabled(wallet);
  if (!free && !canStartCall(wallet?.balanceUsd ?? 0, { mode: "phone_outbound" }).allowed) return reject("USER_BUSY");
  const health = await (deps.engineHealth || engineHealth)({ force: true });
  if (!health.healthy) return reject("USER_BUSY");

  const tz = resolveCallTimezone(agent, "");
  const liveData = await (deps.prepareLive || prepareEngineLiveData)({ agent, userId, timezone: tz });
  const sessionCfg = buildEngineSessionConfig({ agent, variables: { caller_phone: from }, timezone: tz, messages: [], live: liveData });
  sessionCfg.maxSeconds = Math.min(Number(sessionCfg.maxSeconds) || cfg.maxSeconds, cfg.maxSeconds);
  sessionCfg.channel = "phone";
  const call = await Call.create({
    userId, agentId: agent._id, agentName: agent.name, mode: "phone_inbound", direction: "inbound", status: "ringing",
    testCall: free, toNumber: to, fromNumber: from, callerPhone: from, startedAt: new Date(),
    carrier: { provider: "telnyx", callControlId: ccid },
  });
  const callId = String(call._id);
  const token = crypto.randomBytes(32).toString("hex");
  const reportToken = crypto.randomBytes(32).toString("hex");
  const prep = await (deps.forwardPrepare || forwardPrepare)({ token, config: sessionCfg, meta: { sessionId: callId, callbackUrl: reportUrl(), callbackToken: reportToken } }, deps.fetchImpl || fetch)
    .catch(() => ({ status: 502, data: null }));
  if (prep.status !== 200 || !prep.data?.ok) {
    await Call.findByIdAndUpdate(callId, { status: "failed", endedAt: new Date(), endReason: "engine_unavailable" });
    return reject("USER_BUSY");
  }
  prune();
  const s = { token, reportToken, callId, userId, agent, integration: liveData.integration || null, free, createdAt: Date.now(), callControlId: ccid, reported: false, hungUp: false, answeredAt: 0, endedAt: 0, report: null, settled: false, inbound: true };
  sessions.set(token, s);
  byCallControl.set(ccid, token);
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
  const want = Buffer.from(s?.reportToken || "");
  if (!s || s.reported || !want.length || given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
    return res.status(403).json({ error: "invalid_session" });
  }
  s.reported = true;
  s.report = { transcript: Array.isArray(body.transcript) ? body.transcript : [], timings: Array.isArray(body.timings) ? body.timings : [] };
  res.json({ ok: true });
  if (!s.hungUp && s.callControlId) {
    // Engine ended the conversation (goodbye / idle / max length): end the carrier leg too.
    s.hungUp = true;
    s.endedAt = Date.now();
    s.hangupCause = "agent_ended";
    telnyx("POST", "/calls/" + encodeURIComponent(s.callControlId) + "/actions/hangup", {}, { apiKey: phoneConfig().apiKey, fetchImpl: deps.fetchImpl }).catch(() => {});
  }
  await maybeSettle(s, deps);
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

export const __test = { sessions, byCallControl, maybeSettle };
