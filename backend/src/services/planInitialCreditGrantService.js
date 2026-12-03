/**
 * M4 corrective — plan initial telecom credits for trial / affiliate flows.
 * Grants go through applyBillingEvent only (never snapshot wallet seeding).
 */
import mongoose from "mongoose";
import User from "../models/User.js";
import Subscription from "../models/Subscription.js";
import Plan from "../models/Plan.js";
import {
  applyPlanSnapshotToSubscription,
  getPlanInitialCredits,
} from "./subscriptionPlanSnapshotService.js";
import { applyBillingEvent } from "./billingEnforcementGateway.js";
import { getServerDayKey } from "./unlimitedUsageService.js";
import { applyUserEntitlementsForPlan } from "./userPlanEntitlementsService.js";

export function trialCreditGrantIdempotencyKey(subscriptionId) {
  return `trial:credit-grant:${String(subscriptionId)}`.slice(0, 200);
}

/**
 * AC-031: stable per (user, plan) — re-assign must not mint a fresh credit pack
 * via a new subscription ObjectId each time.
 */
export function affiliateCreditGrantIdempotencyKey(userId, planId) {
  return `affiliate:credit-grant:user:${String(userId)}:plan:${String(planId)}`.slice(
    0,
    200
  );
}

export async function withBillingMongoTransaction(outerSession, work) {
  if (outerSession) {
    return work(outerSession);
  }
  if (mongoose.connection.readyState !== 1) {
    const err = new Error(
      "MongoDB is not connected; plan credit grants require a transaction"
    );
    err.code = "BILLING_MONGO_NOT_CONNECTED";
    throw err;
  }
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(() => work(session));
  } finally {
    await session.endSession().catch(() => {});
  }
}

/**
 * Grant getPlanInitialCredits(plan) via applyBillingEvent inside an existing session.
 * Caller must create/update Subscription with remainingCredits/telecomCredits at 0 first.
 */
export async function grantPlanInitialCreditsViaGateway({
  userId,
  subscription,
  plan,
  idempotencyKey,
  reason,
  type = "subscription_credit_grant",
  metadata = {},
  session,
  billingApply = applyBillingEvent,
  sourceService = "planInitialCreditGrantService",
}) {
  if (!session) {
    const err = new Error("plan_initial_credit_grant_requires_session");
    err.code = "BILLING_SESSION_REQUIRED";
    throw err;
  }

  const amount = getPlanInitialCredits(plan);
  if (amount <= 0) {
    return {
      granted: false,
      amount: 0,
      balanceBefore: Number(subscription?.remainingCredits || 0),
      balanceAfter: Number(subscription?.remainingCredits || 0),
      idempotencyKey: null,
      ledger: null,
      duplicate: false,
    };
  }

  const balanceBefore = Number(subscription?.remainingCredits || 0);
  const result = await billingApply({
    userId,
    amount,
    type,
    reason,
    metadata: {
      ...metadata,
      planId: plan?._id ? String(plan._id) : null,
      subscriptionId: subscription?._id ? String(subscription._id) : null,
      targetCredits: amount,
    },
    idempotencyKey,
    allowNegative: true,
    sourceService,
    session,
  });

  if (!result?.ok) {
    const err = new Error(`plan_initial_credit_grant_failed:${result?.code || "unknown"}`);
    err.code = result?.code || "PLAN_INITIAL_CREDIT_GRANT_FAILED";
    throw err;
  }

  const fresh = await Subscription.findById(subscription._id).session(session);
  const balanceAfter = Number(fresh?.remainingCredits ?? balanceBefore + amount);

  return {
    granted: !result.duplicate,
    duplicate: Boolean(result.duplicate),
    amount,
    balanceBefore,
    balanceAfter,
    idempotencyKey,
    ledger: result.ledger || null,
  };
}

/**
 * Admin set-trial: cancel priors, create trial sub at zero wallet, grant via gateway once.
 */
export async function performAdminSetTrialSubscription({
  userId,
  trialDays = 7,
  session: outerSession = null,
  billingApply = applyBillingEvent,
}) {
  if (!userId) {
    return { ok: false, status: 400, error: "userId is required" };
  }

  const user = await User.findById(userId);
  if (!user) {
    return { ok: false, status: 404, error: "User not found" };
  }

  let trialPlan = await Plan.findOne({ name: "Trial" });
  if (!trialPlan) {
    trialPlan = await Plan.create({
      type: "trial",
      name: "Trial",
      planName: "Trial",
      price: 0,
      limits: {
        minutesTotal: 100,
        smsTotal: 50,
        numbersTotal: 1,
      },
    });
  }

  const days = Math.max(1, Number(trialDays) || 7);
  const now = new Date();
  const periodEnd = new Date(now);
  periodEnd.setDate(periodEnd.getDate() + days);

  let createdSubscription = null;
  let grantInfo = null;

  await withBillingMongoTransaction(outerSession, async (session) => {
    await Subscription.updateMany(
      { userId },
      { $set: { status: "cancelled" } },
      { session }
    );

    const [created] = await Subscription.create(
      [
        {
          userId,
          planId: trialPlan._id,
          planKey: trialPlan.name,
          planName: trialPlan.planName || trialPlan.name,
          status: "active",
          periodStart: now,
          periodEnd,
          usage: { minutesUsed: 0, smsUsed: 0 },
          limits: {
            minutesTotal: Number(trialPlan?.limits?.minutesTotal || 0),
            smsTotal: Number(trialPlan?.limits?.smsTotal || 0),
            numbersTotal: Number(trialPlan?.limits?.numbersTotal || 1),
          },
          addons: { minutes: 0, sms: 0 },
          remainingCredits: 0,
          telecomCredits: 0,
          reservedCredits: 0,
          totalCreditsUsed: 0,
          lifetimeCreditsPurchased: 0,
          ratePerMinute: 0.0065,
          usageWindowDateKey: getServerDayKey(),
        },
      ],
      { session }
    );

    applyPlanSnapshotToSubscription(created, trialPlan);
    await created.save({ session });

    const idempotencyKey = trialCreditGrantIdempotencyKey(created._id);
    grantInfo = await grantPlanInitialCreditsViaGateway({
      userId,
      subscription: created,
      plan: trialPlan,
      idempotencyKey,
      reason: "admin_trial_plan_grant",
      type: "subscription_credit_grant",
      metadata: { flow: "admin_set_trial", trialDays: days },
      session,
      billingApply,
      sourceService: "planInitialCreditGrantService.setTrial",
    });

    await User.findByIdAndUpdate(
      userId,
      {
        $set: {
          activeSubscriptionId: created._id,
          currentPlanId: trialPlan._id,
          lastSubscriptionSyncAt: new Date(),
        },
        $unset: {
          subscriptionActive: "",
          currentSubscriptionLimits: "",
          plan: "",
          minutesUsed: "",
          smsUsed: "",
        },
      },
      { session }
    );

    createdSubscription = await Subscription.findById(created._id).session(session);
  });

  // Derived User.features cache only — not authoritative SMS/minutes entitlements.
  await applyUserEntitlementsForPlan(userId, trialPlan).catch(() => {});

  return {
    ok: true,
    subscription: createdSubscription,
    grant: grantInfo,
    expiresAt: periodEnd,
    trialDays: days,
  };
}

/**
 * Admin affiliate unlimited assignment with transactional plan credit grant.
 * @param {object} params.markReferralPaid — injectable; must accept { userId, subscriptionId, session }
 */
export async function performAffiliateUnlimitedAssignment({
  user,
  plan,
  affiliateId = null,
  session: outerSession = null,
  billingApply = applyBillingEvent,
  markReferralPaid = null,
}) {
  if (!user?._id || !plan?._id) {
    return { ok: false, status: 400, error: "user_and_plan_required" };
  }

  const now = new Date();
  const periodEnd = new Date(now);
  periodEnd.setMonth(periodEnd.getMonth() + 1);

  let createdSubscription = null;
  let grantInfo = null;

  await withBillingMongoTransaction(outerSession, async (session) => {
    await Subscription.updateMany(
      { userId: user._id, status: { $in: ["active", "pending_activation"] } },
      { $set: { status: "cancelled" } },
      { session }
    );

    // AC-031: complimentary admin grant — do not attach Stripe price ids
    // (avoids unpaid "active" Stripe-billable entitlement; checkout path remains paid).
    const [created] = await Subscription.create(
      [
        {
          userId: user._id,
          planId: plan._id,
          stripePriceId: null,
          stripeSubscriptionId: null,
          planName: plan.name,
          planKey: plan.type,
          status: "active",
          periodStart: now,
          periodEnd,
          usage: { minutesUsed: 0, smsUsed: 0 },
          limits: {
            minutesTotal: plan.limits?.minutesTotal || 0,
            smsTotal: plan.limits?.smsTotal || 0,
            numbersTotal: plan.limits?.numbersTotal || 1,
          },
          addons: { minutes: 0, sms: 0 },
          remainingCredits: 0,
          telecomCredits: 0,
          reservedCredits: 0,
          totalCreditsUsed: 0,
          lifetimeCreditsPurchased: 0,
          hardStop: true,
          ratePerMinute: 0.0065,
          usageWindowDateKey: getServerDayKey(),
        },
      ],
      { session }
    );

    applyPlanSnapshotToSubscription(created, plan);
    // Keep complimentary — snapshot must not reintroduce Stripe price from plan catalog.
    created.stripePriceId = null;
    created.stripeSubscriptionId = null;
    await created.save({ session });

    const idempotencyKey = affiliateCreditGrantIdempotencyKey(user._id, plan._id);
    grantInfo = await grantPlanInitialCreditsViaGateway({
      userId: user._id,
      subscription: created,
      plan,
      idempotencyKey,
      reason: "affiliate_unlimited_plan_grant",
      type: "subscription_credit_grant",
      metadata: {
        flow: "affiliate_assign_unlimited",
        complimentary: true,
        affiliateId: affiliateId ? String(affiliateId) : null,
      },
      session,
      billingApply,
      sourceService: "planInitialCreditGrantService.affiliateUnlimited",
    });

    await User.findByIdAndUpdate(
      user._id,
      {
        $set: {
          activeSubscriptionId: created._id,
          currentPlanId: plan._id,
          lastSubscriptionSyncAt: new Date(),
        },
        $unset: {
          subscriptionActive: "",
          currentSubscriptionLimits: "",
          plan: "",
          minutesUsed: "",
          smsUsed: "",
        },
      },
      { session }
    );

    if (typeof markReferralPaid === "function") {
      await markReferralPaid({
        userId: user._id,
        subscriptionId: created._id,
        session,
      });
    }

    createdSubscription = await Subscription.findById(created._id).session(session);
  });

  await applyUserEntitlementsForPlan(user._id, plan).catch(() => {});

  return {
    ok: true,
    subscription: createdSubscription,
    grant: grantInfo,
  };
}
