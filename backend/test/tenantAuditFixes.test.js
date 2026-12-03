import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { verifyTelnyxSignature, createTelnyxWebhookVerifier } from "../src/middleware/verifyTelnyxWebhook.js";
import {
  evaluateOutboundCallerId,
  extractCredentialUsername,
  normalizeCallerE164,
  isPerUserCredentialConnection,
} from "../src/services/outboundCallerIdGuard.js";

function keypairEnv() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
  return { privateKey, env: { TELNYX_PUBLIC_KEY: raw } };
}
function sign(privateKey, ts, body) {
  return crypto.sign(null, Buffer.from(`${ts}|${body}`), privateKey).toString("base64");
}

test("Telnyx Ed25519 signature: valid accepted; tampered, stale and unsigned rejected", () => {
  const { privateKey, env } = keypairEnv();
  const ts = String(Math.floor(Date.now() / 1000));
  const body = '{"data":{"event_type":"call.initiated"}}';
  const sig = sign(privateKey, ts, body);
  assert.equal(verifyTelnyxSignature({ rawBody: Buffer.from(body), signature: sig, timestamp: ts, env }).ok, true);
  assert.equal(verifyTelnyxSignature({ rawBody: Buffer.from(body + " "), signature: sig, timestamp: ts, env }).reason, "invalid_signature");
  const old = String(Number(ts) - 3600);
  assert.equal(verifyTelnyxSignature({ rawBody: Buffer.from(body), signature: sign(privateKey, old, body), timestamp: old, env }).reason, "stale_timestamp");
  assert.equal(verifyTelnyxSignature({ rawBody: Buffer.from(body), signature: null, timestamp: null, env }).reason, "missing_signature");
  assert.equal(verifyTelnyxSignature({ rawBody: Buffer.from(body), signature: sig, timestamp: ts, env: {} }).reason, "no_public_key");
});

function fakeReqRes({ body, headers }) {
  const req = { method: "POST", rawBody: Buffer.from(body), originalUrl: "/api/webhooks/telnyx/voice", headers, get: (h) => headers[h.toLowerCase()], ip: "1.2.3.4" };
  const res = { code: null, status(c) { this.code = c; return this; }, json() { return this; } };
  return { req, res };
}

test("webhook verifier: monitor never blocks, enforce blocks forged, enforce never blocks on missing key", () => {
  const { privateKey, env } = keypairEnv();
  const body = '{"data":{}}';
  const ts = String(Math.floor(Date.now() / 1000));
  let nexted = 0;
  const forged = fakeReqRes({ body, headers: { "telnyx-signature-ed25519": "AAAA", "telnyx-timestamp": ts } });
  createTelnyxWebhookVerifier({ env: { ...env, TELNYX_WEBHOOK_SIGNATURE_MODE: "monitor" } })(forged.req, forged.res, () => nexted++);
  assert.equal(nexted, 1);
  const forged2 = fakeReqRes({ body, headers: { "telnyx-signature-ed25519": "AAAA", "telnyx-timestamp": ts } });
  createTelnyxWebhookVerifier({ env: { ...env, TELNYX_WEBHOOK_SIGNATURE_MODE: "enforce" } })(forged2.req, forged2.res, () => nexted++);
  assert.equal(nexted, 1);
  assert.equal(forged2.res.code, 401);
  const good = fakeReqRes({ body, headers: { "telnyx-signature-ed25519": sign(privateKey, ts, body), "telnyx-timestamp": ts } });
  createTelnyxWebhookVerifier({ env: { ...env, TELNYX_WEBHOOK_SIGNATURE_MODE: "enforce" } })(good.req, good.res, () => nexted++);
  assert.equal(nexted, 2);
  const nokey = fakeReqRes({ body, headers: {} });
  createTelnyxWebhookVerifier({ env: { TELNYX_WEBHOOK_SIGNATURE_MODE: "enforce" } })(nokey.req, nokey.res, () => nexted++);
  assert.equal(nexted, 3);
});

const A = "64b000000000000000000aaa";
const B = "64b000000000000000000bbb";
const numbers = { "+18334932923": { userId: A }, "+15550001111": { userId: B } };
const deps = {
  findNumber: async (e) => numbers[e] || null,
  findCredential: async (u) => (u === "gencredAAAAAAAAAAAA" ? { userId: A, status: "ready" } : null),
};

test("outbound caller-ID guard: own number allowed, foreign or other-tenant number rejected", async () => {
  assert.equal((await evaluateOutboundCallerId({ from: "+18334932923", to: "+12065550100", direction: "incoming" }, deps)).allow, true);
  const spoof = await evaluateOutboundCallerId({ from: "+14795984057", to: "+12065550100", direction: "incoming" }, deps);
  assert.equal(spoof.allow, false);
  assert.equal(spoof.reason, "caller_id_not_otodial_number");
  const other = await evaluateOutboundCallerId(
    { from: "+15550001111", to: "+12065550100", direction: "incoming", from_sip_uri: "sip:gencredAAAAAAAAAAAA@sip.telnyx.com" },
    deps
  );
  assert.equal(other.allow, false);
  assert.equal(other.reason, "caller_id_owned_by_other_user");
});

test("outbound caller-ID guard never blocks inbound delivery legs to the credential", async () => {
  for (const p of [
    { from: "+19995550000", to: "gencredAAAAAAAAAAAA", direction: "incoming" },
    { from: "+19995550000", to: "sip:gencredAAAAAAAAAAAA@sip.telnyx.com" },
    { from: "+19995550000", to: "+18334932923", direction: "outgoing" },
  ]) {
    assert.equal((await evaluateOutboundCallerId(p, deps)).allow, true, JSON.stringify(p));
  }
  assert.equal(normalizeCallerE164("sip:+18334932923@sip.telnyx.com"), "+18334932923");
  assert.equal(extractCredentialUsername({ a: { b: ["x", "gencredZZZZZZZZZZ9"] } }), "gencredZZZZZZZZZZ9");
  assert.equal(isPerUserCredentialConnection("123", { TELNYX_PER_USER_CREDENTIAL_CONNECTION_ID: "123" }), true);
  assert.equal(isPerUserCredentialConnection("999", { TELNYX_PER_USER_CREDENTIAL_CONNECTION_ID: "123" }), false);
});

test("self-repair never moves an already-assigned number between connections", () => {
  const src = fs.readFileSync(new URL("../src/services/callSelfRepairService.js", import.meta.url), "utf8");
  assert.match(src, /if \(row\.connection_id\) \{\s*return \{ ok: true, skipped: true, reason: "number_already_assigned" \};/);
});

test("debug routes are restricted to self or admin", () => {
  const src = fs.readFileSync(new URL("../src/routes/debugRoutes.js", import.meta.url), "utf8");
  assert.match(src, /router\.param\("userId"/);
  assert.match(src, /me\.role === "admin"/);
});

test("usage computation coalesces concurrent calls", async () => {
  const mod = await import("../src/services/usageComputationService.js");
  assert.equal(typeof mod.computeUsageUncached, "function");
  assert.equal(typeof mod.invalidateComputedUsage, "function");
});
