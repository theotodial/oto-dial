import express from "express";
import Stripe from "stripe";
import mongoose from "mongoose";
import OtoVoiceWallet from "../models/otovoice/OtoVoiceWallet.js";
import OtoVoiceWalletLedger from "../models/otovoice/OtoVoiceWalletLedger.js";
import "../models/otovoice/OtoVoiceCall.js"; // registers OtoVoiceCall for the first_test_call funnel check
import OtoVoiceUsageLog from "../models/otovoice/OtoVoiceUsageLog.js";
import { PLANS, TOPUPS, publicCatalog, resolvePrice, priceIdFor, FIRST_DEPOSIT_PRICE_ENV, RELOAD_ONLY_PRICE_ENV, isOtoVoiceWebhookConfigured, EXTRA_LINE_ADDON } from "../services/otovoice/billing/config.js";
import { activePlan, quote, preCallCheck } from "../services/otovoice/billing/metering.js";
import { isTestModeEnabled, isTestModeAllowed } from "../services/otovoice/utils/billingGuard.js";
import { concurrencySnapshot, extraLinesOf, includedLinesForWallet, maxConcurrentLines } from "../services/otovoice/billing/concurrency.js";

/**
 * OTO Voice billing API (mounted at /api/billing behind authenticateUser).
 * Uses its own Stripe customer per user (stored on otovoice_wallets), never the dialer's User.stripeCustomerId.
 */

const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;
let stripeSingleton = null;
const defaultStripe = () => {
  if (!process.env.STRIPE_SECRET_KEY) return null;
  if (!stripeSingleton) stripeSingleton = new Stripe(process.env.STRIPE_SECRET_KEY);
  return stripeSingleton;
};
export const publicBaseUrl = (env = process.env) => String(env.OTOVOICE_PUBLIC_URL || env.FRONTEND_URL || env.APP_URL || "https://otodial.com").trim().replace(/\/+$/, "");

export function walletView(w) {
  const wallet = w || {};
  const plan = activePlan(wallet);
  return {
    balanceUsd: round2(wallet.balanceUsd),
    plan: wallet.plan || "none",
    planActive: Boolean(plan),
    subscriptionStatus: wallet.subscriptionStatus || "none",
    completedPaygDeposits: Number(wallet.completedPaygDeposits || 0),
    totalDepositedUsd: round2(wallet.totalDepositedUsd),
    includedMinutesRemaining: Math.max(0, Math.floor(Number(wallet.includedMinutesRemaining || 0))),
    includedMinutesTotal: Number(wallet.includedMinutesTotal || 0),
    includedNumbersQuota: Number(wallet.includedNumbersQuota || 0),
    cycleStart: wallet.cycleStart || null,
    cycleEnd: wallet.cycleEnd || null,
    aiRoutingPaused: Boolean(wallet.aiRoutingPaused),
    hasBillingAccount: Boolean(wallet.stripeCustomerId),
    totalMinutesUsed: Number(wallet.totalMinutesUsed || 0),
    totalSpentUsd: round2(wallet.totalSpentUsd),
    extraConcurrentLines: extraLinesOf(wallet),
    includedConcurrentLines: includedLinesForWallet(wallet),
    maxConcurrentLines: maxConcurrentLines(wallet),
  };
}

/** Server-side checkout validation (pure; exported for tests). */
export function validateCheckout({ priceId, mode, wallet, env = process.env }) {
  const d = resolvePrice(priceId, env);
  if (!d) return { status: 400, error: "unknown_price", message: "That price is not an OTO Voice plan or top-up." };
  if (d.kind === "number_addon") return { status: 400, error: "use_numbers_page", message: "Pick the exact number first: Overview > Get a number." };
  if (mode && mode !== d.mode) return { status: 400, error: "mode_mismatch", message: `This price must use mode "${d.mode}".` };
  if (d.kind === "topup") {
    const firstId = priceIdFor(FIRST_DEPOSIT_PRICE_ENV, env);
    const reloadId = priceIdFor(RELOAD_ONLY_PRICE_ENV, env);
    if (reloadId && String(priceId).trim() === reloadId && Number(wallet?.completedPaygDeposits || 0) < 1) {
      return { status: 400, error: "first_deposit_required", message: "Your first wallet deposit must be at least $15. Choose the $15 option; $10 reloads unlock after that.", requiredPriceId: firstId || null };
    }
  }
  if (d.kind === "plan" && activePlan(wallet) && wallet?.stripeSubscriptionId) {
    return { status: 409, error: "plan_active", message: "You already have an active OTO Voice plan. Use Manage Billing to upgrade, downgrade or cancel." };
  }
  return { ok: true, descriptor: d };
}

export function createBillingRouter(deps = {}) {
  const W = deps.OtoVoiceWallet || OtoVoiceWallet;
  const L = deps.OtoVoiceWalletLedger || OtoVoiceWalletLedger;
  const U = deps.OtoVoiceUsageLog || OtoVoiceUsageLog;
  const getStripe = deps.getStripe || defaultStripe;
  const env = deps.env || process.env;
  const router = express.Router();
  const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const userIdOf = (req) => String(req.userId || "");

  const loadWallet = (userId) => W.findOneAndUpdate(
    { userId },
    { $setOnInsert: { userId, balanceUsd: 0, billingMode: "payg" } },
    { new: true, upsert: true }
  );

  /**
   * POST /funnel/first-test-call  { source: "test_lab" | "app" }
   * Additive analytics helper: claims the per-user first-call flag exactly once.
   * "test_lab" claims when a Test Lab session starts; "app" claims only if the user already has a real OTO Voice call.
   * Returns { first: true } to the first caller only; later calls return { first: false, already: true }.
   */
  router.post("/funnel/first-test-call", h(async (req, res) => {
    const userId = userIdOf(req);
    if (!userId || !mongoose.isValidObjectId(userId)) return res.status(401).json({ error: "unauthorized" });
    const source = String(req.body?.source || "app") === "test_lab" ? "test_lab" : "app";
    const existing = await W.findOne({ userId }).select("firstTestCallAt").lean();
    if (existing?.firstTestCallAt) return res.json({ first: false, already: true });
    let kind = "test_lab";
    if (source !== "test_lab") {
      const OtoVoiceCall = mongoose.models.OtoVoiceCall;
      const n = OtoVoiceCall ? await OtoVoiceCall.countDocuments({ userId }) : 0;
      if (!n) return res.json({ first: false, already: false });
      kind = "real_call";
    }
    await W.updateOne({ userId }, { $setOnInsert: { userId, balanceUsd: 0, billingMode: "payg" } }, { upsert: true });
    const claimed = await W.findOneAndUpdate(
      { userId, $or: [{ firstTestCallAt: null }, { firstTestCallAt: { $exists: false } }] },
      { $set: { firstTestCallAt: new Date() } },
      { new: true }
    );
    return res.json({ first: Boolean(claimed), already: !claimed, kind });
  }));

  router.get("/summary", h(async (req, res) => {
    const userId = userIdOf(req);
    const wallet = await loadWallet(userId);
    const [ledger, usage] = await Promise.all([
      L.find({ userId }).sort({ createdAt: -1 }).limit(25).lean(),
      U.find({ userId }).sort({ createdAt: -1 }).limit(25).lean(),
    ]);
    const concurrency = await concurrencySnapshot(userId, { Wallet: W }).catch(() => null);
    res.json({
      wallet: walletView(wallet),
      concurrency,
      catalog: publicCatalog(env),
      rates: { standard: quote(wallet, "standard"), cartesia: quote(wallet, "cartesia") },
      canCall: { standard: preCallCheck(wallet, "standard"), cartesia: preCallCheck(wallet, "cartesia") },
      testMode: isTestModeEnabled(wallet),
      testModeAllowed: isTestModeAllowed(),
      checkoutReady: Boolean(env.STRIPE_SECRET_KEY),
      webhookReady: isOtoVoiceWebhookConfigured(env),
      ledger: ledger.map((e) => ({ id: String(e._id), type: e.type, amountUsd: round2(e.amountUsd), balanceAfterUsd: e.balanceAfterUsd == null ? null : round2(e.balanceAfterUsd), minutes: e.minutes || 0, includedMinutesUsed: e.includedMinutesUsed || 0, tier: e.tier || "", plan: e.plan || "", note: e.note || "", createdAt: e.createdAt })),
      usage: usage.map((u) => ({ id: String(u._id), callId: String(u.callId || ""), mode: u.mode, billedMinutes: u.billedMinutes || 0, costUsd: round2(u.amountUsd ?? u.costUsd), tier: u.tier || "", includedMinutesUsed: u.includedMinutesUsed || 0, createdAt: u.createdAt })),
    });
  }));

  router.post("/checkout-session", h(async (req, res) => {
    const userId = userIdOf(req);
    if (!mongoose.isValidObjectId(userId)) return res.status(401).json({ error: "unauthorized" });
    const stripe = getStripe();
    if (!stripe) return res.status(503).json({ error: "billing_not_configured", message: "Billing is temporarily unavailable." });
    // Accept a price ID from the catalog, or a plan / top-up key (the page's static catalog sends keys).
    let priceId = String(req.body?.priceId || "").trim();
    const planKey = String(req.body?.plan || "").trim();
    const topupKey = String(req.body?.topup || "").trim();
    const keyEnv = !priceId && planKey && PLANS[planKey] ? PLANS[planKey].priceEnv : !priceId && topupKey ? TOPUPS.find((x) => x.key === topupKey)?.priceEnv : "";
    if (keyEnv) priceId = priceIdFor(keyEnv, env);
    if (keyEnv && !priceId) return res.status(503).json({ error: "price_not_configured", message: "Checkout for this option is being set up. Please try again shortly." });
    const mode = req.body?.mode ? String(req.body.mode) : "";
    const wallet = await loadWallet(userId);
    const v = validateCheckout({ priceId, mode, wallet, env });
    if (!v.ok) return res.status(v.status).json(v);
    const d = v.descriptor;

    let customerId = wallet.stripeCustomerId;
    if (!customerId) {
      const user = req.user || {};
      const customer = await stripe.customers.create(
        { email: user.email || undefined, name: user.name || user.fullName || undefined, metadata: { app: "otovoice", otovoiceUserId: userId } },
        { idempotencyKey: `otovoice-customer-${userId}` }
      );
      customerId = customer.id;
      await W.updateOne({ _id: wallet._id, stripeCustomerId: { $in: ["", null] } }, { $set: { stripeCustomerId: customerId } });
      const fresh = await W.findById(wallet._id).lean();
      customerId = fresh?.stripeCustomerId || customerId;
    }

    const base = publicBaseUrl(env);
    const meta = { app: "otovoice", otovoiceUserId: userId, kind: d.kind === "topup" ? "payg_topup" : "plan", priceId, envName: d.envName };
    const params = {
      mode: d.mode,
      customer: customerId,
      client_reference_id: userId,
      line_items: [{ price: priceId, quantity: 1 }],
      metadata: meta,
      success_url: `${base}/otovoice/billing?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${base}/otovoice/billing?checkout=cancelled`,
    };
    if (d.mode === "payment") {
      params.payment_intent_data = { metadata: meta, description: `OTO Voice wallet top-up $${d.amountUsd}` };
    } else {
      // isAddon/purchaseType keep the OTO DIAL subscription reconciler from treating this as a dialer plan.
      params.subscription_data = { metadata: { app: "otovoice", otovoiceUserId: userId, planKey: d.planKey || "", purchaseType: "otovoice_subscription", isAddon: "true" } };
    }
    try {
      const session = await stripe.checkout.sessions.create(params);
      return res.json({ url: session.url, id: session.id });
    } catch (err) {
      console.error("[OtoVoice Billing] checkout failed:", err.message);
      return res.status(502).json({ error: "checkout_failed", message: "Could not start checkout. Please try again." });
    }
  }));

  router.post("/extra-line", h(async (req, res) => {
    const userId = userIdOf(req);
    if (!mongoose.isValidObjectId(userId)) return res.status(401).json({ error: "unauthorized" });
    const stripe = getStripe();
    const priceId = priceIdFor(EXTRA_LINE_ADDON.priceEnv, env);
    if (!stripe || !priceId) {
      console.warn("[OtoVoice Billing] extra line skipped: STRIPE_PRICE_EXTRA_LINE or STRIPE_SECRET_KEY not set");
      return res.status(503).json({ error: "price_not_configured", message: "Extra concurrent line checkout is being set up. Please try again shortly." });
    }
    const wallet = await loadWallet(userId);
    let customerId = wallet.stripeCustomerId;
    if (!customerId) {
      const user = req.user || {};
      const customer = await stripe.customers.create(
        { email: user.email || undefined, name: user.name || user.fullName || undefined, metadata: { app: "otovoice", otovoiceUserId: userId } },
        { idempotencyKey: `otovoice-customer-${userId}` }
      );
      customerId = customer.id;
      await W.updateOne({ _id: wallet._id }, { $set: { stripeCustomerId: customerId } });
    }
    const qty = extraLinesOf(wallet) + 1;
    try {
      // An existing extra-line item (on the plan subscription or a standalone add-on subscription) only grows in quantity,
      // so a second purchase never opens a parallel subscription that the webhook would overwrite.
      if (wallet.stripeExtraLineItemId) {
        let updated = true;
        try {
          await stripe.subscriptionItems.update(wallet.stripeExtraLineItemId, { quantity: qty, proration_behavior: "create_prorations" });
        } catch (err) {
          if (err?.code !== "resource_missing") throw err;
          updated = false;
          await W.updateOne({ _id: wallet._id }, { $set: { stripeExtraLineItemId: "", stripeExtraLineSubscriptionId: "", extraConcurrentLines: 0 } });
          wallet.stripeExtraLineItemId = "";
          wallet.stripeExtraLineSubscriptionId = "";
          wallet.extraConcurrentLines = 0;
        }
        if (updated) {
          await W.updateOne({ _id: wallet._id }, { $set: { extraConcurrentLines: qty } });
          return res.json({ ok: true, extraConcurrentLines: qty, wallet: walletView({ ...(wallet.toObject?.() || wallet), extraConcurrentLines: qty }) });
        }
      }
      if (wallet.stripeSubscriptionId && activePlan(wallet)) {
        const freshQty = extraLinesOf(wallet) + 1;
        const item = await stripe.subscriptionItems.create({
          subscription: wallet.stripeSubscriptionId,
          price: priceId,
          quantity: freshQty,
          proration_behavior: "create_prorations",
        });
        await W.updateOne({ _id: wallet._id }, { $set: { stripeExtraLineItemId: item.id, stripeExtraLineSubscriptionId: wallet.stripeSubscriptionId, extraConcurrentLines: freshQty } });
        return res.json({ ok: true, extraConcurrentLines: freshQty, wallet: walletView({ ...(wallet.toObject?.() || wallet), extraConcurrentLines: freshQty }) });
      }
      const base = publicBaseUrl(env);
      const meta = { app: "otovoice", otovoiceUserId: userId, kind: "extra_line", priceId };
      const session = await stripe.checkout.sessions.create({
        mode: "subscription",
        customer: customerId,
        client_reference_id: userId,
        line_items: [{ price: priceId, quantity: 1 }],
        metadata: meta,
        subscription_data: { metadata: { app: "otovoice", otovoiceUserId: userId, kind: "extra_line", purchaseType: "otovoice_extra_line", isAddon: "true" } },
        success_url: `${base}/otovoice/billing?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${base}/otovoice/billing?checkout=cancelled`,
      });
      return res.json({ url: session.url, id: session.id });
    } catch (err) {
      console.error("[OtoVoice Billing] extra line failed:", err.message);
      return res.status(502).json({ error: "extra_line_failed", message: "Could not add an extra line. Please try again." });
    }
  }));

  router.post("/portal", h(async (req, res) => {
    const userId = userIdOf(req);
    const stripe = getStripe();
    if (!stripe) return res.status(503).json({ error: "billing_not_configured", message: "Billing is temporarily unavailable." });
    const wallet = await W.findOne({ userId }).lean();
    if (!wallet?.stripeCustomerId) return res.status(400).json({ error: "no_billing_account", message: "Make a deposit or choose a plan first; then you can manage billing here." });
    const params = { customer: wallet.stripeCustomerId, return_url: `${publicBaseUrl(env)}/otovoice/billing` };
    const cfg = String(env.STRIPE_PORTAL_CONFIG_OTOVOICE || "").trim();
    if (cfg) params.configuration = cfg;
    try {
      const session = await stripe.billingPortal.sessions.create(params);
      return res.json({ url: session.url });
    } catch (err) {
      console.error("[OtoVoice Billing] portal failed:", err.message);
      return res.status(502).json({ error: "portal_failed", message: "Could not open the billing portal. Please try again." });
    }
  }));

  return router;
}

export default createBillingRouter;
