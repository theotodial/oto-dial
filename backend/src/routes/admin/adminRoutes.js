import express from "express";
import User from "../../models/User.js";
import Call from "../../models/Call.js";
import Subscription from "../../models/Subscription.js";
import requireAdmin from "../../middleware/requireAdmin.js";
import statsRoutes from "./statsRoutes.js";
import adminAnalytics from "./adminAnalytics.js";
import adminAnalyticsEnhanced from "./adminAnalyticsEnhanced.js";
import adminProfitability from "./adminProfitability.js";
import adminBillingReplay from "./adminBillingReplay.js";
import adminCreditReconciliation from "./adminCreditReconciliation.js";
import adminEconomicTimeline from "./adminEconomicTimeline.js";
import adminEconomicForensics from "./adminEconomicForensics.js";
import adminTelecomForensics from "./adminTelecomForensics.js";
import adminWebhookLatency from "./adminWebhookLatency.js";
import adminPerformanceHealth from "./adminPerformanceHealth.js";
import adminPressureForensics from "./adminPressureForensics.js";
import adminChaosForensics from "./adminChaosForensics.js";
import adminLiveBillingHealth from "./adminLiveBillingHealth.js";
import adminUsers from "./adminUsers.js";
import adminActions from "./adminActions.js";
import adminProductRoutes from "./adminProductRoutes.js";
import adminCalls from "./adminCalls.js";
import adminSms from "./adminSms.js";
import adminSmsApproval from "./adminSmsApproval.js";
import adminNumbers from "./adminNumbers.js";
import adminDialerGuardrails from "./adminDialerGuardrails.js";
import adminSupport from "./adminSupport.js";
import adminAnalyticsTimeSeries from "./adminAnalyticsTimeSeries.js";
import adminAnalyticsTimeSeriesEnhanced from "./adminAnalyticsTimeSeriesEnhanced.js";
import adminUserCosts from "./adminUserCosts.js";
import adminUsersUpdate from "./adminUsersUpdate.js";
import adminTeam from "./adminTeam.js";
import adminSubscriptionRepair from "./adminSubscriptionRepair.js";
import adminSubscriptionAudit from "./adminSubscriptionAudit.js";
import adminActivationFailures from "./adminActivationFailures.js";
import adminAffiliates from "./adminAffiliates.js";
import adminNotifications from "./adminNotifications.js";
import Plan from "../../models/Plan.js";
import adminSite from "./adminSite.js";
import adminSystemHealth from "./adminSystemHealth.js";
import adminLiveActivity from "./adminLiveActivity.js";
import adminTelnyx from "./adminTelnyx.js";
import adminStripe from "./adminStripe.js";
import otoAgentsRoutes from "../../modules/otoAgents/index.js";

const router = express.Router();

// Admin stats (legacy)
router.use("/stats", statsRoutes);

// Analytics dashboard
router.use("/analytics", adminAnalytics);
router.use("/analytics/enhanced", adminAnalyticsEnhanced);
router.use("/analytics/profitability", adminProfitability);
router.use("/analytics/billing", adminBillingReplay);
router.use("/analytics/billing", adminCreditReconciliation);
router.use("/analytics", adminEconomicTimeline);
router.use("/analytics/economic-forensics", adminEconomicForensics);
router.use("/analytics/telecom-forensics", adminTelecomForensics);
router.use("/analytics/webhook-latency", adminWebhookLatency);
router.use("/analytics", adminPerformanceHealth);
router.use("/analytics", adminPressureForensics);
router.use("/analytics", adminChaosForensics);
router.use("/analytics", adminLiveBillingHealth);
router.use("/analytics/time-series", adminAnalyticsTimeSeries);
router.use("/analytics/time-series/enhanced", adminAnalyticsTimeSeriesEnhanced);

// Users management
router.use("/users", adminUsers);
router.use("/users", adminUserCosts);
router.use("/users", adminUsersUpdate);

// Admin actions (subscription, telnyx controls)
router.use("/actions", adminActions);
router.use("/", adminProductRoutes);
router.use("/system-health", adminSystemHealth);
router.use("/live-activity", adminLiveActivity);
router.use("/telnyx", adminTelnyx);
router.use("/stripe", adminStripe);
router.use("/oto-agents", otoAgentsRoutes);

// Drill-down pages
router.use("/calls", adminCalls);
router.use("/sms/approval", adminSmsApproval);
router.use("/sms", adminSms);
router.use("/numbers", adminNumbers);
router.use("/support", adminSupport);
router.use("/dialer-guardrails", adminDialerGuardrails);

// Admin team management
router.use("/team", adminTeam);

// Site builder / seo / env manager
router.use("/site", adminSite);

// Affiliate management and admin notifications
router.use("/", adminAffiliates);
router.use("/", adminNotifications);

// Subscription repair and audit
router.use("/subscriptions", adminSubscriptionRepair);
router.use("/subscriptions", adminSubscriptionAudit);
router.use("/subscriptions", adminActivationFailures);

/**
 * GET /api/admin/plans
 * Get all available subscription plans
 */
router.get("/plans", requireAdmin, async (req, res) => {
  try {
    const plans = await Plan.find().sort({ price: 1 });
    res.json({
      success: true,
      plans
    });
  } catch (err) {
    console.error("Admin plans error:", err);
    res.status(500).json({
      success: false,
      error: "Failed to fetch plans"
    });
  }
});

/**
 * GET /api/admin/usage
 * Uses Subscription collection as single source of truth
 */
router.get("/usage", requireAdmin, async (req, res) => {
  try {
    const users = await User.find();
    
    // Aggregate usage from Subscription (single source of truth)
    const subscriptions = await Subscription.find({ status: "active" });
    
    let totalSeconds = 0;
    let totalSms = 0;

    subscriptions.forEach(sub => {
      // minutesUsed field stores SECONDS internally
      const secondsUsed = sub.usage?.minutesUsed || 0;
      totalSeconds += secondsUsed;
      totalSms += sub.usage?.smsUsed || 0;
    });

    // Convert seconds to minutes for display (with decimals)
    const totalMinutes = totalSeconds / 60;

    res.json({
      success: true,
      totals: {
        totalUsers: users.length,
        totalActiveSubscriptions: subscriptions.length,
        minutesUsed: parseFloat(totalMinutes.toFixed(2)),
        smsUsed: totalSms
      }
    });
  } catch (err) {
    console.error("Admin usage error:", err);
    res.status(500).json({
      success: false,
      error: "Failed to fetch usage data"
    });
  }
});

export default router;
