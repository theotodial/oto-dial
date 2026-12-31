import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  getInboundBillingStart,
  isInboundBillingActiveFor,
  evaluateInboundCallCreditGate,
  connectedBillingWindow,
  inboundAllowNegative,
  inboundMinAvailableCredits,
  INBOUND_CONNECT_CREDITS,
} from "../src/services/inboundBillingPolicy.js";
import { activeCallBillingQuery } from "../src/services/callCreditIntervalWorker.js";
import { resolveInboundDeliveryDestination } from "../src/services/inboundDeliveryDestination.js";
import { CREDIT_RULES } from "../src/config/creditConfig.js";
import { rateSms } from "../src/services/telecomRatingEngine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = (p) => fs.readFileSync(path.join(__dirname, "../src", p), "utf8");
const START = "2026-12-04T12:00:00.000Z";
const ON = { TELECOM_INBOUND_BILLING_START: START };

test("inbound rates match outbound: 1.5 credits per 6 s bucket, SMS per segment, no connect fee", () => {
  assert.equal(CREDIT_RULES.connectedIntervalSeconds, 6);
  assert.equal(CREDIT_RULES.connectedIntervalCharge, 1.5);
  assert.equal(INBOUND_CONNECT_CREDITS, 0);
  assert.equal(rateSms({ encoding: "GSM", segments: 1 }), 15);
  assert.equal(rateSms({ encoding: "GSM", segments: 2 }), 30);
  assert.equal(rateSms({ encoding: "UNICODE", segments: 1 }), 20);
  assert.equal(inboundMinAvailableCredits({}), 1.5);
  assert.equal(inboundAllowNegative({}), true);
  assert.equal(inboundAllowNegative({ TELECOM_INBOUND_ALLOW_NEGATIVE: "false" }), false);
});

test("no retroactive billing: inbound only billed for rows created at/after the cutover", () => {
  assert.equal(getInboundBillingStart({}), null);
  assert.equal(getInboundBillingStart({ TELECOM_INBOUND_BILLING_START: "garbage" }), null);
  assert.equal(isInboundBillingActiveFor(new Date("2026-12-05T00:00:00Z"), {}), false);
  assert.equal(isInboundBillingActiveFor(new Date("2026-12-04T11:59:59Z"), ON), false);
  assert.equal(isInboundBillingActiveFor(new Date(START), ON), true);
  assert.equal(isInboundBillingActiveFor(null, ON), false);
});

test("billing window: inbound anchors on callAnsweredAt only and caps at callEndedAt", () => {
  const bridged = new Date("2026-12-04T13:00:00Z");
  const answered = new Date("2026-12-04T13:00:18Z");
  const ended = new Date("2026-12-04T13:01:18Z");
  // inbound, bridged (callStartedAt) but not yet answered -> never billed (old bug billed ring time)
  assert.equal(connectedBillingWindow({ direction: "inbound", callStartedAt: bridged }, ended.getTime()), null);
  const w = connectedBillingWindow(
    { direction: "inbound", callStartedAt: bridged, callAnsweredAt: answered, callEndedAt: ended },
    ended.getTime() + 600_000
  );
  assert.equal(w.elapsedSeconds, 60); // 60 s talk => 10 buckets => 15 credits, even if billed late
  assert.equal(Math.floor(w.elapsedSeconds / 6) * CREDIT_RULES.connectedIntervalCharge, 15);
  // outbound keeps callStartedAt fallback
  assert.equal(connectedBillingWindow({ direction: "outbound", callStartedAt: answered }, answered.getTime() + 13_000).elapsedSeconds, 13);
});

test("ring-time zero-balance gate", () => {
  assert.equal(evaluateInboundCallCreditGate({ remainingCredits: 0 }, {}).ok, true, "off before cutover env");
  assert.equal(evaluateInboundCallCreditGate(null, ON).ok, true, "fail open on unknown sub");
  assert.equal(evaluateInboundCallCreditGate({ isCallEnabled: true }, ON).ok, true, "fail open on unknown balance");
  assert.equal(evaluateInboundCallCreditGate({ remainingCredits: 0, isUnlimited: true }, ON).ok, true);
  const low = evaluateInboundCallCreditGate({ remainingCredits: 2, reservedCredits: 1 }, ON);
  assert.equal(low.ok, false);
  assert.equal(low.reason, "insufficient_credits");
  assert.equal(evaluateInboundCallCreditGate({ remainingCredits: 1.5, reservedCredits: 0 }, ON).ok, true);
  assert.equal(evaluateInboundCallCreditGate({ remainingCredits: -3 }, ON).ok, false);
});

test("destination resolver refuses delivery (missed call) when balance can't cover one bucket", async () => {
  const prev = process.env.TELECOM_INBOUND_BILLING_START;
  process.env.TELECOM_INBOUND_BILLING_START = START;
  try {
    const uid = "695fb4573925f8cf08a60ff2";
    const base = {
      rawCalledNumber: "+18334932923",
      resolvedUserId: uid,
      ownedNumber: { userId: uid, phoneNumber: "+18334932923" },
      ownershipAlreadyResolved: true,
    };
    const deps = (sub) => ({
      findUser: async () => ({ _id: uid, status: "active" }),
      loadSubscription: async () => sub,
      checkInboundVoiceAllowed: async () => ({ fairUse: false }),
      findCredential: async () => ({ userId: uid, status: "ready", telnyxCredentialId: "c1", sipUsername: "gencredABC123" }),
    });
    const broke = await resolveInboundDeliveryDestination({ ...base, deps: deps({ isCallEnabled: true, remainingCredits: 1, reservedCredits: 0 }) });
    assert.equal(broke.ok, false);
    assert.equal(broke.reason, "insufficient_credits");
    const ok = await resolveInboundDeliveryDestination({ ...base, deps: deps({ isCallEnabled: true, remainingCredits: 2305.5, reservedCredits: 0.5 }) });
    assert.equal(ok.ok, true);
  } finally {
    if (prev === undefined) delete process.env.TELECOM_INBOUND_BILLING_START;
    else process.env.TELECOM_INBOUND_BILLING_START = prev;
  }
});

test("interval worker bills answered inbound calls created after the cutover", () => {
  assert.deepEqual(activeCallBillingQuery({}).direction, "outbound");
  const q = activeCallBillingQuery(ON);
  assert.equal(q.direction, undefined);
  assert.deepEqual(q.$or[0], { direction: "outbound" });
  assert.equal(q.$or[1].direction, "inbound");
  assert.deepEqual(q.$or[1].callAnsweredAt, { $ne: null });
  assert.equal(q.$or[1].createdAt.$gte.toISOString(), START);
});

test("wiring: serializer, finalize and SMS billing include inbound with negative-allowed rule", () => {
  const econ = src("services/economicSerializationService.js");
  assert.match(econ, /allowNegative: callLean\.direction === "inbound" && inboundAllowNegative\(\)/);
  assert.match(econ, /inbound_billing_not_active/);
  assert.match(econ, /connectedBillingWindow\(fresh\)/);
  const fin = src("services/telecomCallAccountingService.js");
  assert.match(fin, /call\.direction === "outbound" \|\| call\.direction === "inbound"\) && isTerminalStatus/);
  const sms = src("services/smsBillingService.js");
  assert.match(sms, /direction === "outbound" \|\| billInbound/);
  assert.match(sms, /inbound_sms_received/);
  assert.match(sms, /allowNegative: inbound && inboundAllowNegative\(\)/);
  assert.match(src("services/smsInboundProcessor.js"), /createdAt: sms\.createdAt/);
});
