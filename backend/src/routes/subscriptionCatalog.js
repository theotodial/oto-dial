import express from "express";
import Plan from "../models/Plan.js";
import AddonPlan from "../models/AddonPlan.js";
import {
  areAddonsPurchasable,
  isTemporarilyUnavailablePlan,
} from "../config/catalogAvailability.js";
import { isComingSoonPlan } from "../config/planCatalogPolicy.js";
import {
  DIALER_EXTRA_SEAT,
  DIALER_RATES,
  WALLET_TOPUP_AMOUNTS_USD,
  computeEffectiveLimits,
  getExtraSeatPriceId,
  millsToUsd,
  resolveDialerPlanKey,
} from "../config/dialerPlans.js";

/**
 * Public catalog routes (no auth) — mounted before protected /api/subscription
 */
const router = express.Router();

router.get("/plans", async (req, res) => {
  try {
    const plans = await Plan.find({
      active: true,
      adminOnly: { $ne: true }
    })
      .sort({ price: 1 })
      .select("-__v");
    // OTO DIAL sells Basic and Super only.
    const dialerPlans = plans.filter((plan) => resolveDialerPlanKey(plan));
    res.json({
      success: true,
      extras: {
        extraNumberUsdPerMonth: millsToUsd(DIALER_RATES.extraNumberMillsPerMonth),
        smsUsdPerSegment: millsToUsd(DIALER_RATES.smsMillsPerSegment),
        walletTopupsUsd: WALLET_TOPUP_AMOUNTS_USD,
        extraSeat: {
          name: "Extra Team User + Concurrent Line",
          usdPerMonth: DIALER_EXTRA_SEAT.priceUsd,
          users: DIALER_EXTRA_SEAT.usersPerSeat,
          concurrentCalls: DIALER_EXTRA_SEAT.concurrentPerSeat,
          plans: ["super"],
          available: Boolean(getExtraSeatPriceId()),
        },
      },
      plans: dialerPlans.map((plan) => {
        const key = resolveDialerPlanKey(plan);
        const eff = computeEffectiveLimits(key, 0);
        // Basic/Super are marketed as unlimited: internal minute/daily caps are not exposed to users.
        const stripLimits = (lim) => {
          if (!key || !lim) return lim;
          const { minutesTotal, creditsTotal, ...rest } = lim.toObject ? lim.toObject() : lim;
          return rest;
        };
        const publicEff = eff ? (({ monthlyFairUseMinutes, dailyOutboundCallCap, rates, ...rest }) => ({
          ...rest,
          ...(rates ? { rates: (({ voiceOverageUsdPerMinute, ...rr }) => rr)(rates) } : {}),
        }))(eff) : eff;
        return {
        _id: plan._id,
        name: plan.name,
        planName: plan.planName || null,
        type: plan.type || null,
        displayUnlimited: Boolean(plan.displayUnlimited),
        price: plan.price,
        currency: plan.currency,
        limits: stripLimits(plan.limits),
        creditsIncluded: key ? null : Number(
          plan.limits?.creditsTotal ?? plan.monthlyCreditsLimit ?? plan.limits?.minutesTotal ?? 0
        ),
        stripeProductId: plan.stripeProductId,
        stripePriceId: plan.stripePriceId,
        smsCampaignPlan: Boolean(plan.smsCampaignPlan),
        comingSoon: isComingSoonPlan(plan),
        temporarilyUnavailable: isTemporarilyUnavailablePlan(plan),
        planKey: key,
        fairUse: publicEff,
      };
      }),
    });
  } catch (err) {
    console.error("Fetch plans error:", err);
    res.status(500).json({
      success: false,
      error: "Failed to fetch plans",
    });
  }
});

router.get("/addons", async (req, res) => {
  try {
    const addons = await AddonPlan.find({ active: true }).sort({ price: 1 }).select("-__v");
    res.json({
      success: true,
      addons: addons.map((addon) => ({
        _id: addon._id,
        name: addon.name,
        type: addon.type,
        price: addon.price,
        currency: addon.currency,
        quantity: addon.quantity,
        temporarilyUnavailable: !areAddonsPurchasable(),
      })),
    });
  } catch (err) {
    console.error("Fetch addons error:", err);
    res.status(500).json({
      success: false,
      error: "Failed to fetch add-ons",
    });
  }
});

export default router;
