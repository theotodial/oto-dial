import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  handleEngineOffer,
  handleEngineIcePatch,
  handleEngineCallReport,
  iceServersFor,
  turnCredentials,
  callbackUrl,
  ENGINE_REPORT_PATH,
  __test,
} from "../src/services/otovoice/engine/engineProxy.js";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (p) => readFileSync(root + p, "utf8");

function mockRes() {
  const r = { statusCode: 200, body: undefined };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.end = () => r;
  return r;
}

const agent = { _id: "a1", userId: "u1", name: "Sarah", firstMessage: "Hi, this is Sarah!", voice: "aura-2-thalia-en", variableDefaults: { company_name: "Bright Smile" } };
const okHealth = async () => ({ enabled: true, healthy: true });
const findAgent = async (id, uid) => (id === "a1" && uid === "u1" ? agent : null);
const prepareLive = async () => ({ sheetContext: "", calendarContext: "", liveDataNote: "", integration: null });
const SDP = "v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\n";

describe("OTO Voice WebRTC signaling (SmallWebRTC via Node)", () => {
  beforeEach(() => {
    __test.sessions.clear();
    __test.pcOwners.clear();
    __test.offerHits.clear();
  });

  it("forwards an authenticated offer with the agent config + one-time callback token, returns the answer", async () => {
    let sent;
    const forward = async (method, body) => { sent = { method, body }; return { status: 200, data: { sdp: "answer-sdp", type: "answer", pc_id: "pc-1" } }; };
    const res = mockRes();
    await handleEngineOffer({ userId: "u1", body: { sdp: SDP, type: "offer", requestData: { agentId: "a1", timezone: "America/New_York" } } }, res, { health: okHealth, findAgent, prepareLive, forward });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { sdp: "answer-sdp", type: "answer", pc_id: "pc-1" });
    assert.equal(sent.method, "POST");
    assert.equal(sent.body.requestData.config.type, "config");
    assert.match(sent.body.requestData.config.greeting, /Sarah/);
    assert.match(sent.body.requestData.callbackToken, /^[0-9a-f]{64}$/);
    assert.equal(sent.body.requestData.callbackUrl, callbackUrl());
    assert.ok(callbackUrl().startsWith("http://127.0.0.1:"));
    assert.ok(callbackUrl().endsWith(ENGINE_REPORT_PATH));
    assert.equal(__test.pcOwners.get("pc-1").userId, "u1");
  });

  it("rejects missing auth, missing SDP, other users' agents; signals fallback when the engine is off or down", async () => {
    const forward = async () => { throw new Error("must not forward"); };
    let res = mockRes();
    await handleEngineOffer({ userId: "", body: { sdp: SDP, type: "offer" } }, res, { forward });
    assert.equal(res.statusCode, 401);
    res = mockRes();
    await handleEngineOffer({ userId: "u1", body: { type: "offer" } }, res, { forward });
    assert.equal(res.statusCode, 400);
    res = mockRes();
    await handleEngineOffer({ userId: "u2", body: { sdp: SDP, type: "offer", requestData: { agentId: "a1" } } }, res, { health: okHealth, findAgent, prepareLive, forward });
    assert.equal(res.statusCode, 404);
    res = mockRes();
    await handleEngineOffer({ userId: "u1", body: { sdp: SDP, type: "offer", requestData: { agentId: "a1" } } }, res, { health: async () => ({ enabled: true, healthy: false }), forward });
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.fallback, true);
    res = mockRes();
    await handleEngineOffer({ userId: "u1", body: { sdp: SDP, type: "offer", requestData: { agentId: "a1" } } }, res, { health: async () => ({ enabled: false }), forward });
    assert.equal(res.body.error, "engine_disabled");
  });

  it("renegotiation and trickle ICE only reach the caller's own peer connection", async () => {
    __test.pcOwners.set("pc-9", { userId: "u1", sessionId: "s" });
    const calls = [];
    const forward = async (method, body) => { calls.push([method, body]); return { status: 200, data: { ok: true } }; };
    let res = mockRes();
    await handleEngineIcePatch({ userId: "u2", body: { pc_id: "pc-9", candidates: [] } }, res, { forward });
    assert.equal(res.statusCode, 404);
    res = mockRes();
    await handleEngineIcePatch({ userId: "u1", body: { pc_id: "pc-9", candidates: [{ candidate: "candidate:1 1 udp 1 1.2.3.4 5 typ host", sdp_mid: "0", sdp_mline_index: 0 }] } }, res, { forward });
    assert.equal(res.statusCode, 200);
    assert.equal(calls[0][0], "PATCH");
    assert.equal(calls[0][1].candidates.length, 1);
    res = mockRes();
    await handleEngineOffer({ userId: "u2", body: { sdp: SDP, type: "offer", pc_id: "pc-9", restart_pc: true } }, res, { forward });
    assert.equal(res.statusCode, 404);
  });

  it("rate-limits call starts per user", async () => {
    const forward = async () => ({ status: 200, data: { sdp: "x", type: "answer", pc_id: crypto.randomUUID() } });
    let last;
    for (let i = 0; i < 13; i++) {
      last = mockRes();
      await handleEngineOffer({ userId: "u1", body: { sdp: SDP, type: "offer", requestData: { agentId: "a1" } } }, last, { health: okHealth, findAgent, prepareLive, forward });
    }
    assert.equal(last.statusCode, 429);
  });

  it("call report: loopback only, no proxy headers, token must match and is single use", async () => {
    __test.sessions.set("s1", { userId: "u1", agent, integration: null, token: "a".repeat(64), pcId: "pc-1", createdAt: Date.now(), reported: false });
    const saved = [];
    const deps = { skipAnalysis: true, OtoVoiceCall: { create: async (doc) => { saved.push(doc); return { _id: "c1" }; } } };
    const body = { sessionId: "s1", token: "a".repeat(64), transcript: [{ role: "assistant", text: "Hi!", ts: 1 }, { role: "user", text: "Do you see kids?", ts: 2 }], timings: [{ turn: 1, ttfaMs: 700 }], startedAt: Date.now() - 5000, endedAt: Date.now() };
    let res = mockRes();
    await handleEngineCallReport({ socket: { remoteAddress: "203.0.113.5" }, headers: {}, body }, res, deps);
    assert.equal(res.statusCode, 404);
    res = mockRes();
    await handleEngineCallReport({ socket: { remoteAddress: "127.0.0.1" }, headers: { "x-forwarded-for": "1.2.3.4" }, body }, res, deps);
    assert.equal(res.statusCode, 404);
    res = mockRes();
    await handleEngineCallReport({ socket: { remoteAddress: "127.0.0.1" }, headers: {}, body: { ...body, token: "b".repeat(64) } }, res, deps);
    assert.equal(res.statusCode, 403);
    res = mockRes();
    await handleEngineCallReport({ socket: { remoteAddress: "127.0.0.1" }, headers: {}, body }, res, deps);
    assert.equal(res.statusCode, 200);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].mode, "webrtc_test");
    assert.equal(saved[0].latency.totalMs, 700);
    res = mockRes();
    await handleEngineCallReport({ socket: { remoteAddress: "127.0.0.1" }, headers: {}, body }, res, deps);
    assert.equal(res.statusCode, 403);
  });

  it("ICE servers: Google STUN always; coturn TURN with short-lived REST credentials only when configured", () => {
    const saved = { s: process.env.OTOVOICE_TURN_SECRET, u: process.env.OTOVOICE_TURN_URLS };
    try {
      delete process.env.OTOVOICE_TURN_SECRET;
      delete process.env.OTOVOICE_TURN_URLS;
      assert.deepEqual(iceServersFor("u1"), [{ urls: ["stun:stun.l.google.com:19302"] }]);
      process.env.OTOVOICE_TURN_SECRET = "test-secret";
      process.env.OTOVOICE_TURN_URLS = "turn:turn.example:3478?transport=udp,turn:turn.example:3478?transport=tcp";
      const now = Date.UTC(2026, 0, 1);
      const list = iceServersFor("u1", { now });
      assert.equal(list.length, 2);
      assert.equal(list[1].urls.length, 2);
      const exp = Math.floor(now / 1000) + 3600;
      assert.equal(list[1].username, exp + ":u1");
      assert.equal(list[1].credential, crypto.createHmac("sha1", "test-secret").update(exp + ":u1").digest("base64"));
      assert.equal(turnCredentials("k", "u$1", 10, 0).username, "60:u1");
    } finally {
      if (saved.s === undefined) delete process.env.OTOVOICE_TURN_SECRET; else process.env.OTOVOICE_TURN_SECRET = saved.s;
      if (saved.u === undefined) delete process.env.OTOVOICE_TURN_URLS; else process.env.OTOVOICE_TURN_URLS = saved.u;
    }
  });

  it("the old PCM WebSocket path and browser PCM player are gone", () => {
    assert.equal(existsSync(root + "frontend/src/otovoice/pcmPlayer.js"), false);
    const proxy = read("backend/src/services/otovoice/engine/engineProxy.js");
    assert.doesNotMatch(proxy, /WebSocketServer|engine\/ws/);
    const py = read("otovoice-engine/engine.py");
    assert.doesNotMatch(py, /@app\.websocket|FastAPIWebsocketTransport/);
    assert.match(py, /SmallWebRTCTransport\(/);
    assert.match(read("otovoice-engine/requirements.txt"), /webrtc/);
    const idx = read("backend/index.js");
    assert.match(idx, /app\.post\(ENGINE_REPORT_PATH/);
  });
});
