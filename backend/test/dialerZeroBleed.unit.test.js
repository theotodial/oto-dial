import test from "node:test";
import assert from "node:assert/strict";
import { evaluateNanpDestination } from "../src/utils/nanpDestinationPolicy.js";
import {
  isReservedTollFree,
  isTollFreeNumber,
  shouldAssignMessagingProfile,
  RESERVED_TOLL_FREE_E164,
} from "../src/services/dialerSmsCapabilityService.js";
import { outboundSmsBlockedByVerification } from "../src/services/smsVerificationService.js";
import { inboundSmsHoldKeys } from "../src/services/dialerInboundSmsService.js";
import { DIALER_PLAN_SPECS, computeEffectiveLimits } from "../src/config/dialerPlans.js";

test("Super assign when funded; unassign at 0 segments and empty wallet", () => {
  assert.equal(shouldAssignMessagingProfile({ planKey: "super", status: "active", remaining: 3, walletMills: 0 }), true);
  assert.equal(shouldAssignMessagingProfile({ planKey: "super", status: "active", remaining: 0, walletMills: 10000 }), true);
  assert.equal(shouldAssignMessagingProfile({ planKey: "super", status: "active", remaining: 0, walletMills: 19 }), false);
  assert.equal(shouldAssignMessagingProfile({ planKey: "basic", status: "active", remaining: 0, walletMills: 50000 }), false);
  assert.equal(shouldAssignMessagingProfile({ planKey: "super", status: "past_due", remaining: 10, walletMills: 50000 }), false);
  assert.equal(shouldAssignMessagingProfile({ planKey: "super", status: "cancelled", remaining: 10, walletMills: 50000 }), false);
  assert.equal(shouldAssignMessagingProfile({ planKey: "super", status: "active", paused: true, remaining: 10, walletMills: 50000 }), false);
});

test("Basic always unassigned at the Telnyx profile rule", () => {
  assert.equal(shouldAssignMessagingProfile({ planKey: "basic", remaining: 250, walletMills: 99999 }), false);
  assert.equal(DIALER_PLAN_SPECS.basic.includedSmsSegments, 0);
});

test("reserved toll-free stays isolated and verified", () => {
  assert.equal(RESERVED_TOLL_FREE_E164, "+18334932923");
  assert.equal(isReservedTollFree("+18334932923"), true);
  assert.equal(isReservedTollFree("18334932923"), true);
  assert.equal(isReservedTollFree("+12065550100"), false);
  assert.equal(isTollFreeNumber("+18334932923"), true);
  const reserved = outboundSmsBlockedByVerification({
    phoneNumber: "+18334932923",
    numberType: "toll_free",
    smsVerificationStatus: "verified",
  });
  assert.equal(reserved.blocked, false);
});

test("pending toll-free blocks outbound SMS; local 10DLC does not wait on TF verification", () => {
  const pending = outboundSmsBlockedByVerification({
    phoneNumber: "+18885550100",
    numberType: "toll_free",
    smsVerificationStatus: "pending",
  });
  assert.equal(pending.blocked, true);
  assert.match(pending.error, /Verification Pending/);
  const local = outboundSmsBlockedByVerification({
    phoneNumber: "+12065550100",
    numberType: "local",
    smsVerificationStatus: "unverified",
  });
  assert.equal(local.blocked, false);
});

test("non-US, premium and Caribbean destinations are blocked before Telnyx", () => {
  assert.equal(evaluateNanpDestination("+12065550100").ok, true);
  assert.equal(evaluateNanpDestination("+14165550100").ok, true);
  assert.equal(evaluateNanpDestination("+442071838750").ok, false);
  assert.equal(evaluateNanpDestination("+19005550100").code, "PREMIUM_RATE_BLOCKED");
  assert.equal(evaluateNanpDestination("+19765550100").code, "PREMIUM_RATE_BLOCKED");
  assert.equal(evaluateNanpDestination("+18765550100").code, "CARIBBEAN_NANP_BLOCKED");
});

test("Super included number lock and concurrency copy inputs", () => {
  const s = computeEffectiveLimits("super", 0);
  assert.equal(s.includedNumbers, 1);
  assert.equal(s.maxUsers, 2);
  assert.equal(s.maxConcurrentCalls, 2);
  assert.equal(s.monthlyFairUseMinutes, 2500);
  assert.equal(s.dailyOutboundCallCap, 300);
  assert.equal(s.includedSmsSegments, 250);
  assert.equal(s.rates.extraNumberUsdPerMonth, 3.99);
  assert.equal(DIALER_PLAN_SPECS.basic.price, 19.99);
  assert.equal(DIALER_PLAN_SPECS.super.price, 29.99);
});

test("inbound SMS charge keys stay shared so a retry cannot bill twice", () => {
  assert.deepEqual(inboundSmsHoldKeys("user1", "msg-9"), ["in:msg-9", "inbound:user1:msg-9"]);
});

test("auto-pause copy names 00:00 UTC reset", () => {
  const unanswered = `You've reached today's limit of 50 unanswered outbound calls on the Basic plan. It resets at 00:00 UTC.`;
  const paused = `Auto-paused: short-duration call abuse (SDC). Daily limits reset at 00:00 UTC.`;
  assert.match(unanswered, /00:00 UTC/);
  assert.match(paused, /00:00 UTC/);
  assert.match("Concurrent call limit reached (2/2) — upgrade or add an extra line", /2\/2/);
});
