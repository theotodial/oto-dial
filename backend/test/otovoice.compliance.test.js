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
