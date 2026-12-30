import test from "node:test";
import assert from "node:assert/strict";
import {
  computeEffectiveLimits,
  resolveDialerPlanKey,
  DIALER_PLAN_SPECS,
  usdToMills,
  millsToUsd,
  planDocFieldsFor,
} from "../src/config/dialerPlans.js";
import {
  billableMinutesForSeconds,
  isDialerRenewalInvoice,
  invoiceSubscriptionId,
  invoiceLinePriceIds,
  manualCycleWindow,
  utcDayKey,
} from "../src/services/dialerFairUseService.js";
import { evaluateSdc, SDC_RULES } from "../src/services/dialerSdcService.js";
import { calculateSmsParts, calculateSmsCost } from "../src/services/smsBillingService.js";

const BASIC_PRICE = DIALER_PLAN_SPECS.basic.stripePriceId;
const SUPER_PRICE = DIALER_PLAN_SPECS.super.stripePriceId;

test("Stripe pairings stay on the existing prices", () => {
  assert.equal(BASIC_PRICE, "price_1SlbCBCxZc7GK7QKVTtMnI97");
  assert.equal(SUPER_PRICE, "price_1SxHV2CxZc7GK7QKydR5iwQH");
  assert.equal(planDocFieldsFor("basic").stripePriceId, BASIC_PRICE);
  assert.equal(planDocFieldsFor("super").stripePriceId, SUPER_PRICE);
  assert.equal(planDocFieldsFor("basic").price, 19.99);
  assert.equal(planDocFieldsFor("super").price, 29.99);
});

test("Basic caps: 1 user / 1 line / 1,500 min / 150 calls / 0 SMS, no seats", () => {
  const b = computeEffectiveLimits("basic", 0);
  assert.deepEqual(
    [b.maxUsers, b.maxConcurrentCalls, b.monthlyFairUseMinutes, b.dailyOutboundCallCap, b.cpsPerUser, b.includedNumbers, b.includedSmsSegments],
    [1, 1, 1500, 150, 1, 1, 0]
  );
  assert.equal(b.smsEnabled, false);
  assert.equal(b.dailyUnansweredCallCap, 50);
  assert.equal(b.dailyRingingSecondsCap, 1200);
  const withSeats = computeEffectiveLimits("basic", 3);
  assert.equal(withSeats.maxUsers, 1, "Basic ignores extra seats");
  assert.equal(withSeats.extraUserSeats, 0);
});

test("Super caps: 0 seats = 2/2/2,500/300; 1 seat = 3/3/3,500/450", () => {
  const s0 = computeEffectiveLimits("super", 0);
  assert.deepEqual([s0.maxUsers, s0.maxConcurrentCalls, s0.monthlyFairUseMinutes, s0.dailyOutboundCallCap], [2, 2, 2500, 300]);
  assert.equal(s0.includedSmsSegments, 250);
  assert.equal(s0.smsEnabled, true);
  assert.equal(s0.dailyUnansweredCallCap, 100);
  assert.equal(s0.includedNumbers, 1);
  const s1 = computeEffectiveLimits("super", 1);
  assert.deepEqual([s1.maxUsers, s1.maxConcurrentCalls, s1.monthlyFairUseMinutes, s1.dailyOutboundCallCap], [3, 3, 3500, 450]);
  assert.equal(s1.cpsPerUser, 1);
  assert.equal(s1.includedNumbers, 1, "seats add no number");
  assert.equal(computeEffectiveLimits("super", -4).extraUserSeats, 0);
});

test("rates: $0.015/min overage, $0.02/segment, $3.99 number, $12 seat", () => {
  const r = computeEffectiveLimits("super", 0).rates;
  assert.equal(r.voiceOverageUsdPerMinute, 0.015);
  assert.equal(r.smsUsdPerSegment, 0.02);
  assert.equal(r.extraNumberUsdPerMonth, 3.99);
  assert.equal(r.extraSeatUsdPerMonth, 12);
  assert.equal(usdToMills(19.99), 19990);
  assert.equal(millsToUsd(15), 0.015);
});

test("resolveDialerPlanKey only recognizes Basic and Super", () => {
  assert.equal(resolveDialerPlanKey({ stripePriceId: BASIC_PRICE }), "basic");
  assert.equal(resolveDialerPlanKey({ stripePriceId: SUPER_PRICE, planName: "whatever" }), "super");
  assert.equal(resolveDialerPlanKey({ planName: "Super Plan" }), "super");
  assert.equal(resolveDialerPlanKey({ name: "Basic Plan" }), "basic");
  assert.equal(resolveDialerPlanKey({ planName: "Unlimited Call", stripePriceId: "price_1T2mI6CxZc7GK7QKObsM4ksT" }), null);
  assert.equal(resolveDialerPlanKey({ planName: "1000 SMS" }), null);
  assert.equal(resolveDialerPlanKey({ planName: "Trial", planType: "trial" }), null);
});

test("minutes round up per connected call", () => {
  assert.equal(billableMinutesForSeconds(0), 0);
  assert.equal(billableMinutesForSeconds(1), 1);
  assert.equal(billableMinutesForSeconds(60), 1);
  assert.equal(billableMinutesForSeconds(61), 2);
});

test("GSM-7 vs Unicode segment math (Telnyx fallback)", () => {
  assert.equal(calculateSmsParts("a".repeat(160)), 1);
  assert.equal(calculateSmsParts("a".repeat(161)), 2);
  assert.equal(calculateSmsParts("a".repeat(306)), 2);
  assert.equal(calculateSmsParts("a".repeat(307)), 3);
  assert.equal(calculateSmsParts("é".repeat(70).replace(/é/g, "ж")), 1);
  assert.equal(calculateSmsParts("ж".repeat(71)), 2);
  assert.equal(calculateSmsParts("ж".repeat(134)), 2);
  assert.equal(calculateSmsParts("ж".repeat(135)), 3);
  const emoji = calculateSmsCost("Hi 😀");
  assert.equal(emoji.encoding, "UNICODE");
});

test("renewal matcher: only PAID cycle invoices of this subscription reset", () => {
  const sub = { stripeSubscriptionId: "sub_1", stripePriceId: BASIC_PRICE };
  assert.equal(isDialerRenewalInvoice({ paid: true, billingReason: "subscription_cycle", subscriptionId: "sub_1", linePriceIds: [BASIC_PRICE] }, sub), true);
  assert.equal(isDialerRenewalInvoice({ paid: false, billingReason: "subscription_cycle", subscriptionId: "sub_1" }, sub), false, "failed payment never resets");
  assert.equal(isDialerRenewalInvoice({ paid: true, billingReason: "subscription_update", subscriptionId: "sub_1" }, sub), false, "seat proration never resets");
  assert.equal(isDialerRenewalInvoice({ paid: true, billingReason: "subscription_cycle", subscriptionId: "sub_other", linePriceIds: ["price_otovoice"] }, sub), false);
});

test("invoice helpers read new and old Stripe API shapes", () => {
  assert.equal(invoiceSubscriptionId({ subscription: "sub_a" }), "sub_a");
  assert.equal(invoiceSubscriptionId({ parent: { subscription_details: { subscription: "sub_b" } } }), "sub_b");
  assert.deepEqual(
    invoiceLinePriceIds({ lines: { data: [{ price: { id: "p1" } }, { pricing: { price_details: { price: "p2" } } }] } }),
    ["p1", "p2"]
  );
});

test("manual cycle windows roll monthly from periodStart", () => {
  const w = manualCycleWindow(new Date("2026-05-01T21:05:04Z"), new Date("2026-12-20T00:00:00Z"));
  assert.equal(w.start.toISOString(), "2026-12-01T21:05:04.000Z");
  assert.ok(String(w.key).startsWith("manual:"));
  assert.equal(utcDayKey(new Date("2026-12-30T23:59:59Z")), "2026-12-30");
});

test("SDC rule: >15% of >=50 connected calls lasting <=6s flags", () => {
  assert.equal(SDC_RULES.minConnected, 50);
  assert.equal(evaluateSdc({ connected: 49, short: 49 }).flagged, false);
  assert.equal(evaluateSdc({ connected: 100, short: 15 }).flagged, false);
  assert.equal(evaluateSdc({ connected: 100, short: 16 }).flagged, true);
});
