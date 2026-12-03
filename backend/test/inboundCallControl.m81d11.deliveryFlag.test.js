/**
 * M8.1-D11: Fail-closed inbound Call Control delivery flag & gate hardening.
 * Mocked provider only — no live Telnyx / Atlas / Redis.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

import {
  parseInboundCallControlDeliveryFlag,
  isInboundCallControlDeliveryEnabled,
  describeInboundCallControlDeliveryGate,
  deliverInboundCallToOwner,
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY_OPT_IN,
} from "../src/services/inboundCallControlDeliveryService.js";
import { isCanaryExecutionEnabled } from "../src/services/m81CanaryReservationService.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const VOICE_SRC = join(__dirname, "../src/routes/webhooks/telnyxVoice.js");
const SVC_SRC = join(
  __dirname,
  "../src/services/inboundCallControlDeliveryService.js"
);

test("M8.1-D11 parser matrix: only canonical true enables", () => {
  assert.equal(TELNYX_INBOUND_CALL_CONTROL_DELIVERY_OPT_IN, "true");

  const cases = [
    [{}, false, "missing"],
    [{ TELNYX_INBOUND_CALL_CONTROL_DELIVERY: undefined }, false, "missing"],
    [{ TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "" }, false, "empty"],
    [{ TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "   " }, false, "empty"],
    [{ TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true" }, true, "explicit_opt_in"],
    [{ TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "TRUE" }, true, "explicit_opt_in"],
    [{ TELNYX_INBOUND_CALL_CONTROL_DELIVERY: " True " }, true, "explicit_opt_in"],
    [{ TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "false" }, false, "explicit_opt_out"],
    [{ TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "off" }, false, "explicit_opt_out"],
    [{ TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "0" }, false, "explicit_opt_out"],
    [{ TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "no" }, false, "explicit_opt_out"],
    [{ TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "disabled" }, false, "explicit_opt_out"],
    [{ TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "yes" }, false, "invalid"],
    [{ TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "1" }, false, "invalid"],
    [{ TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "enabled" }, false, "invalid"],
    [{ TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "garbage-xyz" }, false, "invalid"],
    [{ TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "on" }, false, "invalid"],
  ];

  for (const [env, enabled, source] of cases) {
    const parsed = parseInboundCallControlDeliveryFlag(env);
    assert.equal(
      parsed.enabled,
      enabled,
      `enabled mismatch for ${JSON.stringify(env)}`
    );
    assert.equal(
      isInboundCallControlDeliveryEnabled(env),
      enabled,
      `helper mismatch for ${JSON.stringify(env)}`
    );
    assert.equal(parsed.source, source, `source for ${JSON.stringify(env)}`);
  }
});

test("M8.1-D11 describeInboundCallControlDeliveryGate redacts secrets / allowlist fields", () => {
  const d = describeInboundCallControlDeliveryGate({
    TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
    TELNYX_API_KEY: "sk_live_SHOULD_NOT_APPEAR",
  });
  assert.equal(d.enabled, true);
  assert.equal(d.configured, true);
  assert.equal(d.valid, true);
  assert.equal(d.effectiveGate, "allow");
  assert.equal(d.optInValue, "true");
  const dump = JSON.stringify(d);
  assert.ok(!dump.includes("sk_live"));
  assert.ok(!dump.includes("SHOULD_NOT_APPEAR"));

  const denied = describeInboundCallControlDeliveryGate({
    TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "yes",
  });
  assert.equal(denied.enabled, false);
  assert.equal(denied.valid, false);
  assert.equal(denied.effectiveGate, "deny");
});

test("M8.1-D11 deliverInboundCallToOwner: missing/invalid/disabled → no answer/transfer", async (t) => {
  const callId = new mongoose.Types.ObjectId();
  const userA = new mongoose.Types.ObjectId();
  const Call = (await import("../src/models/Call.js")).default;
  const answered = [];
  const transferred = [];
  const hangups = [];
  const provider = {
    async answer(id, body) {
      answered.push({ id, body });
    },
    async transfer(id, body) {
      transferred.push({ id, body });
    },
    async hangup(id) {
      hangups.push(id);
    },
  };

  const restore = [];
  restore.push(
    mock.method(Call, "findById", () => ({
      select() {
        return {
          lean: async () => ({ _id: callId, user: userA, status: "ringing" }),
        };
      },
    }))
  );
  restore.push(
    mock.method(Call, "findOneAndUpdate", async () => ({
      _id: callId,
      user: userA,
      inboundDeliveryAttempted: true,
      inboundDeliveryStatus: "pending",
    }))
  );
  restore.push(mock.method(Call, "updateOne", async () => ({ acknowledged: true })));
  t.after(() => restore.forEach((m) => m.mock.restore()));

  const base = {
    callId: String(callId),
    inboundCallControlId: "cc-inbound-1",
    rawCalledNumber: "+15551234567",
    provider,
    resolveDestination: async () => ({
      ok: true,
      userId: String(userA),
      sipUsername: "gencredUserA",
      sipUri: "sip:gencredUserA@sip.telnyx.com",
      telnyxCredentialId: "cred-A",
    }),
  };

  for (const env of [
    {},
    { TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "" },
    { TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "false" },
    { TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "yes" },
    { TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "garbage" },
  ]) {
    answered.length = 0;
    transferred.length = 0;
    const result = await deliverInboundCallToOwner({ ...base, env });
    assert.equal(result.ok, false, JSON.stringify(env));
    assert.equal(result.reason, "delivery_disabled");
    assert.equal(answered.length, 0);
    assert.equal(transferred.length, 0);
    assert.equal(hangups.length, 0);
  }
});

test("M8.1-D11 pending resume with flag disabled → no provider actions", async (t) => {
  const callId = new mongoose.Types.ObjectId();
  const userA = new mongoose.Types.ObjectId();
  const Call = (await import("../src/models/Call.js")).default;
  const answered = [];
  const transferred = [];
  const provider = {
    async answer(id, body) {
      answered.push({ id, body });
    },
    async transfer(id, body) {
      transferred.push({ id, body });
    },
    async hangup() {},
  };
  const restore = [];
  restore.push(mock.method(Call, "findOneAndUpdate", async () => null));
  restore.push(
    mock.method(Call, "findById", () => ({
      select() {
        return {
          lean: async () => ({
            _id: callId,
            user: userA,
            status: "ringing",
            inboundDeliveryAttempted: true,
            inboundDeliveryStatus: "answered",
          }),
        };
      },
    }))
  );
  restore.push(mock.method(Call, "updateOne", async () => ({ acknowledged: true })));
  t.after(() => restore.forEach((m) => m.mock.restore()));

  const result = await deliverInboundCallToOwner({
    callId: String(callId),
    inboundCallControlId: "cc-inbound-1",
    rawCalledNumber: "+15551234567",
    provider,
    env: { TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "false" },
    resolveDestination: async () => ({
      ok: true,
      userId: String(userA),
      sipUsername: "gencredUserA",
      sipUri: "sip:gencredUserA@sip.telnyx.com",
      telnyxCredentialId: "cred-A",
    }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "delivery_disabled");
  assert.equal(answered.length, 0);
  assert.equal(transferred.length, 0);
});

test("M8.1-D11 client-supplied feature override ignored; env gate authoritative", async (t) => {
  const callId = new mongoose.Types.ObjectId();
  const userA = new mongoose.Types.ObjectId();
  const Call = (await import("../src/models/Call.js")).default;
  const transferred = [];
  const provider = {
    async answer() {},
    async transfer(id, body) {
      transferred.push({ id, body });
    },
    async hangup() {},
  };
  const restore = [];
  restore.push(
    mock.method(Call, "findById", () => ({
      select() {
        return {
          lean: async () => ({ _id: callId, user: userA, status: "ringing" }),
        };
      },
    }))
  );
  restore.push(
    mock.method(Call, "findOneAndUpdate", async () => ({
      _id: callId,
      inboundDeliveryAttempted: true,
      inboundDeliveryStatus: "pending",
    }))
  );
  restore.push(mock.method(Call, "updateOne", async () => ({ acknowledged: true })));
  t.after(() => restore.forEach((m) => m.mock.restore()));

  const result = await deliverInboundCallToOwner({
    callId: String(callId),
    inboundCallControlId: "cc-1",
    rawCalledNumber: "+15551234567",
    // Hostile client-ish fields — must not enable delivery.
    TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
    deliveryEnabled: true,
    featureFlag: "true",
    env: { TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "false" },
    provider,
    resolveDestination: async () => ({
      ok: true,
      userId: String(userA),
      sipUsername: "gencredUserA",
      sipUri: "sip:gencredUserA@sip.telnyx.com",
      telnyxCredentialId: "cred-A",
    }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "delivery_disabled");
  assert.equal(transferred.length, 0);
});

test("M8.1-D11 canonical opt-in still delivers; no shared SIP; canaryExecutionAllowed false", async (t) => {
  const callId = new mongoose.Types.ObjectId();
  const userA = new mongoose.Types.ObjectId();
  const Call = (await import("../src/models/Call.js")).default;
  const answered = [];
  const transferred = [];
  const provider = {
    async answer(id, body) {
      answered.push({ id, body });
    },
    async transfer(id, body) {
      transferred.push({ id, body });
    },
    async hangup() {},
  };
  const restore = [];
  restore.push(
    mock.method(Call, "findById", () => ({
      select() {
        return {
          lean: async () => ({ _id: callId, user: userA, status: "ringing" }),
        };
      },
    }))
  );
  restore.push(
    mock.method(Call, "findOneAndUpdate", async () => ({
      _id: callId,
      inboundDeliveryAttempted: true,
      inboundDeliveryStatus: "pending",
    }))
  );
  restore.push(mock.method(Call, "updateOne", async () => ({ acknowledged: true })));
  t.after(() => restore.forEach((m) => m.mock.restore()));

  const result = await deliverInboundCallToOwner({
    callId: String(callId),
    inboundCallControlId: "cc-1",
    rawCalledNumber: "+15551234567",
    env: { TELNYX_INBOUND_CALL_CONTROL_DELIVERY: " TRUE " },
    provider,
    resolveDestination: async () => ({
      ok: true,
      userId: String(userA),
      sipUsername: "gencredUserA",
      sipUri: "sip:gencredUserA@sip.telnyx.com",
      telnyxCredentialId: "cred-A",
    }),
  });
  assert.equal(result.ok, true);
  assert.equal(answered.length, 1);
  assert.equal(transferred.length, 1);
  assert.equal(transferred[0].body.to, "sip:gencredUserA@sip.telnyx.com");
  assert.doesNotMatch(transferred[0].body.to, /shared|UBumair/i);
  assert.equal(isCanaryExecutionEnabled({ TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true" }), false);
});

test("M8.1-D11 source: dual gate wired; no alternate parser defaults true", () => {
  const voice = readFileSync(VOICE_SRC, "utf8");
  const svc = readFileSync(SVC_SRC, "utf8");
  assert.match(voice, /describeInboundCallControlDeliveryGate/);
  assert.match(voice, /deliveryGate\.enabled/);
  assert.match(svc, /parseInboundCallControlDeliveryFlag/);
  assert.match(svc, /TELNYX_INBOUND_CALL_CONTROL_DELIVERY_OPT_IN/);
  assert.doesNotMatch(svc, /\|\| \"true\"\)/);
  assert.doesNotMatch(svc, /\|\| 'true'\)/);
  assert.match(svc, /delivery_disabled_before_provider/);
  assert.match(svc, /delivery_disabled_before_claim/);
});
