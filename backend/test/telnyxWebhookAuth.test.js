/**
 * C3: Telnyx webhook Ed25519 signature authentication regression tests.
 */
import assert from "node:assert/strict";
import { mock, test, before, after } from "node:test";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import Call from "../src/models/Call.js";
import SMS from "../src/models/SMS.js";
import Subscription from "../src/models/Subscription.js";
import CreditLedger from "../src/models/CreditLedger.js";
import {
  verifyTelnyxWebhookSignature,
  resolveTelnyxWebhookPublicKey,
  TELNYX_WEBHOOK_TIMESTAMP_TOLERANCE_SEC,
} from "../src/middleware/telnyxWebhookAuth.js";

const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const PUBLIC_KEY_B64 = publicKey
  .export({ type: "spki", format: "der" })
  .subarray(-32)
  .toString("base64");

function signPayload(rawBody, timestampSec = Math.floor(Date.now() / 1000)) {
  const ts = String(timestampSec);
  const signed = Buffer.from(`${ts}|${rawBody}`, "utf8");
  const sig = crypto.sign(null, signed, privateKey);
  return {
    timestamp: ts,
    signature: Buffer.from(sig).toString("base64"),
  };
}

function sampleVoiceBody() {
  return JSON.stringify({
    data: {
      event_type: "call.initiated",
      id: "evt_voice_test_1",
      payload: {
        call_control_id: "c-test",
        direction: "inbound",
        from: "+15551111111",
        to: "+15552222222",
      },
    },
  });
}

function sampleSmsBody() {
  return JSON.stringify({
    data: {
      event_type: "message.received",
      id: "evt_sms_test_1",
      payload: {
        id: "msg_1",
        text: "hello",
        from: { phone_number: "+15551111111" },
        to: [{ phone_number: "+15552222222" }],
      },
    },
  });
}

function runMiddleware({ rawBody, headers = {}, path = "/api/webhooks/telnyx/voice" }) {
  return new Promise((resolve) => {
    const req = {
      body: Buffer.from(String(rawBody ?? ""), "utf8"),
      headers: Object.fromEntries(
        Object.entries(headers).map(([k, v]) => [String(k).toLowerCase(), v])
      ),
      originalUrl: path,
      path,
      telnyxWebhookVerified: false,
    };

    const res = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(data) {
        resolve({
          status: this.statusCode || 200,
          data,
          nextCalled: false,
          req,
        });
        return this;
      },
    };

    verifyTelnyxWebhookSignature(req, res, () => {
      resolve({
        status: 200,
        data: {
          ok: true,
          verified: Boolean(req.telnyxWebhookVerified),
          bodyIsObject:
            typeof req.body === "object" &&
            req.body !== null &&
            !Buffer.isBuffer(req.body),
          eventType: req.body?.data?.event_type || null,
        },
        nextCalled: true,
        req,
      });
    });
  });
}

before(() => {
  process.env.TELNYX_PUBLIC_KEY = PUBLIC_KEY_B64;
});

after(() => {
  delete process.env.TELNYX_PUBLIC_KEY;
});

test("resolveTelnyxWebhookPublicKey accepts valid base64 32-byte key", () => {
  const r = resolveTelnyxWebhookPublicKey({ TELNYX_PUBLIC_KEY: PUBLIC_KEY_B64 });
  assert.equal(r.ok, true);
});

test("missing public key fails closed", () => {
  const r = resolveTelnyxWebhookPublicKey({ TELNYX_PUBLIC_KEY: "" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "missing_public_key");
});

test("invalid public key fails closed", () => {
  const r = resolveTelnyxWebhookPublicKey({ TELNYX_PUBLIC_KEY: "not-a-valid-key" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "invalid_public_key");
});

test("timestamp tolerance is 300 seconds (Telnyx SDK)", () => {
  assert.equal(TELNYX_WEBHOOK_TIMESTAMP_TOLERANCE_SEC, 300);
});

test("valid signed voice webhook accepted with parsed req.body", async () => {
  const raw = sampleVoiceBody();
  const { signature, timestamp } = signPayload(raw);
  const result = await runMiddleware({
    path: "/api/webhooks/telnyx/voice",
    rawBody: raw,
    headers: {
      "telnyx-signature-ed25519": signature,
      "telnyx-timestamp": timestamp,
    },
  });
  assert.equal(result.nextCalled, true);
  assert.equal(result.data.verified, true);
  assert.equal(result.data.bodyIsObject, true);
  assert.equal(result.data.eventType, "call.initiated");
});

test("valid signed SMS webhook accepted with parsed req.body", async () => {
  const raw = sampleSmsBody();
  const { signature, timestamp } = signPayload(raw);
  const result = await runMiddleware({
    path: "/api/webhooks/telnyx/sms",
    rawBody: raw,
    headers: {
      "telnyx-signature-ed25519": signature,
      "telnyx-timestamp": timestamp,
    },
  });
  assert.equal(result.nextCalled, true);
  assert.equal(result.data.eventType, "message.received");
});

test("missing signature rejected", async () => {
  const raw = sampleVoiceBody();
  const { timestamp } = signPayload(raw);
  const result = await runMiddleware({
    rawBody: raw,
    headers: { "telnyx-timestamp": timestamp },
  });
  assert.equal(result.nextCalled, false);
  assert.equal(result.status, 403);
  assert.equal(result.data.code, "TELNYX_WEBHOOK_SIGNATURE_INVALID");
});

test("missing timestamp rejected", async () => {
  const raw = sampleSmsBody();
  const { signature } = signPayload(raw);
  const result = await runMiddleware({
    path: "/api/webhooks/telnyx/sms",
    rawBody: raw,
    headers: { "telnyx-signature-ed25519": signature },
  });
  assert.equal(result.nextCalled, false);
  assert.equal(result.status, 403);
});

test("invalid signature rejected", async () => {
  const raw = sampleVoiceBody();
  const { timestamp } = signPayload(raw);
  const result = await runMiddleware({
    path: "/webhooks/telnyx/voice",
    rawBody: raw,
    headers: {
      "telnyx-signature-ed25519": Buffer.from("x".repeat(64)).toString("base64"),
      "telnyx-timestamp": timestamp,
    },
  });
  assert.equal(result.nextCalled, false);
  assert.equal(result.status, 403);
});

test("tampered body rejected", async () => {
  const raw = sampleVoiceBody();
  const { signature, timestamp } = signPayload(raw);
  const tampered = raw.replace("call.initiated", "call.answered");
  const result = await runMiddleware({
    rawBody: tampered,
    headers: {
      "telnyx-signature-ed25519": signature,
      "telnyx-timestamp": timestamp,
    },
  });
  assert.equal(result.nextCalled, false);
  assert.equal(result.status, 403);
});

test("invalid timestamp format rejected", async () => {
  const raw = sampleSmsBody();
  const { signature } = signPayload(raw);
  const result = await runMiddleware({
    path: "/webhooks/telnyx",
    rawBody: raw,
    headers: {
      "telnyx-signature-ed25519": signature,
      "telnyx-timestamp": "not-a-unix-time",
    },
  });
  assert.equal(result.nextCalled, false);
  assert.equal(result.status, 403);
});

test("timestamp outside permitted tolerance rejected", async () => {
  const raw = sampleVoiceBody();
  const stale = Math.floor(Date.now() / 1000) - (TELNYX_WEBHOOK_TIMESTAMP_TOLERANCE_SEC + 60);
  const { signature, timestamp } = signPayload(raw, stale);
  const result = await runMiddleware({
    rawBody: raw,
    headers: {
      "telnyx-signature-ed25519": signature,
      "telnyx-timestamp": timestamp,
    },
  });
  assert.equal(result.nextCalled, false);
  assert.equal(result.status, 403);
});

test("future timestamp outside permitted skew rejected", async () => {
  const raw = sampleSmsBody();
  const future = Math.floor(Date.now() / 1000) + (TELNYX_WEBHOOK_TIMESTAMP_TOLERANCE_SEC + 60);
  const { signature, timestamp } = signPayload(raw, future);
  const result = await runMiddleware({
    path: "/api/webhooks/telnyx/sms",
    rawBody: raw,
    headers: {
      "telnyx-signature-ed25519": signature,
      "telnyx-timestamp": timestamp,
    },
  });
  assert.equal(result.nextCalled, false);
  assert.equal(result.status, 403);
});

test("missing public key request fails closed with 503", async () => {
  const prev = process.env.TELNYX_PUBLIC_KEY;
  delete process.env.TELNYX_PUBLIC_KEY;
  try {
    const raw = sampleVoiceBody();
    const { signature, timestamp } = signPayload(raw);
    const result = await runMiddleware({
      rawBody: raw,
      headers: {
        "telnyx-signature-ed25519": signature,
        "telnyx-timestamp": timestamp,
      },
    });
    assert.equal(result.nextCalled, false);
    assert.equal(result.status, 503);
    assert.equal(result.data.code, "TELNYX_WEBHOOK_AUTH_NOT_CONFIGURED");
  } finally {
    process.env.TELNYX_PUBLIC_KEY = prev;
  }
});

test("every alias path verifies through the same middleware (unsigned rejected)", async () => {
  const aliases = [
    "/api/webhooks/telnyx/voice",
    "/webhooks/telnyx/voice",
    "/api/webhooks/telnyx/sms",
    "/webhooks/telnyx/sms",
    "/webhooks/telnyx",
  ];
  const raw = sampleVoiceBody();
  const { timestamp } = signPayload(raw);
  for (const path of aliases) {
    const result = await runMiddleware({
      path,
      rawBody: raw,
      headers: { "telnyx-timestamp": timestamp },
    });
    assert.equal(result.status, 403, `alias ${path} must reject unsigned`);
    assert.equal(result.nextCalled, false);
  }
});

test("rejected voice request does not invoke next or mutate Call/Subscription/CreditLedger", async (t) => {
  const callCreate = mock.method(Call, "create", async () => {
    throw new Error("Call.create must not run");
  });
  const callFind = mock.method(Call, "findOne", async () => {
    throw new Error("Call.findOne must not run");
  });
  const subUpdate = mock.method(Subscription, "findOneAndUpdate", async () => {
    throw new Error("Subscription mutation must not run");
  });
  const ledgerCreate = mock.method(CreditLedger, "create", async () => {
    throw new Error("CreditLedger.create must not run");
  });
  t.after(() => {
    callCreate.mock.restore();
    callFind.mock.restore();
    subUpdate.mock.restore();
    ledgerCreate.mock.restore();
  });

  const raw = sampleVoiceBody();
  const { timestamp } = signPayload(raw);
  const result = await runMiddleware({
    path: "/api/webhooks/telnyx/voice",
    rawBody: raw,
    headers: { "telnyx-timestamp": timestamp },
  });
  assert.equal(result.status, 403);
  assert.equal(result.nextCalled, false);
  assert.equal(callCreate.mock.calls.length, 0);
  assert.equal(callFind.mock.calls.length, 0);
  assert.equal(subUpdate.mock.calls.length, 0);
  assert.equal(ledgerCreate.mock.calls.length, 0);
});

test("rejected SMS request does not invoke next or mutate SMS", async (t) => {
  const smsCreate = mock.method(SMS, "create", async () => {
    throw new Error("SMS.create must not run");
  });
  const smsFind = mock.method(SMS, "findOne", async () => {
    throw new Error("SMS.findOne must not run");
  });
  t.after(() => {
    smsCreate.mock.restore();
    smsFind.mock.restore();
  });

  const result = await runMiddleware({
    path: "/webhooks/telnyx",
    rawBody: sampleSmsBody(),
    headers: {},
  });
  assert.equal(result.status, 403);
  assert.equal(result.nextCalled, false);
  assert.equal(smsCreate.mock.calls.length, 0);
  assert.equal(smsFind.mock.calls.length, 0);
});

test("Stripe webhook route still uses constructEvent + stripe-signature", async () => {
  const src = await fs.readFile(
    new URL("../src/routes/stripeWebhookRoutes.js", import.meta.url),
    "utf8"
  );
  assert.match(src, /stripe-signature/);
  assert.match(src, /constructEvent/);
});

test("index.js mounts Telnyx raw+auth before express.json; all aliases present; Stripe raw preserved", async () => {
  const src = await fs.readFile(new URL("../index.js", import.meta.url), "utf8");
  const stripeRawIdx = src.indexOf('"/api/webhooks/stripe"');
  const telnyxVoiceIdx = src.indexOf('"/api/webhooks/telnyx/voice"');
  const jsonIdx = src.indexOf("app.use(express.json(");
  assert.ok(stripeRawIdx > 0 && stripeRawIdx < jsonIdx);
  assert.ok(telnyxVoiceIdx > 0 && telnyxVoiceIdx < jsonIdx);
  assert.ok(src.includes("verifyTelnyxWebhookSignature"));
  assert.ok(src.includes("express.raw({ type: \"application/json\""));
  assert.equal(
    src.includes('app.use("/api/webhooks/telnyx/voice", telnyxVoiceWebhook);'),
    false
  );
  for (const p of [
    "/api/webhooks/telnyx/voice",
    "/webhooks/telnyx/voice",
    "/api/webhooks/telnyx/sms",
    "/webhooks/telnyx/sms",
    "/webhooks/telnyx",
  ]) {
    assert.ok(src.includes(`"${p}"`), `missing mount ${p}`);
    assert.ok(
      src.includes(`"${p}"`) &&
        src.slice(src.indexOf(`"${p}"`) - 80, src.indexOf(`"${p}"`) + 120).includes(
          "verifyTelnyxWebhookSignature"
        ),
      `${p} must use verifyTelnyxWebhookSignature`
    );
  }
});
