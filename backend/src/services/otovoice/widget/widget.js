import crypto from "node:crypto";
import { OtoVoiceAgent, OtoVoiceCall, OtoVoiceWallet } from "../../../models/otovoice/index.js";
import { isTestModeEnabled } from "../utils/billingGuard.js";
import { affordableSeconds, preCallCheck, voiceTierFor } from "../billing/metering.js";
import {
  bindEnginePeer,
  buildEngineSessionConfig,
  callbackUrl,
  dropEngineSession,
  ENGINE_ACTION_PATH,
  engineHealth,
  enginePeerOwner,
  forwardToEngine,
  iceServersFor,
  prepareEngineLiveData,
  registerEngineSession,
  resolveCallTimezone,
  withHandoffTools,
} from "../engine/engineProxy.js";
import { pickVariant } from "../abtest/abtest.js";
import { settleAndAnalyzeCall } from "../audio/fsBridge.js";
import { dispatchCallWebhook } from "../webhooks/dispatcher.js";

/**
 * Embeddable website call widget: a visitor on the customer's site talks to an OTO Voice agent over WebRTC
 * (the same Pipecat SmallWebRTC path as the Test Lab). Public, so it is locked down:
 *  - per-agent public key (rotatable), widget must be enabled, Origin/Referer must be on the agent's domain allowlist
 *    (plus the otodial.com preview page);
 *  - per-IP hourly limit, per-agent concurrent and daily caps, short TURN credentials;
 *  - billed from the wallet like any live call (plan minutes first), hard-capped to what the wallet covers;
 *    Test mode keeps its existing rule (free, like inbound calls) and the daily cap still applies.
 */

export const WIDGET_PREFIX = "/api/otovoice-public/widget/";
const KEY_RE = /^ovw_[a-f0-9]{32}$/;
const clip = (v, n) => String(v ?? "").trim().slice(0, n);
const clamp = (v, lo, hi, d) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d;
};

export const newWidgetKey = () => "ovw_" + crypto.randomBytes(16).toString("hex");

/** Hostname or *.wildcard; strips scheme/path. Returns "" when invalid. */
export function cleanDomain(raw) {
  let s = String(raw || "").trim().toLowerCase();
  if (!s) return "";
  s = s.replace(/^[a-z]+:\/\//, "").split("/")[0].split("?")[0].split("#")[0].replace(/:\d+$/, "");
  if (s === "localhost") return s;
  return /^(\*\.)?([a-z0-9-]+\.)+[a-z]{2,63}$/.test(s) ? s : "";
}

export function normalizeWidget(input = {}, existing = null) {
  const domains = [];
  for (const d of (Array.isArray(input.allowedDomains) ? input.allowedDomains : String(input.allowedDomains || "").split(/[\s,]+/)).slice(0, 30)) {
    const c = cleanDomain(d);
    if (c && !domains.includes(c)) domains.push(c);
    if (domains.length >= 10) break;
  }
  const enabled = Boolean(input.enabled);
  if (enabled && !domains.length) return { error: "Add at least one website domain (for example example.com) before turning the widget on." };
  const color = /^#[0-9a-f]{6}$/i.test(String(input.color || "")) ? String(input.color) : existing?.color || "#2563eb";
  return {
    widget: {
      enabled,
      publicKey: existing?.publicKey && KEY_RE.test(existing.publicKey) ? existing.publicKey : newWidgetKey(),
      allowedDomains: domains,
      buttonLabel: clip(input.buttonLabel, 30) || "Talk to us",
      color,
      position: input.position === "left" ? "left" : "right",
      maxMinutes: clamp(input.maxMinutes, 1, 15, 5),
      callsPerIpPerHour: clamp(input.callsPerIpPerHour, 1, 30, 6),
      dailyCap: clamp(input.dailyCap, 1, 1000, 100),
      maxConcurrent: clamp(input.maxConcurrent, 1, 10, 3),
    },
  };
}

export function publicBase(env = process.env) {
  return String(env.OTOVOICE_PUBLIC_BASE_URL || "https://otodial.com").trim().replace(/\/+$/, "");
}

export function embedSnippet(key, env = process.env) {
  return '<script src="' + publicBase(env) + '/otovoice-widget.js" data-key="' + key + '" async></script>';
}

/** Browser origin (Origin, else Referer) must match the allowlist; the otodial.com preview page is always allowed. */
export function originAllowed(req, domains = [], env = process.env) {
  const raw = req.headers?.origin || req.headers?.referer || "";
  let host = "";
  try {
    host = new URL(String(raw)).hostname.toLowerCase();
  } catch {
    return false;
  }
  try {
    if (host === new URL(publicBase(env)).hostname.toLowerCase()) return true;
  } catch {}
  return domains.some((d) => (d.startsWith("*.") ? host === d.slice(2) || host.endsWith(d.slice(1)) : host === d || host === "www." + d));
}

export function clientIp(req) {
  return String(req.headers?.["x-real-ip"] || req.socket?.remoteAddress || "unknown").slice(0, 64);
}

const ipHits = new Map(); // agentId|ip -> [ts]
const active = new Map(); // agentId -> Set(sessionId)

export function allowIp(agentId, ip, max, now = Date.now()) {
  const k = agentId + "|" + ip;
  const hits = (ipHits.get(k) || []).filter((t) => now - t < 3600_000);
  if (hits.length >= max) {
    ipHits.set(k, hits);
    return false;
  }
  hits.push(now);
  ipHits.set(k, hits);
  if (ipHits.size > 20000) for (const [key, v] of ipHits) if (!v.some((t) => now - t < 3600_000)) ipHits.delete(key);
  return true;
}

function publishedOf(agent, rng) {
  const pick = pickVariant(agent, rng);
  if (pick) return { ...agent, ...pick.snapshot, _id: agent._id, userId: agent.userId, publishedVersion: pick.version, abVariant: pick.version };
  const v = Number(agent?.publishedVersion) || 0;
  const snap = v ? (agent.versions || []).find((x) => Number(x.version) === v)?.snapshot : null;
  return snap ? { ...agent, ...snap, _id: agent._id, userId: agent.userId, publishedVersion: v } : agent;
}

async function loadWidgetAgent(key, deps = {}) {
  if (!KEY_RE.test(String(key || ""))) return null;
  const Agent = deps.OtoVoiceAgent || OtoVoiceAgent;
  const agent = await Agent.findOne({ "widget.publicKey": key }).lean();
  if (!agent?.widget?.enabled || agent.active === false) return null;
  return agent;
}

const deny = (res, code, error, extra = {}) => res.status(code).json({ error, ...extra });

/** GET /api/otovoice-public/widget/:key/config — what the embed needs (no secrets except short-lived TURN creds). */
export async function handleWidgetConfig(req, res, deps = {}) {
  const agent = await loadWidgetAgent(req.params?.key, deps);
  if (!agent) return deny(res, 404, "widget_not_found");
  if (!originAllowed(req, agent.widget.allowedDomains)) return deny(res, 403, "origin_not_allowed");
  res.set?.("Cache-Control", "no-store");
  const w = agent.widget;
  const live = publishedOf(agent, () => 0); // name only; the real variant is picked per call
  return res.json({
    agentName: clip(live.name, 60),
    buttonLabel: w.buttonLabel || "Talk to us",
    color: w.color || "#2563eb",
    position: w.position || "right",
    maxMinutes: w.maxMinutes || 5,
    iceServers: (deps.iceServersFor || iceServersFor)("w" + String(agent._id).slice(-12)),
  });
}

/** POST /api/otovoice-public/widget/:key/offer — visitor's SDP offer; starts a billed live call on the engine. */
export async function handleWidgetOffer(req, res, deps = {}) {
  const body = req.body || {};
  const sdp = typeof body.sdp === "string" && body.sdp.length < 200000 ? body.sdp : "";
  if (!sdp || body.type !== "offer") return deny(res, 400, "sdp_offer_required");
  const draft = await loadWidgetAgent(req.params?.key, deps);
  if (!draft) return deny(res, 404, "widget_not_found");
  const w = draft.widget;
  if (!originAllowed(req, w.allowedDomains)) return deny(res, 403, "origin_not_allowed");
  const agentId = String(draft._id);
  const userId = String(draft.userId);
  if (!allowIp(agentId, clientIp(req), w.callsPerIpPerHour || 6)) return deny(res, 429, "too_many_calls", { message: "Too many calls from this network. Try again later." });
  const running = active.get(agentId) || new Set();
  if (running.size >= (w.maxConcurrent || 3)) return deny(res, 429, "agent_busy", { message: "All lines are busy. Please try again in a minute." });
  const Call = deps.OtoVoiceCall || OtoVoiceCall;
  const today = await Call.countDocuments({ userId: draft.userId, agentId: draft._id, mode: "web_widget", startedAt: { $gte: new Date(Date.now() - 86400000) } });
  if (today >= (w.dailyCap || 100)) return deny(res, 429, "daily_cap", { message: "This assistant has reached its daily call limit." });

  const agent = publishedOf(draft, deps.rng);
  const wallet = await (deps.OtoVoiceWallet || OtoVoiceWallet).findOne({ userId: draft.userId }).lean();
  const free = isTestModeEnabled(wallet);
  const tier = voiceTierFor(agent, null);
  let maxSeconds = (w.maxMinutes || 5) * 60;
  if (!free) {
    const gate = preCallCheck(wallet, tier);
    if (!gate.allowed) return deny(res, 402, "unavailable", { message: "This assistant is unavailable right now." }); // never leak the owner's balance
    maxSeconds = Math.min(maxSeconds, Math.max(0, affordableSeconds(wallet, tier) - 3));
    if (maxSeconds < 30) return deny(res, 402, "unavailable", { message: "This assistant is unavailable right now." });
  }
  const health = await (deps.health || engineHealth)({ force: true });
  if (!health.healthy) return deny(res, 503, "engine_down", { message: "Voice is temporarily unavailable." });

  const tz = resolveCallTimezone(agent, "");
  const live = await (deps.prepareLive || prepareEngineLiveData)({ agent, userId, timezone: tz });
  const config = withHandoffTools(buildEngineSessionConfig({ agent, variables: { channel: "website" }, timezone: tz, messages: [], live }), agent);
  config.maxSeconds = Math.min(Number(config.maxSeconds) || maxSeconds, maxSeconds);
  config.systemPrompt = String(config.systemPrompt || "") + "\n\nThis is a voice call from a visitor on the company website (browser microphone), not a phone call. You do not know their phone number unless they tell you.";

  const call = await Call.create({
    userId: draft.userId, agentId: draft._id, agentName: agent.name, agentVersion: Number(agent.publishedVersion || 0),
    ...(agent.abVariant ? { abVariant: agent.abVariant } : {}),
    mode: "web_widget", direction: "inbound", status: "active", testCall: free, startedAt: new Date(),
    carrier: { provider: "webrtc" },
  });
  const callId = String(call._id);
  const sessionId = crypto.randomUUID();
  const token = crypto.randomBytes(32).toString("hex");
  running.add(sessionId);
  active.set(agentId, running);
  const release = () => { running.delete(sessionId); if (!running.size) active.delete(agentId); };
  const failTimer = setTimeout(async () => {
    release();
    dropEngineSession(sessionId);
    await Call.updateOne({ _id: callId, status: "active" }, { $set: { status: "failed", endedAt: new Date(), endReason: "no_audio_connection" } }).catch(() => {});
  }, (maxSeconds + 120) * 1000);
  failTimer.unref?.();

  (deps.register || registerEngineSession)(sessionId, {
    userId, agent, integration: live.integration || null, token, variables: { channel: "website" }, timezone: tz, live: true, widgetKey: w.publicKey,
    onReport: async ({ transcript, timings, startedAt, endedAt, connected, handoffs, agent: owner, current }) => {
      clearTimeout(failTimer);
      release();
      if (connected === false) {
        await Call.updateOne({ _id: callId }, { $set: { status: "failed", endedAt: new Date(), endReason: "no_audio_connection" } }).catch(() => {});
        return;
      }
      const seconds = Math.max(0, Math.round((endedAt - startedAt) / 1000));
      const ttfas = timings.map((t) => Number(t.ttfaMs)).filter((n) => n > 0);
      const avg = ttfas.length ? Math.round(ttfas.reduce((a, b) => a + b, 0) / ttfas.length) : undefined;
      const tiers = [owner || agent, current || agent].map((a) => voiceTierFor(a, null));
      await (deps.settle || settleAndAnalyzeCall)({
        callId, userId, agentId: draft._id, mode: free ? "web_widget_test" : "web_widget",
        rawDurationSeconds: seconds, transcript, latencies: avg ? { totalTurnLatencyMs: avg, totalMs: avg } : {},
        toolCalls: (handoffs || []).map((h) => ({ name: "handoff_to_agent", mode: "web_widget", args: { to: h.label || h.toName }, result: { ok: true, agent: h.toName }, ts: h.at })),
        integration: live.integration || null, complianceAgent: owner || agent, liveAgent: owner || agent,
        ...(handoffs?.length ? { tier: tiers.includes("cartesia") ? "cartesia" : "standard" } : {}),
      });
      if (handoffs?.length) await Call.updateOne({ _id: callId }, { $set: { handoffs } }).catch(() => {});
      if (!deps.skipWebhook) {
        (async () => {
          let doc = null;
          for (let i = 0; i < 10; i += 1) {
            await new Promise((r) => setTimeout(r, 3000));
            doc = await Call.findById(callId).lean();
            if (doc?.summary || (doc?.outcome && !["neutral", "unknown"].includes(doc.outcome))) break;
          }
          if (doc) await dispatchCallWebhook({ userId, call: doc, agent: owner || agent });
        })().catch(() => {});
      }
      console.log("[OtoVoice Widget] call ended callId=" + callId + " seconds=" + seconds + " free=" + free);
    },
  });

  let out;
  try {
    out = await (deps.forward || forwardToEngine)("POST", {
      sdp,
      type: "offer",
      requestData: { config, sessionId, callbackUrl: callbackUrl(), callbackToken: token, actionUrl: callbackUrl(ENGINE_ACTION_PATH) },
    });
  } catch {
    out = { status: 502, data: {} };
  }
  if (out.status !== 200 || !out.data?.sdp || !out.data?.pc_id) {
    clearTimeout(failTimer);
    release();
    dropEngineSession(sessionId);
    await Call.updateOne({ _id: callId }, { $set: { status: "failed", endedAt: new Date(), endReason: out.data?.error || "engine_offer_failed" } }).catch(() => {});
    return deny(res, out.status === 429 ? 429 : 503, "engine_unavailable", { message: "Voice is temporarily unavailable." });
  }
  (deps.bind || bindEnginePeer)(sessionId, String(out.data.pc_id), { widgetKey: w.publicKey });
  console.log("[OtoVoice Widget] call start callId=" + callId + " agent=" + agentId + " free=" + free + " maxSec=" + config.maxSeconds);
  return res.json({ sdp: out.data.sdp, type: out.data.type || "answer", pc_id: String(out.data.pc_id) });
}

/** PATCH /api/otovoice-public/widget/:key/offer — trickle ICE for the visitor's own peer connection. */
export async function handleWidgetIce(req, res, deps = {}) {
  const key = String(req.params?.key || "");
  const body = req.body || {};
  const owner = (deps.peerOwner || enginePeerOwner)(body.pc_id);
  if (!KEY_RE.test(key) || !owner || owner.widgetKey !== key) return deny(res, 404, "peer_not_found");
  const candidates = (Array.isArray(body.candidates) ? body.candidates : []).slice(0, 50).map((c) => ({
    candidate: typeof c?.candidate === "string" ? c.candidate.slice(0, 1000) : "",
    sdp_mid: c?.sdp_mid == null ? null : String(c.sdp_mid).slice(0, 32),
    sdp_mline_index: Number.isInteger(c?.sdp_mline_index) ? c.sdp_mline_index : 0,
  }));
  try {
    const { status, data } = await (deps.forward || forwardToEngine)("PATCH", { pc_id: String(body.pc_id), candidates }, 5000);
    return res.status(status).json(data);
  } catch {
    return deny(res, 502, "engine_unreachable");
  }
}

export const __test = { ipHits, active };
