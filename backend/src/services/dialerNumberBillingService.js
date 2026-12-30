/**
 * OTO DIAL extra phone numbers on Basic/Super: 1 number is included; each additional number costs
 * $3.99/mo, taken from the prepaid dialer wallet (there is no dialer Stripe price for numbers, so no
 * Stripe objects are created). Charged up front at purchase (refunded if the order fails), then every
 * 30 days by the fair-use worker. Unpaid renewals are flagged pastDue + the owner is notified; numbers
 * are never released automatically (admin decides).
 */
import crypto from "crypto";
import mongoose from "mongoose";
import PhoneNumber from "../models/PhoneNumber.js";
import Subscription from "../models/Subscription.js";
import { DIALER_RATES, millsToUsd } from "../config/dialerPlans.js";
import { getFairUseContext } from "./dialerFairUseService.js";
import { creditWallet, debitWallet } from "./dialerWalletService.js";

const PERIOD_MS = 30 * 86400000;
const oid = (v) => (v instanceof mongoose.Types.ObjectId ? v : new mongoose.Types.ObjectId(String(v)));
const digits = (p) => String(p || "").replace(/\D/g, "");

export const EXTRA_NUMBER_PRICE_USD = millsToUsd(DIALER_RATES.extraNumberMillsPerMonth);

export async function countActiveNumbers(userId) {
  return PhoneNumber.countDocuments({ userId: oid(userId), status: "active" });
}

/** { fairUse, included, active, isExtra, priceUsd } for the next number this account would buy. */
export async function getNumberAllowance(userId) {
  const ctx = await getFairUseContext(userId, { fresh: true });
  if (!ctx) return { fairUse: false };
  const active = await countActiveNumbers(userId);
  const included = ctx.limits.includedNumbers || 1;
  return { fairUse: true, included, active, isExtra: active >= included, priceUsd: EXTRA_NUMBER_PRICE_USD, subscriptionId: String(ctx.subscriptionId) };
}

/** Take $3.99 from the wallet before ordering an extra number. Returns { ok, chargeKey } or an error code. */
export async function chargeExtraNumberPurchase({ userId, phoneNumber, actorUserId = null }) {
  const key = `extranum:buy:${String(userId)}:${digits(phoneNumber)}:${crypto.randomBytes(6).toString("hex")}`;
  const r = await debitWallet({
    userId,
    amountMills: DIALER_RATES.extraNumberMillsPerMonth,
    type: "extra_number",
    idempotencyKey: key,
    description: `Extra number ${phoneNumber} (first 30 days)`,
    meta: { phoneNumber },
    actorUserId,
  });
  if (!r.ok) return { ok: false, code: r.code || "INSUFFICIENT_WALLET" };
  return { ok: true, chargeKey: key };
}

export async function refundExtraNumberPurchase({ userId, chargeKey, phoneNumber }) {
  if (!chargeKey) return null;
  return creditWallet({
    userId,
    amountMills: DIALER_RATES.extraNumberMillsPerMonth,
    type: "refund",
    idempotencyKey: `${chargeKey}:refund`,
    description: `Refund: extra number ${phoneNumber} was not purchased`,
    meta: { phoneNumber },
  }).catch((err) => {
    console.error("[NUMBERS] extra number refund failed", chargeKey, err?.message || err);
    return null;
  });
}

export async function recordExtraNumber({ subscriptionId, phoneNumber, chargeKey, now = new Date() }) {
  await Subscription.collection.updateOne(
    { _id: oid(subscriptionId), "dialerExtraNumbers.phoneNumber": { $ne: phoneNumber } },
    { $push: { dialerExtraNumbers: { phoneNumber, startedAt: now, paidThrough: new Date(now.getTime() + PERIOD_MS), pastDue: false, firstChargeKey: chargeKey || null } } }
  );
}

/** Monthly renewal of extra numbers from the wallet. Idempotent per (number, period). */
export async function runExtraNumberBilling({ now = new Date(), notify = true } = {}) {
  const subs = await Subscription.collection
    .find({ status: "active", "dialerExtraNumbers.0": { $exists: true } }, { projection: { userId: 1, dialerExtraNumbers: 1 } })
    .toArray();
  let charged = 0;
  let pastDue = 0;
  let ended = 0;
  for (const sub of subs) {
    const ctx = await getFairUseContext(sub.userId, { fresh: true }).catch(() => null);
    if (!ctx) continue;
    const owned = await PhoneNumber.find({ userId: sub.userId, status: "active" }).select("phoneNumber").lean();
    const ownedSet = new Set(owned.map((n) => digits(n.phoneNumber)));
    const open = (sub.dialerExtraNumbers || []).filter((e) => !e.endedAt).sort((a, b) => new Date(a.startedAt) - new Date(b.startedAt));
    const billable = Math.max(0, owned.length - (ctx.limits.includedNumbers || 1));
    let keep = open.filter((e) => ownedSet.has(digits(e.phoneNumber)));
    const toEnd = open.filter((e) => !ownedSet.has(digits(e.phoneNumber)));
    // If the included number was released, the oldest extra number becomes the included one.
    while (keep.length > billable) toEnd.push(keep.shift());
    for (const e of toEnd) {
      await Subscription.collection.updateOne(
        { _id: sub._id },
        { $set: { "dialerExtraNumbers.$[e].endedAt": now } },
        { arrayFilters: [{ "e.phoneNumber": e.phoneNumber, "e.endedAt": { $exists: false } }] }
      );
      ended += 1;
    }
    for (const e of keep) {
      let paidThrough = new Date(e.paidThrough);
      let guard = 0;
      while (paidThrough <= now && guard < 3) {
        guard += 1;
        const key = `extranum:renew:${String(sub._id)}:${digits(e.phoneNumber)}:${paidThrough.toISOString().slice(0, 10)}`;
        const r = await debitWallet({
          userId: sub.userId,
          amountMills: DIALER_RATES.extraNumberMillsPerMonth,
          type: "extra_number",
          idempotencyKey: key,
          description: `Extra number ${e.phoneNumber} (30 days)`,
          meta: { phoneNumber: e.phoneNumber, periodStart: paidThrough },
        });
        if (!r.ok) {
          const first = !e.pastDue;
          await Subscription.collection.updateOne(
            { _id: sub._id },
            { $set: { "dialerExtraNumbers.$[e].pastDue": true, "dialerExtraNumbers.$[e].pastDueSince": e.pastDueSince || now } },
            { arrayFilters: [{ "e.phoneNumber": e.phoneNumber, "e.endedAt": { $exists: false } }] }
          );
          pastDue += 1;
          if (first && notify) {
            try {
              const { sendFairUseNotice } = await import("./dialerNotifyService.js");
              await sendFairUseNotice(sub.userId, { kind: "extra_number_past_due", phoneNumber: e.phoneNumber });
            } catch {}
          }
          break;
        }
        paidThrough = new Date(paidThrough.getTime() + PERIOD_MS);
        await Subscription.collection.updateOne(
          { _id: sub._id },
          { $set: { "dialerExtraNumbers.$[e].paidThrough": paidThrough, "dialerExtraNumbers.$[e].pastDue": false }, $unset: { "dialerExtraNumbers.$[e].pastDueSince": "" } },
          { arrayFilters: [{ "e.phoneNumber": e.phoneNumber, "e.endedAt": { $exists: false } }] }
        );
        charged += 1;
      }
    }
  }
  return { subscriptions: subs.length, charged, pastDue, ended };
}

/** True when the account has an unpaid extra number (blocks buying more). */
export async function hasPastDueExtraNumber(subscriptionId) {
  const s = await Subscription.collection.findOne({ _id: oid(subscriptionId), dialerExtraNumbers: { $elemMatch: { pastDue: true, endedAt: { $exists: false } } } }, { projection: { _id: 1 } });
  return Boolean(s);
}

export default { getNumberAllowance, chargeExtraNumberPurchase, refundExtraNumberPurchase, recordExtraNumber, runExtraNumberBilling, hasPastDueExtraNumber, EXTRA_NUMBER_PRICE_USD };
