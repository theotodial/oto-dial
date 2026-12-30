/**
 * OTO DIAL plan usage + prepaid wallet API (mounted at /api/dialer-plan, authenticated).
 * New, additive endpoints: existing /api/subscription and /api/wallet responses are unchanged,
 * so the Android app keeps working.
 */
import express from "express";
import User from "../models/User.js";
import { getUsageSnapshot } from "../services/dialerFairUseService.js";
import { getWalletSummary, listWalletLedger } from "../services/dialerWalletService.js";
import { confirmTopupSession, createTopupCheckoutSession } from "../services/dialerWalletTopupService.js";
import { WALLET_TOPUP_AMOUNTS_USD } from "../config/dialerPlans.js";
import { getStripe } from "../../config/stripe.js";

const router = express.Router();

function frontendUrl(req) {
  const env = String(process.env.FRONTEND_URL || "").trim();
  if (env) return env;
  const origin = String(req.get("origin") || "").trim();
  return /^https:\/\/(www\.)?otodial\.com$/.test(origin) ? origin : "https://otodial.com";
}

/** Team members can use the account but not spend its money or change billing. */
export function requireAccountOwner(req, res, next) {
  if (req.teamMember) {
    return res.status(403).json({ success: false, code: "OWNER_ONLY", error: "Only the account owner can manage billing." });
  }
  return next();
}

router.get("/usage", async (req, res) => {
  try {
    const snapshot = await getUsageSnapshot(req.userId);
    let team = null;
    try {
      const { getTeamSummary } = await import("../services/dialerTeamService.js");
      team = await getTeamSummary(req.userId, snapshot);
    } catch {
      team = null;
    }
    res.json({ success: true, ...snapshot, team, viewer: { teamMember: Boolean(req.teamMember), actorUserId: String(req.actorUserId || req.userId) } });
  } catch (err) {
    console.error("[dialer-plan] usage failed", err?.message || err);
    res.status(500).json({ success: false, error: "Failed to load usage" });
  }
});

router.get("/wallet", async (req, res) => {
  try {
    const [summary, ledger] = await Promise.all([getWalletSummary(req.userId), listWalletLedger(req.userId, { limit: Number(req.query.limit) || 30 })]);
    res.json({ success: true, wallet: summary, ledger, topupAmountsUsd: WALLET_TOPUP_AMOUNTS_USD });
  } catch (err) {
    console.error("[dialer-plan] wallet failed", err?.message || err);
    res.status(500).json({ success: false, error: "Failed to load wallet" });
  }
});

router.post("/wallet/topup-session", requireAccountOwner, async (req, res) => {
  try {
    const user = await User.findById(req.userId).select("email stripeCustomerId").lean();
    if (!user) return res.status(404).json({ success: false, error: "User not found" });
    const out = await createTopupCheckoutSession({ user, amountUsd: req.body?.amountUsd, frontendUrl: frontendUrl(req) });
    if (!out.ok) return res.status(out.status || 400).json({ success: false, error: out.error });
    res.json({ success: true, url: out.url, sessionId: out.sessionId });
  } catch (err) {
    console.error("[dialer-plan] topup session failed", err?.message || err);
    res.status(500).json({ success: false, error: "Could not start checkout. Please try again." });
  }
});

router.post("/wallet/topup-confirm", async (req, res) => {
  try {
    const out = await confirmTopupSession({ sessionId: req.body?.sessionId, userId: req.userId });
    if (!out.ok) return res.status(out.reason === "not_paid" ? 202 : 400).json({ success: false, reason: out.reason });
    const wallet = await getWalletSummary(req.userId);
    res.json({ success: true, duplicate: Boolean(out.duplicate), amountUsd: out.amountUsd, wallet });
  } catch (err) {
    console.error("[dialer-plan] topup confirm failed", err?.message || err);
    res.status(500).json({ success: false, error: "Could not confirm the payment yet." });
  }
});

/** Stripe customer portal (update card, invoices, cancel). Creates only a short-lived portal session. */
router.post("/portal-session", requireAccountOwner, async (req, res) => {
  try {
    const stripe = getStripe();
    if (!stripe) return res.status(503).json({ success: false, error: "Billing portal is not configured." });
    const user = await User.findById(req.userId).select("stripeCustomerId").lean();
    if (!user?.stripeCustomerId) {
      return res.status(400).json({ success: false, error: "No billing account yet. Choose a plan first." });
    }
    const session = await stripe.billingPortal.sessions.create({
      customer: user.stripeCustomerId,
      return_url: `${frontendUrl(req).replace(/\/$/, "")}/billing`,
    });
    res.json({ success: true, url: session.url });
  } catch (err) {
    console.error("[dialer-plan] portal session failed", err?.message || err);
    res.status(502).json({ success: false, error: "Billing portal is unavailable right now. Open Subscription details instead." });
  }
});

export default router;
