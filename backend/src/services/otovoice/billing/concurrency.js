/**
 * Per-tenant OTO Voice concurrent line enforcement.
 * Plan included lines + extraConcurrentLines on the wallet. In-memory slots with TTL
 * so a dropped call cannot lock a line forever; Mongo live-call count is a second check.
 */
import { OtoVoiceCall } from "../../../models/otovoice/OtoVoiceCall.js";
import { OtoVoiceWallet } from "../../../models/otovoice/OtoVoiceWallet.js";
import { activePlan } from "./metering.js";

export const PLAN_INCLUDED_LINES = Object.freeze({
  payg: 1,
  none: 1,
  starter: 3,
  pro: 10,
  elite: 25,
});

export const EXTRA_LINE_MONTHLY_USD = 8;
export const SLOT_TTL_MS = 2 * 60 * 60 * 1000;
const LIVE_STATUSES = ["queued", "ringing", "active"];
const LIVE_MODES = ["phone_outbound", "phone_inbound", "web_widget"];

const slots = new Map(); // userId -> Map(callId -> expiresAt)

export function includedLinesForWallet(wallet) {
  const plan = activePlan(wallet);
  if (plan?.key === "elite") return PLAN_INCLUDED_LINES.elite;
  if (plan?.key === "pro") return PLAN_INCLUDED_LINES.pro;
  if (plan?.key === "starter") return PLAN_INCLUDED_LINES.starter;
  return PLAN_INCLUDED_LINES.payg;
}

export function extraLinesOf(wallet) {
  return Math.max(0, Math.floor(Number(wallet?.extraConcurrentLines || 0)));
}

export function maxConcurrentLines(wallet) {
  return includedLinesForWallet(wallet) + extraLinesOf(wallet);
}

function pruneUser(userId, now = Date.now()) {
  const map = slots.get(String(userId));
  if (!map) return 0;
  for (const [id, exp] of map) {
    if (exp <= now) map.delete(id);
  }
  if (!map.size) slots.delete(String(userId));
  return map.size;
}

export function memoryActiveCount(userId) {
  return pruneUser(userId);
}

export function acquireSlot(userId, callId, maxLines) {
  const uid = String(userId || "");
  const cid = String(callId || "");
  const max = Math.max(1, Number(maxLines) || 1);
  if (!uid || !cid) return { ok: false, active: 0, max };
  const now = Date.now();
  pruneUser(uid, now);
  let map = slots.get(uid);
  if (!map) {
    map = new Map();
    slots.set(uid, map);
  }
  if (map.has(cid)) return { ok: true, active: map.size, max };
  if (map.size >= max) return { ok: false, active: map.size, max };
  map.set(cid, now + SLOT_TTL_MS);
  return { ok: true, active: map.size, max };
}

export function releaseSlot(userId, callId) {
  const uid = String(userId || "");
  const map = slots.get(uid);
  if (!map) return;
  map.delete(String(callId || ""));
  if (!map.size) slots.delete(uid);
}

export async function mongoLiveCount(userId, Call = OtoVoiceCall, excludeCallId = "") {
  const now = Date.now();
  const q = {
    userId,
    mode: { $in: LIVE_MODES },
    status: { $in: LIVE_STATUSES },
    startedAt: { $gte: new Date(now - SLOT_TTL_MS) },
  };
  // The call being admitted is already saved as queued/ringing; never count it against its own line.
  if (/^[a-f0-9]{24}$/i.test(String(excludeCallId || ""))) q._id = { $ne: String(excludeCallId) };
  try {
    return await Call.countDocuments(q);
  } catch (err) {
    console.warn("[OtoVoice] live-call count unavailable: " + err.message);
    return 0;
  }
}

export async function concurrencySnapshot(userId, { Wallet = OtoVoiceWallet, Call = OtoVoiceCall } = {}) {
  const wallet = await Wallet.findOne({ userId }).lean();
  const included = includedLinesForWallet(wallet);
  const extra = extraLinesOf(wallet);
  const max = included + extra;
  const mongo = await mongoLiveCount(userId, Call);
  const memory = memoryActiveCount(userId);
  return {
    active: Math.max(mongo, memory),
    included,
    extra,
    max,
    extraLineUsd: EXTRA_LINE_MONTHLY_USD,
    plan: wallet?.plan || "none",
    planActive: Boolean(activePlan(wallet)),
  };
}

/**
 * Check tenant line capacity and reserve a slot. Logs concurrency_limit_hit on reject.
 */
export async function tryAcquireTenantLine({
  userId,
  callId,
  Wallet = OtoVoiceWallet,
  Call = OtoVoiceCall,
} = {}) {
  const wallet = await Wallet.findOne({ userId }).lean();
  const max = maxConcurrentLines(wallet);
  const mongo = await mongoLiveCount(userId, Call, callId);
  const memory = memoryActiveCount(userId);
  const active = Math.max(mongo, memory);
  if (active >= max) {
    console.warn("[OtoVoice] concurrency_limit_hit userId=" + String(userId) + " active=" + active + " max=" + max);
    return { ok: false, event: "concurrency_limit_hit", active, max, included: includedLinesForWallet(wallet), extra: extraLinesOf(wallet) };
  }
  if (callId) {
    const got = acquireSlot(userId, callId, max);
    if (!got.ok) {
      console.warn("[OtoVoice] concurrency_limit_hit userId=" + String(userId) + " active=" + got.active + " max=" + max);
      return { ok: false, event: "concurrency_limit_hit", active: got.active, max, included: includedLinesForWallet(wallet), extra: extraLinesOf(wallet) };
    }
  }
  return { ok: true, active: active + 1, max, included: includedLinesForWallet(wallet), extra: extraLinesOf(wallet) };
}

export function recentsEligible(wallet) {
  const plan = activePlan(wallet);
  if (plan?.key === "pro" || plan?.key === "elite") return true;
  const deposited = Number(wallet?.totalDepositedUsd || 0);
  return deposited + 1e-9 >= 100;
}

export const BUSY_CALLBACK_MESSAGE =
  "All of our lines are busy right now. Please leave a callback by calling again in a few minutes, or wait and we will follow up.";

export const __test = { slots };
