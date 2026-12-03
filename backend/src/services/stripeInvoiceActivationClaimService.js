import crypto from "crypto";
import StripeInvoice from "../models/StripeInvoice.js";

/** Stale "processing" claims may be reclaimed after a crash/restart. */
export const ACTIVATION_CLAIM_STALE_MS = 15 * 60 * 1000;

export function generateActivationClaimToken() {
  return crypto.randomBytes(32).toString("hex");
}

export function redactClaimToken(token) {
  const value = String(token || "");
  if (value.length <= 8) return "[redacted]";
  return `${value.slice(0, 8)}…`;
}

/**
 * Paid / eligible invoice for subscription activation.
 * Allows $0 invoices that Stripe marks paid (trials/promo) — amount_paid alone is not required.
 */
export function isInvoiceEligibleForSubscriptionActivation(invoice = {}) {
  if (!invoice || typeof invoice !== "object") return false;
  if (invoice.paid === true) return true;
  if (String(invoice.status || "").toLowerCase() === "paid") return true;
  return false;
}

function incompleteActivationFilter() {
  return {
    $or: [
      { activationCompletedAt: null },
      { activationCompletedAt: { $exists: false } }
    ]
  };
}

function claimableStatusFilter(staleBefore) {
  return {
    $or: [
      { activationClaimStatus: null },
      { activationClaimStatus: { $exists: false } },
      { activationClaimStatus: "failed" },
      {
        activationClaimStatus: "processing",
        activationClaimedAt: { $lt: staleBefore }
      }
    ]
  };
}

/**
 * Atomically claim an invoice for subscription activation / credit allocation.
 * Every successful claim (including stale reclaim) receives a new ownership token.
 *
 * @returns {Promise<{ claimed: boolean, reason?: string, claimToken?: string|null, invoice?: object|null }>}
 */
export async function claimStripeInvoiceActivation({
  invoiceId,
  eventId = null,
  eventType = null,
  now = new Date(),
  staleMs = ACTIVATION_CLAIM_STALE_MS,
  claimToken = null
} = {}) {
  const id = invoiceId ? String(invoiceId) : "";
  if (!id) {
    return { claimed: false, reason: "missing_invoice_id", claimToken: null, invoice: null };
  }

  const staleBefore = new Date(Number(now) - Number(staleMs || ACTIVATION_CLAIM_STALE_MS));
  const token = claimToken || generateActivationClaimToken();

  const claimed = await StripeInvoice.findOneAndUpdate(
    {
      invoiceId: id,
      $and: [incompleteActivationFilter(), claimableStatusFilter(staleBefore)]
    },
    {
      $set: {
        activationClaimStatus: "processing",
        activationClaimedAt: now,
        activationClaimToken: token,
        activationClaimEventId: eventId ? String(eventId) : null,
        activationClaimEventType: eventType ? String(eventType) : null,
        activationLastError: null
      }
    },
    { new: true }
  );

  if (claimed) {
    return { claimed: true, claimToken: token, invoice: claimed };
  }

  const existing = await StripeInvoice.findOne({ invoiceId: id }).lean();
  if (existing?.activationCompletedAt) {
    return { claimed: false, reason: "already_completed", claimToken: null, invoice: existing };
  }
  if (existing?.activationClaimStatus === "processing") {
    return { claimed: false, reason: "in_progress", claimToken: null, invoice: existing };
  }
  return { claimed: false, reason: "unavailable", claimToken: null, invoice: existing || null };
}

/**
 * Transactional fence: prove current ownership inside a Mongo session before
 * committing subscription / credit mutations. Reclamation that changes the token
 * causes this update to miss (or abort the transaction on write conflict).
 *
 * @returns {Promise<object|null>} updated invoice doc, or null if ownership lost
 */
export async function assertInvoiceClaimOwnershipInSession({
  invoiceId,
  claimToken,
  session = null,
  now = new Date()
} = {}) {
  const id = invoiceId ? String(invoiceId) : "";
  const token = claimToken ? String(claimToken) : "";
  if (!id || !token) return null;

  const opts = session ? { new: true, session } : { new: true };
  return StripeInvoice.findOneAndUpdate(
    {
      invoiceId: id,
      activationClaimToken: token,
      activationClaimStatus: "processing",
      $or: [
        { activationCompletedAt: null },
        { activationCompletedAt: { $exists: false } }
      ]
    },
    {
      $set: {
        activationFenceAt: now
      }
    },
    opts
  );
}

/**
 * Ownership-checked completion. Stale workers with an old token cannot finalize
 * a newer owner's claim.
 *
 * @returns {Promise<{ ok: boolean, reason?: string, invoice?: object|null }>}
 */
export async function completeStripeInvoiceActivation({
  invoiceId,
  claimToken,
  subscriptionId = null,
  now = new Date()
} = {}) {
  const id = invoiceId ? String(invoiceId) : "";
  const token = claimToken ? String(claimToken) : "";
  if (!id || !token) {
    return { ok: false, reason: "missing_ownership", invoice: null };
  }

  const invoice = await StripeInvoice.findOneAndUpdate(
    {
      invoiceId: id,
      activationClaimToken: token,
      activationClaimStatus: "processing"
    },
    {
      $set: {
        activationClaimStatus: "completed",
        activationCompletedAt: now,
        activationSubscriptionId: subscriptionId || null,
        activationLastError: null
      }
    },
    { new: true }
  );

  if (!invoice) {
    return { ok: false, reason: "ownership_mismatch_or_not_processing", invoice: null };
  }
  return { ok: true, invoice };
}

/**
 * Ownership-checked failure. Cannot fail another worker's active claim.
 *
 * @returns {Promise<{ ok: boolean, reason?: string, invoice?: object|null }>}
 */
export async function failStripeInvoiceActivation({
  invoiceId,
  claimToken,
  error = null
} = {}) {
  const id = invoiceId ? String(invoiceId) : "";
  const token = claimToken ? String(claimToken) : "";
  if (!id || !token) {
    return { ok: false, reason: "missing_ownership", invoice: null };
  }

  const invoice = await StripeInvoice.findOneAndUpdate(
    {
      invoiceId: id,
      activationClaimToken: token,
      activationClaimStatus: "processing"
    },
    {
      $set: {
        activationClaimStatus: "failed",
        activationLastError: String(error || "activation_failed").slice(0, 500)
      }
    },
    { new: true }
  );

  if (!invoice) {
    return { ok: false, reason: "ownership_mismatch_or_not_processing", invoice: null };
  }
  return { ok: true, invoice };
}
