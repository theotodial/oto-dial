import express from "express";
import Call from "../models/Call.js";
import CreditLedger from "../models/CreditLedger.js";
import { getUserCreditSnapshot } from "../services/creditLedgerService.js";
import { computeProjectedUserBalance } from "../services/projectedBalanceService.js";
import { getCustomerCreditTimeline } from "../services/creditReconciliationService.js";
import Wallet from "../models/Wallet.js";
import Subscription from "../models/Subscription.js";
import { resolveDialerPlanKey } from "../config/dialerPlans.js";

const router = express.Router();

const ACTIVE_CALL_STATUSES = [
  "queued",
  "initiated",
  "dialing",
  "ringing",
  "early-media",
  "answered",
  "in-progress",
];

/**
 * GET /api/wallet
 * Telecom credit wallet (authoritative: Subscription credit wallet + ledger).
 */
router.get("/", async (req, res) => {
  try {
    const userId = req.userId;
    const latestSub = await Subscription.findOne({ userId })
      .sort({ createdAt: -1 })
      .select("_id planName planType status telecomCredits remainingCredits reservedCredits")
      .lean();
    if (!latestSub?._id) {
      return res.status(403).json({
        success: false,
        error: "No active subscription credit wallet found",
        code: "SUBSCRIPTION_CREDIT_WALLET_MISSING",
      });
    }
    const snap = await getUserCreditSnapshot(userId);
    if (!snap) {
      return res.status(404).json({
        success: false,
        error: "Subscription credit wallet not found",
        code: "SUBSCRIPTION_CREDIT_WALLET_MISSING",
      });
    }

    const remainingCredits = Math.max(0, Number(snap.remainingCredits || 0));
    const reservedCredits = Math.max(0, Number(snap.reservedCredits || 0));
    const availableCredits = remainingCredits - reservedCredits;

    const [lastLedger, activeCalls, projection] = await Promise.all([
      CreditLedger.findOne({ user: userId })
        .sort({ createdAt: -1 })
        .select("createdAt type amount callId")
        .lean(),
      Call.find({
        user: userId,
        direction: "outbound",
        status: { $in: ACTIVE_CALL_STATUSES },
        $or: [{ creditReservationHeld: { $gt: 0 } }, { attemptChargedAt: { $ne: null } }],
      })
        .select("_id status creditReservationHeld attemptChargedAt toNumber phoneNumber createdAt")
        .sort({ createdAt: -1 })
        .limit(20)
        .lean(),
      computeProjectedUserBalance(userId).catch(() => null),
    ]);

    const activeCallReservations = activeCalls.map((c) => ({
      callId: String(c._id),
      status: c.status,
      heldCredits: Number(c.creditReservationHeld || 0),
      attemptCharged: Boolean(c.attemptChargedAt),
      destination: c.toNumber || c.phoneNumber || null,
      createdAt: c.createdAt,
    }));

    // Legacy Stripe cash wallet (optional separate balance)
    let legacyWallet = await Wallet.findOne({ userId }).lean();
    if (!legacyWallet) {
      legacyWallet = { balance: 0 };
    }

    console.log("[CALL CREDIT] wallet_snapshot", {
      userId: String(userId),
      remainingCredits,
      reservedCredits,
      availableCredits,
      activeReservations: activeCallReservations.length,
    });

    // Basic/Super are marketed as unlimited: never expose the internal minute allowance as credits.
    const hideCaps = Boolean(resolveDialerPlanKey(latestSub));
    res.json({
      success: true,
      authority: "subscription",
      subscriptionId: String(latestSub._id),
      planName: latestSub.planName || latestSub.planType || null,
      ...(hideCaps ? {} : {
      balance: remainingCredits,
      remainingCredits,
      reservedCredits,
      availableCredits,
      projectedAvailableCredits: projection?.projectedAvailableCredits ?? availableCredits,
      }),
      lastChargeAt: lastLedger?.createdAt || null,
      lastChargeType: lastLedger?.type || null,
      activeCallReservations,
      legacyCashBalance: Number(legacyWallet.balance || 0),
    });
  } catch (err) {
    console.error("[CALL ERROR] GET /api/wallet", err?.stack || err);
    res.status(500).json({ success: false, error: "Failed to load wallet" });
  }
});

/**
 * GET /api/wallet/timeline
 * Customer credit usage timeline (grants + deductions with human labels).
 */
router.get("/timeline", async (req, res) => {
  try {
    const page = Number(req.query.page) || 1;
    const pageSize = Number(req.query.pageSize) || 30;
    const result = await getCustomerCreditTimeline(req.userId, { page, pageSize });
    if (!result.ok) {
      return res.status(400).json({ success: false, error: result.error });
    }
    res.json({ success: true, ...result });
  } catch (err) {
    console.error("[CALL ERROR] GET /api/wallet/timeline", err?.stack || err);
    res.status(500).json({ success: false, error: "Failed to load credit timeline" });
  }
});

router.get("/transactions", async (_req, res) => {
  res.json({ success: true, transactions: [] });
});

/**
 * POST /api/wallet/topup — DISABLED.
 * This previously credited Wallet.balance with the client-supplied amount and no
 * payment verification (free-credit exploit for any authenticated user).
 * Real purchases go through Stripe checkout + webhook.
 */
router.post("/topup", async (_req, res) => {
  return res.status(410).json({
    success: false,
    error: "Wallet top-up is no longer available. Purchase credits from the Billing page.",
  });
});

export default router;
