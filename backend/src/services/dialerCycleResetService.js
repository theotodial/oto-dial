/**
 * Monthly OTO DIAL cycle reset: SET plan caps, never ADD unused minutes onto the next cycle.
 * Prepaid DialerWallet / OTO Voice wallets are never touched here.
 */
import Subscription from "../models/Subscription.js";
import User from "../models/User.js";
import { computeEffectiveLimits, resolveDialerPlanKey } from "../config/dialerPlans.js";

export function dialerPlanMinuteCap(sub) {
  const planKey = resolveDialerPlanKey(sub);
  if (!planKey) return null;
  return computeEffectiveLimits(planKey, sub?.extraUserSeats || 0).monthlyFairUseMinutes;
}

export function dialerPlanSmsCap(sub) {
  const planKey = resolveDialerPlanKey(sub);
  if (!planKey) return null;
  return computeEffectiveLimits(planKey, sub?.extraUserSeats || 0).includedSmsSegments;
}

export function cycleAllowanceSet(sub) {
  const cap = dialerPlanMinuteCap(sub);
  if (cap == null) return null;
  const sms = dialerPlanSmsCap(sub) || 0;
  return {
    remainingCredits: cap,
    telecomCredits: cap,
    monthlyCreditsLimit: cap,
    monthlyMinutesLimit: cap,
    "limits.creditsTotal": cap,
    "limits.minutesTotal": cap,
    "limits.smsTotal": sms,
    totalCreditsUsed: 0,
    reservedCredits: 0,
    "usage.minutesUsed": 0,
    "usage.smsUsed": 0,
  };
}

export async function resetDialerCycleAllowances(subscriptionOrId, { resetUsage = true } = {}) {
  const subId = subscriptionOrId?._id || subscriptionOrId;
  const sub = subscriptionOrId?.planKey || subscriptionOrId?.planName
    ? subscriptionOrId
    : await Subscription.findById(subId).lean();
  if (!sub) return { ok: false, reason: "no_subscription" };
  const set = cycleAllowanceSet(sub);
  if (!set) return { ok: true, skipped: true, reason: "not_fair_use_plan" };
  if (!resetUsage) {
    delete set.totalCreditsUsed;
    delete set["usage.minutesUsed"];
    delete set["usage.smsUsed"];
  }
  await Subscription.updateOne({ _id: sub._id }, { $set: set });
  await User.updateOne(
    { _id: sub.userId },
    {
      $set: {
        remainingCredits: set.remainingCredits,
        ...(resetUsage ? { totalCreditsUsed: 0, reservedCredits: 0 } : {}),
      },
    }
  );
  return { ok: true, cap: set.remainingCredits, smsCap: set["limits.smsTotal"] };
}

export function inflatedAllowanceReport(sub) {
  const cap = dialerPlanMinuteCap(sub);
  if (cap == null) return null;
  const smsCap = dialerPlanSmsCap(sub) || 0;
  const fields = {
    remainingCredits: Number(sub.remainingCredits || 0),
    telecomCredits: Number(sub.telecomCredits || 0),
    monthlyCreditsLimit: Number(sub.monthlyCreditsLimit || 0),
    monthlyMinutesLimit: Number(sub.monthlyMinutesLimit || 0),
    creditsTotal: Number(sub.limits?.creditsTotal || 0),
    minutesTotal: Number(sub.limits?.minutesTotal || 0),
    smsRemaining: Number(sub.fairUse?.includedSmsSegmentsRemaining || 0),
    smsTotal: Number(sub.limits?.smsTotal || 0),
  };
  const inflated = Object.entries(fields)
    .filter(([field, value]) => {
      if (!Number.isFinite(value)) return false;
      if (field === "smsRemaining" || field === "smsTotal") return value > smsCap;
      return value > cap;
    })
    .map(([field, value]) => ({ field, value, cap: field === "smsRemaining" || field === "smsTotal" ? smsCap : cap }));
  if (!inflated.length) return null;
  return { cap, smsCap, inflated, fields };
}
