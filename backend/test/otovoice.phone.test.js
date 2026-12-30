import test from "node:test";
import assert from "node:assert/strict";
import { startPhoneCall, toE164, isNanp, resolveCallerId, handlePhoneEvent, handlePhoneReport, handlePhoneAction, liveAgent, __test } from "../src/services/otovoice/phone/telnyxPhone.js";

const q = (v) => ({ lean: async () => v, select() { return this; } });
function fakes({ owned = ["+18334932923"], testMode = true, testCallsToday = 0, balance = 0, dnc = false } = {}) {
  const calls = [];
  const updates = [];
  return {
    calls, updates,
    deps: {
      config: { enabled: true, apiKey: "k", connectionId: "c1", publicBase: "https://otodial.com", maxConcurrent: 3, testCallsPerDay: 2, maxSeconds: 600 },
      OtoVoiceAgent: { findOne: () => q({ _id: "a".repeat(24), name: "OtoDental", callerId: "" }) },
      PhoneNumber: { find: () => q(owned.map((p) => ({ phoneNumber: p }))) },
      OtoVoiceContact: { findOne: () => q(dnc ? { dnc: true } : null) },
      OtoVoiceWallet: { findOne: () => q({ testMode, balanceUsd: balance }) },
      OtoVoiceCall: {
        countDocuments: async (f) => (f.testCall ? testCallsToday : 0),
        create: async (doc) => { calls.push(doc); return { _id: "c".repeat(24), ...doc }; },
        findByIdAndUpdate: async (id, u) => { updates.push(u); return null; },
        findById: () => q(null),
      },
      engineHealth: async () => ({ enabled: true, healthy: true }),
      prepareLive: async () => ({ integration: null }),
      forwardPrepare: async (body) => { fakes.lastPrepare = body; return { status: 200, data: { ok: true } }; },
      fetchImpl: async (url, init) => { fakes.lastDial = { url, body: JSON.parse(init.body) }; return { ok: true, status: 200, json: async () => ({ data: { call_control_id: "v3:abc" } }) }; },
    },
  };
}

test("phone helpers normalise numbers and restrict to US/Canada", () => {
  assert.equal(toE164("(415) 555-2671"), "+14155552671");
  assert.equal(toE164("+923001234567"), "+923001234567");
  assert.equal(isNanp("+14155552671"), true);
  assert.equal(isNanp("+923001234567"), false);
});

test("caller ID must be a number on the account", async () => {
  const PhoneModel = { find: () => q([{ phoneNumber: "+18334932923" }]) };
  assert.equal(await resolveCallerId({ userId: "u", requested: "+12125550100", PhoneModel }), "");
  assert.equal(await resolveCallerId({ userId: "u", requested: "", PhoneModel }), "+18334932923");
});

test("Call my phone dials Telnyx with a bidirectional PCMU stream to the engine", async () => {
  const f = fakes();
  const out = await startPhoneCall({ userId: "u1", agentId: "a".repeat(24), toNumber: "4155552671", kind: "test" }, f.deps);
  assert.equal(out.ok, true);
  assert.equal(out.fromNumber, "+18334932923");
  assert.equal(out.testCall, true);
  assert.equal(fakes.lastDial.url, "https://api.telnyx.com/v2/calls");
  const b = fakes.lastDial.body;
  assert.equal(b.connection_id, "c1");
  assert.equal(b.to, "+14155552671");
  assert.equal(b.stream_bidirectional_mode, "rtp");
  assert.equal(b.stream_bidirectional_codec, "PCMU");
  assert.match(b.stream_url, /^wss:\/\/otodial\.com\/api\/otovoice-phone\/stream\/[a-f0-9]{64}$/);
  assert.equal(fakes.lastPrepare.config ? true : false, true);
  assert.equal(f.calls[0].testCall, true);
  __test.sessions.clear();
  __test.byCallControl.clear();
});

test("Call my phone refuses spoofed caller ID, DNC, non-NANP, daily cap and empty wallet", async () => {
  const id = "a".repeat(24);
  assert.equal((await startPhoneCall({ userId: "u", agentId: id, toNumber: "+14155552671", fromNumber: "+12125550100" }, fakes().deps)).error, "caller_id_not_owned");
  assert.equal((await startPhoneCall({ userId: "u", agentId: id, toNumber: "+923001234567" }, fakes().deps)).error, "us_canada_only");
  assert.equal((await startPhoneCall({ userId: "u", agentId: id, toNumber: "+14155552671" }, fakes({ dnc: true }).deps)).error, "number_on_dnc");
  assert.equal((await startPhoneCall({ userId: "u", agentId: id, toNumber: "+14155552671" }, fakes({ testCallsToday: 2 }).deps)).error, "daily_test_call_limit");
  const broke = await startPhoneCall({ userId: "u", agentId: id, toNumber: "+14155552671", kind: "outbound" }, fakes({ testMode: false, balance: 0 }).deps);
  assert.equal(broke.error, "otovoice_plan_required");
  assert.equal((await startPhoneCall({ userId: "u", agentId: id, toNumber: "+14155552671" }, fakes({ owned: [] }).deps)).error, "no_number_on_account");
});

test("live calls run the published agent version, drafts stay in the Test Lab", () => {
  const draft = { _id: "x", name: "Draft name", firstMessage: "draft hi", publishedVersion: 2, versions: [{ version: 1, snapshot: { name: "v1" } }, { version: 2, snapshot: { name: "v2", firstMessage: "published hi" } }] };
  const live = liveAgent(draft);
  assert.equal(live.name, "v2");
  assert.equal(live.firstMessage, "published hi");
  assert.equal(liveAgent({ name: "only draft" }).name, "only draft");
});

test("agent transfer tool goes to the configured human number only", async () => {
  __test.sessions.clear();
  const sent = [];
  __test.sessions.set("t".repeat(64), { token: "t".repeat(64), reportToken: "r".repeat(64), callId: "c1", callControlId: "v3:cc", ourNumber: "+18334932923", agent: { transferNumber: "+14155550123" }, hungUp: false });
  const res = { code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, end() { return this; } };
  await handlePhoneAction({ socket: { remoteAddress: "127.0.0.1" }, headers: {}, body: { sessionId: "c1", token: "r".repeat(64), action: "transfer_call" } }, res, {
    noDelay: true, config: { apiKey: "k" },
    OtoVoiceCall: { findByIdAndUpdate: async () => null },
    fetchImpl: async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return { ok: true, status: 200, json: async () => ({}) }; },
  });
  assert.equal(res.body.ok, true);
  assert.match(sent[0].url, /\/calls\/v3%3Acc\/actions\/transfer$/);
  assert.equal(sent[0].body.to, "+14155550123");
  const bad = { ...res, code: 200, body: null };
  await handlePhoneAction({ socket: { remoteAddress: "127.0.0.1" }, headers: {}, body: { sessionId: "c1", token: "x".repeat(64), action: "end_call" } }, bad);
  assert.equal(bad.code, 403);
  __test.sessions.clear();
});

test("carrier events need a valid signature; engine report needs loopback + token", async () => {
  const res = { code: 0, status(c) { this.code = c; return this; }, json() { return this; }, end() { return this; } };
  await handlePhoneEvent({ body: {}, headers: {}, rawBody: Buffer.from("{}") }, res, { verify: () => ({ ok: false }) });
  assert.equal(res.code, 401);
  const r2 = { ...res, code: 0 };
  await handlePhoneReport({ socket: { remoteAddress: "203.0.113.5" }, headers: {}, body: {} }, r2);
  assert.equal(r2.code, 404);
  const r3 = { ...res, code: 0 };
  await handlePhoneReport({ socket: { remoteAddress: "127.0.0.1" }, headers: {}, body: { sessionId: "x", token: "y" } }, r3);
  assert.equal(r3.code, 403);
});
