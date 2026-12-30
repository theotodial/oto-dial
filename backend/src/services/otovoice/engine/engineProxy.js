import crypto from "node:crypto";
import { applyComplianceToSession, redactTranscript, complianceReport } from "../compliance/compliance.js";
import OtoVoiceAgent from "../../../models/otovoice/OtoVoiceAgent.js";
import OtoVoiceCall from "../../../models/otovoice/OtoVoiceCall.js";
import { buildSystemPromptForTurn, renderAgentTemplate } from "../flow/engine.js";
import { analyzePostCall } from "../providers/llm/index.js";
import { evaluatePostCallQA } from "../qa/evaluator.js";
import { dispatchCallWebhook } from "../webhooks/dispatcher.js";
import { stripMetaCommentary } from "../speech/shaping.js";
import OtoVoiceIntegration from "../../../models/otovoice/OtoVoiceIntegration.js";
import { resolveSheetConfig, readSheetRecords, formatSheetContext, calendarTokensFromIntegration } from "../connectors/googleSheets.js";
import { checkCalendarAvailability } from "../connectors/googleCalendar.js";
import { runPostCallLearning } from "../learning/selfLearning.js";
import { MAX_HANDOFFS_PER_CALL, handoffEngineConfig, handoffPromptLine, handoffToolSpec, publicHandoff, resolveHandoffTarget, takeoverNote } from "../handoff/handoff.js";
import { CARTESIA_VOICES, cartesiaEnabled, cartesiaFallbackVoice, cartesiaVoiceUuid, isCartesiaVoice, normalizeEmotion } from "../providers/tts/cartesia.js";

export const ENGINE_LLM_MODELS = ["openai/gpt-oss-120b", "openai/gpt-oss-20b"];
export const DEFAULT_ENGINE_LLM_MODEL = "openai/gpt-oss-120b";

/** TTS for the streaming engine: the agent's Cartesia voice, or Cartesia picked in Connectors & AI, else Aura-2. */
export function resolveEngineTts(agent, integration = null) {
  const voice = agent?.voice || "aura-2-thalia-en";
  const emotion = normalizeEmotion(agent?.voiceEmotion);
  if (cartesiaEnabled()) {
    if (isCartesiaVoice(voice)) {
      return { ttsProvider: "cartesia", cartesiaVoiceId: cartesiaVoiceUuid(voice), voiceEmotion: emotion, voiceId: cartesiaFallbackVoice(voice), fallbackVoice: cartesiaFallbackVoice(voice) };
    }
    if (integration?.providers?.tts?.provider === "cartesia") {
      const male = /aries|apollo|odysseus|orion|arcas|zeus|Guy|Davis|Andrew|Brian/i.test(voice);
      const pick = CARTESIA_VOICES.find((v) => v.gender === (male ? "Male" : "Female"));
      const aura = voice.startsWith("aura-") ? voice : pick.fallbackVoice;
      return { ttsProvider: "cartesia", cartesiaVoiceId: pick.uuid, voiceEmotion: emotion, voiceId: aura, fallbackVoice: aura };
    }
  }
  const aura = isCartesiaVoice(voice) ? cartesiaFallbackVoice(voice) : voice;
  return { ttsProvider: "deepgram", voiceId: aura };
}

/**
 * Test Lab <-> Pipecat streaming engine (otovoice-engine, HTTP on 127.0.0.1) over WebRTC.
 * Node keeps auth + agent ownership; the engine never sees a JWT or a Mongo connection.
 *
 * Flag: USE_PIPECAT_ENGINE=true|false (default false). If the flag is off or the worker is
 * down, /engine/offer answers 503 {fallback:true} and the browser uses the legacy loop.
 */

export const ENGINE_OFFER_PATH = "/api/otovoice/engine/offer";
export const ENGINE_REPORT_PATH = "/api/otovoice-engine-internal/call-report";
export const ENGINE_ACTION_PATH = "/api/otovoice-engine-internal/lab-action";

export function pipecatEngineEnabled() {
  return String(process.env.USE_PIPECAT_ENGINE || "").trim().toLowerCase() === "true";
}

export function engineBaseUrl() {
  return String(process.env.OTOVOICE_ENGINE_URL || "http://127.0.0.1:8765").replace(/\/$/, "");
}

let healthCache = { at: 0, value: null };

export async function engineHealth({ force = false, timeoutMs = 800 } = {}) {
  if (!pipecatEngineEnabled()) return { enabled: false, healthy: false };
  if (!force && healthCache.value && Date.now() - healthCache.at < 5000) return healthCache.value;
  let value;
  try {
    const res = await fetch(`${engineBaseUrl()}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    const body = res.ok ? await res.json().catch(() => ({})) : {};
    value = {
      enabled: true,
      healthy: res.ok && body.ok === true && body.webrtc === true && body.keys?.groq === true && body.keys?.deepgram === true,
      sessions: body.sessions ?? 0,
    };
  } catch {
    value = { enabled: true, healthy: false };
  }
  healthCache = { at: Date.now(), value };
  return value;
}

const withTimeout = (p, ms) => Promise.race([p, new Promise((resolve) => setTimeout(() => resolve(null), ms))]);

function isValidTimezone(tz) {
  try {
    if (!tz) return false;
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function resolveCallTimezone(agent, browserTz = "") {
  const clinicTz = String(agent?.variableDefaults?.clinic_timezone || "").trim();
  if (isValidTimezone(clinicTz)) return clinicTz;
  if (isValidTimezone(browserTz)) return browserTz;
  return agent?.timezone && isValidTimezone(agent.timezone) ? agent.timezone : "America/New_York";
}

// Open 30-min slots inside daytime hours, spoken-friendly, from today and the next two days.
export function formatCalendarSlots(slots = [], timezone = "America/New_York", { max = 8, now = Date.now() } = {}) {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
  const hourFmt = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", hourCycle: "h23" });
  const out = [];
  for (const s of slots) {
    const d = new Date(s.start);
    if (!Number.isFinite(d.getTime()) || d.getTime() < now + 30 * 60 * 1000) continue;
    const h = Number(hourFmt.format(d));
    if (h < 8 || h >= 18) continue;
    out.push(fmt.format(d));
    if (out.length >= max) break;
  }
  return out.join("\n");
}

/** Live clinic data for the streaming engine: Sheets rows + Calendar slots, each capped at ~1.5 s, never throws. */
export async function prepareEngineLiveData({ agent, userId, timezone, deps = {} }) {
  const out = { sheetContext: "", calendarContext: "", liveDataNote: "", integration: null };
  try {
    out.integration = await withTimeout((deps.findIntegration || ((uid) => OtoVoiceIntegration.findOne({ userId: uid }).lean()))(userId), 1200);
  } catch {}
  const tasks = [];
  const sheetCfg = resolveSheetConfig(agent, out.integration);
  if (agent?.tools?.sheets && (sheetCfg.spreadsheetId || sheetCfg.csvUrl)) {
    tasks.push(withTimeout((deps.readSheet || readSheetRecords)({ ...sheetCfg, integration: out.integration }), 1500)
      .then((sheet) => { if (sheet?.records?.length) out.sheetContext = formatSheetContext(sheet.records); })
      .catch(() => {}));
  }
  let calendarConnected = false;
  const tokens = agent?.tools?.calendar !== false ? calendarTokensFromIntegration(out.integration) : null;
  if (tokens) {
    calendarConnected = true;
    const days = [0, 1, 2].map((i) => new Date(Date.now() + i * 86400000).toISOString().slice(0, 10));
    tasks.push(withTimeout(Promise.all(days.map((date) => (deps.checkCalendar || checkCalendarAvailability)({ tokens, date, timezone }).catch(() => null))), 1500)
      .then((results) => {
        const slots = (results || []).filter(Boolean).flatMap((r) => r.availableSlots || []);
        out.calendarContext = formatCalendarSlots(slots, timezone);
      })
      .catch(() => {}));
  }
  await Promise.all(tasks);
  if (!out.calendarContext) {
    out.liveDataNote = calendarConnected
      ? "Live calendar: no open times found in the next few days. Don't invent times; take their preferred day and time and say the team will call or text to confirm."
      : "Live calendar: not connected. Never invent open appointment times; take their preferred day and time and say the team will call or text to confirm shortly.";
  }
  return out;
}

export function buildEngineSessionConfig({ agent, variables = {}, timezone = "", messages = [], live = {} }) {
  const built = buildSystemPromptForTurn({
    agent,
    stepIndex: 0,
    variables: { ...(agent?.variableDefaults || {}), ...variables },
    timezone: resolveCallTimezone(agent, timezone),
    flowAsGuide: true,
    compact: true,
    sheetContext: live.sheetContext || "",
    calendarContext: live.calendarContext || "",
    liveDataNote: live.liveDataNote || "",
  });
  const systemPrompt = typeof built === "string" ? built : built?.systemPrompt || "";
  const vars = { ...(agent?.variableDefaults || {}), ...variables };
  const companyName = vars.company_name || vars.clinic_name || vars.company || "";
  const rawGreeting = agent?.firstMessage || `Hi, this is ${agent?.name || "the front desk"}. How can I help you today?`;
  const greeting = stripMetaCommentary(renderAgentTemplate(rawGreeting, { ...vars, agent_name: vars.agent_name || agent?.name || "", company_name: companyName }));
  const history = (Array.isArray(messages) ? messages : [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && String(m.content || m.text || "").trim())
    .slice(-40)
    .map((m) => ({ role: m.role, content: String(m.content || m.text) }));
  const maxMinutes = Number(agent?.maxDurationMinutes) || 10;
  const llmModel = ENGINE_LLM_MODELS.includes(agent?.llmModel) ? agent.llmModel : DEFAULT_ENGINE_LLM_MODEL;
  return applyComplianceToSession({
    type: "config",
    systemPrompt,
    companyName,
    ...resolveEngineTts(agent, live.integration || null),
    llmModel,
    greeting,
    messages: history,
    endpointingMs: agent?.silenceThresholdMs ?? 500,
    humanStyle: ["subtle", "natural", "expressive"].includes(agent?.humanStyle) ? agent.humanStyle : "natural",
    moodPacing: true,
    bargeInMs: agent?.bargeIn === false ? 600 : ({ low: 600, medium: 400, high: 250 }[agent?.interruptionSensitivity] || 400),
    speed: Number(process.env.OTOVOICE_TTS_SPEED) || 1.1,
    maxSeconds: Math.min(1800, maxMinutes * 60),
  }, agent);
}

async function saveEngineCall({ userId, agent, startedAt, endedAt = Date.now(), transcript: rawTranscript, timings, integration = null, handoffs = null, deps = {} }) {
  if (!rawTranscript.some((t) => t.role === "user")) return null;
  const compliance = complianceReport(agent, rawTranscript);
  const transcript = agent?.compliance?.redactPii ? redactTranscript(rawTranscript) : rawTranscript;
  const Call = deps.OtoVoiceCall || OtoVoiceCall;
  const avg = (k) => {
    const vals = timings.map((t) => t[k]).filter((v) => Number.isFinite(v));
    return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : 0;
  };
  const call = await Call.create({
    userId,
    agentId: agent?._id || null,
    agentName: agent?.name || "",
    mode: "webrtc_test",
    direction: "inbound",
    status: "completed",
    startedAt: new Date(startedAt),
    endedAt: new Date(endedAt),
    rawDurationSeconds: Math.max(0, Math.round((endedAt - startedAt) / 1000)),
    billedMinutes: 0,
    costUsd: 0,
    latency: {
      sttMs: avg("sttDoneMs"),
      llmTtftMs: avg("llmFirstTokenMs"),
      ttsFirstByteMs: avg("ttsFirstByteMs"),
      totalMs: avg("ttfaMs"),
      totalTurnLatencyMs: avg("ttfaMs"),
    },
    turnLatencies: timings.map((t) => ({
      turn: t.turn,
      sttMs: t.sttDoneMs,
      llmTtftMs: t.llmFirstTokenMs,
      ttsFirstByteMs: t.ttsFirstByteMs,
      totalMs: t.ttfaMs,
      totalTurnLatencyMs: t.ttfaMs,
      ts: new Date(t.ts || Date.now()),
    })),
    transcript,
    toolCalls: (handoffs || []).map((h) => ({ name: "handoff_to_agent", mode: "webrtc_test", args: { to: h.label || h.toName }, result: { ok: true, agent: h.toName }, ts: h.at })),
    compliance,
    ...(handoffs?.length ? { handoffs } : {}),
  });
  if (deps.skipAnalysis) return call;
  (async () => {
    try {
      const analysis = await analyzePostCall(transcript);
      const qaResult = await evaluatePostCallQA({ transcript, agent, analysis });
      const updated = await OtoVoiceCall.findByIdAndUpdate(call._id, {
        summary: analysis.summary,
        outcome: analysis.outcome,
        actionItems: analysis.actionItems,
        emailDraft: analysis.emailDraft,
        qaResult,
      }, { new: true });
      dispatchCallWebhook({ userId, call: updated || call, agent }).catch(() => {});
      await runPostCallLearning({ userId, agent, callId: call._id, transcript, analysis, integration });
    } catch {}
  })();
  return call;
}

// ---------------------------------------------------------------------------------------------
// WebRTC signaling (Pipecat SmallWebRTCTransport). The browser POSTs its SDP offer to
// /api/otovoice/engine/offer (JWT auth, agent ownership checked here); Node adds the session
// config and forwards to the engine's 127.0.0.1 /api/offer. Trickle ICE goes through PATCH.
// Media then flows browser <-> engine over UDP (or the coturn relay). When the call ends the
// engine posts the transcript + timings back on loopback with a one-time token, and Node saves
// the call and runs the post-call analysis + self-learning summary.
// ---------------------------------------------------------------------------------------------

const SESSION_TTL_MS = 45 * 60 * 1000;
const sessions = new Map(); // sessionId -> { userId, agent, integration, token, pcId, createdAt, reported }
const pcOwners = new Map(); // pcId -> { userId, sessionId }
const offerHits = new Map(); // userId -> [timestamps]

function pruneSessions(now = Date.now()) {
  for (const [id, s] of sessions) {
    if (now - s.createdAt > SESSION_TTL_MS) {
      sessions.delete(id);
      if (s.pcId) pcOwners.delete(s.pcId);
    }
  }
  for (const [uid, hits] of offerHits) {
    const keep = hits.filter((t) => now - t < 60000);
    if (keep.length) offerHits.set(uid, keep);
    else offerHits.delete(uid);
  }
}

function allowOffer(userId, now = Date.now()) {
  const max = Number(process.env.OTOVOICE_WEBRTC_OFFERS_PER_MIN) || 12;
  const hits = (offerHits.get(userId) || []).filter((t) => now - t < 60000);
  if (hits.length >= max) return false;
  hits.push(now);
  offerHits.set(userId, hits);
  return true;
}

export function callbackUrl(path = ENGINE_REPORT_PATH) {
  const port = Number(process.env.PORT) || 5000;
  return "http://127.0.0.1:" + port + path;
}

/** Add the handoff_to_agent tool (names only) + prompt line when this agent lists handoff targets. */
export function withHandoffTools(config, agent) {
  const spec = handoffToolSpec(agent);
  if (!spec.length) return config;
  config.phoneTools = { ...(config.phoneTools || {}), handoff: spec };
  config.systemPrompt = String(config.systemPrompt || "") + handoffPromptLine(agent);
  return config;
}

/** coturn use-auth-secret (TURN REST API) credentials: short-lived, per user, nothing stored. */
export function turnCredentials(secret, user = "otovoice", ttlSec = 3600, now = Date.now()) {
  const expiry = Math.floor(now / 1000) + Math.max(60, ttlSec);
  const username = expiry + ":" + String(user).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32);
  const credential = crypto.createHmac("sha1", secret).update(username).digest("base64");
  return { username, credential, expiresAt: expiry };
}

/** ICE servers for the browser: Google STUN + our coturn (TURN over UDP and TCP, TURNS when configured). */
export function iceServersFor(userId, { now = Date.now() } = {}) {
  const stun = String(process.env.OTOVOICE_WEBRTC_STUN || "stun:stun.l.google.com:19302")
    .split(",").map((s) => s.trim()).filter(Boolean);
  const servers = [{ urls: stun }];
  const secret = String(process.env.OTOVOICE_TURN_SECRET || "");
  const urls = String(process.env.OTOVOICE_TURN_URLS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (secret && urls.length) {
    const ttl = Number(process.env.OTOVOICE_TURN_TTL_SEC) || 3600;
    const { username, credential } = turnCredentials(secret, userId, ttl, now);
    servers.push({ urls, username, credential });
  }
  return servers;
}

export async function forwardToEngine(method, body, timeoutMs = 15000) {
  const res = await fetch(engineBaseUrl() + "/api/offer", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

const cleanSdp = (v) => (typeof v === "string" && v.length < 200000 ? v : "");

/** POST /api/otovoice/engine/offer — authenticated user's SDP offer (new call or renegotiation). */
export async function handleEngineOffer(req, res, deps = {}) {
  const userId = String(req.userId || "");
  if (!userId) return res.status(401).json({ error: "unauthorized" });
  const body = req.body || {};
  const sdp = cleanSdp(body.sdp);
  if (!sdp || body.type !== "offer") return res.status(400).json({ error: "sdp_offer_required" });
  pruneSessions();

  // Renegotiation / ICE restart of an existing call: only the owner may touch it.
  if (body.pc_id) {
    const owner = pcOwners.get(String(body.pc_id));
    if (!owner || owner.userId !== userId) return res.status(404).json({ error: "peer_not_found" });
    try {
      const { status, data } = await (deps.forward || forwardToEngine)("POST", { sdp, type: "offer", pc_id: String(body.pc_id), restart_pc: !!body.restart_pc });
      return res.status(status).json(data);
    } catch {
      return res.status(502).json({ error: "engine_unreachable", fallback: true });
    }
  }

  const health = await (deps.health || engineHealth)();
  if (!health.enabled) return res.status(503).json({ error: "engine_disabled", fallback: true });
  if (!health.healthy) return res.status(503).json({ error: "engine_down", fallback: true });
  if (!allowOffer(userId)) return res.status(429).json({ error: "too_many_calls" });

  const rd = body.requestData && typeof body.requestData === "object" ? body.requestData : {};
  const agentId = String(rd.agentId || "");
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(agentId)) return res.status(400).json({ error: "agent_required" });
  const findAgent = deps.findAgent || ((id, uid) => OtoVoiceAgent.findOne({ _id: id, userId: uid }).lean());
  let agent;
  try {
    agent = await findAgent(agentId, userId);
  } catch {
    agent = null;
  }
  if (!agent) return res.status(404).json({ error: "agent_not_found" });

  const variables = rd.variables && typeof rd.variables === "object" ? rd.variables : {};
  const tz = resolveCallTimezone(agent, String(rd.timezone || ""));
  const live = await (deps.prepareLive || prepareEngineLiveData)({ agent, userId, timezone: tz });
  const config = withHandoffTools(buildEngineSessionConfig({ agent, variables, timezone: tz, messages: Array.isArray(rd.messages) ? rd.messages : [], live }), agent);
  const sessionId = crypto.randomUUID();
  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(sessionId, { userId, agent, integration: live.integration || null, token, pcId: "", createdAt: Date.now(), reported: false, greeting: config.greeting, variables, timezone: tz });

  let out;
  try {
    out = await (deps.forward || forwardToEngine)("POST", {
      sdp,
      type: "offer",
      requestData: { config, sessionId, callbackUrl: callbackUrl(), callbackToken: token, actionUrl: callbackUrl(ENGINE_ACTION_PATH) },
    });
  } catch {
    sessions.delete(sessionId);
    return res.status(502).json({ error: "engine_unreachable", fallback: true });
  }
  if (out.status !== 200 || !out.data?.sdp || !out.data?.pc_id) {
    sessions.delete(sessionId);
    const code = out.data?.error || "engine_offer_failed";
    return res.status(out.status >= 400 ? out.status : 502).json({ error: code, fallback: out.status === 503 });
  }
  const s = sessions.get(sessionId);
  s.pcId = String(out.data.pc_id);
  pcOwners.set(s.pcId, { userId, sessionId });
  console.log("[OtoVoice Engine] webrtc offer ok userId=" + userId + " agent=" + agent._id + " tts=" + config.ttsProvider + " llm=" + config.llmModel);
  return res.json({ sdp: out.data.sdp, type: out.data.type || "answer", pc_id: s.pcId });
}

/** PATCH /api/otovoice/engine/offer — trickle ICE candidates for the caller's own peer connection. */
export async function handleEngineIcePatch(req, res, deps = {}) {
  const userId = String(req.userId || "");
  const body = req.body || {};
  const owner = pcOwners.get(String(body.pc_id || ""));
  if (!userId || !owner || owner.userId !== userId) return res.status(404).json({ error: "peer_not_found" });
  const candidates = (Array.isArray(body.candidates) ? body.candidates : []).slice(0, 50).map((c) => ({
    candidate: typeof c?.candidate === "string" ? c.candidate.slice(0, 1000) : "",
    sdp_mid: c?.sdp_mid == null ? null : String(c.sdp_mid).slice(0, 32),
    sdp_mline_index: Number.isInteger(c?.sdp_mline_index) ? c.sdp_mline_index : 0,
  }));
  try {
    const { status, data } = await (deps.forward || forwardToEngine)("PATCH", { pc_id: String(body.pc_id), candidates }, 5000);
    return res.status(status).json(data);
  } catch {
    return res.status(502).json({ error: "engine_unreachable" });
  }
}

const isLoopback = (addr) => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(String(addr || ""));

/** Internal (engine -> Node, loopback only, one-time token): the call ended; save it and run post-call learning. */
export async function handleEngineCallReport(req, res, deps = {}) {
  if (!isLoopback(req.socket?.remoteAddress) || req.headers["x-forwarded-for"] || req.headers["x-real-ip"]) {
    return res.status(404).end();
  }
  const body = req.body || {};
  const s = sessions.get(String(body.sessionId || ""));
  const given = Buffer.from(String(body.token || ""));
  const want = Buffer.from(s?.token || "");
  if (!s || s.reported || given.length !== want.length || !want.length || !crypto.timingSafeEqual(given, want)) {
    return res.status(403).json({ error: "invalid_session" });
  }
  s.reported = true;
  sessions.delete(String(body.sessionId));
  if (s.pcId) pcOwners.delete(s.pcId);
  const transcript = (Array.isArray(body.transcript) ? body.transcript : []).slice(0, 400)
    .filter((t) => t && (t.role === "user" || t.role === "assistant") && String(t.text || "").trim())
    .map((t) => ({ role: t.role, text: String(t.text).slice(0, 2000), ts: new Date(Number(t.ts) || Date.now()), ...(t.interrupted ? { interrupted: true } : {}) }));
  const timings = (Array.isArray(body.timings) ? body.timings : []).slice(0, 200).filter((t) => t && typeof t === "object");
  const startedAt = Number(body.startedAt) || s.createdAt;
  const endedAt = Number(body.endedAt) || Date.now();
  if (typeof s.onReport === "function") {
    // Website widget (and other live WebRTC channels): the owner of the session settles and bills it.
    try {
      await s.onReport({ transcript, timings, startedAt, endedAt, connected: body.connected !== false, handoffs: s.handoffs || null, agent: s.originAgent || s.agent, current: s.agent });
      return res.json({ ok: true });
    } catch (err) {
      console.log("[OtoVoice Engine] live report failed: " + err.message);
      return res.status(500).json({ error: "save_failed" });
    }
  }
  if (body.connected === false) return res.json({ ok: true, callId: null });
  console.log("[OtoVoice Engine] call ended userId=" + s.userId + " turns=" + timings.length + " bargeIns=" + (Number(body.bargeIns) || 0));
  try {
    const call = await saveEngineCall({ userId: s.userId, agent: s.originAgent || s.agent, startedAt, endedAt, transcript, timings, integration: s.integration, handoffs: s.handoffs || null, deps });
    return res.json({ ok: true, callId: call?._id || null });
  } catch (err) {
    console.log("[OtoVoice Engine] save failed: " + err.message);
    return res.status(500).json({ error: "save_failed" });
  }
}

/**
 * Internal (engine -> Node, loopback only, per-session token): the agent's tools during a Test Lab call.
 * Test Lab supports handoff_to_agent (target's DRAFT, like the Test Lab itself); phone calls use telnyxPhone.js.
 */
export async function handleEngineAction(req, res, deps = {}) {
  if (!isLoopback(req.socket?.remoteAddress) || req.headers["x-forwarded-for"] || req.headers["x-real-ip"]) {
    return res.status(404).end();
  }
  const body = req.body || {};
  const s = sessions.get(String(body.sessionId || ""));
  const given = Buffer.from(String(body.token || ""));
  const want = Buffer.from(s?.token || "");
  if (!s || s.reported || given.length !== want.length || !want.length || !crypto.timingSafeEqual(given, want)) {
    return res.status(403).json({ ok: false, error: "invalid_session" });
  }
  if (body.action !== "handoff") return res.json({ ok: false, error: "unknown_action" });
  if ((s.handoffs || []).length >= MAX_HANDOFFS_PER_CALL) return res.json({ ok: false, error: "handoff_limit" });
  const t = resolveHandoffTarget(s.agent, body.agent);
  if (!t) return res.json({ ok: false, error: "unknown_target" });
  const findAgent = deps.findAgent || ((id, uid) => OtoVoiceAgent.findOne({ _id: id, userId: uid }).lean());
  const found = await findAgent(t.agentId, s.userId).catch(() => null);
  // Live channels (website widget) hand off to the target's PUBLISHED version; the Test Lab uses its draft.
  const target = found && s.live ? publishedVersionOf(found) : found;
  if (!target || target.active === false) return res.json({ ok: false, error: "target_not_found" });
  const summary = String(body.summary || "").slice(0, 400);
  const live = await (deps.prepareLive || prepareEngineLiveData)({ agent: target, userId: s.userId, timezone: s.timezone });
  const next = withHandoffTools(buildEngineSessionConfig({ agent: target, variables: s.variables || {}, timezone: s.timezone || "", messages: [], live }), target);
  next.systemPrompt = String(next.systemPrompt || "") + takeoverNote({ fromAgent: s.agent, target, summary, label: t.name });
  const rec = publicHandoff({ fromAgentId: s.agent?._id, fromName: s.agent?.name, toAgentId: target._id, toName: target.name, label: t.name, summary, at: new Date() });
  s.originAgent ||= s.agent;
  s.agent = target;
  (s.handoffs ||= []).push(rec);
  console.log("[OtoVoice Engine] handoff session=" + String(body.sessionId).slice(0, 8) + " to=" + target._id);
  return res.json({ ok: true, agentName: target.name, config: handoffEngineConfig(next) });
}

function publishedVersionOf(agent) {
  const v = Number(agent?.publishedVersion) || 0;
  const snap = v ? (agent.versions || []).find((x) => Number(x.version) === v)?.snapshot : null;
  return snap ? { ...agent, ...snap, _id: agent._id, userId: agent.userId, publishedVersion: v } : agent;
}

/** Other live WebRTC channels (website widget) reuse this session registry, ICE ownership and handoff handler. */
export function registerEngineSession(sessionId, data) {
  pruneSessions();
  sessions.set(sessionId, { pcId: "", createdAt: Date.now(), reported: false, ...data });
}

export function bindEnginePeer(sessionId, pcId, owner = {}) {
  const s = sessions.get(sessionId);
  if (!s) return;
  s.pcId = pcId;
  pcOwners.set(pcId, { sessionId, ...owner });
}

export function enginePeerOwner(pcId) {
  return pcOwners.get(String(pcId || "")) || null;
}

export function dropEngineSession(sessionId) {
  const s = sessions.get(sessionId);
  sessions.delete(sessionId);
  if (s?.pcId) pcOwners.delete(s.pcId);
}

export const __test = { sessions, pcOwners, offerHits };
