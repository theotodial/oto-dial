import test from "node:test";
import assert from "node:assert/strict";
import { normalizeHandoffTargets, ownedHandoffTargets, handoffToolSpec, handoffPromptLine, resolveHandoffTarget, takeoverNote, handoffEngineConfig, MAX_HANDOFFS_PER_CALL } from "../src/services/otovoice/handoff/handoff.js";
import { handlePhoneAction, __test } from "../src/services/otovoice/phone/telnyxPhone.js";
import { handleEngineAction, withHandoffTools, __test as labTest } from "../src/services/otovoice/engine/engineProxy.js";

const A = "a".repeat(24), B = "b".repeat(24), C = "c".repeat(24);
const res = () => ({ code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, end() { return this; } });

test("handoff targets: shape validation, no self, no duplicates, max 5", () => {
  const out = normalizeHandoffTargets([{ agentId: A, name: "Billing", description: "refunds" }, { agentId: A }, { agentId: "bad" }, { agentId: C, name: "x".repeat(80) }], { selfId: C });
  assert.deepEqual(out, [{ agentId: A, name: "Billing", description: "refunds" }]);
  const many = normalizeHandoffTargets(Array.from({ length: 9 }, (_, i) => ({ agentId: String(i).repeat(24).slice(0, 24).replace(/[^a-f0-9]/g, "e"), name: "n" + i })));
  assert.ok(many.length <= 5);
});

test("handoff targets: only agents on the same account survive; names default to the agent name", async () => {
  const AgentModel = { find: (q) => ({ select: () => ({ lean: async () => (q.userId === "u1" ? [{ _id: A, name: "Billing Bot" }] : []) }) }) };
  const out = await ownedHandoffTargets([{ agentId: A, name: "" }, { agentId: B, name: "Other" }], { userId: "u1", AgentModel });
  assert.deepEqual(out, [{ agentId: A, name: "Billing Bot" }]);
});

test("tool spec exposes names only; prompt line explains when to hand off; resolution is loose", () => {
  const agent = { _id: C, handoffTargets: [{ agentId: A, name: "Billing", description: "invoices, refunds" }, { agentId: B, name: "Sales" }] };
  assert.deepEqual(handoffToolSpec(agent), [{ name: "Billing", description: "invoices, refunds" }, { name: "Sales", description: "" }]);
  assert.ok(!JSON.stringify(handoffToolSpec(agent)).includes(A));
  assert.match(handoffPromptLine(agent), /handoff_to_agent/);
  assert.equal(resolveHandoffTarget(agent, "billing").agentId, A);
  assert.equal(resolveHandoffTarget(agent, "the sales team").agentId, B);
  assert.equal(resolveHandoffTarget(agent, "legal"), null);
  assert.match(takeoverNote({ fromAgent: { name: "Tessa" }, target: { name: "Sam" }, summary: "refund for invoice 22" }), /taken over this live call from Tessa.*refund for invoice 22/s);
  const cfg = handoffEngineConfig({ systemPrompt: "p", greeting: "hi", voiceId: "aura-2-orion-en", maxSeconds: 60, phoneTools: { endCall: true } });
  assert.deepEqual(Object.keys(cfg).sort(), ["phoneTools", "systemPrompt", "voiceId"]);
});

function phoneRig(targetDoc) {
  __test.sessions.clear(); __test.byCallControl.clear();
  const updates = [];
  const s = {
    token: "t".repeat(64), reportToken: "r".repeat(64), callId: "c1", userId: "u1", callControlId: "v3:caller", ourNumber: "+18334932923",
    callerNumber: "+14155550000", inbound: true, hungUp: false, reported: false,
    agent: { _id: C, name: "Tessa", handoffTargets: [{ agentId: A, name: "Billing", description: "refunds" }] },
  };
  __test.sessions.set(s.token, s);
  const deps = {
    noDelay: true,
    config: { enabled: true, apiKey: "k", connectionId: "c1", publicBase: "https://otodial.com", maxSeconds: 600 },
    OtoVoiceCall: { findByIdAndUpdate: async (_id, u) => { updates.push(u); return null; } },
    OtoVoiceAgent: { findOne: (q) => ({ lean: async () => (q._id === A && q.userId === "u1" ? targetDoc : null) }) },
    prepareLive: async () => ({ sheetContext: "", calendarContext: "", liveDataNote: "", integration: null }),
    getCallerMemory: async () => null,
  };
  return { s, deps, updates };
}
const act = (deps, body) => { const r = res(); return handlePhoneAction({ socket: { remoteAddress: "127.0.0.1" }, headers: {}, body: { sessionId: "c1", token: "r".repeat(64), action: "handoff", ...body } }, r, deps).then(() => r); };

test("phone handoff: target's PUBLISHED config, same call, context kept, recorded on the call", async () => {
  const target = { _id: A, userId: "u1", name: "Sam (draft)", systemPrompt: "draft prompt", voice: "aura-2-orion-en", publishedVersion: 2,
    versions: [{ version: 2, snapshot: { name: "Sam", systemPrompt: "You handle billing and refunds.", voice: "aura-2-orion-en", transferNumber: "+14155550199" } }] };
  const { s, deps, updates } = phoneRig(target);
  const r = await act(deps, { agent: "Billing", summary: "Maria wants a refund for invoice 22" });
  assert.equal(r.body.ok, true);
  assert.equal(r.body.agentName, "Sam");
  assert.match(r.body.config.systemPrompt, /You handle billing and refunds/);
  assert.match(r.body.config.systemPrompt, /taken over this live call from Tessa/);
  assert.match(r.body.config.systemPrompt, /refund for invoice 22/);
  assert.equal(r.body.config.voiceId, "aura-2-orion-en");
  assert.equal(r.body.config.phoneTools.endCall, true);
  assert.equal(r.body.config.phoneTools.transfer, true); // target's own transfer number
  assert.equal(s.agent.name, "Sam");
  assert.equal(s.originAgent.name, "Tessa");
  assert.equal(updates[0].handoffs[0].toName, "Sam");
  assert.equal(updates[0].handoffs[0].label, "Billing");
});

test("phone handoff: unknown target, other account's agent and the per-call limit are refused", async () => {
  const { s, deps } = phoneRig(null);
  assert.equal((await act(deps, { agent: "Legal" })).body.error, "unknown_target");
  assert.equal((await act(deps, { agent: "Billing" })).body.error, "target_not_found");
  s.handoffs = Array.from({ length: MAX_HANDOFFS_PER_CALL }, () => ({}));
  assert.equal((await act(deps, { agent: "Billing" })).body.error, "handoff_limit");
  const bad = res();
  await handlePhoneAction({ socket: { remoteAddress: "127.0.0.1" }, headers: {}, body: { sessionId: "c1", token: "x".repeat(64), action: "handoff", agent: "Billing" } }, bad, deps);
  assert.equal(bad.code, 403);
});

test("Test Lab handoff: loopback + session token, target DRAFT, tools added only when targets exist", async () => {
  labTest.sessions.clear();
  labTest.sessions.set("sess1", { userId: "u1", token: "k".repeat(64), agent: { _id: C, name: "Tessa", handoffTargets: [{ agentId: A, name: "Billing" }] }, variables: {}, timezone: "America/New_York", createdAt: Date.now() });
  const deps = { findAgent: async (id, uid) => (id === A && uid === "u1" ? { _id: A, userId: "u1", name: "Sam", systemPrompt: "Billing draft prompt", handoffTargets: [{ agentId: C, name: "Front desk" }] } : null), prepareLive: async () => ({}) };
  const outsider = res();
  await handleEngineAction({ socket: { remoteAddress: "10.0.0.5" }, headers: {}, body: {} }, outsider, deps);
  assert.equal(outsider.code, 404);
  const wrong = res();
  await handleEngineAction({ socket: { remoteAddress: "127.0.0.1" }, headers: {}, body: { sessionId: "sess1", token: "z".repeat(64), action: "handoff", agent: "Billing" } }, wrong, deps);
  assert.equal(wrong.code, 403);
  const ok = res();
  await handleEngineAction({ socket: { remoteAddress: "127.0.0.1" }, headers: {}, body: { sessionId: "sess1", token: "k".repeat(64), action: "handoff", agent: "Billing", summary: "refund" } }, ok, deps);
  assert.equal(ok.body.ok, true);
  assert.match(ok.body.config.systemPrompt, /Billing draft prompt/);
  assert.deepEqual(ok.body.config.phoneTools.handoff, [{ name: "Front desk", description: "" }]); // can hand back
  const s = labTest.sessions.get("sess1");
  assert.equal(s.agent.name, "Sam");
  assert.equal(s.handoffs.length, 1);
  assert.equal(withHandoffTools({ systemPrompt: "p" }, { _id: C }).phoneTools, undefined);
});
