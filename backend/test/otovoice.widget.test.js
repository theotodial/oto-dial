import test from "node:test";
import assert from "node:assert/strict";
import { normalizeWidget, cleanDomain, originAllowed, allowIp, embedSnippet, handleWidgetOffer, handleWidgetConfig, handleWidgetIce, __test } from "../src/services/otovoice/widget/widget.js";

const KEY = "ovw_" + "a".repeat(32);
const env = { OTOVOICE_PUBLIC_BASE_URL: "https://otodial.com" };

function mockRes() {
  return { code: 200, body: null, headers: {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, set(k, v) { this.headers[k] = v; } };
}

function agentDoc(widget = {}) {
  return {
    _id: "64b000000000000000000001", userId: "64b000000000000000000002", name: "Draft name", active: true, publishedVersion: 2,
    versions: [{ version: 2, snapshot: { name: "Published Ava", systemPrompt: "Be helpful." } }],
    widget: { enabled: true, publicKey: KEY, allowedDomains: ["example.com"], maxMinutes: 5, callsPerIpPerHour: 2, dailyCap: 100, maxConcurrent: 3, ...widget },
  };
}

function models({ agent = agentDoc(), wallet = null, today = 0 } = {}) {
  const created = [];
  const updates = [];
  return {
    created, updates,
    OtoVoiceAgent: { findOne: (q) => ({ lean: async () => (q["widget.publicKey"] === agent?.widget?.publicKey ? agent : null) }) },
    OtoVoiceWallet: { findOne: () => ({ lean: async () => wallet }) },
    OtoVoiceCall: {
      countDocuments: async () => today,
      create: async (doc) => { created.push(doc); return { _id: "64b0000000000000000000c" + created.length, ...doc }; },
      updateOne: async (q, u) => { updates.push([q, u]); return {}; },
      findById: () => ({ lean: async () => null }),
    },
  };
}

const req = (extra = {}) => ({ params: { key: KEY }, headers: { origin: "https://www.example.com", "x-real-ip": "203.0.113." + Math.floor(Math.random() * 250) }, body: { sdp: "v=0", type: "offer" }, ...extra });

test("normalizeWidget: domains cleaned, limits clamped, key kept, enabling needs a domain", () => {
  assert.match(normalizeWidget({ enabled: true, allowedDomains: [] }).error, /domain/);
  const out = normalizeWidget({ enabled: true, allowedDomains: "https://Shop.Example.com/path, bad_domain, example.com", maxMinutes: 99, callsPerIpPerHour: 0, color: "red" }).widget;
  assert.deepEqual(out.allowedDomains, ["shop.example.com", "example.com"]);
  assert.equal(out.maxMinutes, 15);
  assert.equal(out.callsPerIpPerHour, 1);
  assert.equal(out.color, "#2563eb");
  assert.match(out.publicKey, /^ovw_[a-f0-9]{32}$/);
  assert.equal(normalizeWidget({ allowedDomains: ["a.com"] }, { publicKey: KEY }).widget.publicKey, KEY);
  assert.equal(cleanDomain("*.Example.co.uk"), "*.example.co.uk");
  assert.equal(cleanDomain("javascript:alert(1)"), "");
  assert.match(embedSnippet(KEY, env), /otodial\.com\/otovoice-widget\.js" data-key="ovw_a+" async/);
});

test("originAllowed: exact, www., wildcard and the otodial preview; others refused", () => {
  const d = ["example.com", "*.shop.io"];
  assert.equal(originAllowed({ headers: { origin: "https://example.com" } }, d, env), true);
  assert.equal(originAllowed({ headers: { origin: "https://www.example.com" } }, d, env), true);
  assert.equal(originAllowed({ headers: { referer: "https://eu.shop.io/p" } }, d, env), true);
  assert.equal(originAllowed({ headers: { origin: "https://otodial.com" } }, d, env), true);
  assert.equal(originAllowed({ headers: { origin: "https://evil-example.com" } }, d, env), false);
  assert.equal(originAllowed({ headers: { origin: "https://example.com.evil.net" } }, d, env), false);
  assert.equal(originAllowed({ headers: {} }, d, env), false);
});

test("allowIp: per-agent per-IP hourly limit", () => {
  const now = 1_000_000;
  assert.equal(allowIp("agentX", "1.1.1.1", 2, now), true);
  assert.equal(allowIp("agentX", "1.1.1.1", 2, now + 1), true);
  assert.equal(allowIp("agentX", "1.1.1.1", 2, now + 2), false);
  assert.equal(allowIp("agentX", "2.2.2.2", 2, now + 2), true);
  assert.equal(allowIp("agentX", "1.1.1.1", 2, now + 3600_001), true);
});

test("config: unknown key 404, wrong site 403, allowed site gets published name + ICE", async () => {
  const m = models();
  let res = mockRes();
  await handleWidgetConfig({ params: { key: "ovw_" + "b".repeat(32) }, headers: { origin: "https://example.com" } }, res, m);
  assert.equal(res.code, 404);
  res = mockRes();
  await handleWidgetConfig({ params: { key: KEY }, headers: { origin: "https://other.com" } }, res, m);
  assert.equal(res.code, 403);
  res = mockRes();
  await handleWidgetConfig({ params: { key: KEY }, headers: { origin: "https://example.com" } }, res, { ...m, iceServersFor: () => [{ urls: "stun:x" }] });
  assert.equal(res.code, 200);
  assert.equal(res.body.agentName, "Published Ava");
  assert.deepEqual(res.body.iceServers, [{ urls: "stun:x" }]);
  const off = models({ agent: agentDoc({ enabled: false }) });
  res = mockRes();
  await handleWidgetConfig({ params: { key: KEY }, headers: { origin: "https://example.com" } }, res, off);
  assert.equal(res.code, 404);
});

const engineDeps = (m, extra = {}) => ({
  ...m,
  health: async () => ({ healthy: true }),
  prepareLive: async () => ({ integration: null }),
  register: (id, data) => { m.registered = { id, data }; },
  bind: (id, pc, owner) => { m.bound = { id, pc, owner }; },
  forward: async (method, payload) => { m.forwarded = payload; return { status: 200, data: { sdp: "answer-sdp", type: "answer", pc_id: "pc-1" } }; },
  ...extra,
});

test("offer: wallet without balance (Test mode off) is refused without leaking the balance", async () => {
  const m = models({ wallet: { testMode: false, balanceUsd: 0, planMinutesRemaining: 0 } });
  const res = mockRes();
  await handleWidgetOffer(req(), res, engineDeps(m));
  assert.equal(res.code, 402);
  assert.equal(res.body.error, "unavailable");
  assert.ok(!JSON.stringify(res.body).match(/balance|\$/i));
  assert.equal(m.created.length, 0);
});

test("offer: Test mode call is free, uses the published version, capped, and settles as web_widget_test", async () => {
  __test.active.clear();
  const m = models({ wallet: null });
  const res = mockRes();
  const settled = [];
  await handleWidgetOffer(req(), res, engineDeps(m, { settle: async (x) => { settled.push(x); }, skipWebhook: true }));
  assert.equal(res.code, 200, JSON.stringify(res.body));
  assert.equal(res.body.pc_id, "pc-1");
  assert.equal(m.created[0].mode, "web_widget");
  assert.equal(m.created[0].testCall, true);
  assert.equal(m.created[0].agentName, "Published Ava");
  assert.equal(m.created[0].agentVersion, 2);
  const cfg = m.forwarded.requestData.config;
  assert.ok(cfg.maxSeconds <= 300);
  assert.match(cfg.systemPrompt, /company website/);
  assert.equal(m.bound.owner.widgetKey, KEY);
  assert.equal(__test.active.get("64b000000000000000000001").size, 1);
  await m.registered.data.onReport({ transcript: [{ role: "user", text: "hi" }], timings: [{ ttfaMs: 500 }], startedAt: 0, endedAt: 42_000, handoffs: null, agent: m.registered.data.agent });
  assert.equal(settled[0].mode, "web_widget_test");
  assert.equal(settled[0].rawDurationSeconds, 42);
  assert.equal(__test.active.has("64b000000000000000000001"), false);
});

test("offer: paid wallet is billed as web_widget and capped to affordable time; never-connected peers are not billed", async () => {
  __test.active.clear();
  const m = models({ wallet: { testMode: false, balanceUsd: 50, planMinutesRemaining: 0 } });
  const res = mockRes();
  const settled = [];
  await handleWidgetOffer(req(), res, engineDeps(m, { settle: async (x) => { settled.push(x); }, skipWebhook: true }));
  assert.equal(res.code, 200, JSON.stringify(res.body));
  assert.equal(m.created[0].testCall, false);
  await m.registered.data.onReport({ transcript: [], timings: [], startedAt: 0, endedAt: 1, connected: false });
  assert.equal(settled.length, 0);
  assert.equal(m.updates.at(-1)[1].$set.endReason, "no_audio_connection");
  const res2 = mockRes();
  await handleWidgetOffer(req(), res2, engineDeps(m, { settle: async (x) => { settled.push(x); }, skipWebhook: true }));
  await m.registered.data.onReport({ transcript: [{ role: "user", text: "hi" }], timings: [], startedAt: 0, endedAt: 61_000 });
  assert.equal(settled[0].mode, "web_widget");
});

test("offer: wrong origin, per-IP limit, concurrency and daily cap", async () => {
  __test.active.clear();
  let m = models();
  let res = mockRes();
  await handleWidgetOffer(req({ headers: { origin: "https://evil.com", "x-real-ip": "9.9.9.9" } }), res, engineDeps(m));
  assert.equal(res.code, 403);
  const ipReq = () => req({ headers: { origin: "https://example.com", "x-real-ip": "198.51.100.7" } });
  for (let i = 0; i < 2; i += 1) { res = mockRes(); await handleWidgetOffer(ipReq(), res, engineDeps(m)); assert.equal(res.code, 200); }
  res = mockRes();
  await handleWidgetOffer(ipReq(), res, engineDeps(m));
  assert.equal(res.code, 429);
  assert.equal(res.body.error, "too_many_calls");
  m = models({ agent: agentDoc({ maxConcurrent: 2, callsPerIpPerHour: 30 }) });
  res = mockRes();
  await handleWidgetOffer(req(), res, engineDeps(m));
  assert.equal(res.body.error, "agent_busy");
  __test.active.clear();
  m = models({ today: 100 });
  res = mockRes();
  await handleWidgetOffer(req(), res, engineDeps(m));
  assert.equal(res.body.error, "daily_cap");
  __test.active.clear();
});

test("ICE patch: only the visitor's own peer with the same key", async () => {
  let res = mockRes();
  await handleWidgetIce({ params: { key: KEY }, body: { pc_id: "pc-x", candidates: [] } }, res, { peerOwner: () => ({ widgetKey: "ovw_" + "c".repeat(32) }) });
  assert.equal(res.code, 404);
  res = mockRes();
  let sent = null;
  await handleWidgetIce({ params: { key: KEY }, body: { pc_id: "pc-1", candidates: [{ candidate: "candidate:1", sdp_mid: "0", sdp_mline_index: 0 }] } }, res,
    { peerOwner: () => ({ widgetKey: KEY }), forward: async (m, p) => { sent = p; return { status: 200, data: { ok: true } }; } });
  assert.equal(res.code, 200);
  assert.equal(sent.candidates[0].candidate, "candidate:1");
});
