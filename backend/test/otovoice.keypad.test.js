import test from "node:test";
import assert from "node:assert/strict";
import { normalizeCompliance, applyComplianceToSession } from "../src/services/otovoice/compliance/compliance.js";

test("keypad PIN: only with identity verification; prompt tells the agent to use keypad digits and the verify tool", () => {
  assert.equal(normalizeCompliance({ keypadPin: true }).keypadPin, false);
  assert.equal(normalizeCompliance({ verifyIdentity: true, keypadPin: true }).keypadPin, true);
  const agent = { compliance: { verifyIdentity: true, keypadPin: true, verificationFields: ["4-digit PIN"] }, customTools: [{ name: "verify_caller", enabled: true }] };
  const cfg = applyComplianceToSession({ greeting: "Hi.", systemPrompt: "base" }, agent);
  assert.match(cfg.systemPrompt, /type it on their phone keypad and press the pound key/);
  assert.match(cfg.systemPrompt, /pass them to verify_caller/);
  assert.match(cfg.systemPrompt, /Never say the digits back/);
  const plain = applyComplianceToSession({ greeting: "Hi.", systemPrompt: "base" }, { compliance: { verifyIdentity: true } });
  assert.doesNotMatch(plain.systemPrompt, /keypad/);
});

test("protected speech: recording notice or greeting disclosure makes the first turn non-interruptible", () => {
  assert.equal(applyComplianceToSession({ greeting: "Hi." }, { compliance: { recordingNotice: true } }).protectGreeting, true);
  assert.equal(applyComplianceToSession({ greeting: "Hi." }, { compliance: { disclosure: "This is a debt collector." } }).protectGreeting, true);
  assert.equal(applyComplianceToSession({ greeting: "Hi." }, { compliance: { disclosure: "x", verifyIdentity: true, disclosureTiming: "after_verification" } }).protectGreeting, undefined);
  assert.equal(applyComplianceToSession({ greeting: "Hi." }, { compliance: {} }).protectGreeting, undefined);
});
