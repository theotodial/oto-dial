/**
 * OTO DIAL (human dialer) plan catalog: Basic and Super only.
 *
 * Single source of truth for fair-use caps, guardrails and wallet rates. Stripe price IDs are the
 * EXISTING ones (never created or changed here). OTO Voice has its own catalog and is not touched.
 *
 * Money in the prepaid dialer wallet is stored as integer "mills" (1/1000 USD) so that
 * $0.015/min (15 mills) and $0.02/segment (20 mills) are exact.
 */
import { STRIPE_PLAN_PRICE_IDS } from "./stripeCatalog.js";

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export const MILLS_PER_USD = 1000;
export const usdToMills = (usd) => Math.round(Number(usd || 0) * MILLS_PER_USD);
export const millsToUsd = (mills) => Math.round(Number(mills || 0)) / MILLS_PER_USD;

export const DIALER_RATES = Object.freeze({
  voiceOverageMillsPerMinute: num(process.env.DIALER_VOICE_OVERAGE_MILLS_PER_MIN, 15), // $0.015/min
  smsMillsPerSegment: num(process.env.DIALER_SMS_MILLS_PER_SEGMENT, 20), // $0.02/segment
  extraNumberMillsPerMonth: num(process.env.DIALER_EXTRA_NUMBER_MILLS_PER_MONTH, 3990), // $3.99/mo
});

/** Extra User + Concurrent Line add-on (Super only), $12/mo per seat via Stripe subscription item. */
export const DIALER_EXTRA_SEAT = Object.freeze({
  priceUsd: 12,
  envKey: "STRIPE_PRICE_DIALER_EXTRA_SEAT_12",
  lookupKey: "stripe_price_dialer_extra_seat_12",
  usersPerSeat: 1,
  concurrentPerSeat: 1,
  minutesPerSeat: 1000,
  dailyCallsPerSeat: 150,
  maxSeats: num(process.env.DIALER_MAX_EXTRA_SEATS, 20),
});

export function getExtraSeatPriceId(env = process.env) {
  const v = String(env[DIALER_EXTRA_SEAT.envKey] || "").trim();
  return v.startsWith("price_") ? v : null;
}

export const DIALER_PLAN_SPECS = Object.freeze({
  basic: Object.freeze({
    key: "basic",
    displayName: "Basic",
    mongoName: "Basic Plan",
    price: 19.99,
    stripePriceId: STRIPE_PLAN_PRICE_IDS.basic,
    baseUsers: 1,
    baseConcurrentCalls: 1,
    includedNumbers: 1,
    monthlyFairUseMinutes: 1500,
    dailyOutboundCallCap: 150,
    dailyUnansweredCallCap: 50,
    dailyRingingSecondsCap: 1200,
    coldCallMinAttempts: 40,
    coldCallMaxConnectRate: 0.2,
    cpsPerUser: 1,
    includedSmsSegments: 0,
    extraSeatsAllowed: false,
  }),
  super: Object.freeze({
    key: "super",
    displayName: "Super",
    mongoName: "Super Plan",
    price: 29.99,
    stripePriceId: STRIPE_PLAN_PRICE_IDS.super,
    baseUsers: 2,
    baseConcurrentCalls: 2,
    includedNumbers: 1,
    monthlyFairUseMinutes: 2500,
    dailyOutboundCallCap: 300,
    dailyUnansweredCallCap: 100,
    dailyRingingSecondsCap: 2400,
    coldCallMinAttempts: 60,
    coldCallMaxConnectRate: 0.2,
    cpsPerUser: 1,
    includedSmsSegments: 250,
    extraSeatsAllowed: true,
  }),
});

export const DIALER_PLAN_KEYS = Object.freeze(Object.keys(DIALER_PLAN_SPECS));

/** basic | super | null, from a Plan or Subscription document. */
export function resolveDialerPlanKey(entity = {}) {
  if (!entity) return null;
  const price = String(entity.stripePriceId || "");
  if (price && price === STRIPE_PLAN_PRICE_IDS.basic) return "basic";
  if (price && price === STRIPE_PLAN_PRICE_IDS.super) return "super";
  const explicit = String(entity.planType || entity.type || "").trim().toLowerCase();
  if (explicit === "basic" || explicit === "super") return explicit;
  if (explicit) return null; // unlimited / trial / sms_campaign / custom are not fair-use plans
  const name = String(entity.planKey || entity.planName || entity.name || "").trim().toLowerCase();
  if (/^basic( plan)?$/.test(name)) return "basic";
  if (/^super( plan)?$/.test(name)) return "super";
  return null;
}

export function clampSeats(seats) {
  const n = Math.floor(Number(seats) || 0);
  return Math.max(0, Math.min(DIALER_EXTRA_SEAT.maxSeats, n));
}

/** Effective limits for a plan + purchased extra seats (seats only count on Super). */
export function computeEffectiveLimits(planKey, extraUserSeats = 0) {
  const spec = DIALER_PLAN_SPECS[planKey];
  if (!spec) return null;
  const seats = spec.extraSeatsAllowed ? clampSeats(extraUserSeats) : 0;
  return {
    planKey: spec.key,
    planName: spec.displayName,
    price: spec.price,
    extraUserSeats: seats,
    maxUsers: spec.baseUsers + seats * DIALER_EXTRA_SEAT.usersPerSeat,
    maxConcurrentCalls: spec.baseConcurrentCalls + seats * DIALER_EXTRA_SEAT.concurrentPerSeat,
    monthlyFairUseMinutes: spec.monthlyFairUseMinutes + seats * DIALER_EXTRA_SEAT.minutesPerSeat,
    dailyOutboundCallCap: spec.dailyOutboundCallCap + seats * DIALER_EXTRA_SEAT.dailyCallsPerSeat,
    dailyUnansweredCallCap: spec.dailyUnansweredCallCap + seats * 50,
    dailyRingingSecondsCap: spec.dailyRingingSecondsCap + seats * 600,
    coldCallMinAttempts: spec.coldCallMinAttempts,
    coldCallMaxConnectRate: spec.coldCallMaxConnectRate,
    cpsPerUser: spec.cpsPerUser,
    includedNumbers: spec.includedNumbers,
    includedSmsSegments: spec.includedSmsSegments,
    smsEnabled: spec.includedSmsSegments > 0,
    extraSeatsAllowed: spec.extraSeatsAllowed,
    rates: {
      voiceOverageUsdPerMinute: millsToUsd(DIALER_RATES.voiceOverageMillsPerMinute),
      smsUsdPerSegment: millsToUsd(DIALER_RATES.smsMillsPerSegment),
      extraNumberUsdPerMonth: millsToUsd(DIALER_RATES.extraNumberMillsPerMonth),
      extraSeatUsdPerMonth: DIALER_EXTRA_SEAT.priceUsd,
    },
  };
}

/** Fields written onto the two Mongo plan docs so admin/catalog/UI show the real terms. */
export function planDocFieldsFor(planKey) {
  const spec = DIALER_PLAN_SPECS[planKey];
  const lim = computeEffectiveLimits(planKey, 0);
  return {
    type: spec.key,
    planName: spec.displayName,
    price: spec.price,
    currency: "USD",
    stripePriceId: spec.stripePriceId,
    "limits.minutesTotal": spec.monthlyFairUseMinutes,
    "limits.smsTotal": spec.includedSmsSegments,
    "limits.numbersTotal": spec.includedNumbers,
    monthlyMinutesLimit: spec.monthlyFairUseMinutes,
    monthlySmsLimit: spec.includedSmsSegments,
    dedicatedNumbers: spec.includedNumbers,
    displayUnlimited: false,
    adminOnly: false,
    comingSoon: false,
    voiceCallsEnabled: true,
    smsCampaignPlan: false,
    active: true,
    fairUse: {
      maxUsers: lim.maxUsers,
      maxConcurrentCalls: lim.maxConcurrentCalls,
      monthlyFairUseMinutes: lim.monthlyFairUseMinutes,
      dailyOutboundCallCap: lim.dailyOutboundCallCap,
      dailyUnansweredCallCap: lim.dailyUnansweredCallCap,
      dailyRingingSecondsCap: lim.dailyRingingSecondsCap,
      cpsPerUser: lim.cpsPerUser,
      includedNumbers: lim.includedNumbers,
      includedSmsSegments: lim.includedSmsSegments,
      smsEnabled: lim.smsEnabled,
      extraSeatsAllowed: lim.extraSeatsAllowed,
      voiceOverageUsdPerMinute: lim.rates.voiceOverageUsdPerMinute,
      smsUsdPerSegment: lim.rates.smsUsdPerSegment,
      extraNumberUsdPerMonth: lim.rates.extraNumberUsdPerMonth,
      extraSeatUsdPerMonth: lim.rates.extraSeatUsdPerMonth,
    },
  };
}

export function isDialerFairUseEnabled(env = process.env) {
  return String(env.DIALER_FAIR_USE_ENABLED || "true").trim().toLowerCase() !== "false";
}

export const WALLET_TOPUP_AMOUNTS_USD = Object.freeze([10, 25, 50, 100]);
