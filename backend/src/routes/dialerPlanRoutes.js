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

/**
 * Remove internal cap values (monthly fair-use minutes, daily call cap, overage details) from
 * responses sent to normal users. Enforcement is unchanged; admin views keep the numbers.
 */
function stripTeamCaps(team) {
  if (!team || typeof team !== "object") return team;
  const t = { ...team };
  if (t.limits) {
    const { monthlyFairUseMinutes, dailyOutboundCallCap, ...rest } = t.limits;
    t.limits = rest;
  }
  if (t.seatBenefits) {
    const { minutes, dailyCalls, ...rest } = t.seatBenefits;
    t.seatBenefits = rest;
  }
  return t;
}
function stripUsageCaps(snapshot) {
  if (!snapshot || !snapshot.fairUse) return snapshot;
  const s = { ...snapshot };
  if (s.limits) {
    const { monthlyFairUseMinutes, dailyOutboundCallCap, rates, ...rest } = s.limits;
    s.limits = rates ? { ...rest, rates: (({ voiceOverageUsdPerMinute, ...rr }) => rr)(rates) } : rest;
  }
  if (s.voice) {
    s.voice = { used: s.voice.used, label: "Unlimited calling" };
  }
  if (s.calls) {
    const { dailyCap, ...rest } = s.calls;
    s.calls = rest;
  }
  return s;
}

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
    let numbers = null;
    if (snapshot?.fairUse) {
      try {
        const { getNumberAllowance } = await import("../services/dialerNumberBillingService.js");
        const a = await getNumberAllowance(req.userId);
        const Subscription = (await import("../models/Subscription.js")).default;
        const sub = a?.subscriptionId ? await Subscription.collection.findOne({ _id: new (await import("mongoose")).default.Types.ObjectId(a.subscriptionId) }, { projection: { dialerExtraNumbers: 1 } }) : null;
        const extras = (sub?.dialerExtraNumbers || []).filter((e) => !e.endedAt);
        numbers = {
          included: a?.included ?? 1,
          active: a?.active ?? 0,
          extraPriceUsd: a?.priceUsd ?? 3.99,
          extras: extras.map((e) => ({ phoneNumber: e.phoneNumber, paidThrough: e.paidThrough || null, pastDue: Boolean(e.pastDue) })),
        };
      } catch {
        numbers = null;
      }
    }
    res.json({ success: true, ...stripUsageCaps(snapshot), team: stripTeamCaps(team), numbers, viewer: { teamMember: Boolean(req.teamMember), actorUserId: String(req.actorUserId || req.userId) } });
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

// ---------------- Team seats (Super) ----------------
function teamError(res, err, fallback) {
  if (err && err.name !== "TeamError" && err.constructor?.name !== "TeamError" && !err.code) {
    console.error("[dialer-plan] team error", err?.message || err);
  }
  const status = Number(err?.status) || 500;
  return res.status(status).json({
    success: false,
    code: err?.code || "TEAM_ERROR",
    error: status >= 500 && !err?.code ? fallback : err?.message || fallback,
    ...(err?.extra || {}),
  });
}

router.get("/team", async (req, res) => {
  try {
    const { getTeamSummary } = await import("../services/dialerTeamService.js");
    const summary = await getTeamSummary(req.userId);
    res.json({
      success: true,
      team: stripTeamCaps(summary),
      viewer: { role: req.teamMember ? "member" : "owner", userId: String(req.actorUserId || req.userId) },
    });
  } catch (err) {
    teamError(res, err, "Could not load your team.");
  }
});

router.post("/team/invites", requireAccountOwner, async (req, res) => {
  try {
    const { inviteMember } = await import("../services/dialerTeamService.js");
    const out = await inviteMember({
      ownerId: req.userId,
      email: req.body?.email,
      name: req.body?.name || "",
      sendEmail: req.body?.sendEmail !== false,
    });
    res.status(201).json({ success: true, ...out });
  } catch (err) {
    teamError(res, err, "Could not send the invite.");
  }
});

router.post("/team/invites/:memberId/resend", requireAccountOwner, async (req, res) => {
  try {
    const { resendInvite } = await import("../services/dialerTeamService.js");
    const out = await resendInvite({ ownerId: req.userId, memberId: req.params.memberId, sendEmail: req.body?.sendEmail !== false });
    res.json({ success: true, ...out });
  } catch (err) {
    teamError(res, err, "Could not resend the invite.");
  }
});

router.delete("/team/members/:memberId", requireAccountOwner, async (req, res) => {
  try {
    const { removeMember } = await import("../services/dialerTeamService.js");
    const member = await removeMember({ ownerId: req.userId, memberId: req.params.memberId });
    res.json({ success: true, member });
  } catch (err) {
    teamError(res, err, "Could not remove the team member.");
  }
});

/** Body: { seats: <total extra seats>, confirm: true }. Charges/credits the prorated difference now. */
router.post("/team/seats", requireAccountOwner, async (req, res) => {
  try {
    const { changeExtraSeats, getTeamSummary } = await import("../services/dialerTeamService.js");
    const out = await changeExtraSeats({ ownerId: req.userId, seats: req.body?.seats, confirm: req.body?.confirm, stripe: getStripe() });
    const team = await getTeamSummary(req.userId);
    res.json({ success: true, ...out, team: stripTeamCaps(team) });
  } catch (err) {
    teamError(res, err, "Could not change seats.");
  }
});

export default router;
