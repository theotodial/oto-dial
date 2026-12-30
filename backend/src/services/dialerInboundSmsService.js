
/**
 * Inbound SMS plan gate for OTO DIAL (Telnyx charges inbound SMS per segment too).
 *
 *  - Basic (no SMS) or no active plan: drop. Nothing is stored, billed, pushed or auto-replied.
 *    (Basic numbers are also detached from their Telnyx messaging profile, see dialerMessagingProfileService.)
 *  - Super: inbound segments count against the 250-segment monthly quota first, then the prepaid
 *    wallet at $0.02/segment (atomic, all-or-nothing). Beyond the quota with no wallet balance the
 *    message is not delivered (Telnyx has already accepted it, so it cannot be refused upstream).
 *  - Other (non dialer) plans keep the existing inbound behaviour.
 * Idempotent on the Telnyx message id.
 */
import Subscription from "../models/Subscription.js";
import DialerSmsHold from "../models/DialerSmsHold.js";
import { DIALER_RATES, resolveDialerPlanKey } from "../config/dialerPlans.js";
import { calculateSmsParts } from "./smsBillingService.js";
import { getFairUseContext, invalidateFairUseCache } from "./dialerFairUseService.js";
import { debitWallet } from "./dialerWalletService.js";

/** Keys used by the inbound gate (`in:`) and the later billing true-up (`inbound:`). */
export function inboundSmsHoldKeys(userId, telnyxId) {
  const id = String(telnyxId || "").trim();
  const keys = [];
  if (id) keys.push(`in:${id}`);
  if (userId && id) keys.push(`inbound:${String(userId)}:${id}`);
  return keys;
}

export function inboundSegmentCount({ text = "", carrierParts = null, mediaCount = 0, messageType = "" } = {}) {
  const carrier = Math.floor(Number(carrierParts));
  const isMms = Number(mediaCount) > 0 || String(messageType || "").toUpperCase() === "MMS";
  let parts = Number.isFinite(carrier) && carrier > 0 ? carrier : calculateSmsParts(String(text || "")) || 1;
  if (isMms) parts = Math.max(1, parts);
  return Math.max(1, Math.floor(parts));
}

async function takeIncluded(subscriptionId, want) {
  if (want <= 0) return 0;
  const before = await Subscription.collection.findOneAndUpdate(
    { _id: subscriptionId, "fairUse.includedSmsSegmentsRemaining": { $gt: 0 } },
    [
      {
        $set: {
          "fairUse.includedSmsSegmentsRemaining": {
            $max: [0, { $subtract: [{ $ifNull: ["$fairUse.includedSmsSegmentsRemaining", 0] }, want] }],
          },
        },
      },
    ],
    { returnDocument: "before", projection: { fairUse: 1 } }
  );
  const prev = Math.max(0, Number(before?.fairUse?.includedSmsSegmentsRemaining || 0));
  return Math.min(prev, want);
}

export async function authorizeInboundSms({ userId, telnyxId, text, carrierParts, mediaCount, messageType }) {
  const latest = await Subscription.findOne({ userId }).sort({ createdAt: -1 }).lean();
  const active = latest && latest.status === "active" ? latest : null;
  if (!active) return { deliver: false, reason: "no_active_plan" };
  const planKey = resolveDialerPlanKey(active);
  if (!planKey) return { deliver: true, reason: "not_dialer_plan" };
  if (planKey === "basic") return { deliver: false, reason: "basic_no_sms" };

  const ctx = await getFairUseContext(userId, { fresh: true });
  if (!ctx) return { deliver: false, reason: "no_active_plan" };
  const parts = inboundSegmentCount({ text, carrierParts, mediaCount, messageType });
  const key = "in:" + String(telnyxId || (String(userId) + ":" + Date.now() + ":" + Math.random()));
  try {
    await DialerSmsHold.collection.insertOne({
      key,
      userId: ctx.userId,
      subscriptionId: ctx.subscriptionId,
      planKey: ctx.planKey,
      direction: "inbound",
      status: "pending",
      parts,
      fromIncluded: 0,
      walletMills: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  } catch (err) {
    if (err?.code === 11000) {
      const prev = await DialerSmsHold.collection.findOne({ key });
      if (prev && prev.status === "rejected") return { deliver: false, reason: "duplicate_rejected", duplicate: true };
      return { deliver: true, reason: "duplicate", duplicate: true };
    }
    throw err;
  }
  const fromIncluded = await takeIncluded(ctx.subscriptionId, parts);
  const rest = parts - fromIncluded;
  let walletMills = 0;
  if (rest > 0) {
    const debit = await debitWallet({
      userId: ctx.userId,
      amountMills: rest * DIALER_RATES.smsMillsPerSegment,
      type: "sms_inbound",
      idempotencyKey: "smsin:" + key,
      description: "Incoming SMS: " + rest + " segment" + (rest === 1 ? "" : "s") + " at $0.02",
      meta: { key, segments: rest, direction: "inbound" },
    });
    if (!debit.ok) {
      if (fromIncluded > 0) {
        await Subscription.collection.updateOne({ _id: ctx.subscriptionId }, { $inc: { "fairUse.includedSmsSegmentsRemaining": fromIncluded } });
      }
      await DialerSmsHold.collection.updateOne({ key }, { $set: { status: "rejected", updatedAt: new Date() } });
      invalidateFairUseCache(ctx.userId);
      return { deliver: false, reason: "quota_exhausted_wallet_empty", parts };
    }
    walletMills = debit.appliedMills;
  }
  await DialerSmsHold.collection.updateOne({ key }, { $set: { status: "settled", fromIncluded, walletMills, updatedAt: new Date() } });
  // Marker hold so later inbound billing sees this message as already charged.
  if (telnyxId) {
    const marker = `inbound:${String(ctx.userId)}:${String(telnyxId)}`;
    await DialerSmsHold.collection.updateOne(
      { key: marker },
      {
        $setOnInsert: {
          key: marker,
          userId: ctx.userId,
          subscriptionId: ctx.subscriptionId,
          planKey: ctx.planKey,
          direction: "inbound",
          status: "settled",
          parts,
          fromIncluded,
          walletMills,
          createdAt: new Date(),
        },
        $set: { updatedAt: new Date() },
      },
      { upsert: true }
    ).catch(() => {});
  }
  invalidateFairUseCache(ctx.userId);
  import("./dialerSmsCapabilityService.js")
    .then((m) => m.syncTelnyxMessagingForUser(ctx.userId))
    .catch(() => {});
  return { deliver: true, reason: "charged", parts, fromIncluded, walletMills };
}
