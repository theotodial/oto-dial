import test from "node:test";
import assert from "node:assert/strict";
import { normalizeCompliance, applyComplianceToSession, redactPii, disclosureGiven, complianceReport, complianceAnalysisFields, purgeExpiredTranscripts, RECORDING_NOTICE } from "../src/services/otovoice/compliance/compliance.js";
import { buildEngineSessionConfig } from "../src/services/otovoice/engine/engineProxy.js";

const MINI = "This is an attempt to collect a debt, and any information obtained will be used for that purpose.";

test("normalizeCompliance clamps bad input", () => {
  const c = normalizeCompliance({ redactPii: 1, retentionDays: 13, disclosure: "x".repeat(900), disclosureTiming: "nope", verificationFields: "DOB, ZIP code, , a,b,c" });
  assert.equal(c.redactPii, true);
  assert.equal(c.retentionDays, 0);
  assert.equal(c.disclosure.length, 500);
  assert.equal(c.disclosureTiming, "greeting");
  assert.deepEqual(c.verificationFields, ["DOB", "ZIP code", "a", "b"]);
});

test("greeting disclosure + recording notice land in the spoken greeting; verification goes in the prompt", () => {
  const cfg = applyComplianceToSession({ greeting: "Hi, this is Sam.", systemPrompt: "base" }, { compliance: { disclosure: MINI, recordingNotice: true, verifyIdentity: true, verificationFields: ["date of birth", "ZIP"], disclosureTiming: "greeting" } });
  assert.ok(cfg.greeting.startsWith(RECORDING_NOTICE));
  assert.ok(cfg.greeting.endsWith(MINI));
  assert.match(cfg.systemPrompt, /COMPLIANCE/);
  assert.match(cfg.systemPrompt, /date of birth, ZIP/);
});

test("mini-Miranda after verification stays out of the greeting", () => {
  const cfg = applyComplianceToSession({ greeting: "Hi, may I speak with Jordan?", systemPrompt: "" }, { compliance: { disclosure: MINI, verifyIdentity: true, disclosureTiming: "after_verification" } });
  assert.equal(cfg.greeting, "Hi, may I speak with Jordan?");
  assert.match(cfg.systemPrompt, /right after the caller's identity is verified/);
});

test("Test Lab / phone session config applies compliance", () => {
  const cfg = buildEngineSessionConfig({ agent: { name: "A", firstMessage: "Hello.", systemPrompt: "x", compliance: { recordingNotice: true } } });
  assert.ok(cfg.greeting.startsWith(RECORDING_NOTICE));
  const plain = buildEngineSessionConfig({ agent: { name: "A", firstMessage: "Hello.", systemPrompt: "x" } });
  assert.equal(plain.greeting, "Hello.");
});

test("redactPii masks cards, SSNs, account numbers, CVV and DOB but keeps phone numbers and times", () => {
  const out = redactPii("My card is 4111 1111 1111 1111, cvv 123, SSN 123-45-6789, social is 987654321, account number 00123456789, born 04/12/1988. Call me at 415 555 0123 at 3:30.");
  assert.match(out, /\[card \*\*\*\*1111\]/);
  assert.match(out, /cvv \[redacted\]/);
  assert.equal((out.match(/\[SSN redacted\]/g) || []).length, 2);
  assert.match(out, /\[number \*\*\*\*6789\]/);
  assert.match(out, /\[DOB redacted\]/);
  assert.match(out, /415 555 0123/);
  assert.doesNotMatch(out, /4111 1111|123-45-6789|04\/12\/1988/);
  assert.equal(redactPii("Order 1234567890123 shipped"), "Order 1234567890123 shipped"); // not Luhn-valid
});

test("disclosure check and call report", () => {
  const said = [{ role: "assistant", text: "Thanks Jordan. " + MINI.replace("obtained", "we get") }, { role: "user", text: "ok" }];
  assert.equal(disclosureGiven(said, MINI), true);
  assert.equal(disclosureGiven([{ role: "assistant", text: "Hi there" }], MINI), false);
  assert.equal(disclosureGiven([{ role: "user", text: MINI }], MINI), false);
  assert.equal(complianceReport({}, said), null);
  const rep = complianceReport({ compliance: { disclosure: MINI, redactPii: true, verifyIdentity: true } }, said);
  assert.deepEqual([rep.disclosureGiven, rep.piiRedacted, rep.identityVerificationRequired], [true, true, true]);
  assert.equal(complianceAnalysisFields({ compliance: { verifyIdentity: true } })[0].key, "identity_verified");
});

test("retention purge only touches calls older than the agent's window", async () => {
  const calls = [];
  const AgentModel = { find: () => ({ select: () => ({ lean: async () => [{ _id: "a1", userId: "u1", compliance: { retentionDays: 30 } }] }) }) };
  const CallModel = { updateMany: async (q, u) => { calls.push({ q, u }); return { modifiedCount: 2 }; } };
  const now = Date.UTC(2026, 11, 30);
  assert.equal(await purgeExpiredTranscripts({ AgentModel, CallModel, now }), 2);
  assert.equal(calls[0].q.agentId, "a1");
  assert.equal(calls[0].q.userId, "u1");
  assert.equal(calls[0].q.startedAt.$lt.getTime(), now - 30 * 86400000);
  assert.deepEqual(calls[0].u.$set.transcript, []);
});

import { addCallerContext } from "../src/services/otovoice/phone/telnyxPhone.js";
import { settleAndAnalyzeCall } from "../src/services/otovoice/audio/fsBridge.js";

test("caller memory + caller-ID match are added to phone calls, and can be turned off", async () => {
  const getMem = async () => ({ contact: { name: "Jordan Lee" }, callerMemoryText: "Last outcome: callback\nNext best action: call after 5pm" });
  const cfg = await addCallerContext({ systemPrompt: "base" }, { agent: {}, userId: "u", phone: "+14155550123", inbound: true }, { getCallerMemory: getMem });
  assert.match(cfg.systemPrompt, /saved contact: Jordan Lee/);
  assert.match(cfg.systemPrompt, /call after 5pm/);
  const out = await addCallerContext({ systemPrompt: "base" }, { agent: { memoryEnabled: false }, userId: "u", phone: "+14155550123", inbound: true }, { getCallerMemory: getMem });
  assert.equal(out.systemPrompt, "base");
});

test("Test Lab honours interruption sensitivity", () => {
  assert.equal(buildEngineSessionConfig({ agent: { name: "A", interruptionSensitivity: "high" } }).bargeInMs, 250);
  assert.equal(buildEngineSessionConfig({ agent: { name: "A", bargeIn: false } }).bargeInMs, 600);
});

test("phone settle redacts PII, records the disclosure audit, runs AI QA and updates caller memory", async () => {
  const updates = [];
  const qa = [];
  const mem = [];
  const models = {
    OtoVoiceCall: { findByIdAndUpdate: async (id, u) => { updates.push(u); return u; } },
    OtoVoiceWallet: { findOneAndUpdate: async () => ({ balanceUsd: 5 }), findOne: () => ({ lean: async () => ({ balanceUsd: 5 }) }), updateOne: async () => ({}) },
    OtoVoiceUsageLog: { create: async () => ({}) },
    OtoVoiceAgent: { findById: async () => null },
    evaluateQA: async (x) => { qa.push(x); return { score: 90 }; },
    updateMemory: async (x) => { mem.push(x); return {}; },
    analyze: async () => ({ summary: "Paid with card 4111 1111 1111 1111.", outcome: "callback", actionItems: [] }),
  };
  const agent = { _id: "a1", compliance: { redactPii: true, disclosure: MINI } };
  await settleAndAnalyzeCall({
    callId: "c1", userId: "u1", agentId: "a1", mode: "phone_test", rawDurationSeconds: 30, models, complianceAgent: agent, liveAgent: agent, contactPhone: "+14155550123",
    transcript: [{ role: "assistant", text: MINI }, { role: "user", text: "my card is 4111 1111 1111 1111" }],
  });
  await new Promise((r) => setTimeout(r, 300));
  assert.match(updates[0].transcript[1].text, /\[card \*\*\*\*1111\]/);
  assert.equal(updates[0].compliance.disclosureGiven, true);
  assert.equal(qa.length, 1);
  assert.doesNotMatch(JSON.stringify(qa[0].transcript), /4111 1111/);
  assert.equal(mem[0].phone, "+14155550123");
  assert.ok(updates.some((u) => u.qaResult?.score === 90));
  assert.ok(updates.some((u) => u.summary === "Paid with card [card ****1111]."));
});

test("a verify_caller custom tool becomes the system of record for identity checks", () => {
  const cfg = applyComplianceToSession({ greeting: "Hi", systemPrompt: "" }, { compliance: { verifyIdentity: true, verificationFields: ["PIN"] }, customTools: [{ name: "verify_caller", enabled: true }] });
  assert.match(cfg.systemPrompt, /call verify_caller with them and continue ONLY if it confirms/);
});
