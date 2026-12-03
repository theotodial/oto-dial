/**
 * WF-014 / WF-017 — Reverse economic grants when Stripe fully refunds a charge
 * or withdraws funds after a lost dispute.
 *
 * Partial refunds are acknowledged without automatic proportional clawback
 * (product policy required) — see FINANCIAL-FINDINGS-REGISTER.
 */
import mongoose from "mongoose";
import CreditLedger from "../models/CreditLedger.js";
import AddonPurchaseGrant from "../models/AddonPurchaseGrant.js";
import Subscription from "../models/Subscription.js";
import User from "../models/User.js";
import { applyBillingEvent } from "./billingEnforcementGateway.js";
import { getAuthoritativeSubscription } from "./subscriptionWalletAuthority.js";

function isFullChargeReversal(charge) {
  const amount = Number(charge?.amount || 0);
  const refunded = Number(charge?.amount_refunded || 0);
  if (!(amount > 0)) return false;
  return refunded >= amount || charge?.refunded === true;
}

async function resolveUserIdFromCharge(charge) {
  const customerId = charge?.customer ? String(charge.customer) : null;
  if (!customerId) return null;
  const user = await User.findOne({ stripeCustomerId: customerId })
    .select("_id")
    .lean();
  return user?._id || null;
}

function ledgerUserFilter(userId) {
  return { user: userId };
}

async function resolveCheckoutSessionId(stripe, charge) {
  const pi = charge?.payment_intent ? String(charge.payment_intent) : null;
  if (!pi || !stripe?.checkout?.sessions?.list) return null;
  try {
    const listed = await stripe.checkout.sessions.list({
      payment_intent: pi,
      limit: 1,
    });
    const session = listed?.data?.[0];
    return session?.id ? String(session.id) : null;
  } catch (err) {
    console.warn(
      "[stripe-clawback] checkout session lookup failed:",
      err?.message || err
    );
    return null;
  }
}

async function clawbackLedgerGrant({
  userId,
  grant,
  chargeId,
  eventType,
  billingApply = applyBillingEvent,
}) {
  const amount = Math.max(0, Number(grant.amount || 0));
  if (!(amount > 0)) {
    return { ok: true, skipped: true, reason: "non_positive_grant" };
  }
  const idempotencyKey = `clawback:charge:${chargeId}:ledger:${String(grant._id)}`;
  const result = await billingApply({
    userId,
    amount: -amount,
    type: "refund_clawback",
    reason: `stripe_${eventType}_clawback`,
    metadata: {
      chargeId: String(chargeId),
      sourceLedgerId: String(grant._id),
      sourceIdempotencyKey: grant.idempotencyKey || null,
      invoiceId: grant.metadata?.invoiceId || null,
      checkoutSessionId: grant.metadata?.checkoutSessionId || null,
      eventType,
    },
    idempotencyKey,
    allowNegative: true,
    sourceService: "stripeRefundClawbackService",
  });
  if (!result?.ok) {
    return {
      ok: false,
      code: result?.code || "CLAWBACK_FAILED",
      idempotencyKey,
    };
  }
  return {
    ok: true,
    duplicate: Boolean(result.duplicate),
    idempotencyKey,
    amount,
  };
}

async function reverseAddonBucketsForGrant(grant) {
  if (!grant?.subscriptionId || !grant?.addonType) {
    return { ok: false, reason: "invalid_grant" };
  }
  if (grant.status === "refunded") {
    return { ok: true, duplicate: true };
  }

  const qty = Math.max(0, Number(grant.quantity || 0));
  const sub = await Subscription.findById(grant.subscriptionId);
  if (!sub) return { ok: false, reason: "subscription_missing" };
  if (!sub.addons) sub.addons = { minutes: 0, sms: 0, credits: 0 };

  if (grant.addonType === "minutes") {
    sub.addons.minutes = Math.max(0, Number(sub.addons.minutes || 0) - qty);
  } else if (grant.addonType === "sms") {
    sub.addons.sms = Math.max(0, Number(sub.addons.sms || 0) - qty);
  } else if (grant.addonType === "credits") {
    // Economic reverse is ledger clawback; keep bucket from exceeding wallet.
    sub.addons.credits = Math.max(0, Number(sub.addons.credits || 0) - qty);
  }

  await sub.save();
  grant.status = "refunded";
  grant.metadata = {
    ...(grant.metadata && typeof grant.metadata === "object" ? grant.metadata : {}),
    refundedAt: new Date().toISOString(),
  };
  await grant.save();
  return { ok: true, duplicate: false };
}

/**
 * @param {{ charge: object, eventType: string, stripe?: object, billingApply?: Function }} args
 */
export async function processChargeEconomicReversal({
  charge,
  eventType,
  stripe = null,
  billingApply = applyBillingEvent,
}) {
  if (!charge?.id) {
    return { success: false, error: "missing_charge" };
  }

  const chargeId = String(charge.id);
  const full =
    eventType === "charge.dispute.funds_withdrawn" || isFullChargeReversal(charge);

  if (!full) {
    return {
      success: true,
      skipped: true,
      reason: "partial_refund_no_auto_clawback",
      chargeId,
    };
  }

  const userId = await resolveUserIdFromCharge(charge);
  if (!userId) {
    return {
      success: false,
      error: "charge_customer_user_not_found",
      chargeId,
    };
  }

  // Ownership: charge customer must match the subscription we mutate.
  const auth = await getAuthoritativeSubscription(userId, { lean: true });
  if (auth?.stripeCustomerId && charge.customer) {
    if (String(auth.stripeCustomerId) !== String(charge.customer)) {
      return {
        success: false,
        error: "charge_subscription_customer_mismatch",
        chargeId,
      };
    }
  }

  const results = {
    ledgerClawbacks: [],
    addonReversals: [],
  };

  const invoiceId = charge.invoice ? String(charge.invoice) : null;
  if (invoiceId) {
    const grants = await CreditLedger.find({
      ...ledgerUserFilter(userId),
      amount: { $gt: 0 },
      $or: [
        { "metadata.invoiceId": invoiceId },
        { idempotencyKey: { $regex: `:${invoiceId}$` } },
      ],
    })
      .select("_id amount idempotencyKey metadata type")
      .lean();

    for (const grant of grants) {
      // Do not clawback strip rows or prior clawbacks.
      if (
        grant.type === "subscription_pregrant_strip" ||
        grant.type === "refund_clawback"
      ) {
        continue;
      }
      const out = await clawbackLedgerGrant({
        userId,
        grant,
        chargeId,
        eventType,
        billingApply,
      });
      results.ledgerClawbacks.push(out);
      if (!out.ok) {
        return {
          success: false,
          error: out.code || "ledger_clawback_failed",
          chargeId,
          results,
        };
      }
    }
  }

  const checkoutSessionId = await resolveCheckoutSessionId(stripe, charge);
  if (checkoutSessionId) {
    const addonGrants = await AddonPurchaseGrant.find({
      checkoutSessionId,
      userId,
      status: "completed",
    });

    for (const grant of addonGrants) {
      if (grant.addonType === "credits") {
        const ledgerGrant = await CreditLedger.findOne({
          idempotencyKey: grant.idempotencyKey,
          ...ledgerUserFilter(userId),
          amount: { $gt: 0 },
        })
          .select("_id amount idempotencyKey metadata type")
          .lean();
        if (ledgerGrant) {
          const out = await clawbackLedgerGrant({
            userId,
            grant: ledgerGrant,
            chargeId,
            eventType,
            billingApply,
          });
          results.ledgerClawbacks.push(out);
          if (!out.ok) {
            return {
              success: false,
              error: out.code || "addon_credit_clawback_failed",
              chargeId,
              results,
            };
          }
        }
      }
      const reversed = await reverseAddonBucketsForGrant(grant);
      results.addonReversals.push({
        grantId: String(grant._id),
        ...reversed,
      });
    }
  }

  return {
    success: true,
    chargeId,
    userId: String(userId),
    fullReversal: true,
    results,
  };
}

export const __test = {
  isFullChargeReversal,
};
