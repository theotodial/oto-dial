/**
 * Background loops for OTO DIAL fair-use:
 *  - metering sweep (every 20s): meters finished calls that the end-of-call hook missed;
 *  - cycle reconciliation (every 10 min): applies paid renewal invoices the webhook missed;
 *  - wallet top-up reconciliation (every 10 min): credits paid Checkout top-ups whose return page was missed;
 *  - SDC sweep (every 30 min).
 * All steps are idempotent, so overlap with the inline hooks is harmless.
 */
import Call from "../models/Call.js";
import Subscription from "../models/Subscription.js";
import { isDialerFairUseEnabled, resolveDialerPlanKey } from "../config/dialerPlans.js";
import { meterCompletedCall, reconcileFairUseCycles } from "./dialerFairUseService.js";
import { runSdcSweep } from "./dialerSdcService.js";
import { reconcileRecentTopups } from "./dialerWalletTopupService.js";
import { runExtraNumberBilling } from "./dialerNumberBillingService.js";

const TERMINAL = ["completed", "failed", "rejected", "canceled", "busy", "no-answer", "missed"];

const ACTIVE = ["queued", "initiated", "dialing", "ringing", "early-media", "answered", "in-progress"];

/** Dropped/crashed calls must not permanently occupy a concurrent line. */
export async function releaseStaleActiveCalls() {
  const now = new Date();
  const ringingCut = new Date(now.getTime() - 20 * 60 * 1000);
  const liveCut = new Date(now.getTime() - 2 * 60 * 60 * 1000);
  const r1 = await Call.collection.updateMany(
    { status: { $in: ACTIVE }, callEndedAt: { $ne: null } },
    { $set: { status: "completed", updatedAt: now } }
  );
  const r2 = await Call.collection.updateMany(
    {
      status: { $in: ["queued", "initiated", "dialing", "ringing", "early-media"] },
      callEndedAt: null,
      updatedAt: { $lt: ringingCut },
    },
    { $set: { status: "failed", failReason: "stale_unanswered_cleanup", callEndedAt: now, updatedAt: now } }
  );
  const r3 = await Call.collection.updateMany(
    {
      status: { $in: ["answered", "in-progress"] },
      callEndedAt: null,
      updatedAt: { $lt: liveCut },
    },
    { $set: { status: "completed", failReason: "stale_live_cleanup", callEndedAt: now, updatedAt: now } }
  );
  return { ended: r1.modifiedCount, ringing: r2.modifiedCount, live: r3.modifiedCount };
}

export async function runMeteringSweep({ limit = 200 } = {}) {
  const subs = await Subscription.collection
    .find({ status: "active", "fairUse.initializedAt": { $exists: true } }, { projection: { userId: 1, planType: 1, planKey: 1, planName: 1, stripePriceId: 1, fairUse: 1 } })
    .toArray();
  let metered = 0;
  for (const sub of subs) {
    if (!resolveDialerPlanKey(sub)) continue;
    const calls = await Call.collection
      .find(
        {
          user: sub.userId,
          status: { $in: TERMINAL },
          fairUseMeteredAt: { $exists: false },
          updatedAt: { $gte: new Date(sub.fairUse.initializedAt) },
        },
        { projection: { _id: 1 } }
      )
      .limit(limit)
      .toArray();
    for (const c of calls) {
      const r = await meterCompletedCall(c._id).catch((e) => ({ ok: false, error: e?.message }));
      if (r?.minutes > 0) metered += 1;
    }
  }
  return { subscriptions: subs.length, metered };
}

let started = false;
export function startDialerFairUseWorker() {
  if (started || !isDialerFairUseEnabled()) return;
  if (String(process.env.DIALER_FAIR_USE_WORKER || "true").toLowerCase() === "false") return;
  started = true;
  const safe = (name, fn) => async () => {
    try {
      await fn();
    } catch (err) {
      console.warn(`[FAIR USE] ${name} failed`, err?.message || err);
    }
  };
  const t0 = setInterval(safe("stale call cleanup", releaseStaleActiveCalls), 20000);
  const t1 = setInterval(safe("metering sweep", runMeteringSweep), 20000);
  const t2 = setInterval(safe("cycle reconciliation", reconcileFairUseCycles), 10 * 60000);
  const t3 = setInterval(safe("sdc sweep", runSdcSweep), 30 * 60000);
  const t4 = setInterval(safe("topup reconciliation", reconcileRecentTopups), 10 * 60000);
  const t5 = setInterval(safe("extra number billing", runExtraNumberBilling), 60 * 60000);
  const t6 = setInterval(
    safe("seat reconciliation", async () => {
      const { getStripe } = await import("../../config/stripe.js");
      const { reconcileSeatQuantities } = await import("./dialerTeamService.js");
      return reconcileSeatQuantities({ stripe: getStripe() });
    }),
    30 * 60000
  );
  // Messaging profile sync: assign Super when funded; detach Basic, paused, past-due, cancelled, or exhausted numbers.
  const runMsgSync = safe("messaging profile sync", async () => {
    const { reconcileDialerSmsCapability } = await import("./dialerSmsCapabilityService.js");
    return reconcileDialerSmsCapability();
  });
  const t7 = setInterval(runMsgSync, 5 * 60000);
  setTimeout(runMsgSync, 20000).unref?.();
  // Max call duration (anti-bleed): hang up any outbound call still active after DIALER_MAX_CALL_MINUTES (default 120).
  const t8 = setInterval(safe("max duration sweep", runMaxDurationSweep), 60000);
  const runOrphanRecon = safe("telnyx orphan reconciliation", async () => {
    const { runTelnyxOrphanReconciliation } = await import("./telnyxOrphanReconciliationService.js");
    return runTelnyxOrphanReconciliation({ source: "daily_cron", persist: true });
  });
  const t9 = setInterval(runOrphanRecon, 24 * 60 * 60000);
  setTimeout(runOrphanRecon, 120000).unref?.();
  const runTrialExpiry = safe("admin trial expiry", async () => {
    const { expireAdminTrials } = await import("./productAccessService.js");
    return expireAdminTrials();
  });
  const t10 = setInterval(runTrialExpiry, 5 * 60000);
  setTimeout(runTrialExpiry, 30000).unref?.();
  [t0, t1, t2, t3, t4, t5, t6, t7, t8, t9, t10].forEach((t) => t.unref?.());
  setTimeout(safe("cycle reconciliation", reconcileFairUseCycles), 60000).unref?.();
  console.log("[FAIR USE] worker started (metering 20s, cycle reconcile 10m, SDC 30m, SMS capability 5m)");
}

export default { startDialerFairUseWorker, runMeteringSweep, releaseStaleActiveCalls, runMaxDurationSweep };

export async function runMaxDurationSweep({ now = new Date() } = {}) {
  const maxMin = Math.max(5, Number(process.env.DIALER_MAX_CALL_MINUTES || 120));
  const cutoff = new Date(now.getTime() - maxMin * 60000);
  const rows = await Call.collection
    .find({
      direction: "outbound",
      status: { $in: ["answered", "in-progress"] },
      createdAt: { $lte: cutoff },
    })
    .limit(100)
    .toArray();
  let hung = 0;
  for (const c of rows) {
    try {
      const { hangupFsCall } = await import("./freeswitch/fsTelephonyService.js");
      await hangupFsCall(c, "ALLOTTED_TIMEOUT");
      hung += 1;
      console.warn("[FAIR USE] max call duration reached, hung up", { callId: String(c._id), maxMin });
    } catch (err) {
      console.warn("[FAIR USE] max duration hangup failed", err?.message || err);
    }
  }
  return { checked: rows.length, hung };
}
