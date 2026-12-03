import express from "express";
import User from "../models/User.js";
import { getActiveCustomPackage } from "../services/customPackageService.js";
import {
  buildEffectiveUsage,
  computeUserActivityUsage,
  getComputedUsageSnapshot,
  loadLatestSubscriptionDocument,
  loadUserSubscription,
} from "../services/subscriptionService.js";

const router = express.Router();

/**
 * TENANT ISOLATION: debug snapshots expose email, plan and usage. Only the user themself
 * or an active admin may read another user's snapshot.
 */
async function requireSelfOrAdmin(req, res, next) {
  try {
    const target = String(req.params.userId || "");
    if (target && req.userId && target === String(req.userId)) return next();
    const me = req.user?._id ? req.user : await User.findById(req.userId).select("role status").lean();
    if (me && me.role === "admin" && me.status === "active") return next();
    console.warn("[TENANT SECURITY] debug route cross-user access denied", {
      userId: req.userId ? String(req.userId) : null,
      target,
      path: req.originalUrl,
    });
    return res.status(403).json({ success: false, error: "Forbidden" });
  } catch {
    return res.status(403).json({ success: false, error: "Forbidden" });
  }
}

router.param("userId", (req, res, next) => requireSelfOrAdmin(req, res, next));

router.get("/subscription/:userId", async (req, res) => {
  try {
    const { userId } = req.params;

    const [user, subscription, customPackage, activityUsage, resolvedSubscription] =
      await Promise.all([
        User.findById(userId)
          .select("_id email name status activeSubscriptionId currentPlanId")
          .lean(),
        loadLatestSubscriptionDocument(userId),
        getActiveCustomPackage(userId),
        computeUserActivityUsage(userId),
        loadUserSubscription(userId),
      ]);

    const usage = buildEffectiveUsage({
      subscription: resolvedSubscription,
      customPackage,
      activityUsage,
    });

    return res.json({
      success: true,
      user,
      subscription,
      customPackage,
      smsUsed: activityUsage.smsUsed,
      minutesUsed: activityUsage.minutesUsed,
      smsRemaining: usage.smsRemaining,
      minutesRemaining: usage.minutesRemaining,
      resolvedSubscription,
    });
  } catch (err) {
    console.error("Debug subscription error:", err);
    return res.status(500).json({
      success: false,
      error: "Failed to load debug subscription snapshot",
    });
  }
});

router.get("/user-usage/:userId", async (req, res) => {
  try {
    const { userId } = req.params;
    const snapshot = await getComputedUsageSnapshot(userId);
    return res.json({
      success: true,
      ...snapshot,
    });
  } catch (err) {
    console.error("Debug user-usage error:", err);
    return res.status(500).json({
      success: false,
      error: "Failed to load user usage snapshot",
    });
  }
});

export default router;
