/**
 * Inbound billing policy (pt32u).
 *
 * Telnyx charges for inbound voice minutes and inbound SMS, so Otodial bills them too:
 *  - Inbound calls: connected talk time only, measured from callAnsweredAt (the moment the
 *    user's browser answered), in the same completed 6-second buckets as outbound
 *    (CREDIT_RULES.connectedIntervalCharge = 1.5 credits / 6 s = 0.25 credits/s).
 *    No connect fee: routed/ringing/answered milestones (2+4+5 = 11) are outbound dial costs;
 *    an inbound call the user never answers costs the user nothing.
 *  - Inbound SMS: per segment exactly like outbound (rateSms: GSM-7 15, Unicode 20).
 *
 * Zero-balance rule:
 *  - Ring time: an inbound call is only delivered to the browser when the owner's available
 *    credits (remaining - reserved) cover at least one 6-second bucket. Otherwise the call is
 *    not delivered and is recorded as missed with failReason "inbound-delivery:insufficient_credits".
 *  - Once answered, an inbound call is NEVER dropped for credits; every completed bucket is
 *    charged, even if that takes the balance below zero (the debt is visible and blocks new
 *    outbound calls and new inbound delivery until topped up).
 *  - Inbound SMS is stored and delivered for credit plans; its charge may take the balance below zero.
 *    Basic fair-use accounts have no SMS: inbound is dropped and Telnyx messaging is disabled.
 *    Super inbound SMS is charged from the 250 included segments, then the prepaid wallet.
 *
 * No retroactive billing: inbound charges apply only to calls/SMS created at or after
 * TELECOM_INBOUND_BILLING_START (ISO timestamp set at deploy). Unset/invalid => inbound billing off.
 */
import { CREDIT_RULES } from "../config/creditConfig.js";

function num(v, fallback) {
  const n = Number(v);
  return v !== undefined && v !== null && v !== "" && Number.isFinite(n) ? n : fallback;
}

export function getInboundBillingStart(env = process.env) {
  const raw = String(env.TELECOM_INBOUND_BILLING_START || "").trim();
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function isInboundBillingActiveFor(createdAt, env = process.env) {
  const start = getInboundBillingStart(env);
  if (!start || !createdAt) return false;
  const t = new Date(createdAt).getTime();
  return Number.isFinite(t) && t >= start.getTime();
}

/** Connect fee for inbound calls (credits). Deliberately 0 — see header. */
export const INBOUND_CONNECT_CREDITS = 0;

export function inboundMinAvailableCredits(env = process.env) {
  return Math.max(0, num(env.TELECOM_INBOUND_MIN_AVAILABLE_CREDITS, CREDIT_RULES.connectedIntervalCharge));
}

export function inboundAllowNegative(env = process.env) {
  return String(env.TELECOM_INBOUND_ALLOW_NEGATIVE ?? "true").toLowerCase() !== "false";
}

/**
 * Ring-time gate. Fails open (allows delivery) when the subscription or its balance is unknown,
 * so a lookup hiccup never blocks a paying user's call.
 */
export function evaluateInboundCallCreditGate(sub, env = process.env) {
  if (!getInboundBillingStart(env)) return { ok: true, reason: "inbound_billing_off" };
  if (!sub) return { ok: true, reason: "no_subscription_info" };
  if (sub.isUnlimited || sub.displayUnlimited) return { ok: true, reason: "unlimited" };
  const remaining = Number(sub.remainingCredits);
  if (sub.remainingCredits === undefined || sub.remainingCredits === null || !Number.isFinite(remaining)) {
    return { ok: true, reason: "balance_unknown" };
  }
  const reserved = Math.max(0, Number(sub.reservedCredits) || 0);
  const available = remaining - reserved;
  const min = inboundMinAvailableCredits(env);
  if (available < min) {
    return { ok: false, reason: "insufficient_credits", available, required: min };
  }
  return { ok: true, reason: "sufficient", available, required: min };
}

/**
 * Billing anchor + end for connected-duration buckets.
 * Inbound: only callAnsweredAt counts (callStartedAt is stamped at bridge, before the user answers).
 * Both directions: elapsed is capped at callEndedAt so late webhooks never bill past hangup.
 */
export function connectedBillingWindow(call, nowMs = Date.now()) {
  const inbound = call?.direction === "inbound";
  const anchor = inbound ? call?.callAnsweredAt : call?.callAnsweredAt || call?.callStartedAt;
  if (!anchor) return null;
  const startMs = new Date(anchor).getTime();
  if (!Number.isFinite(startMs)) return null;
  let endMs = nowMs;
  if (call?.callEndedAt) {
    const e = new Date(call.callEndedAt).getTime();
    if (Number.isFinite(e) && e >= startMs && e < endMs) endMs = e;
  }
  return { startMs, endMs, elapsedSeconds: Math.max(0, Math.floor((endMs - startMs) / 1000)) };
}
