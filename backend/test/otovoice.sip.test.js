import test from "node:test";
import assert from "node:assert/strict";
import { sipUserFromTo, sipAddress, sipCaller, normalizeSip, allowSipCall, SIP_USER_RE, __test as sipTest } from "../src/services/otovoice/phone/sipUri.js";
import { answerInboundCall, toE164, __test as phoneTest } from "../src/services/otovoice/phone/telnyxPhone.js";

const env = { OTOVOICE_SIP_SUBDOMAIN: "otodial-ai" };
const USER = "ov" + "1234567890".repeat(2);

test("SIP URI parsing: only our subdomain and the ov+hex user; phone numbers are not SIP", () => {
  assert.equal(sipUserFromTo("sip:" + USER + "@otodial-ai.sip.telnyx.com", env), USER);
  assert.equal(sipUserFromTo(USER + "@otodial-ai.sip.telnyx.com;transport=udp", env), USER);
  assert.equal(sipUserFromTo("sip:" + USER + "@other.sip.telnyx.com", env), "");
  assert.equal(sipUserFromTo("sip:admin@otodial-ai.sip.telnyx.com", env), "");
  assert.equal(sipUserFromTo("+14155550100", env), "");
  assert.equal(sipAddress(USER, env), "sip:" + USER + "@otodial-ai.sip.telnyx.com");
  assert.equal(sipAddress(USER, {}), "");
  assert.equal(sipCaller("sip:+14155550100@pbx.example.com", toE164), "+14155550100");
  assert.equal(sipCaller("sip:frontdesk@pbx.example.com", toE164), "frontdesk");
  const n = normalizeSip({ enabled: true, callsPerHour: 999 });
  assert.match(n.sipUri.user, SIP_USER_RE);
  assert.equal(n.sipUri.callsPerHour, 200);
  assert.equal(normalizeSip({ enabled: false }, { user: USER }).sipUri.user, USER);
  sipTest.hits.clear();
  assert.equal(allowSipCall("a", 1, 1000), true);
  assert.equal(allowSipCall("a", 1, 2000), false);
  sipTest.hits.clear();
});

function inboundDeps({ agent, numbers = [] } = {}) {
  const telnyxCalls = [];
  const created = [];
  const deps = {
    env,
    config: { enabled: true, apiKey: "k", connectionId: "conn1", publicBase: "https://otodial.com", maxSeconds: 900, maxConcurrent: 5, testCallsPerDay: 25 },
    fetchImpl: async (url, init) => { telnyxCalls.push({ url, body: init.body ? JSON.parse(init.body) : null }); return { ok: true, status: 200, json: async () => ({ data: {} }) }; },
    OtoVoiceAgent: { findOne: (q) => ({ lean: async () => (q["sipUri.user"] === agent?.sipUri?.user && agent?.sipUri?.enabled ? agent : null) }) },
    PhoneNumber: { findOne: (q) => ({ select: () => ({ lean: async () => numbers.find((n) => (q.phoneNumber ? n.phoneNumber === q.phoneNumber : String(n.userId) === String(q.userId))) || null }), lean: async () => numbers.find((n) => n.phoneNumber === q.phoneNumber) || null }) },
    OtoVoiceIntegration: { findOne: () => ({ lean: async () => ({ numberRoutes: [] }) }) },
    OtoVoiceWallet: { findOne: () => ({ lean: async () => null }) },
    OtoVoiceCall: { create: async (d) => { created.push(d); return { _id: "64b00000000000000000c001", ...d }; }, findByIdAndUpdate: async () => ({}) },
    engineHealth: async () => ({ healthy: true }),
    prepareLive: async () => ({ integration: null }),
    forwardPrepare: async () => ({ status: 200, data: { ok: true } }),
    getCallerMemory: async () => null,
  };
  return { deps, telnyxCalls, created };
}

const agentDoc = (sip) => ({ _id: "64b000000000000000000a01", userId: "64b000000000000000000u01", name: "Front desk", active: true, publishedVersion: 0, systemPrompt: "Hi", sipUri: sip });

test("inbound SIP call to an agent's address is answered by that agent (no number route needed)", async () => {
  sipTest.hits.clear();
  const { deps, telnyxCalls, created } = inboundDeps({ agent: agentDoc({ enabled: true, user: USER, callsPerHour: 30 }), numbers: [{ phoneNumber: "+14155550199", userId: "64b000000000000000000u01" }] });
  await answerInboundCall({ call_control_id: "cc-sip-1", connection_id: "conn1", to: "sip:" + USER + "@otodial-ai.sip.telnyx.com", from: "sip:+14155550100@pbx.example.com" }, deps);
  assert.equal(created.length, 1);
  assert.equal(created[0].mode, "phone_inbound");
  assert.equal(created[0].toNumber, "sip:" + USER);
  assert.equal(created[0].callerPhone, "+14155550100");
  assert.equal(created[0].carrier.channel, "sip");
  assert.ok(telnyxCalls.some((c) => c.url.endsWith("/actions/answer")));
  const s = [...phoneTest.sessions.values()].find((x) => x.callControlId === "cc-sip-1");
  assert.equal(s.sip, true);
  assert.equal(s.transferFrom, "+14155550199");
  phoneTest.sessions.clear();
  phoneTest.byCallControl.clear();
});

test("inbound SIP call is rejected when the address is disabled, unknown, or over its hourly limit", async () => {
  sipTest.hits.clear();
  let { deps, telnyxCalls, created } = inboundDeps({ agent: agentDoc({ enabled: false, user: USER }) });
  await answerInboundCall({ call_control_id: "cc-sip-2", connection_id: "conn1", to: "sip:" + USER + "@otodial-ai.sip.telnyx.com", from: "sip:x@y.com" }, deps);
  assert.equal(created.length, 0);
  assert.ok(telnyxCalls[0].url.endsWith("/actions/reject"));
  ({ deps, telnyxCalls, created } = inboundDeps({ agent: agentDoc({ enabled: true, user: USER, callsPerHour: 1 }) }));
  await answerInboundCall({ call_control_id: "cc-sip-3", connection_id: "conn1", to: "sip:" + USER + "@otodial-ai.sip.telnyx.com", from: "sip:x@y.com" }, deps);
  await answerInboundCall({ call_control_id: "cc-sip-4", connection_id: "conn1", to: "sip:" + USER + "@otodial-ai.sip.telnyx.com", from: "sip:x@y.com" }, deps);
  assert.equal(created.length, 1);
  assert.equal(telnyxCalls.at(-1).body.cause, "USER_BUSY");
  // A SIP user made of digits must never be treated as a phone number.
  ({ deps, telnyxCalls, created } = inboundDeps({ agent: null, numbers: [{ phoneNumber: "+12345678901", userId: "u" }] }));
  await answerInboundCall({ call_control_id: "cc-sip-5", connection_id: "conn1", to: "sip:ov" + "12345678901234567890" + "@otodial-ai.sip.telnyx.com", from: "sip:x@y.com" }, deps);
  assert.equal(created.length, 0);
  phoneTest.sessions.clear();
  phoneTest.byCallControl.clear();
  sipTest.hits.clear();
});
