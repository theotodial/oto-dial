/**
 * Admin: OTO DIAL fair-use guardrails (SDC review, pause/unpause, wallet adjustments, usage).
 * Mounted at /api/admin/dialer-guardrails (authenticateUser + requireAdmin).
 */
import express from "express";
import mongoose from "mongoose";
import { listGuardrailUsers, markSdcReviewed, runSdcSweep, setDialerPause, SDC_RULES } from "../../services/dialerSdcService.js";
import { creditWallet, debitWallet, getWalletSummary, listWalletLedger } from "../../services/dialerWalletService.js";
import { getUsageSnapshot, invalidateFairUseCache } from "../../services/dialerFairUseService.js";
import { usdToMills } from "../../config/dialerPlans.js";

const router = express.Router();
const isOid = (v) => mongoose.Types.ObjectId.isValid(String(v || ""));
const adminId = (req) => String(req.adminId || req.userId || "");

router.get("/", async (req, res) => {
  try {
    const users = await listGuardrailUsers();
    res.json({ success: true, rules: SDC_RULES, users });
  } catch (err) {
    console.error("[admin dialer guardrails] list failed", err?.message || err);
    res.status(500).json({ success: false, error: "Failed to load guardrails" });
  }
});

router.post("/sdc-sweep", async (req, res) => {
  try {
    const out = await runSdcSweep({ notify: false });
    res.json({ success: true, ...out });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Sweep failed" });
  }
});

router.get("/users/:userId", async (req, res) => {
  if (!isOid(req.params.userId)) return res.status(400).json({ success: false, error: "Invalid user id" });
  const [usage, wallet, ledger] = await Promise.all([
    getUsageSnapshot(req.params.userId),
    getWalletSummary(req.params.userId),
    listWalletLedger(req.params.userId, { limit: 50 }),
  ]);
  res.json({ success: true, usage, wallet, ledger });
});

router.post("/users/:userId/pause", async (req, res) => {
  if (!isOid(req.params.userId)) return res.status(400).json({ success: false, error: "Invalid user id" });
  const paused = req.body?.paused !== false;
  await setDialerPause(req.params.userId, { paused, reason: String(req.body?.reason || "").slice(0, 300), adminId: adminId(req) });
  invalidateFairUseCache(req.params.userId);
  res.json({ success: true, paused });
});

router.post("/users/:userId/review", async (req, res) => {
  if (!isOid(req.params.userId)) return res.status(400).json({ success: false, error: "Invalid user id" });
  await markSdcReviewed(req.params.userId, { adminId: adminId(req) });
  res.json({ success: true });
});

/** Manual wallet adjustment. body: { amountUsd (+credit / -debit), reason, requestId } */
router.post("/users/:userId/wallet-adjust", async (req, res) => {
  if (!isOid(req.params.userId)) return res.status(400).json({ success: false, error: "Invalid user id" });
  const amountUsd = Number(req.body?.amountUsd);
  const reason = String(req.body?.reason || "").trim().slice(0, 300);
  const requestId = String(req.body?.requestId || "").trim();
  if (!Number.isFinite(amountUsd) || amountUsd === 0 || Math.abs(amountUsd) > 1000) {
    return res.status(400).json({ success: false, error: "amountUsd must be non-zero and at most $1,000" });
  }
  if (!reason || !requestId) return res.status(400).json({ success: false, error: "reason and requestId are required" });
  const key = `admin:${requestId}`;
  const common = { userId: req.params.userId, idempotencyKey: key, type: "admin_adjust", description: reason, actorUserId: adminId(req) || null, meta: { adminId: adminId(req) } };
  const out = amountUsd > 0
    ? await creditWallet({ ...common, amountMills: usdToMills(amountUsd) })
    : await debitWallet({ ...common, amountMills: usdToMills(-amountUsd), allowPartial: false });
  invalidateFairUseCache(req.params.userId);
  res.status(out.ok ? 200 : 409).json({ success: out.ok, ...out });
});

export default router;
