/**
 * D47 — Authoritative subscription credit-wallet resolution.
 *
 * Prefer User.activeSubscriptionId with ownership verification.
 * Never select another user's subscription. Do not treat newest createdAt
 * as authoritative when an explicit pointer exists.
 *
 * If the pointer is stale/missing, fall back to status-aware heuristics
 * (same family as legacy getLatestSubscription) and surface a warning.
 */

import mongoose from "mongoose";
import User from "../models/User.js";
import Subscription from "../models/Subscription.js";

export const AUTHORITATIVE_SUBSCRIPTION_STATUSES = [
  "active",
  "past_due",
  "pending_activation",
];

function toObjectId(value) {
  if (!value) return null;
  if (value instanceof mongoose.Types.ObjectId) return value;
  if (mongoose.Types.ObjectId.isValid(String(value))) {
    return new mongoose.Types.ObjectId(String(value));
  }
  return null;
}

/**
 * Execute Subscription.findOne with optional chain methods.
 * Unit mocks often return `{ lean, then }` without `sort`/`session`.
 */
async function findSubscription(filter, { sort = null, select = null, session = null, lean = true } = {}) {
  // Pass session via options bag so unit mocks that inspect opts.session still see it
  // (Mongoose also accepts Query#session — use both when available).
  const queryOpts = session ? { session } : undefined;
  let q = queryOpts
    ? Subscription.findOne(filter, null, queryOpts)
    : Subscription.findOne(filter);
  if (sort && q && typeof q.sort === "function") q = q.sort(sort);
  if (select && q && typeof q.select === "function") q = q.select(select);
  if (session && q && typeof q.session === "function") q = q.session(session);
  if (lean && q && typeof q.lean === "function") return q.lean();
  if (q && typeof q.then === "function") return q;
  if (q && typeof q.lean === "function") return q.lean();
  return q;
}

/**
 * @param {import('mongoose').Types.ObjectId|string} userId
 * @param {{ session?: object, lean?: boolean, select?: string|object }} [opts]
 * @returns {Promise<{ subscription: object|null, source: string, stalePointer: boolean }>}
 */
export async function resolveAuthoritativeSubscription(userId, opts = {}) {
  const uid = toObjectId(userId);
  if (!uid) {
    return { subscription: null, source: "invalid_user", stalePointer: false };
  }

  const session = opts.session || null;
  const lean = opts.lean !== false;
  const activeStatus = { $in: AUTHORITATIVE_SUBSCRIPTION_STATUSES };

  /**
   * Tolerate query chains and unit mocks that return a plain user/promise.
   * When mongoose is disconnected, skip the live User query (avoids buffer hang
   * in unit tests that only mock Subscription). Explicit opts.activeSubscriptionId
   * still wins. Mocked User.findById that returns a chain/object is still used.
   */
  let activeSubscriptionId =
    opts.activeSubscriptionId != null ? opts.activeSubscriptionId : null;
  // readyState alone is insufficient: unit tests often stub readyState=1 without a
  // live client. Require connection.db so we never buffer a real User Query in mocks.
  const mongoReady =
    mongoose.connection?.readyState === 1 && mongoose.connection?.db != null;
  try {
    if (activeSubscriptionId == null) {
      let userQuery = User.findById(uid);
      const hasSelect = userQuery && typeof userQuery.select === "function";
      const isLiveMongooseQuery = userQuery instanceof mongoose.Query;
      // Live Query without a connected client buffers forever in unit tests.
      if (isLiveMongooseQuery && !mongoReady) {
        userQuery = null;
      }
      if (userQuery && hasSelect) {
        userQuery = userQuery.select("activeSubscriptionId");
        if (session && typeof userQuery.session === "function") {
          userQuery = userQuery.session(session);
        }
        const user =
          typeof userQuery.lean === "function"
            ? await userQuery.lean()
            : await userQuery;
        activeSubscriptionId = user?.activeSubscriptionId || null;
      } else if (userQuery && typeof userQuery.then === "function") {
        const user = await userQuery;
        activeSubscriptionId = user?.activeSubscriptionId || null;
      } else if (userQuery && typeof userQuery === "object") {
        activeSubscriptionId = userQuery.activeSubscriptionId || null;
      }
    }
  } catch (err) {
    console.warn(
      "[subscriptionWalletAuthority] user_pointer_lookup_failed",
      String(err?.message || err)
    );
    activeSubscriptionId = null;
  }

  let stalePointer = false;
  if (activeSubscriptionId) {
    const linked = await findSubscription(
      { _id: activeSubscriptionId, userId: uid },
      { select: opts.select || null, session, lean }
    );
    if (linked) {
      return {
        subscription: linked,
        source: "activeSubscriptionId",
        stalePointer: false,
      };
    }
    stalePointer = true;
    console.warn(
      "[subscriptionWalletAuthority] stale_or_foreign_activeSubscriptionId",
      JSON.stringify({
        userId: String(uid),
        activeSubscriptionId: String(activeSubscriptionId),
      })
    );
  }

  const linkedStripe = await findSubscription(
    {
      userId: uid,
      status: activeStatus,
      stripeSubscriptionId: { $ne: null, $exists: true },
    },
    {
      sort: { updatedAt: -1, createdAt: -1 },
      select: opts.select || null,
      session,
      lean,
    }
  );
  if (linkedStripe) {
    return {
      subscription: linkedStripe,
      source: stalePointer ? "fallback_stripe_active_stale_pointer" : "stripe_active",
      stalePointer,
    };
  }

  const active = await findSubscription(
    { userId: uid, status: activeStatus },
    { sort: { createdAt: -1 }, select: opts.select || null, session, lean }
  );
  if (active) {
    return {
      subscription: active,
      source: stalePointer ? "fallback_active_stale_pointer" : "active_status",
      stalePointer,
    };
  }

  const any = await findSubscription(
    { userId: uid },
    { sort: { createdAt: -1 }, select: opts.select || null, session, lean }
  );
  return {
    subscription: any || null,
    source: any
      ? stalePointer
        ? "fallback_latest_stale_pointer"
        : "latest_any"
      : "not_found",
    stalePointer,
  };
}

/**
 * Convenience: subscription doc only (lean by default).
 */
export async function getAuthoritativeSubscription(userId, opts = {}) {
  const { subscription } = await resolveAuthoritativeSubscription(userId, opts);
  return subscription;
}
