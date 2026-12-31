/**
 * OTO DIAL fair-use engine for Basic and Super (zero-bleed guardrails).
 *
 * State lives on the active Subscription document under `fairUse` (written with single-document
 * atomic updates only), the prepaid wallet lives in dialer_wallets (see dialerWalletService):
 *  - fairUse.monthlyMinutesUsed      fair-use minutes this billing cycle (ceil per connected call, both directions)
 *  - fairUse.dailyOutboundCalls      outbound calls placed today (UTC), reserved atomically at dial time
 *  - fairUse.includedSmsSegmentsRemaining  Super's 250 included segments (inbound + outbound), reset each paid cycle
 *  - fairUse.resetInvoiceIds         paid invoices that already reset the cycle (idempotency)
 * Subscriptions on any other plan keep the existing telecom-credit engine untouched.
 * Kill switch: DIALER_FAIR_USE_ENABLED=false reverts Basic/Super to the credit engine instantly.
 */
import mongoose from "mongoose";
import Subscription from "../models/Subscription.js";
import Call from "../models/Call.js";
import SMS from "../models/SMS.js";
import User from "../models/User.js";
import DialerSmsHold from "../models/DialerSmsHold.js";
import {
  DIALER_PLAN_SPECS,
  DIALER_RATES,
  computeEffectiveLimits,
  isDialerFairUseEnabled,
  millsToUsd,
  resolveDialerPlanKey,
} from "../config/dialerPlans.js";
import { STRIPE_PLAN_PRICE_IDS } from "../config/stripeCatalog.js";
import { creditWallet, debitWallet, getWalletBalanceMills } from "./dialerWalletService.js";

export const ACTIVE_OUTBOUND_STATUSES = ["queued", "initiated", "dialing", "ringing", "early-media", "answered", "in-progress"];
const TERMINAL_STATUSES = ["completed", "failed", "rejected", "canceled", "busy", "no-answer", "missed"];
const UNANSWERED_STATUSES = ["failed", "rejected", "canceled", "busy", "no-answer", "missed"];
const ACTIVE_CALL_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const CACHE_TTL_MS = 3000;
const ctxCache = new Map();

function oid(v) {
  if (!v) return null;
  if (v instanceof mongoose.Types.ObjectId) return v;
  try {
    return new mongoose.Types.ObjectId(String(v));
  } catch {
    return null;
  }
}

export function utcDayKey(d = new Date()) {
  return d.toISOString().slice(0, 10);
}

export function utcDayStart(d = new Date()) {
  const s = new Date(d);
  s.setUTCHours(0, 0, 0, 0);
  return s;
}

/** Fair-use minutes for one call: whole minutes, rounded up, only when connected. */
export function billableMinutesForSeconds(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  return s > 0 ? Math.ceil(s / 60) : 0;
}

export function connectedSecondsOf(call = {}) {
  if (!call.callAnsweredAt && !call.callBridgedAt) return 0;
  const candidates = [call.billedSeconds, call.answeredDuration, call.finalDurationSeconds, call.usageCountedSeconds, call.durationSeconds]
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v > 0);
  if (candidates.length) return Math.floor(candidates[0]);
  const a = new Date(call.callAnsweredAt || call.callBridgedAt).getTime();
  const e = call.callEndedAt ? new Date(call.callEndedAt).getTime() : 0;
  return a && e && e > a ? Math.floor((e - a) / 1000) : 0;
}

export function ringingSecondsOf(call = {}) {
  const stored = Number(call.ringingDuration);
  if (Number.isFinite(stored) && stored > 0) return Math.floor(stored);
  const start = call.callRingingAt || call.callInitiatedAt || call.createdAt;
  const end = call.callAnsweredAt || call.callEndedAt;
  if (!start || !end) return 0;
  const ms = new Date(end).getTime() - new Date(start).getTime();
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
}

/** Monthly windows anchored at periodStart, for subscriptions without Stripe (admin/manual). */
export function manualCycleWindow(periodStart, now = new Date()) {
  const anchor = periodStart ? new Date(periodStart) : null;
  if (!anchor || Number.isNaN(anchor.getTime()) || anchor > now) {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    return { index: start.getUTCFullYear() * 12 + start.getUTCMonth(), start, key: `cal:${utcDayKey(start).slice(0, 7)}` };
  }
  let k = (now.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + (now.getUTCMonth() - anchor.getUTCMonth());
  const at = (i) => {
    const d = new Date(anchor);
    d.setUTCMonth(anchor.getUTCMonth() + i);
    return d;
  };
  while (k > 0 && at(k) > now) k -= 1;
  while (at(k + 1) <= now) k += 1;
  return { index: k, start: at(k), key: `manual:${k}` };
}

export function invalidateFairUseCache(userId) {
  if (userId) ctxCache.delete(String(userId));
  else ctxCache.clear();
}

async function loadActiveSubscription(uid) {
  return Subscription.collection.find({ userId: uid, status: "active" }).sort({ createdAt: -1 }).limit(1).next();
}

async function computeInitialState(sub, planKey, now = new Date()) {
  const limits = computeEffectiveLimits(planKey, sub.extraUserSeats || 0);
  let windowStart;
  let cycleKey;
  if (sub.stripeSubscriptionId) {
    const ps = sub.periodStart ? new Date(sub.periodStart) : null;
    const floor = new Date(now.getTime() - 31 * 86400000);
    windowStart = ps && !Number.isNaN(ps.getTime()) && ps <= now ? (ps < floor ? floor : ps) : floor;
    cycleKey = "init";
  } else {
    const w = manualCycleWindow(sub.periodStart, now);
    windowStart = w.start;
    cycleKey = w.key;
  }
  const uid = sub.userId;
  const [minutesAgg] = await Call.collection
    .aggregate([
      { $match: { user: uid, callAnsweredAt: { $ne: null, $gte: windowStart }, status: { $in: TERMINAL_STATUSES } } },
      {
        $project: {
          secs: {
            $ifNull: ["$billedSeconds", { $ifNull: ["$finalDurationSeconds", { $ifNull: ["$durationSeconds", { $ifNull: ["$answeredDuration", 0] }] }] }],
          },
        },
      },
      { $project: { secs: 1, mins: { $cond: [{ $gt: ["$secs", 0] }, { $ceil: { $divide: ["$secs", 60] } }, 0] } } },
      { $group: { _id: null, secs: { $sum: "$secs" }, mins: { $sum: "$mins" } } },
    ])
    .toArray();
  const today = utcDayStart(now);
  const dailyOutboundCalls = await Call.collection.countDocuments({ user: uid, direction: "outbound", createdAt: { $gte: today } });
  let smsUsed = 0;
  if (limits.includedSmsSegments > 0) {
    const [smsAgg] = await SMS.collection
      .aggregate([
        {
          $match: {
            user: uid,
            createdAt: { $gte: windowStart },
            $or: [{ direction: "inbound" }, { direction: "outbound", status: { $nin: ["failed", "rejected"] } }],
          },
        },
        { $group: { _id: null, parts: { $sum: { $ifNull: ["$smsCostInfo.smsParts", 1] } } } },
      ])
      .toArray();
    smsUsed = Number(smsAgg?.parts || 0);
  }
  return {
    planKey,
    initializedAt: now,
    initializedFrom: { windowStart, minutes: Number(minutesAgg?.mins || 0), dailyOutboundCalls, smsSegmentsUsed: smsUsed },
    cycleStartedAt: now,
    usageWindowStart: windowStart,
    cycleKey,
    monthlyMinutesUsed: Number(minutesAgg?.mins || 0),
    monthlySecondsUsed: Number(minutesAgg?.secs || 0),
    monthlyOverageMinutes: 0,
    includedSmsSegmentsRemaining: Math.max(0, limits.includedSmsSegments - smsUsed),
    dailyKey: utcDayKey(now),
    dailyOutboundCalls,
    resetInvoiceIds: [],
    warn80: false,
    warn100: false,
    walletEmptyNotified: false,
  };
}

function cycleResetSet(planKey, extraUserSeats, { cycleKey, cycleStartedAt, invoiceId = null }) {
  const limits = computeEffectiveLimits(planKey, extraUserSeats || 0);
  return {
    "fairUse.planKey": planKey,
    "fairUse.monthlyMinutesUsed": 0,
    "fairUse.monthlySecondsUsed": 0,
    "fairUse.monthlyOverageMinutes": 0,
    "fairUse.includedSmsSegmentsRemaining": limits.includedSmsSegments,
    "fairUse.dailyOutboundCalls": 0,
    "fairUse.cycleKey": cycleKey,
    "fairUse.cycleStartedAt": cycleStartedAt,
    "fairUse.usageWindowStart": cycleStartedAt,
    "fairUse.lastResetAt": new Date(),
    "fairUse.lastResetInvoiceId": invoiceId,
    "fairUse.warn80": false,
    "fairUse.warn100": false,
    "fairUse.walletEmptyNotified": false,
  };
}

/** Initialize fair-use state once (from current-cycle history) and roll manual monthly windows. */
export async function ensureFairUseState(sub, now = new Date()) {
  if (!sub) return null;
  const planKey = resolveDialerPlanKey(sub);
  if (!planKey) return null;
  let current = sub;
  if (!current.fairUse?.initializedAt) {
    const state = await computeInitialState(current, planKey, now);
    await Subscription.collection.updateOne(
      { _id: current._id, "fairUse.initializedAt": { $exists: false } },
      { $set: { fairUse: state } }
    );
    current = await Subscription.collection.findOne({ _id: current._id });
  }
  if (!current.stripeSubscriptionId) {
    const w = manualCycleWindow(current.periodStart, now);
    if (current.fairUse?.cycleKey !== w.key) {
      await Subscription.collection.updateOne(
        { _id: current._id, "fairUse.cycleKey": current.fairUse?.cycleKey ?? null },
        { $set: cycleResetSet(planKey, current.extraUserSeats, { cycleKey: w.key, cycleStartedAt: w.start }) }
      );
      try {
        const { resetDialerCycleAllowances } = await import("./dialerCycleResetService.js");
        await resetDialerCycleAllowances(current._id, { resetUsage: true });
      } catch (capErr) {
        console.warn("[FAIR USE] manual cycle credit reset failed", capErr?.message || capErr);
      }
      current = await Subscription.collection.findOne({ _id: current._id });
    }
  }
  return current;
}

/**
 * Fair-use context for an account (tenant owner id). Returns null when the account is not on an
 * active Basic/Super subscription (then the legacy credit engine applies) or the kill switch is off.
 */
export async function getFairUseContext(userId, { fresh = false } = {}) {
  if (!isDialerFairUseEnabled()) return null;
  const uid = oid(userId);
  if (!uid) return null;
  const k = String(uid);
  const hit = ctxCache.get(k);
  if (!fresh && hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.ctx;
  let ctx = null;
  const sub = await loadActiveSubscription(uid);
  const planKey = sub ? resolveDialerPlanKey(sub) : null;
  if (sub && planKey) {
    const state = await ensureFairUseState(sub);
    ctx = {
      userId: uid,
      planKey,
      subscription: state,
      subscriptionId: state._id,
      limits: computeEffectiveLimits(planKey, state.extraUserSeats || 0),
      fairUse: state.fairUse || {},
    };
  }
  ctxCache.set(k, { at: Date.now(), ctx });
  return ctx;
}

export async function isFairUseAccount(userId) {
  try {
    return Boolean(await getFairUseContext(userId));
  } catch (err) {
    console.warn("[FAIR USE] context lookup failed; using credit engine", err?.message || err);
    return false;
  }
}

function block(httpStatus, code, error, extra = {}) {
  return { ok: false, httpStatus, code, error, topUpUrl: "/billing#wallet", ...extra };
}

async function getAccountGuard(uid) {
  const u = await User.collection.findOne({ _id: uid }, { projection: { dialerGuard: 1 } });
  return u?.dialerGuard || {};
}

/** Over-cap wallet gate shared by outbound and inbound voice. */
export async function checkFairUseVoiceBudget(userId, ctxIn = null) {
  const ctx = ctxIn || (await getFairUseContext(userId, { fresh: true }));
  if (!ctx) return { ok: true, fairUse: false };
  const used = Number(ctx.fairUse.monthlyMinutesUsed || 0);
  const cap = ctx.limits.monthlyFairUseMinutes;
  if (used >= cap) {
    const bal = await getWalletBalanceMills(ctx.userId);
    if (bal < DIALER_RATES.voiceOverageMillsPerMinute) {
      return block(
        402,
        "FAIR_USE_WALLET_EMPTY",
        "Calling is temporarily paused on this account. Please contact support.",
      );
    }
  }
  return { ok: true, fairUse: true, used, cap };
}

/** Voice balance gate (also used by conference legs): paused accounts and over-cap with $0 wallet. */
export async function checkVoiceBalance(userId, ctxIn = null) {
  const ctx = ctxIn || (await getFairUseContext(userId, { fresh: true }));
  if (!ctx) return { ok: true, fairUse: false };
  const guard = await getAccountGuard(ctx.userId);
  if (guard.pausedAt) {
    const reason = String(guard.pausedReason || "Outbound calling is paused on this account.").trim();
    return block(403, "DIALER_PAUSED", `${reason} Daily limits reset at 00:00 UTC.`);
  }
  return checkFairUseVoiceBudget(userId, ctx);
}

/** Inbound voice: Telnyx bills connected inbound minutes. Over-cap + empty wallet does not ring. */
export async function checkInboundVoiceAllowed(userId) {
  return checkFairUseVoiceBudget(userId);
}

async function countTodayOutboundStats(userId, now = new Date()) {
  const uid = oid(userId);
  const today = utcDayStart(now);
  const [unanswered, connected, ringingAgg] = await Promise.all([
    Call.collection.countDocuments({
      user: uid,
      direction: "outbound",
      createdAt: { $gte: today },
      status: { $in: UNANSWERED_STATUSES },
    }),
    Call.collection.countDocuments({
      user: uid,
      direction: "outbound",
      createdAt: { $gte: today },
      callAnsweredAt: { $ne: null },
    }),
    Call.collection
      .aggregate([
        {
          $match: {
            user: uid,
            direction: "outbound",
            createdAt: { $gte: today },
            callAnsweredAt: null,
          },
        },
        {
          $group: {
            _id: null,
            secs: {
              $sum: {
                $ifNull: [
                  "$ringingDuration",
                  {
                    $cond: [
                      { $and: [{ $ne: ["$callEndedAt", null] }, { $ne: ["$callRingingAt", null] }] },
                      { $divide: [{ $subtract: ["$callEndedAt", "$callRingingAt"] }, 1000] },
                      0,
                    ],
                  },
                ],
              },
            },
          },
        },
      ])
      .toArray(),
  ]);
  return {
    unanswered,
    connected,
    ringingSeconds: Math.max(0, Math.floor(Number(ringingAgg?.[0]?.secs || 0))),
  };
}

/** Active calls on the account (inbound + outbound), used for the concurrent-call limit. */
export async function countActiveOutboundCalls(userId) {
  return Call.collection.countDocuments({
    user: oid(userId),
    status: { $in: ACTIVE_OUTBOUND_STATUSES },
    updatedAt: { $gte: new Date(Date.now() - ACTIVE_CALL_MAX_AGE_MS) },
  });
}

/** Atomic 1-CPS throttle per user (the person dialing, so team seats each get 1 CPS). */
export async function acquireCpsSlot(actorUserId, cps = 1, now = new Date()) {
  const uid = oid(actorUserId);
  const gapMs = Math.max(1, Math.floor(1000 / Math.max(1, Number(cps) || 1)));
  const res = await User.collection.findOneAndUpdate(
    {
      _id: uid,
      $or: [
        { "dialerGuard.lastOutboundCallAt": { $exists: false } },
        { "dialerGuard.lastOutboundCallAt": null },
        { "dialerGuard.lastOutboundCallAt": { $lte: new Date(now.getTime() - gapMs) } },
      ],
    },
    { $set: { "dialerGuard.lastOutboundCallAt": now } },
    { returnDocument: "after", projection: { _id: 1 } }
  );
  return Boolean(res);
}

/** Atomically reserve one outbound call against today's cap (UTC day). */
export async function reserveDailyOutboundCall(subscriptionId, cap, now = new Date()) {
  const today = utcDayKey(now);
  const res = await Subscription.collection.findOneAndUpdate(
    {
      _id: oid(subscriptionId),
      $or: [{ "fairUse.dailyKey": { $ne: today } }, { "fairUse.dailyOutboundCalls": { $lt: cap } }],
    },
    [
      {
        $set: {
          "fairUse.dailyOutboundCalls": {
            $cond: [{ $eq: ["$fairUse.dailyKey", today] }, { $add: [{ $ifNull: ["$fairUse.dailyOutboundCalls", 0] }, 1] }, 1],
          },
          "fairUse.dailyKey": today,
        },
      },
    ],
    { returnDocument: "after", projection: { fairUse: 1 } }
  );
  return res ? { ok: true, count: res.fairUse?.dailyOutboundCalls || 1 } : { ok: false };
}


/**
 * Atomic unanswered-call and ringing-seconds reservations (anti-bleed).
 * Each allowed outbound attempt reserves 1 unanswered slot and RING_RESERVE_SECONDS of ringing on the
 * subscription. When the call is metered (terminal), an answered call gives its unanswered slot back and
 * the ringing reservation is replaced by the actual ringing seconds. Counters reset per UTC day and are
 * seeded from today's call records, so simultaneous dials cannot overshoot the caps.
 */
export const RING_RESERVE_SECONDS = Math.max(15, Number(process.env.DIALER_RING_RESERVE_SECONDS || 60));

async function seedBleedCounters(userId, now) {
  const stats = await countTodayOutboundStats(userId, now);
  const open = await Call.collection.countDocuments({
    user: oid(userId),
    direction: "outbound",
    createdAt: { $gte: utcDayStart(now) },
    callAnsweredAt: null,
    status: { $in: ACTIVE_OUTBOUND_STATUSES },
  });
  return { unanswered: stats.unanswered + open, ringing: stats.ringingSeconds + open * RING_RESERVE_SECONDS };
}

export async function reserveBleedCaps(ctx, now = new Date()) {
  const today = utcDayKey(now);
  const subId = oid(ctx.subscriptionId);
  const uCap = Number(ctx.limits.dailyUnansweredCallCap);
  const rCap = Number(ctx.limits.dailyRingingSecondsCap);
  const tryInc = async () => {
    const r = await Subscription.collection.findOneAndUpdate(
      {
        _id: subId,
        "fairUse.bleedDayKey": today,
        "fairUse.bleedUnanswered": { $lt: uCap },
        "fairUse.bleedRingingSeconds": { $lte: rCap - RING_RESERVE_SECONDS },
      },
      { $inc: { "fairUse.bleedUnanswered": 1, "fairUse.bleedRingingSeconds": RING_RESERVE_SECONDS } },
      { returnDocument: "after", projection: { fairUse: 1 } }
    );
    return r ? { ok: true } : null;
  };
  const sub = await Subscription.collection.findOne({ _id: subId }, { projection: { fairUse: 1 } });
  if (!sub) return { ok: true, skipped: true };
  if (sub.fairUse?.bleedDayKey !== today) {
    const seed = await seedBleedCounters(ctx.userId, now);
    await Subscription.collection.updateOne(
      { _id: subId, "fairUse.bleedDayKey": { $ne: today } },
      { $set: { "fairUse.bleedDayKey": today, "fairUse.bleedUnanswered": seed.unanswered, "fairUse.bleedRingingSeconds": seed.ringing } }
    );
  }
  const got = await tryInc();
  if (got) return { ok: true, day: today };
  const after = await Subscription.collection.findOne({ _id: subId }, { projection: { fairUse: 1 } });
  const u = Number(after?.fairUse?.bleedUnanswered || 0);
  if (u >= uCap) {
    return block(429, "DAILY_UNANSWERED_CAP", "Calling is temporarily paused on this account. Please contact support.");
  }
  return block(
    429,
    "DAILY_RINGING_CAP",
    "You've reached today's ringing limit on the " + ctx.limits.planName + " plan. Outbound calling resumes at 00:00 UTC."
  );
}

export async function releaseBleedCaps(subscriptionId, day, now = new Date()) {
  if (!subscriptionId) return;
  const key = day || utcDayKey(now);
  await Subscription.collection.updateOne(
    { _id: oid(subscriptionId), "fairUse.bleedDayKey": key, "fairUse.bleedUnanswered": { $gt: 0 } },
    { $inc: { "fairUse.bleedUnanswered": -1 } }
  );
  await Subscription.collection.updateOne(
    { _id: oid(subscriptionId), "fairUse.bleedDayKey": key },
    [
      {
        $set: {
          "fairUse.bleedRingingSeconds": {
            $max: [0, { $subtract: [{ $ifNull: ["$fairUse.bleedRingingSeconds", 0] }, RING_RESERVE_SECONDS] }],
          },
        },
      },
    ]
  );
}

export async function markBleedReservation(callId, gate) {
  if (!callId || !gate?.bleedReserved) return;
  await Call.collection.updateOne(
    { _id: oid(callId) },
    { $set: { bleedReserved: true, bleedReserveDay: gate.bleedDay, bleedSubscriptionId: gate.subscriptionId } }
  );
}

export async function settleBleedReservation(call) {
  if (!call?.bleedReserved || call.bleedSettledAt) return;
  const lock = await Call.collection.updateOne(
    { _id: call._id, bleedReserved: true, bleedSettledAt: { $exists: false } },
    { $set: { bleedSettledAt: new Date() } }
  );
  if (!lock.modifiedCount) return;
  const subId = oid(call.bleedSubscriptionId);
  if (!subId) return;
  const answered = Boolean(call.callAnsweredAt);
  const actualRing = Math.max(0, Math.floor(ringingSecondsOf(call)));
  const dayFilter = { _id: subId, "fairUse.bleedDayKey": call.bleedReserveDay };
  if (answered) {
    await Subscription.collection.updateOne(
      { ...dayFilter, "fairUse.bleedUnanswered": { $gt: 0 } },
      { $inc: { "fairUse.bleedUnanswered": -1 } }
    );
  }
  await Subscription.collection.updateOne(dayFilter, [
    {
      $set: {
        "fairUse.bleedRingingSeconds": {
          $max: [
            0,
            {
              $add: [
                { $subtract: [{ $ifNull: ["$fairUse.bleedRingingSeconds", 0] }, RING_RESERVE_SECONDS] },
                actualRing,
              ],
            },
          ],
        },
      },
    },
  ]);
}

/**
 * Full outbound-call gate for fair-use plans, run before the call row is created:
 * pause flag, over-cap wallet, concurrency, 1 CPS per user, daily cap (reserved atomically).
 */
export async function checkOutboundCallAllowed({ accountUserId, actorUserId = null, now = new Date() }) {
  const ctx = await getFairUseContext(accountUserId, { fresh: true });
  if (!ctx) return { ok: true, fairUse: false };
  const balance = await checkVoiceBalance(accountUserId, ctx);
  if (!balance.ok) return balance;

  const todayStats = await countTodayOutboundStats(ctx.userId, now);
  if (todayStats.unanswered >= ctx.limits.dailyUnansweredCallCap) {
    return block(
      429,
      "DAILY_UNANSWERED_CAP",
      "Calling is temporarily paused on this account. Please contact support.",
      { unanswered: todayStats.unanswered, limit: ctx.limits.dailyUnansweredCallCap }
    );
  }
  if (todayStats.ringingSeconds >= ctx.limits.dailyRingingSecondsCap) {
    return block(
      429,
      "DAILY_RINGING_CAP",
      `You've reached today's ringing limit on the ${ctx.limits.planName} plan. Outbound calling resumes at 00:00 UTC.`,
      { ringingSeconds: todayStats.ringingSeconds, limit: ctx.limits.dailyRingingSecondsCap }
    );
  }
  const attemptsToday = ctx.fairUse.dailyKey === utcDayKey(now) ? Number(ctx.fairUse.dailyOutboundCalls || 0) : 0;
  if (attemptsToday >= ctx.limits.coldCallMinAttempts) {
    const connectRate = attemptsToday > 0 ? todayStats.connected / attemptsToday : 1;
    if (connectRate < ctx.limits.coldCallMaxConnectRate) {
      return block(
        429,
        "COLD_CALL_BLOCK",
        `Outbound calling is paused for today because too few calls connected. It resets at 00:00 UTC.`,
        { attempts: attemptsToday, connected: todayStats.connected, connectRate }
      );
    }
  }

  const active = await countActiveOutboundCalls(ctx.userId);
  if (active >= ctx.limits.maxConcurrentCalls) {
    const n = ctx.limits.maxConcurrentCalls;
    return block(
      429,
      "CONCURRENCY_LIMIT",
      `Concurrent call limit reached (${active}/${n}) — upgrade or add an extra line`,
      { active, limit: n, upgradeUrl: "/billing" }
    );
  }

  const cpsOk = await acquireCpsSlot(actorUserId || ctx.userId, ctx.limits.cpsPerUser, now);
  if (!cpsOk) {
    return block(429, "CPS_LIMIT", "Please wait a second between calls (1 call per second per user).", { retryAfterMs: 1000 });
  }

  const bleed = await reserveBleedCaps(ctx, now);
  if (!bleed.ok) return bleed;

  const daily = await reserveDailyOutboundCall(ctx.subscriptionId, ctx.limits.dailyOutboundCallCap, now);
  if (!daily.ok) {
    if (bleed.day) await releaseBleedCaps(ctx.subscriptionId, bleed.day, now).catch(() => {});
    return block(
      429,
      "DAILY_CALL_CAP",
      "Calling is temporarily paused on this account. Please contact support.",
    );
  }
  invalidateFairUseCache(ctx.userId);
  return {
    ok: true,
    fairUse: true,
    planKey: ctx.planKey,
    subscriptionId: ctx.subscriptionId,
    dailyOutboundCalls: daily.count,
    limits: ctx.limits,
    bleedReserved: Boolean(bleed.day),
    bleedDay: bleed.day || null,
  };
}

/**
 * Post-create concurrency check that closes the count-then-create race (two lines dialing in the
 * same instant): among the account's active calls, the oldest `limit` win; a newer call over the
 * limit is refused before any credit reservation or FreeSWITCH authorization.
 */
export async function confirmConcurrencySlot({ accountUserId, callId, limit }) {
  const max = Math.max(1, Math.floor(Number(limit) || 1));
  const rows = await Call.collection
    .find(
      {
        user: oid(accountUserId),
        status: { $in: ACTIVE_OUTBOUND_STATUSES },
        updatedAt: { $gte: new Date(Date.now() - ACTIVE_CALL_MAX_AGE_MS) },
      },
      { projection: { _id: 1 } }
    )
    .sort({ _id: 1 })
    .limit(max + 50)
    .toArray();
  const idx = rows.findIndex((r) => String(r._id) === String(callId));
  if (idx === -1 || idx < max) return { ok: true, active: rows.length };
  return { ok: false, active: rows.length, limit: max };
}

/** Give back a daily-cap reservation for a call that was refused after it was reserved. */
export async function releaseDailyOutboundCall(subscriptionId, now = new Date()) {
  if (!subscriptionId) return;
  await Subscription.collection.updateOne(
    { _id: oid(subscriptionId), "fairUse.dailyKey": utcDayKey(now), "fairUse.dailyOutboundCalls": { $gt: 0 } },
    { $inc: { "fairUse.dailyOutboundCalls": -1 } }
  );
}

/**
 * Meter a finished call against the monthly fair-use cap (idempotent per call). Minutes beyond the
 * cap are charged to the prepaid wallet at $0.015/min (never below $0; any shortfall is recorded).
 */
export async function meterCompletedCall(callOrId) {
  const callId = oid(callOrId?._id || callOrId);
  if (!callId) return { ok: false, reason: "no_call" };
  const call = await Call.collection.findOne({ _id: callId });
  if (!call || !call.user) return { ok: false, reason: "call_not_found" };
  if (TERMINAL_STATUSES.includes(String(call.status))) await settleBleedReservation(call).catch(() => {});
  if (call.fairUseMeteredAt) return { ok: true, duplicate: true };
  if (!TERMINAL_STATUSES.includes(String(call.status))) return { ok: true, skipped: true, reason: "not_terminal" };
  const ctx = await getFairUseContext(call.user, { fresh: true });
  if (!ctx) return { ok: true, skipped: true, reason: "not_fair_use" };
  const endedAt = call.callEndedAt || call.updatedAt || new Date();
  const initAt = ctx.fairUse.initializedAt ? new Date(ctx.fairUse.initializedAt) : null;
  if (initAt && new Date(endedAt) < initAt) {
    await Call.collection.updateOne({ _id: callId, fairUseMeteredAt: { $exists: false } }, { $set: { fairUseMeteredAt: new Date(), fairUseMinutes: 0, fairUseSkipped: "before_fair_use_init" } });
    return { ok: true, skipped: true, reason: "before_init" };
  }
  const seconds = connectedSecondsOf(call);
  const minutes = billableMinutesForSeconds(seconds);
  const lock = await Call.collection.updateOne(
    { _id: callId, fairUseMeteredAt: { $exists: false } },
    { $set: { fairUseMeteredAt: new Date(), fairUseMinutes: minutes, fairUseSeconds: seconds, fairUseSubscriptionId: ctx.subscriptionId } }
  );
  if (!lock.modifiedCount) return { ok: true, duplicate: true };
  if (minutes <= 0) return { ok: true, minutes: 0, ringingSeconds: ringingSecondsOf(call) };

  const after = await Subscription.collection.findOneAndUpdate(
    { _id: ctx.subscriptionId },
    { $inc: { "fairUse.monthlyMinutesUsed": minutes, "fairUse.monthlySecondsUsed": seconds } },
    { returnDocument: "after", projection: { fairUse: 1, extraUserSeats: 1 } }
  );
  const newUsed = Number(after?.fairUse?.monthlyMinutesUsed || minutes);
  const prevUsed = newUsed - minutes;
  const cap = computeEffectiveLimits(ctx.planKey, after?.extraUserSeats || 0).monthlyFairUseMinutes;
  const overageMinutes = Math.max(0, newUsed - Math.max(cap, prevUsed));
  let charge = null;
  if (overageMinutes > 0) {
    await Subscription.collection.updateOne({ _id: ctx.subscriptionId }, { $inc: { "fairUse.monthlyOverageMinutes": overageMinutes } });
    charge = await debitWallet({
      userId: ctx.userId,
      amountMills: overageMinutes * DIALER_RATES.voiceOverageMillsPerMinute,
      type: "voice_overage",
      idempotencyKey: `call:${String(callId)}:overage`,
      description: "Additional calling",
      meta: { callId: String(callId), minutes: overageMinutes, direction: call.direction || null },
      allowPartial: true,
    });
    await Call.collection.updateOne(
      { _id: callId },
      { $set: { fairUseOverageMinutes: overageMinutes, fairUseOverageChargedMills: charge.appliedMills, fairUseOverageShortfallMills: charge.shortfallMills } }
    );
  }
  invalidateFairUseCache(ctx.userId);
  notifyUsageThresholds(ctx, prevUsed, newUsed, cap, charge).catch(() => {});
  return { ok: true, minutes, overageMinutes, charge, used: newUsed, cap };
}

async function notifyUsageThresholds(ctx, prevUsed, newUsed, cap, charge) {
  const { sendFairUseNotice } = await import("./dialerNotifyService.js");
  for (const pct of [80, 100]) {
    const mark = Math.ceil((cap * pct) / 100);
    if (prevUsed < mark && newUsed >= mark) {
      const flag = `fairUse.warn${pct}`;
      const r = await Subscription.collection.updateOne({ _id: ctx.subscriptionId, [flag]: { $ne: true } }, { $set: { [flag]: true } });
      if (r.modifiedCount) await sendFairUseNotice(ctx.userId, { kind: `voice_${pct}`, used: newUsed, cap, planName: ctx.limits.planName });
    }
  }
  if (charge && charge.shortfallMills > 0) {
    const r = await Subscription.collection.updateOne({ _id: ctx.subscriptionId, "fairUse.walletEmptyNotified": { $ne: true } }, { $set: { "fairUse.walletEmptyNotified": true } });
    if (r.modifiedCount) await sendFairUseNotice(ctx.userId, { kind: "wallet_empty", used: newUsed, cap, planName: ctx.limits.planName });
  }
}

/* ------------------------------------------------------------------ SMS ------------------------------------------------------------------ */

async function takeIncludedSegments(subscriptionId, want) {
  if (want <= 0) return 0;
  const before = await Subscription.collection.findOneAndUpdate(
    { _id: oid(subscriptionId), "fairUse.includedSmsSegmentsRemaining": { $gt: 0 } },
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

async function returnIncludedSegments(subscriptionId, n, planKey, extraUserSeats) {
  if (n <= 0) return;
  const max = computeEffectiveLimits(planKey, extraUserSeats || 0)?.includedSmsSegments || 0;
  await Subscription.collection.updateOne({ _id: oid(subscriptionId) }, [
    {
      $set: {
        "fairUse.includedSmsSegmentsRemaining": { $min: [max, { $add: [{ $ifNull: ["$fairUse.includedSmsSegmentsRemaining", 0] }, n] }] },
      },
    },
  ]);
}

/**
 * Take an outbound SMS's segments before sending: Super's included segments first, then the
 * wallet at $0.02/segment. All-or-nothing; throws { code: "SMS_BALANCE_EXHAUSTED" } when neither covers it.
 * Idempotent on key (re-holding the same key returns the existing hold).
 */
export const SMS_NOT_IN_PLAN_MESSAGE = "SMS is not included on your plan. Upgrade to Super ($29.99/mo) to send and receive texts.";

export async function holdSmsSegments({ userId, key, parts, encoding = null }) {
  const ctx = await getFairUseContext(userId, { fresh: true });
  if (!ctx) return { fairUse: false };
  // Basic has no SMS at all (inbound or outbound).
  if (ctx.planKey === "basic" || !(ctx.limits.includedSmsSegments > 0) && ctx.planKey !== "super") {
    throw Object.assign(new Error(SMS_NOT_IN_PLAN_MESSAGE), { code: "SMS_NOT_IN_PLAN" });
  }
  const n = Math.max(1, Math.floor(Number(parts) || 1));
  const holdKey = String(key);
  try {
    await DialerSmsHold.collection.insertOne({
      key: holdKey,
      userId: ctx.userId,
      subscriptionId: ctx.subscriptionId,
      planKey: ctx.planKey,
      status: "pending",
      parts: n,
      fromIncluded: 0,
      walletMills: 0,
      encoding,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  } catch (err) {
    if (err?.code === 11000) {
      const existing = await DialerSmsHold.collection.findOne({ key: holdKey });
      if (existing && ["held", "settled"].includes(existing.status)) return { fairUse: true, reused: true, hold: existing };
      if (existing && existing.status === "released") {
        await DialerSmsHold.collection.deleteOne({ _id: existing._id, status: "released" });
        return holdSmsSegments({ userId, key, parts, encoding });
      }
      throw Object.assign(new Error("SMS hold in progress"), { code: "SMS_HOLD_BUSY" });
    }
    throw err;
  }
  const fromIncluded = await takeIncludedSegments(ctx.subscriptionId, ctx.limits.includedSmsSegments > 0 ? n : 0);
  const rest = n - fromIncluded;
  let walletMills = 0;
  if (rest > 0) {
    const debit = await debitWallet({
      userId: ctx.userId,
      amountMills: rest * DIALER_RATES.smsMillsPerSegment,
      type: "sms",
      idempotencyKey: `smshold:${holdKey}`,
      description: `SMS: ${rest} segment${rest === 1 ? "" : "s"} at $0.02`,
      meta: { holdKey, segments: rest, encoding },
    });
    if (!debit.ok) {
      await returnIncludedSegments(ctx.subscriptionId, fromIncluded, ctx.planKey, ctx.subscription.extraUserSeats);
      await DialerSmsHold.collection.deleteOne({ key: holdKey, status: "pending" });
      invalidateFairUseCache(ctx.userId);
      const msg = `You've used your ${ctx.limits.includedSmsSegments} included SMS segments and your prepaid wallet can't cover this message (${n} segment${n === 1 ? "" : "s"} at $0.02). Top up your wallet to keep texting.`;
      throw Object.assign(new Error(msg), { code: "SMS_BALANCE_EXHAUSTED", topUpUrl: "/billing#wallet" });
    }
    walletMills = debit.appliedMills;
  }
  const hold = await DialerSmsHold.collection.findOneAndUpdate(
    { key: holdKey },
    { $set: { status: "held", fromIncluded, walletMills, updatedAt: new Date() } },
    { returnDocument: "after" }
  );
  invalidateFairUseCache(ctx.userId);
  import("./dialerSmsCapabilityService.js")
    .then((m) => m.syncTelnyxMessagingForUser(ctx.userId))
    .catch(() => {});
  return { fairUse: true, hold };
}

/** Refund a hold when the send failed (idempotent). */
export async function releaseSmsHold(key) {
  const hold = await DialerSmsHold.collection.findOneAndUpdate(
    { key: String(key), status: "held" },
    { $set: { status: "released", updatedAt: new Date() } },
    { returnDocument: "after" }
  );
  if (!hold) return { ok: true, skipped: true };
  const sub = await Subscription.collection.findOne({ _id: hold.subscriptionId }, { projection: { extraUserSeats: 1 } });
  await returnIncludedSegments(hold.subscriptionId, hold.fromIncluded, hold.planKey, sub?.extraUserSeats);
  if (hold.walletMills > 0) {
    await creditWallet({
      userId: hold.userId,
      amountMills: hold.walletMills,
      type: "sms_refund",
      idempotencyKey: `smsrelease:${hold.key}`,
      description: "SMS not sent: refund",
      meta: { holdKey: hold.key },
    });
  }
  invalidateFairUseCache(hold.userId);
  return { ok: true, released: true };
}

/**
 * True-up a hold to the carrier's reported segment count (Telnyx `parts`) after a successful send.
 * Extra segments are taken from included then wallet (never below $0); fewer segments are refunded.
 */
export async function settleSmsHold(key, { finalParts = null, smsId = null } = {}) {
  const hold = await DialerSmsHold.collection.findOneAndUpdate(
    { key: String(key), status: "held" },
    { $set: { status: "settled", updatedAt: new Date(), smsId: smsId ? oid(smsId) : null } },
    { returnDocument: "after" }
  );
  if (!hold) return { ok: true, skipped: true };
  const actual = Number.isFinite(Number(finalParts)) && Number(finalParts) > 0 ? Math.floor(Number(finalParts)) : hold.parts;
  await DialerSmsHold.collection.updateOne({ _id: hold._id }, { $set: { finalParts: actual } });
  const delta = actual - hold.parts;
  if (delta > 0) {
    const limits = computeEffectiveLimits(hold.planKey, 0);
    const fromIncluded = await takeIncludedSegments(hold.subscriptionId, limits?.includedSmsSegments > 0 ? delta : 0);
    const rest = delta - fromIncluded;
    if (rest > 0) {
      await debitWallet({
        userId: hold.userId,
        amountMills: rest * DIALER_RATES.smsMillsPerSegment,
        type: "sms",
        idempotencyKey: `smssettle:${hold.key}`,
        description: `SMS: carrier reported ${actual} segments (${rest} extra at $0.02)`,
        meta: { holdKey: hold.key, segments: rest },
        allowPartial: true,
      });
    }
  } else if (delta < 0) {
    let refundSegs = -delta;
    const walletSegs = Math.min(refundSegs, Math.floor(hold.walletMills / DIALER_RATES.smsMillsPerSegment));
    if (walletSegs > 0) {
      await creditWallet({
        userId: hold.userId,
        amountMills: walletSegs * DIALER_RATES.smsMillsPerSegment,
        type: "sms_refund",
        idempotencyKey: `smssettle:${hold.key}`,
        description: `SMS: carrier reported ${actual} segments (refund ${walletSegs})`,
        meta: { holdKey: hold.key },
      });
      refundSegs -= walletSegs;
    }
    if (refundSegs > 0) {
      const sub = await Subscription.collection.findOne({ _id: hold.subscriptionId }, { projection: { extraUserSeats: 1 } });
      await returnIncludedSegments(hold.subscriptionId, refundSegs, hold.planKey, sub?.extraUserSeats);
    }
  }
  invalidateFairUseCache(hold.userId);
  return { ok: true, parts: actual, delta };
}

export async function getSmsHold(key) {
  return DialerSmsHold.collection.findOne({ key: String(key) });
}

/** Charge an inbound Super SMS against the 250-segment quota, then the wallet. Basic is refused. */
export async function chargeInboundSmsSegments({ userId, telnyxId, parts, encoding = null, smsId = null }) {
  const ctx = await getFairUseContext(userId, { fresh: true });
  if (!ctx) return { fairUse: false, allowed: true };
  const id = String(telnyxId || smsId || "").trim();
  if (!id) return { fairUse: true, allowed: false, code: "SMS_ID_MISSING" };
  const key = `inbound:${String(ctx.userId)}:${id}`;
  const prior = await DialerSmsHold.collection.findOne({
    key: { $in: [`in:${id}`, key] },
    status: { $in: ["held", "settled"] },
  });
  if (prior) return { fairUse: true, allowed: true, duplicate: true, hold: prior, key: prior.key };
  try {
    const held = await holdSmsSegments({ userId: ctx.userId, key, parts, encoding });
    await settleSmsHold(key, { finalParts: parts, smsId });
    return { fairUse: true, allowed: true, hold: held.hold, key };
  } catch (err) {
    if (err?.code === "SMS_NOT_INCLUDED" || err?.code === "SMS_NOT_IN_PLAN" || err?.code === "SMS_BALANCE_EXHAUSTED") {
      return { fairUse: true, allowed: false, code: err.code, error: err.message };
    }
    throw err;
  }
}

/* ------------------------------------------------------------- Cycle resets ------------------------------------------------------------- */

export function invoiceSubscriptionId(invoice = {}) {
  return invoice.subscription || invoice.parent?.subscription_details?.subscription || null;
}

export function invoiceLinePriceIds(invoice = {}) {
  const lines = Array.isArray(invoice?.lines?.data) ? invoice.lines.data : [];
  return lines.map((l) => l?.price?.id || l?.pricing?.price_details?.price || l?.plan?.id || null).filter(Boolean);
}

const RESET_REASONS = new Set(["subscription_cycle", "subscription_create"]);

/** True when a PAID invoice is the renewal of this Basic/Super subscription (not a seat proration / OTO Voice). */
export function isDialerRenewalInvoice({ paid, billingReason, subscriptionId, linePriceIds = [] }, sub) {
  if (!paid) return false;
  if (!RESET_REASONS.has(String(billingReason || ""))) return false;
  const dialerPrices = [STRIPE_PLAN_PRICE_IDS.basic, STRIPE_PLAN_PRICE_IDS.super];
  const subMatch = Boolean(sub?.stripeSubscriptionId && subscriptionId && String(subscriptionId) === String(sub.stripeSubscriptionId));
  const priceMatch = linePriceIds.some((p) => dialerPrices.includes(p));
  return subMatch || (!subscriptionId && priceMatch) || (subMatch && priceMatch);
}

/**
 * Reset the monthly fair-use cycle for a paid renewal invoice. Idempotent: an invoice id resets at
 * most once, and only invoices issued after the current cycle started can reset it (old invoices and
 * replays are ignored). Failed payments never reach here.
 */
export async function resetFairUseCycleForPaidInvoice(subscriptionOrId, { invoiceId, issuedAt, source = "webhook" }) {
  if (!invoiceId) return { ok: false, reason: "no_invoice" };
  const subId = oid(subscriptionOrId?._id || subscriptionOrId);
  let sub = await Subscription.collection.findOne({ _id: subId });
  if (!sub) return { ok: false, reason: "no_subscription" };
  const planKey = resolveDialerPlanKey(sub);
  if (!planKey) return { ok: true, skipped: true, reason: "not_fair_use_plan" };
  if (!sub.fairUse?.initializedAt) sub = await ensureFairUseState(sub);
  const issued = issuedAt ? new Date(issuedAt) : new Date();
  const res = await Subscription.collection.updateOne(
    {
      _id: subId,
      "fairUse.resetInvoiceIds": { $ne: String(invoiceId) },
      "fairUse.cycleStartedAt": { $lt: issued },
    },
    {
      $set: { ...cycleResetSet(planKey, sub.extraUserSeats, { cycleKey: `inv:${invoiceId}`, cycleStartedAt: issued, invoiceId: String(invoiceId) }), "fairUse.lastResetSource": source },
      $push: { "fairUse.resetInvoiceIds": { $each: [String(invoiceId)], $slice: -24 } },
    }
  );
  invalidateFairUseCache(sub.userId);
  if (res.modifiedCount) {
    try {
      const { resetDialerCycleAllowances } = await import("./dialerCycleResetService.js");
      await resetDialerCycleAllowances(subId, { resetUsage: true });
    } catch (capErr) {
      console.warn("[FAIR USE] credit cap reset failed", capErr?.message || capErr);
    }
  }
  if (res.modifiedCount) {
    console.log("[FAIR USE] cycle reset", { subscriptionId: String(subId), invoiceId, source });
    import("./dialerSmsCapabilityService.js")
      .then((m) => m.syncTelnyxMessagingForUser(sub.userId))
      .catch((err) => console.warn("[DIALER SMS] post-reset sync failed", err?.message || err));
  }
  return { ok: true, reset: Boolean(res.modifiedCount) };
}

/**
 * Missed-webhook safety net: for every active Basic/Super Stripe subscription, apply any paid renewal
 * invoice (synced into stripeinvoices by the existing reconciliation) that hasn't reset the cycle yet.
 */
export async function reconcileFairUseCycles({ StripeInvoiceModel = null } = {}) {
  const SI = StripeInvoiceModel || (await import("../models/StripeInvoice.js")).default;
  const subs = await Subscription.collection
    .find({ status: "active", stripeSubscriptionId: { $nin: [null, ""] }, "fairUse.initializedAt": { $exists: true } })
    .toArray();
  let resets = 0;
  for (const sub of subs) {
    if (!resolveDialerPlanKey(sub)) continue;
    const after = sub.fairUse?.cycleStartedAt ? new Date(sub.fairUse.cycleStartedAt) : new Date();
    const invoices = await SI.collection
      .find({
        status: "paid",
        issuedAt: { $gt: after },
        $or: [{ subscriptionId: sub.stripeSubscriptionId }, { customerId: sub.stripeCustomerId || "__none__" }],
      })
      .sort({ issuedAt: 1 })
      .toArray();
    for (const inv of invoices) {
      const ok = isDialerRenewalInvoice(
        { paid: true, billingReason: inv.billingReason, subscriptionId: inv.subscriptionId, linePriceIds: inv.linePriceIds || [] },
        sub
      );
      if (!ok) continue;
      const r = await resetFairUseCycleForPaidInvoice(sub._id, { invoiceId: inv.invoiceId, issuedAt: inv.issuedAt, source: "reconciliation" });
      if (r.reset) resets += 1;
    }
  }
  return { scanned: subs.length, resets };
}

/* -------------------------------------------------------------- Snapshot -------------------------------------------------------------- */

export async function getUsageSnapshot(userId) {
  const ctx = await getFairUseContext(userId, { fresh: true });
  const walletMills = await getWalletBalanceMills(userId);
  const wallet = { balanceUsd: millsToUsd(walletMills), balanceMills: walletMills };
  if (!ctx) return { fairUse: false, wallet };
  const f = ctx.fairUse || {};
  const l = ctx.limits;
  const today = utcDayKey();
  const used = Number(f.monthlyMinutesUsed || 0);
  const [activeCalls, guard] = await Promise.all([countActiveOutboundCalls(ctx.userId), getAccountGuard(ctx.userId)]);
  return {
    fairUse: true,
    planKey: ctx.planKey,
    planName: l.planName,
    price: l.price,
    subscriptionId: String(ctx.subscriptionId),
    periodEnd: ctx.subscription.periodEnd || null,
    cycleStartedAt: f.usageWindowStart || f.cycleStartedAt || null,
    limits: l,
    voice: {
      used,
      cap: l.monthlyFairUseMinutes,
      remaining: Math.max(0, l.monthlyFairUseMinutes - used),
      percent: Math.min(100, Math.round((used / Math.max(1, l.monthlyFairUseMinutes)) * 1000) / 10),
      overageMinutes: Number(f.monthlyOverageMinutes || 0),
      overageUsdPerMinute: l.rates.voiceOverageUsdPerMinute,
      label: "Unlimited US/Canada (fair use)",
    },
    calls: {
      today: f.dailyKey === today ? Number(f.dailyOutboundCalls || 0) : 0,
      dailyCap: l.dailyOutboundCallCap,
      unansweredCap: l.dailyUnansweredCallCap,
      ringingSecondsCap: l.dailyRingingSecondsCap,
      active: activeCalls,
      maxConcurrent: l.maxConcurrentCalls,
      resetsAt: new Date(utcDayStart().getTime() + 86400000).toISOString(),
    },
    sms: {
      enabled: l.includedSmsSegments > 0,
      included: l.includedSmsSegments,
      remaining: l.includedSmsSegments > 0 ? Math.max(0, Number(f.includedSmsSegmentsRemaining ?? l.includedSmsSegments)) : 0,
      usdPerSegment: l.rates.smsUsdPerSegment,
      directions: l.includedSmsSegments > 0 ? "inbound+outbound" : "none",
    },
    wallet,
    guard: {
      paused: Boolean(guard.pausedAt),
      pausedReason: guard.pausedReason || null,
      pausedAt: guard.pausedAt || null,
      sdcFlagged: guard.sdc?.status === "flagged",
      sdcRatio: guard.sdc?.ratio ?? null,
      resetAtUtc: "00:00 UTC",
    },
  };
}

export default {
  getFairUseContext,
  isFairUseAccount,
  checkOutboundCallAllowed,
  confirmConcurrencySlot,
  releaseDailyOutboundCall,
  checkVoiceBalance,
  meterCompletedCall,
  holdSmsSegments,
  chargeInboundSmsSegments,
  checkInboundVoiceAllowed,
  checkFairUseVoiceBudget,
  releaseSmsHold,
  settleSmsHold,
  resetFairUseCycleForPaidInvoice,
  reconcileFairUseCycles,
  getUsageSnapshot,
};
