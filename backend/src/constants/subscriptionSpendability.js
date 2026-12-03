/**
 * WA-006 — Subscription statuses that may spend telecom credits.
 *
 * pending_activation / incomplete may exist for Stripe checkout races, but
 * must not expose plan-seeded remainingCredits as spendable until invoice-paid
 * activation grants credits through CreditLedger.
 *
 * past_due: keep existing paid balance usable during Stripe dunning grace.
 */
export const CREDIT_SPENDABLE_STATUSES = Object.freeze(["active", "past_due"]);

export function isSubscriptionCreditSpendable(status) {
  return CREDIT_SPENDABLE_STATUSES.includes(String(status || "").trim());
}
