/**
 * Prepaid wallet top-ups for OTO DIAL via Stripe Checkout (one-time payment).
 *
 * No Stripe product or price is created or modified: the session uses inline price_data on the
 * EXISTING OTO DIAL product (prod_Tj3I37A5KEUqJG). Credits are applied exactly once per Checkout
 * Session id (ledger idempotency key "topup:<session id>") from three paths: the return-page confirm
 * call, the checkout.session.completed handler, and a periodic reconciliation over recent sessions.
 * OTO Voice ignores these sessions (no metadata.app=otovoice).
 */
import { getStripe } from "../../config/stripe.js";
import { WALLET_TOPUP_AMOUNTS_USD, usdToMills } from "../config/dialerPlans.js";
import { creditWallet } from "./dialerWalletService.js";

export const DIALER_TOPUP_PURPOSE = "dialer_wallet_topup";
export const DIALER_PRODUCT_ID = "prod_Tj3I37A5KEUqJG";

export function validateTopupAmount(amountUsd) {
  const n = Number(amountUsd);
  return WALLET_TOPUP_AMOUNTS_USD.includes(n) ? n : null;
}

export async function createTopupCheckoutSession({ user, amountUsd, frontendUrl, stripe = getStripe() }) {
  const amount = validateTopupAmount(amountUsd);
  if (!amount) return { ok: false, status: 400, error: `Choose a top-up amount: ${WALLET_TOPUP_AMOUNTS_USD.map((a) => "$" + a).join(", ")}.` };
  if (!stripe) return { ok: false, status: 503, error: "Payments are not configured." };
  const userId = String(user._id);
  const base = String(frontendUrl || "https://otodial.com").replace(/\/$/, "");
  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    ...(user.stripeCustomerId ? { customer: user.stripeCustomerId } : { customer_email: user.email || undefined, customer_creation: "always" }),
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: Math.round(amount * 100),
          product: DIALER_PRODUCT_ID,
        },
      },
    ],
    payment_intent_data: {
      description: `OTO DIAL prepaid wallet top-up ($${amount})`,
      metadata: { purchaseType: DIALER_TOPUP_PURPOSE, userId, amountUsd: String(amount) },
    },
    metadata: { purchaseType: DIALER_TOPUP_PURPOSE, userId, amountUsd: String(amount) },
    success_url: `${base}/billing?wallet_topup=success&session_id={CHECKOUT_SESSION_ID}#wallet`,
    cancel_url: `${base}/billing?wallet_topup=cancel#wallet`,
  });
  return { ok: true, url: session.url, sessionId: session.id };
}

/** Credit a paid top-up session (idempotent). expectedUserId guards the confirm endpoint. */
export async function applyTopupSession(session, { expectedUserId = null } = {}) {
  if (!session || session.object !== "checkout.session") return { ok: false, reason: "not_a_session" };
  const meta = session.metadata || {};
  if (meta.purchaseType !== DIALER_TOPUP_PURPOSE) return { ok: false, reason: "not_a_topup" };
  if (session.mode !== "payment" || session.payment_status !== "paid") return { ok: false, reason: "not_paid" };
  if (expectedUserId && String(meta.userId) !== String(expectedUserId)) return { ok: false, reason: "wrong_user" };
  const amount = validateTopupAmount(meta.amountUsd);
  if (!amount) return { ok: false, reason: "bad_amount" };
  if (Number(session.amount_total || 0) + 1 < Math.round(amount * 100)) return { ok: false, reason: "amount_mismatch" };
  if (String(session.currency || "usd").toLowerCase() !== "usd") return { ok: false, reason: "currency" };
  const r = await creditWallet({
    userId: meta.userId,
    amountMills: usdToMills(amount),
    type: "topup",
    idempotencyKey: `topup:${session.id}`,
    description: `Wallet top-up $${amount.toFixed(2)}`,
    meta: { sessionId: session.id, paymentIntent: session.payment_intent || null },
  });
  if (r.ok && !r.duplicate) {
    try {
      const { invalidateFairUseCache } = await import("./dialerFairUseService.js");
      invalidateFairUseCache(meta.userId);
    } catch {
      /* ignore */
    }
    try {
      const { syncTelnyxMessagingForUser } = await import("./dialerSmsCapabilityService.js");
      await syncTelnyxMessagingForUser(meta.userId);
    } catch (smsErr) {
      console.warn("[DIALER SMS] post-topup messaging sync failed", smsErr?.message || smsErr);
    }
  }
  return { ok: r.ok, duplicate: r.duplicate, amountUsd: amount, balanceAfterMills: r.balanceAfterMills };
}

export async function confirmTopupSession({ sessionId, userId, stripe = getStripe() }) {
  if (!stripe) return { ok: false, reason: "stripe_not_configured" };
  if (!/^cs_[A-Za-z0-9_]+$/.test(String(sessionId || ""))) return { ok: false, reason: "bad_session_id" };
  const session = await stripe.checkout.sessions.retrieve(String(sessionId));
  return applyTopupSession(session, { expectedUserId: userId });
}

/** Missed-confirm safety net: credit paid top-up sessions from the last few days (idempotent). */
export async function reconcileRecentTopups({ days = 3, stripe = getStripe(), maxPages = 5 } = {}) {
  if (!stripe) return { skipped: true };
  const created = { gte: Math.floor(Date.now() / 1000) - days * 86400 };
  let startingAfter = null;
  let applied = 0;
  let scanned = 0;
  for (let page = 0; page < maxPages; page += 1) {
    const list = await stripe.checkout.sessions.list({ limit: 100, created, ...(startingAfter ? { starting_after: startingAfter } : {}) });
    for (const s of list.data) {
      scanned += 1;
      if (s.metadata?.purchaseType !== DIALER_TOPUP_PURPOSE) continue;
      const r = await applyTopupSession(s).catch(() => null);
      if (r?.ok && !r.duplicate) applied += 1;
    }
    if (!list.has_more || !list.data.length) break;
    startingAfter = list.data[list.data.length - 1].id;
  }
  return { scanned, applied };
}

export default { createTopupCheckoutSession, applyTopupSession, confirmTopupSession, reconcileRecentTopups, validateTopupAmount };
