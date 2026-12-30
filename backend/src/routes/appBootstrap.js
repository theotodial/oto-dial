import express from "express";
import { resolveDialerPlanKey } from "../config/dialerPlans.js";
import User from "../models/User.js";
import Plan from "../models/Plan.js";
import { getLatestSubscription } from "../services/subscriptionService.js";
import { getCanonicalUsage } from "../services/usage/getCanonicalUsage.js";
import { getLatestSubscriptionCreditSnapshot } from "../services/creditLedgerService.js";
import { isUnlimitedSubscription } from "../services/unlimitedUsageService.js";
import { getSubscriptionUsageDisplayFlags } from "../utils/subscriptionDisplayFlags.js";
import { normalizeFeatures } from "../utils/userFeatures.js";

const router = express.Router();

function emptyUsage() {
  return {
    smsUsed: 0,
    minutesUsed: 0,
    smsRemaining: 0,
    minutesRemaining: 0,
    smsLimit: 0,
    minutesLimit: 0,
    isSmsEnabled: false,
    isCallEnabled: false,
  };
}

router.get("/bootstrap", async (req, res) => {
  try {
    const userId = req.userId || req.user?._id;
    console.log("[bootstrap] START", {
      userId: String(userId || ""),
    });

    // OTO DIAL team member: own profile, the owner's account (plan, features, call countries).
    const actorId = req.teamMember && req.actorUserId ? req.actorUserId : null;
    const teamMemberMapped = Boolean(actorId && String(actorId) !== String(userId));
    const PROFILE_FIELDS = "_id name firstName lastName email profilePicture createdAt isEmailVerified features preferences mode allowedCallCountries identityVerification.status";
    const [accountDoc, latestSubRaw, actorDoc] = await Promise.all([
      User.findById(userId).select(PROFILE_FIELDS).lean(),
      req.teamMember && !teamMemberMapped ? Promise.resolve(null) : getLatestSubscription(userId),
      teamMemberMapped ? User.findById(actorId).select(PROFILE_FIELDS).lean() : Promise.resolve(null),
    ]);
    const latestSub = latestSubRaw;
    const userDoc = teamMemberMapped && actorDoc
      ? {
          ...accountDoc,
          _id: actorDoc._id,
          name: actorDoc.name,
          firstName: actorDoc.firstName,
          lastName: actorDoc.lastName,
          email: actorDoc.email,
          profilePicture: actorDoc.profilePicture,
          createdAt: actorDoc.createdAt,
          isEmailVerified: actorDoc.isEmailVerified,
        }
      : accountDoc;

    let planLean = null;
    if (latestSub?.planId) {
      planLean = await Plan.findById(latestSub.planId).select("smsCampaignPlan voiceCallsEnabled").lean();
    }

    const user = userDoc
      ? {
          _id: userDoc._id,
          id: userDoc._id,
          name: userDoc.name || "",
          firstName: userDoc.firstName || "",
          lastName: userDoc.lastName || "",
          email: userDoc.email,
          profilePicture: userDoc.profilePicture || null,
          createdAt: userDoc.createdAt || null,
          isEmailVerified: userDoc.isEmailVerified !== false,
          features: normalizeFeatures(userDoc),
          preferences: {
            campaignMode: userDoc.preferences?.campaignMode === "pro" ? "pro" : "lite",
          },
          mode: userDoc.mode === "campaign" ? "campaign" : "voice",
          allowedCallCountries: Array.isArray(userDoc.allowedCallCountries)
            ? userDoc.allowedCallCountries
            : [],
          identityVerificationStatus:
            userDoc.identityVerification?.status || "not_submitted",
          isIdentityVerified: userDoc.identityVerification?.status === "approved",
          team: req.teamMember
            ? {
                role: "member",
                active: teamMemberMapped,
                accountOwnerId: teamMemberMapped ? String(userId) : null,
                accountOwnerName: teamMemberMapped ? accountDoc?.name || accountDoc?.firstName || "" : "",
              }
            : { role: "owner", active: true },
        }
      : null;

    let subscription = null;
    let usage = emptyUsage();

    if (latestSub) {
      const [canonical, creditSnapshot] = await Promise.all([
        getCanonicalUsage(userId, latestSub),
        getLatestSubscriptionCreditSnapshot(userId),
      ]);
      const rawLimits = latestSub.limits || {};
      const isManuallyEnabled =
        Number(rawLimits.smsTotal ?? 0) > 0 ||
        Number(rawLimits.minutesTotal ?? 0) > 0;
      const uiFlags = getSubscriptionUsageDisplayFlags(latestSub);

      const dialerFairUsePlan = Boolean(resolveDialerPlanKey(latestSub));
      const bootstrapLimits = (() => {
        if (!dialerFairUsePlan || !latestSub.limits) return latestSub.limits ?? null;
        const lim = typeof latestSub.limits.toObject === "function" ? latestSub.limits.toObject() : { ...latestSub.limits };
        delete lim.minutesTotal;
        delete lim.creditsTotal;
        return lim;
      })();
      subscription = {
        id: latestSub._id,
        status: latestSub.status,
        planName:
          latestSub.planName ?? latestSub.planType ?? latestSub.planKey ?? null,
        limits: bootstrapLimits,
        hasSubscription: true,
        isActive: latestSub.status === "active",
        isManuallyEnabled,
        showUsage: true,
        planType: latestSub.planType ?? null,
        displayUnlimited: Boolean(latestSub.displayUnlimited),
        isUnlimited: Boolean(isUnlimitedSubscription(latestSub)),
        unlimitedMinutesDisplay: uiFlags.unlimitedMinutesDisplay,
        unlimitedSmsDisplay: uiFlags.unlimitedSmsDisplay,
        voiceCallsEnabled:
          latestSub.voiceCallsEnabled !== undefined && latestSub.voiceCallsEnabled !== null
            ? latestSub.voiceCallsEnabled
            : planLean?.voiceCallsEnabled !== false,
        smsCampaignPlan: Boolean(latestSub.smsCampaignPlan || planLean?.smsCampaignPlan),
      };

      usage = {
        smsUsed: canonical.smsUsed,
        minutesUsed: canonical.minutesUsed,
        smsRemaining: canonical.smsRemaining,
        minutesRemaining: dialerFairUsePlan ? null : canonical.minutesRemaining,
        creditsRemaining: dialerFairUsePlan ? null : Number(
          creditSnapshot?.remainingCredits ??
            latestSub.remainingCredits ??
            latestSub.telecomCredits ??
            0
        ),
        telecomCredits: dialerFairUsePlan ? null : Number(
          creditSnapshot?.telecomCredits ??
            latestSub.telecomCredits ??
            latestSub.monthlyCreditsLimit ??
            latestSub.limits?.creditsTotal ??
            latestSub.limits?.minutesTotal ??
            0
        ),
        reservedCredits: Number(
          creditSnapshot?.reservedCredits ?? latestSub.reservedCredits ?? 0
        ),
        totalCreditsUsed: Number(
          creditSnapshot?.totalCreditsUsed ?? latestSub.totalCreditsUsed ?? 0
        ),
        smsLimit: canonical.smsLimit,
        minutesLimit: dialerFairUsePlan ? null : canonical.minutesLimit,
        creditsLimit: dialerFairUsePlan ? null : Number(
          latestSub.monthlyCreditsLimit ??
            latestSub.limits?.creditsTotal ??
            latestSub.limits?.minutesTotal ??
            canonical.minutesLimit ??
            0
        ),
        isSmsEnabled: canonical.isSmsEnabled,
        isCallEnabled: canonical.isCallEnabled,
      };

      console.log("[FINAL USAGE CHECK]", {
        userId: String(userId || ""),
        subscriptionId: String(latestSub._id),
        status: latestSub.status,
        smsUsed: usage.smsUsed,
        minutesUsed: usage.minutesUsed,
        smsRemaining: usage.smsRemaining,
        minutesRemaining: usage.minutesRemaining,
      });
    }

    return res.json({
      success: true,
      user,
      subscription,
      usage,
    });
  } catch (err) {
    console.error("GET /api/app/bootstrap error:", err);
    return res.status(500).json({
      success: false,
      error: "Failed to load bootstrap state",
    });
  }
});

export default router;
