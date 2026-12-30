/**
 * OTO DIAL paid-entitlement gate.
 * A plan is usable only after Stripe confirms settled money. Pending, incomplete,
 * past_due, unpaid, and cancelled rows never unlock calling, SMS, or number purchase.
 */

export const PAID_ENTITLED_STATUSES = Object.freeze(["active", "custom_override"]);

export const UNPAID_REVOKE_STATUSES = Object.freeze([
  "incomplete",
  "incomplete_expired",
  "past_due",
  "unpaid",
  "canceled",
  "cancelled",
  "pending_activation",
  "suspended",
]);

export function stripeInvoiceIsSettled(invoice) {
  if (!invoice || typeof invoice !== "object") return false;
  return invoice.paid === true || invoice.status === "paid";
}

export function stripeCheckoutIsPaid(session) {
  return Boolean(session && session.payment_status === "paid");
}

export function hasPaidDialerAccess(sub) {
  if (!sub || typeof sub !== "object") return false;
  if (sub.isAdminTrial && sub.trialEndsAt && new Date(sub.trialEndsAt).getTime() <= Date.now()) return false;
  const status = String(sub.status || "");
  if (PAID_ENTITLED_STATUSES.includes(status)) return true;
  return sub.active === true && status === "active";
}

export function unpaidAccessHttpStatus(sub) {
  if (!sub || !(sub.id || sub._id)) return 403;
  if (hasPaidDialerAccess(sub)) return 200;
  return 402;
}

/**
 * Stripe subscription.created / updated must never promote a tenant to active.
 * Active is granted only by invoice.paid or a paid checkout session.
 */
export function mongoStatusFromStripeSync(stripeStatus, localSubscription) {
  const stripe = String(stripeStatus || "");
  if (stripe === "canceled" || stripe === "unpaid") return "cancelled";
  if (stripe === "past_due") return "past_due";
  if (stripe === "incomplete" || stripe === "incomplete_expired") return "incomplete";
  if (stripe === "active" || stripe === "trialing") {
    return localSubscription?.status === "active" ? "active" : "pending_activation";
  }
  return "pending_activation";
}

export function isUnpaidMongoStatus(status) {
  return UNPAID_REVOKE_STATUSES.includes(String(status || ""));
}
