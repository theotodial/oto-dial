/**
 * OTO DIAL SMS capability: Basic has no SMS. Super may send/receive only while
 * included segments or wallet funds remain, the subscription is active, and the
 * account is not paused. Telnyx bills inbound SMS even if we drop the webhook,
 * so a true block unassigns the number from its messaging profile.
 *
 * The reserved verified toll-free +18334932923 is never mixed with customer
 * 10DLC or other tenants' verification.
 */
import mongoose from "mongoose";
import PhoneNumber from "../models/PhoneNumber.js";
import User from "../models/User.js";
import { DIALER_RATES, isDialerFairUseEnabled, resolveDialerPlanKey } from "../config/dialerPlans.js";
import { getTelnyx } from "../../config/telnyx.js";
import { getFairUseContext } from "./dialerFairUseService.js";
import { getWalletBalanceMills } from "./dialerWalletService.js";
import Subscription from "../models/Subscription.js";

function oid(v) {
  if (!v) return null;
  if (v instanceof mongoose.Types.ObjectId) return v;
  try {
    return new mongoose.Types.ObjectId(String(v));
  } catch {
    return null;
  }
}

/** Pure assign/unassign rule used by tests and the live Telnyx sync. */
export function shouldAssignMessagingProfile({
  planKey,
  status = "active",
  paused = false,
  remaining = 0,
  walletMills = 0,
} = {}) {
  if (planKey !== "super") return false;
  if (String(status) !== "active") return false;
  if (paused) return false;
  return Number(remaining) > 0 || Number(walletMills) >= DIALER_RATES.smsMillsPerSegment;
}

export const RESERVED_TOLL_FREE_E164 = "+18334932923";
export const RESERVED_TOLL_FREE_DIGITS = "18334932923";

const syncLocks = new Map();

export function digitsOnly(phone) {
  return String(phone || "").replace(/\D/g, "");
}

export function isReservedTollFree(phone) {
  const d = digitsOnly(phone);
  return d === RESERVED_TOLL_FREE_DIGITS || d === "8334932923";
}

export function isTollFreeNumber(phone, numberType = "") {
  const t = String(numberType || "").toLowerCase();
  if (t === "toll_free" || t === "toll-free") return true;
  const d = digitsOnly(phone);
  const npa = d.length === 11 && d.startsWith("1") ? d.slice(1, 4) : d.slice(0, 3);
  return ["800", "833", "844", "855", "866", "877", "888"].includes(npa);
}

async function loadLatestDialerSubscription(userId) {
  const uid = oid(userId);
  if (!uid) return null;
  return Subscription.collection.find({ userId: uid }).sort({ createdAt: -1 }).limit(1).next();
}

export const INBOUND_SMS_RESERVE_SEGMENTS = Math.max(1, Number(process.env.DIALER_INBOUND_SMS_RESERVE_SEGMENTS || 10));

export async function resolveDialerSmsAccess(userId) {
  if (!isDialerFairUseEnabled()) return { fairUse: false, allowed: true, reason: "fair_use_off" };

  const latest = userId ? await loadLatestDialerSubscription(userId) : null;
  const planKey = latest ? resolveDialerPlanKey(latest) : null;
  if (planKey && latest && latest.status !== "active") {
    return {
      fairUse: true,
      allowed: false,
      planKey,
      reason: latest.status === "past_due" ? "past_due" : "subscription_inactive",
      error: "SMS is paused because this subscription is not active.",
    };
  }

  const ctx = await getFairUseContext(userId, { fresh: true });
  if (!ctx) return { fairUse: false, allowed: true, reason: "not_fair_use" };

  const user = await User.collection.findOne({ _id: oid(ctx.userId) }, { projection: { dialerGuard: 1 } });
  if (user?.dialerGuard?.pausedAt) {
    return {
      fairUse: true,
      allowed: false,
      planKey: ctx.planKey,
      reason: "account_paused",
      error: user.dialerGuard.pausedReason || "Outbound calling and SMS are paused on this account.",
    };
  }

  if (ctx.planKey === "basic" || !(ctx.limits.includedSmsSegments > 0)) {
    return {
      fairUse: true,
      allowed: false,
      planKey: ctx.planKey,
      reason: "sms_not_included",
      error: "SMS is not included on the Basic plan. Upgrade to Super for 250 SMS segments a month.",
    };
  }
  const remaining = Math.max(0, Number(ctx.fairUse.includedSmsSegmentsRemaining ?? ctx.limits.includedSmsSegments));
  const wallet = await getWalletBalanceMills(ctx.userId);
  // Conservative anti-bleed threshold: an inbound message can carry several segments (multipart SMS up to
  // 10 parts, MMS). Detach at Telnyx as soon as the remaining quota plus wallet cannot cover a
  // worst-case inbound message, so Telnyx stops accepting before an overrun can be billed to us.
  const affordableSegments = remaining + Math.floor(wallet / DIALER_RATES.smsMillsPerSegment);
  if (affordableSegments < INBOUND_SMS_RESERVE_SEGMENTS) {
    return {
      fairUse: true,
      allowed: false,
      planKey: ctx.planKey,
      reason: "sms_quota_exhausted",
      error: `You've used your ${ctx.limits.includedSmsSegments} included SMS segments and your prepaid wallet can't cover another segment ($0.02). Top up your wallet to keep texting.`,
      remaining,
      walletMills: wallet,
    };
  }
  return { fairUse: true, allowed: true, planKey: ctx.planKey, remaining, walletMills: wallet };
}

async function setNumberMessagingProfile(telnyx, numberDoc, profileId) {
  const ids = [numberDoc.telnyxPhoneNumberId, numberDoc.phoneNumber].filter(Boolean);
  let lastErr = null;
  for (const id of ids) {
    try {
      await telnyx.phoneNumbers.messaging.update(String(id), { messaging_profile_id: profileId || "" });
      return { ok: true, id: String(id) };
    } catch (err) {
      lastErr = err;
    }
  }
  return { ok: false, error: lastErr?.message || "telnyx_messaging_update_failed" };
}

async function runExclusive(userId, fn) {
  const key = String(userId);
  const prev = syncLocks.get(key) || Promise.resolve();
  let release;
  const next = new Promise((resolve) => {
    release = resolve;
  });
  syncLocks.set(key, prev.then(() => next));
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (syncLocks.get(key) === next) syncLocks.delete(key);
  }
}

/**
 * Idempotent assign/unassign of the tenant messaging profile.
 * Super + funded + not paused => assign. Everything else => unassign (`messaging_profile_id: ""`).
 */
export async function syncTelnyxMessagingProfile(tenantId) {
  return runExclusive(tenantId, () => syncTelnyxMessagingForUserUnlocked(tenantId));
}

export async function syncTelnyxMessagingForUser(userId) {
  return syncTelnyxMessagingProfile(userId);
}

async function syncTelnyxMessagingForUserUnlocked(userId) {
  const access = await resolveDialerSmsAccess(userId);
  if (!access.fairUse) return { ok: true, skipped: true, reason: access.reason };
  if (String(process.env.DIALER_SMS_SKIP_TELNYX || "").toLowerCase() === "true") {
    return { ok: true, skipped: true, reason: "telnyx_sync_disabled", allowed: access.allowed };
  }
  const telnyx = getTelnyx();
  if (!telnyx) return { ok: false, reason: "telnyx_unconfigured" };

  const numbers = await PhoneNumber.find({ userId, status: "active" })
    .select("_id phoneNumber telnyxPhoneNumberId messagingProfileId reservedInternal")
    .lean();
  if (!numbers.length) return { ok: true, numbers: 0, allowed: access.allowed };

  const user = await User.findById(userId).select("messagingProfileId").lean();
  const profileId = String(user?.messagingProfileId || numbers.find((n) => n.messagingProfileId)?.messagingProfileId || "").trim();
  const target = access.allowed ? profileId : "";
  if (access.allowed && !target) return { ok: false, reason: "no_messaging_profile", allowed: true };

  let updated = 0;
  const errors = [];
  for (const n of numbers) {
    if (isReservedTollFree(n.phoneNumber) && n.reservedInternal !== true) {
      errors.push({ number: n.phoneNumber, error: "reserved_toll_free_wrong_tenant" });
      continue;
    }
    const r = await setNumberMessagingProfile(telnyx, n, target);
    if (r.ok) {
      updated += 1;
      await PhoneNumber.updateOne(
        { _id: n._id },
        { $set: { messagingProfileId: access.allowed ? target : null } }
      );
    } else {
      errors.push({ number: n.phoneNumber, error: r.error });
    }
  }
  if (errors.length) {
    console.warn("[DIALER SMS] Telnyx messaging sync incomplete", { userId: String(userId), allowed: access.allowed, errors });
  } else {
    console.log("[DIALER SMS] Telnyx messaging synced", { userId: String(userId), allowed: access.allowed, numbers: updated });
  }
  return { ok: errors.length === 0, allowed: access.allowed, updated, errors };
}

export async function reconcileDialerSmsCapability({ limit = 400 } = {}) {
  const subs = await Subscription.collection
    .find({}, { projection: { userId: 1, planType: 1, planKey: 1, planName: 1, stripePriceId: 1, status: 1, createdAt: 1 } })
    .sort({ createdAt: -1 })
    .limit(Math.max(1, limit) * 6)
    .toArray();
  const seen = new Set();
  let synced = 0;
  for (const sub of subs) {
    if (!resolveDialerPlanKey(sub) || !sub.userId) continue;
    const k = String(sub.userId);
    if (seen.has(k)) continue;
    seen.add(k);
    await syncTelnyxMessagingProfile(sub.userId).catch((err) => {
      console.warn("[DIALER SMS] reconcile failed", err?.message || err);
    });
    synced += 1;
    if (synced >= limit) break;
  }
  return { synced };
}

export async function ensureReservedTollFreeIsolation() {
  const reserved = await PhoneNumber.find({
    $or: [
      { phoneNumber: RESERVED_TOLL_FREE_E164 },
      { phoneNumber: RESERVED_TOLL_FREE_DIGITS },
      { phoneNumber: `+${RESERVED_TOLL_FREE_DIGITS}` },
    ],
  }).lean();
  for (const n of reserved) {
    await PhoneNumber.updateOne(
      { _id: n._id },
      {
        $set: {
          numberType: "toll_free",
          smsVerificationStatus: "verified",
          reservedInternal: true,
          smsVerificationReason: "Reserved verified toll-free for the OTO DIAL operator account.",
        },
      }
    );
  }
  return { found: reserved.length, owners: reserved.map((n) => String(n.userId)) };
}

export default {
  resolveDialerSmsAccess,
  syncTelnyxMessagingForUser,
  syncTelnyxMessagingProfile,
  reconcileDialerSmsCapability,
  ensureReservedTollFreeIsolation,
  isReservedTollFree,
  isTollFreeNumber,
};
