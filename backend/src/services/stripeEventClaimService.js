/**
 * D46 — Atomic Stripe webhook event claim / lease.
 *
 * StripeEvent.eventId is unique. Workers must claim before economic side effects.
 * Ownership is fenced by claimToken; stale leases may be reclaimed.
 * Legacy rows: processed===true ⇒ completed; processed===false without claim ⇒ claimable.
 *
 * Complements (does not replace) C2 invoice activation claims.
 */

import crypto from "node:crypto";
import StripeEvent from "../models/StripeEvent.js";

/** Stale "processing" claims may be reclaimed after crash/restart. */
export const STRIPE_EVENT_CLAIM_STALE_MS = Math.max(
  60_000,
  Number(process.env.STRIPE_EVENT_CLAIM_STALE_MS || 5 * 60 * 1000)
);

export function generateStripeEventClaimToken() {
  return crypto.randomBytes(32).toString("hex");
}

export function redactStripeEventClaimToken(token) {
  const value = String(token || "");
  if (value.length <= 8) return "[redacted]";
  return `${value.slice(0, 8)}…`;
}

export function isStripeEventTerminalCompleted(doc) {
  if (!doc) return false;
  if (doc.processed === true) return true;
  if (String(doc.claimStatus || "") === "completed") return true;
  return false;
}

function leaseExpiresAt(now, staleMs) {
  return new Date(Number(now) + Number(staleMs || STRIPE_EVENT_CLAIM_STALE_MS));
}

function claimableFilter(now, staleBefore) {
  return {
    processed: { $ne: true },
    claimStatus: { $nin: ["completed"] },
    $or: [
      { claimStatus: null },
      { claimStatus: { $exists: false } },
      { claimStatus: "failed" },
      {
        claimStatus: "processing",
        leaseExpiresAt: { $lte: now },
      },
      {
        claimStatus: "processing",
        leaseExpiresAt: null,
        claimedAt: { $lt: staleBefore },
      },
      {
        claimStatus: "processing",
        leaseExpiresAt: { $exists: false },
        claimedAt: { $lt: staleBefore },
      },
    ],
  };
}

/**
 * Atomically claim a Stripe event before side effects.
 *
 * @returns {Promise<{ claimed: boolean, reason?: string, claimToken?: string|null, event?: object|null }>}
 */
export async function claimStripeWebhookEvent({
  eventId,
  eventType = "unknown",
  eventData = null,
  now = new Date(),
  staleMs = STRIPE_EVENT_CLAIM_STALE_MS,
  claimToken = null,
} = {}) {
  const id = eventId ? String(eventId) : "";
  if (!id) {
    return { claimed: false, reason: "missing_event_id", claimToken: null, event: null };
  }

  const token = claimToken || generateStripeEventClaimToken();
  const type = eventType ? String(eventType) : "unknown";
  const staleBefore = new Date(Number(now) - Number(staleMs || STRIPE_EVENT_CLAIM_STALE_MS));
  const expires = leaseExpiresAt(now, staleMs);

  try {
    const created = await StripeEvent.create({
      eventId: id,
      type,
      processed: false,
      processedAt: null,
      error: null,
      retryCount: 0,
      eventData: eventData ?? null,
      claimStatus: "processing",
      claimToken: token,
      claimedAt: now,
      leaseExpiresAt: expires,
      completedAt: null,
    });
    return {
      claimed: true,
      reason: "acquired",
      claimToken: token,
      event: created,
    };
  } catch (err) {
    if (err?.code !== 11000) throw err;
  }

  const reclaimed = await StripeEvent.findOneAndUpdate(
    {
      eventId: id,
      ...claimableFilter(now, staleBefore),
    },
    {
      $set: {
        type,
        processed: false,
        processedAt: null,
        error: null,
        eventData: eventData ?? null,
        claimStatus: "processing",
        claimToken: token,
        claimedAt: now,
        leaseExpiresAt: expires,
        completedAt: null,
      },
      $inc: { retryCount: 1 },
    },
    { new: true }
  );

  if (reclaimed) {
    return {
      claimed: true,
      reason: "reclaimed",
      claimToken: token,
      event: reclaimed,
    };
  }

  const existing = await StripeEvent.findOne({ eventId: id }).lean();
  if (isStripeEventTerminalCompleted(existing)) {
    return {
      claimed: false,
      reason: "already_completed",
      claimToken: null,
      event: existing,
    };
  }
  if (String(existing?.claimStatus || "") === "processing") {
    return {
      claimed: false,
      reason: "in_progress",
      claimToken: null,
      event: existing,
    };
  }
  return {
    claimed: false,
    reason: "unavailable",
    claimToken: null,
    event: existing || null,
  };
}

/**
 * Ownership-fenced successful completion. Stale workers cannot finalize.
 */
export async function completeStripeWebhookEventClaim({
  eventId,
  claimToken,
  error = null,
  now = new Date(),
} = {}) {
  const id = eventId ? String(eventId) : "";
  const token = claimToken ? String(claimToken) : "";
  if (!id || !token) {
    return { ok: false, reason: "missing_ownership", event: null };
  }

  const updated = await StripeEvent.findOneAndUpdate(
    {
      eventId: id,
      claimToken: token,
      claimStatus: "processing",
      processed: { $ne: true },
    },
    {
      $set: {
        processed: true,
        processedAt: now,
        completedAt: now,
        claimStatus: "completed",
        claimToken: null,
        leaseExpiresAt: null,
        error: error ? String(error).slice(0, 1000) : null,
      },
      $inc: { retryCount: 1 },
    },
    { new: true }
  );

  if (!updated) {
    const existing = await StripeEvent.findOne({ eventId: id }).lean();
    if (isStripeEventTerminalCompleted(existing)) {
      return { ok: false, reason: "already_completed", event: existing };
    }
    if (existing?.claimToken && existing.claimToken !== token) {
      return { ok: false, reason: "ownership_lost", event: existing };
    }
    return { ok: false, reason: "not_processing_owner", event: existing || null };
  }

  return { ok: true, reason: "completed", event: updated };
}

/**
 * Ownership-fenced failure. Leaves event unfinished so Stripe can retry
 * (unless permanentlyQuarantined). Clears claim so a later delivery can reclaim.
 */
export async function failStripeWebhookEventClaim({
  eventId,
  claimToken,
  error = null,
  permanentlyQuarantined = false,
  now = new Date(),
} = {}) {
  const id = eventId ? String(eventId) : "";
  const token = claimToken ? String(claimToken) : "";
  if (!id || !token) {
    return { ok: false, reason: "missing_ownership", event: null };
  }

  const errText = error != null ? String(error).slice(0, 1000) : "processing_failed";

  if (permanentlyQuarantined) {
    const updated = await StripeEvent.findOneAndUpdate(
      {
        eventId: id,
        claimToken: token,
        claimStatus: "processing",
      },
      {
        $set: {
          processed: true,
          processedAt: now,
          completedAt: now,
          claimStatus: "completed",
          claimToken: null,
          leaseExpiresAt: null,
          error: errText,
        },
        $inc: { retryCount: 1 },
      },
      { new: true }
    );
    if (!updated) {
      return { ok: false, reason: "ownership_mismatch_or_not_processing", event: null };
    }
    return { ok: true, reason: "quarantined", event: updated };
  }

  const updated = await StripeEvent.findOneAndUpdate(
    {
      eventId: id,
      claimToken: token,
      claimStatus: "processing",
    },
    {
      $set: {
        processed: false,
        processedAt: now,
        claimStatus: "failed",
        claimToken: null,
        leaseExpiresAt: null,
        completedAt: null,
        error: errText,
      },
      $inc: { retryCount: 1 },
    },
    { new: true }
  );

  if (!updated) {
    const existing = await StripeEvent.findOne({ eventId: id }).lean();
    if (existing?.claimToken && existing.claimToken !== token) {
      return { ok: false, reason: "ownership_lost", event: existing };
    }
    return {
      ok: false,
      reason: "ownership_mismatch_or_not_processing",
      event: existing || null,
    };
  }

  return { ok: true, reason: "failed_retryable", event: updated };
}
