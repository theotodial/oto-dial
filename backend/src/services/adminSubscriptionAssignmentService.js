/**
 * M4 — Transactional admin subscription assign / change-plan / entitlement load.
 * Telecom wallet grants go through applyBillingEvent (M3). Stripe I/O stays outside Mongo txns.
 */
import mongoose from "mongoose";
import User from "../models/User.js";
import Subscription from "../models/Subscription.js";
import Plan from "../models/Plan.js";
import {
  applyPlanSnapshotToSubscription,
  getPlanInitialCredits,
} from "./subscriptionPlanSnapshotService.js";
import {
  applyLoadedCreditsToSubscription,
  getActiveAddonAmounts,
  parseLoadedCreditsInput,
} from "./subscriptionAddonCreditService.js";
import { applyBillingEvent } from "./billingEnforcementGateway.js";
import { getServerDayKey } from "./unlimitedUsageService.js";
import { applyUserEntitlementsForPlan } from "./userPlanEntitlementsService.js";
import { getCanonicalPlanPriceId } from "../config/stripeCatalog.js";
import {
  ADMIN_AUDIT_ACTION,
  adminCreditGrantIdempotencyKey,
  assertAuditMatchesRequest,
  createAdminAuditLog,
  findAdminAuditByOperationId,
  parseAdminOperationIdentity,
} from "./adminAuditLogService.js";

const ADMIN_MANAGED_SUBSCRIPTION_STATUSES = [
  "active",
  "trialing",
  "pending_activation",
  "past_due",
  "incomplete",
];

export function parseAdminPeriodEnd(body, now = new Date()) {
  let raw = body?.periodEnd ?? body?.subscriptionPeriodEnd;
  if (typeof raw === "string") raw = raw.trim();
  const fallback = new Date(now);
  fallback.setMonth(fallback.getMonth() + 1);
  if (raw === undefined || raw === null || raw === "") return fallback;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime()) || d.getTime() <= now.getTime()) return fallback;
  return d;
}

function findAdminManagedSubscription(userId, session = null) {
  const q = Subscription.findOne({
    userId,
    status: { $in: ADMIN_MANAGED_SUBSCRIPTION_STATUSES },
  }).sort({ updatedAt: -1, createdAt: -1 });
  if (session) q.session(session);
  return q;
}

function snapshotWallet(sub) {
  return {
    remainingCredits: Number(sub?.remainingCredits || 0),
    telecomCredits: Number(sub?.telecomCredits || 0),
    status: sub?.status || null,
    planId: sub?.planId ? String(sub.planId) : null,
    addons: {
      sms: Number(sub?.addons?.sms || 0),
      minutes: Number(sub?.addons?.minutes || 0),
    },
    addonsSmsExpiry: sub?.addonsSmsExpiry || null,
    addonsMinutesExpiry: sub?.addonsMinutesExpiry || null,
  };
}

async function withMongoTransaction(outerSession, work) {
  if (outerSession) {
    return work(outerSession);
  }
  if (mongoose.connection.readyState !== 1) {
    const err = new Error("MongoDB is not connected; admin subscription mutations require a transaction");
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
 * Grant plan initial credits when business rules require a seed/refill.
 * @param {"assign"|"change_plan"} mode
 */
async function grantPlanCreditsInSession({
  userId,
  subscription,
  plan,
  mode,
  operationId,
  session,
  billingApply = applyBillingEvent,
}) {
  const target = getPlanInitialCredits(plan);
  const current = Number.isFinite(Number(subscription.remainingCredits))
    ? Number(subscription.remainingCredits)
    : 0;

  let amount = 0;
  if (mode === "assign") {
    amount = Math.max(0, target - current);
  } else if (mode === "change_plan") {
    if (current > 0) {
      amount = 0;
    } else {
      amount = Math.max(0, target - current);
    }
  }

  if (amount <= 0) {
    return {
      granted: false,
      amount: 0,
      balanceBefore: current,
      balanceAfter: current,
      idempotencyKey: null,
      ledger: null,
    };
  }

  const idempotencyKey = adminCreditGrantIdempotencyKey(operationId);
  const result = await billingApply({
    userId,
    amount,
    type: "admin_adjustment",
    reason: mode === "assign" ? "admin_subscription_assign_grant" : "admin_subscription_change_plan_refill",
    metadata: {
      operationId,
      planId: String(plan._id),
      subscriptionId: String(subscription._id),
      mode,
      targetCredits: target,
    },
    idempotencyKey,
    allowNegative: true,
    sourceService: "adminSubscriptionAssignmentService",
    session,
  });

  if (!result?.ok) {
    const err = new Error(`admin_credit_grant_failed:${result?.code || "unknown"}`);
    err.code = result?.code || "ADMIN_CREDIT_GRANT_FAILED";
    throw err;
  }

  // Reload wallet fields from authoritative post-grant state for audit.
  const fresh = await Subscription.findById(subscription._id).session(session);
  const balanceAfter = Number(fresh?.remainingCredits ?? current + amount);

  return {
    granted: !result.duplicate,
    duplicate: Boolean(result.duplicate),
    amount,
    balanceBefore: current,
    balanceAfter,
    idempotencyKey,
    ledger: result.ledger || null,
  };
}

/**
 * Perform Stripe cancel/create outside any Mongo transaction.
 * WF-016: Stripe-configured assigns must obtain a real Stripe subscription id;
 * failures are returned to the caller — Mongo must not grant unpaid credits.
 */
export async function syncStripeForAdminAssign({
  user,
  plan,
  userId,
  planId,
  stripe,
}) {
  const effectivePlanPriceId = getCanonicalPlanPriceId(plan);
  const hasStripePlanConfig = Boolean(plan.stripeProductId && effectivePlanPriceId);
  const shouldUseStripe = Boolean(stripe && hasStripePlanConfig);
  let stripeSubscriptionId = null;
  let stripeError = null;

  if (hasStripePlanConfig && plan.stripePriceId !== effectivePlanPriceId) {
    plan.stripePriceId = effectivePlanPriceId;
    await plan.save();
  }

  if (shouldUseStripe && user.stripeCustomerId) {
    try {
      const existingSubscriptions = await stripe.subscriptions.list({
        customer: user.stripeCustomerId,
        status: "active",
      });
      for (const sub of existingSubscriptions.data) {
        await stripe.subscriptions.cancel(sub.id);
      }
      const stripeSubscription = await stripe.subscriptions.create({
        customer: user.stripeCustomerId,
        items: [{ price: effectivePlanPriceId }],
        metadata: {
          userId: userId.toString(),
          planId: planId.toString(),
          planName: plan.name,
        },
      });
      stripeSubscriptionId = stripeSubscription.id;
    } catch (stripeErr) {
      console.error("Stripe subscription creation error:", stripeErr);
      stripeError = stripeErr?.message || String(stripeErr);
    }
  } else if (!user.stripeCustomerId && shouldUseStripe) {
    try {
      const customer = await stripe.customers.create({
        email: user.email,
        metadata: { userId: userId.toString(), planId: planId.toString() },
      });
      user.stripeCustomerId = customer.id;
      await user.save();
      const stripeSubscription = await stripe.subscriptions.create({
        customer: customer.id,
        items: [{ price: effectivePlanPriceId }],
        metadata: {
          userId: userId.toString(),
          planId: planId.toString(),
          planName: plan.name,
        },
      });
      stripeSubscriptionId = stripeSubscription.id;
    } catch (stripeErr) {
      console.error("Stripe customer/subscription creation error:", stripeErr);
      stripeError = stripeErr?.message || String(stripeErr);
    }
  } else if (shouldUseStripe && !stripe) {
    stripeError = "stripe_client_unavailable";
  }

  return {
    stripeSubscriptionId,
    effectivePlanPriceId,
    shouldUseStripe,
    stripeError,
  };
}

export async function performAdminAssignSubscription({
  userId,
  planId,
  loadedCreditsInput,
  body,
  adminId,
  operationId,
  reason,
  stripe = null,
  session: outerSession = null,
  billingApply = applyBillingEvent,
  auditActionType = ADMIN_AUDIT_ACTION.SUBSCRIPTION_ASSIGN,
}) {
  const identity =
    operationId && reason
      ? { ok: true, operationId, reason }
      : parseAdminOperationIdentity(body);
  if (!identity.ok) {
    return { ok: false, status: 400, error: identity.error };
  }

  if (!adminId) {
    return { ok: false, status: 401, error: "admin_actor_required" };
  }

  const user = await User.findById(userId);
  if (!user) return { ok: false, status: 404, error: "User not found" };

  const plan = await Plan.findById(planId);
  if (!plan || !plan.active) {
    return { ok: false, status: 404, error: "Plan not found or inactive" };
  }

  const existingAudit = await findAdminAuditByOperationId(identity.operationId);
  const match = assertAuditMatchesRequest(existingAudit, {
    adminId,
    targetUserId: userId,
    actionType: auditActionType,
    reason: identity.reason,
    planId,
  });
  if (!match.ok) {
    return { ok: false, status: match.status || 409, error: match.error };
  }
  if (match.duplicate) {
    const sub = existingAudit.subscriptionId
      ? await Subscription.findById(existingAudit.subscriptionId)
      : null;
    return {
      ok: true,
      duplicate: true,
      subscription: sub,
      loadedCredits: sub ? getActiveAddonAmounts(sub) : null,
      audit: existingAudit,
    };
  }

  // Stripe I/O outside Mongo transaction (cross-system boundary).
  const stripeSync = await syncStripeForAdminAssign({
    user,
    plan,
    userId,
    planId,
    stripe,
  });

  // WF-016: Stripe-billable plans require a confirmed Stripe subscription id.
  // Do not create an active Mongo sub or grant credits when Stripe provisioning failed.
  if (stripeSync.shouldUseStripe && !stripeSync.stripeSubscriptionId) {
    return {
      ok: false,
      status: 502,
      error: "Stripe subscription could not be created; credits were not granted",
      code: "admin_assign_stripe_required",
      detail: stripeSync.stripeError || null,
    };
  }

  const planLimits = plan?.limits || {};
  const minutesTotal = Number(planLimits.minutesTotal || 0);
  const smsTotal = Number(planLimits.smsTotal || 0);
  const numbersTotal = Number(planLimits.numbersTotal || 0);
  if (!Number.isFinite(minutesTotal) || !Number.isFinite(smsTotal) || !Number.isFinite(numbersTotal)) {
    return {
      ok: false,
      status: 400,
      error:
        "Plan limits are invalid. Please edit the plan to include minutesTotal, smsTotal, and numbersTotal.",
    };
  }

  const now = new Date();
  const periodEnd = parseAdminPeriodEnd(body, now);
  // Stripe-backed assigns stay pending until invoice-paid activation (no pre-payment grant).
  const assignStatus = stripeSync.shouldUseStripe ? "pending_activation" : "active";
  const grantOnAssign = !stripeSync.shouldUseStripe;

  let createdSubscription = null;
  let grantInfo = null;

  await withMongoTransaction(outerSession, async (session) => {
    await Subscription.updateMany(
      { userId },
      { $set: { status: "cancelled" } },
      { session }
    );

    const [created] = await Subscription.create(
      [
        {
          userId,
          planId,
          stripeSubscriptionId: stripeSync.stripeSubscriptionId,
          stripePriceId: stripeSync.shouldUseStripe ? stripeSync.effectivePlanPriceId : null,
          planKey: plan.name,
          planName: plan.planName || plan.name,
          status: assignStatus,
          periodStart: now,
          periodEnd,
          usage: { minutesUsed: 0, smsUsed: 0 },
          limits: { minutesTotal, smsTotal, numbersTotal },
          addons: { minutes: 0, sms: 0, credits: 0 },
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

    applyPlanSnapshotToSubscription(created, plan);

    // Authoritative Subscription SMS/minutes entitlements — same Mongo session.
    // Failure here aborts the transaction (no success without entitlements).
    if (loadedCreditsInput?.hasChanges) {
      applyLoadedCreditsToSubscription(created, loadedCreditsInput);
    }

    await created.save({ session });

    const beforeWallet = snapshotWallet({ remainingCredits: 0, telecomCredits: 0, status: "new" });

    if (grantOnAssign) {
      grantInfo = await grantPlanCreditsInSession({
        userId,
        subscription: created,
        plan,
        mode: "assign",
        operationId: identity.operationId,
        session,
        billingApply,
      });
    } else {
      // WF-016: Stripe invoice.paid performs the ledger grant.
      grantInfo = {
        granted: false,
        amount: 0,
        balanceBefore: 0,
        balanceAfter: 0,
        idempotencyKey: null,
        ledger: null,
        deferredToInvoice: true,
      };
    }

    await User.findByIdAndUpdate(
      userId,
      {
        $set: {
          activeSubscriptionId: created._id,
          currentPlanId: planId,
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

    const afterDoc = await Subscription.findById(created._id).session(session);
    // AdminAuditLog for entitlements + grant commits in the same session.
    await createAdminAuditLog(
      {
        operationId: identity.operationId,
        adminId,
        targetUserId: userId,
        actionType: auditActionType,
        reason: identity.reason,
        status: "completed",
        planId,
        subscriptionId: created._id,
        before: beforeWallet,
        after: snapshotWallet(afterDoc),
        creditGrant: {
          amount: grantInfo.amount,
          balanceBefore: grantInfo.balanceBefore,
          balanceAfter: grantInfo.balanceAfter,
          idempotencyKey: grantInfo.idempotencyKey,
          ledgerId: grantInfo.ledger?._id || null,
        },
        entitlements: loadedCreditsInput?.hasChanges
          ? getActiveAddonAmounts(afterDoc)
          : null,
      },
      session
    );

    createdSubscription = afterDoc;
  });

  // Post-commit: derived User.features cache only — does NOT re-write Subscription
  // SMS/minutes entitlements (those were persisted above inside the transaction).
  await applyUserEntitlementsForPlan(userId, plan).catch(() => {});

  return {
    ok: true,
    duplicate: false,
    subscription: createdSubscription,
    loadedCredits: getActiveAddonAmounts(createdSubscription),
    grant: grantInfo,
  };
}

export async function performAdminChangePlan({
  userId,
  planId,
  loadedCreditsInput,
  body,
  adminId,
  stripe = null,
  session: outerSession = null,
  billingApply = applyBillingEvent,
}) {
  const identity = parseAdminOperationIdentity(body);
  if (!identity.ok) {
    return { ok: false, status: 400, error: identity.error };
  }
  if (!adminId) {
    return { ok: false, status: 401, error: "admin_actor_required" };
  }

  const plan = await Plan.findById(planId);
  if (!plan || !plan.active) {
    return { ok: false, status: 404, error: "Plan not found or inactive" };
  }

  const existingAudit = await findAdminAuditByOperationId(identity.operationId);
  const match = assertAuditMatchesRequest(existingAudit, {
    adminId,
    targetUserId: userId,
    actionType: ADMIN_AUDIT_ACTION.SUBSCRIPTION_CHANGE_PLAN,
    reason: identity.reason,
    planId,
  });
  if (!match.ok) {
    return { ok: false, status: match.status || 409, error: match.error };
  }
  if (match.duplicate) {
    const sub = existingAudit.subscriptionId
      ? await Subscription.findById(existingAudit.subscriptionId)
      : null;
    return {
      ok: true,
      duplicate: true,
      subscription: sub,
      loadedCredits: sub ? getActiveAddonAmounts(sub) : null,
      audit: existingAudit,
    };
  }

  let subscription = await findAdminManagedSubscription(userId);
  if (!subscription) {
    // Spec: reuse assignment flow with the same operationId; audit as change_plan.
    return performAdminAssignSubscription({
      userId,
      planId,
      loadedCreditsInput,
      body: { ...body, operationId: identity.operationId, reason: identity.reason },
      adminId,
      operationId: identity.operationId,
      reason: identity.reason,
      stripe,
      session: outerSession,
      billingApply,
      auditActionType: ADMIN_AUDIT_ACTION.SUBSCRIPTION_CHANGE_PLAN,
    });
  }

  // Stripe price updates outside Mongo txn.
  const effectivePlanPriceId = getCanonicalPlanPriceId(plan);
  const stripeBillable = Boolean(plan.stripeProductId && effectivePlanPriceId);
  if (stripeBillable) {
    if (plan.stripePriceId !== effectivePlanPriceId) {
      plan.stripePriceId = effectivePlanPriceId;
      await plan.save();
    }
    if (stripe && subscription.stripeSubscriptionId) {
      try {
        const stripeSub = await stripe.subscriptions.retrieve(subscription.stripeSubscriptionId);
        await stripe.subscriptions.update(subscription.stripeSubscriptionId, {
          items: [
            {
              id: stripeSub.items.data[0].id,
              price: effectivePlanPriceId,
            },
          ],
          metadata: {
            userId: userId.toString(),
            planId: planId.toString(),
            planName: plan.name,
          },
        });
      } catch (stripeErr) {
        console.error("Stripe subscription update error:", stripeErr);
      }
    }
  } else if (stripe && subscription.stripeSubscriptionId) {
    try {
      await stripe.subscriptions.cancel(subscription.stripeSubscriptionId);
    } catch (stripeErr) {
      console.error("Stripe subscription cancel error (Mongo-only plan change):", stripeErr);
    }
  }

  let updatedSubscription = null;
  let grantInfo = null;

  await withMongoTransaction(outerSession, async (session) => {
    const sub = await Subscription.findById(subscription._id).session(session);
    if (!sub) {
      throw new Error("Subscription missing during change-plan");
    }
    const before = snapshotWallet(sub);

    if (stripeBillable) {
      sub.stripePriceId = effectivePlanPriceId;
    } else {
      sub.stripeSubscriptionId = null;
      sub.stripePriceId = null;
    }

    sub.planId = planId;
    applyPlanSnapshotToSubscription(sub, plan);
    sub.status = "active";

    const periodRaw = body?.periodEnd ?? body?.subscriptionPeriodEnd;
    const hasExplicitPeriod =
      periodRaw !== undefined && periodRaw !== null && String(periodRaw).trim() !== "";
    if (hasExplicitPeriod) {
      sub.periodEnd = parseAdminPeriodEnd(body, new Date());
    }

    // Authoritative Subscription SMS/minutes entitlements — same Mongo session.
    if (loadedCreditsInput?.hasChanges) {
      applyLoadedCreditsToSubscription(sub, loadedCreditsInput);
    }

    await sub.save({ session });

    grantInfo = await grantPlanCreditsInSession({
      userId,
      subscription: sub,
      plan,
      mode: "change_plan",
      operationId: identity.operationId,
      session,
      billingApply,
    });

    await User.findByIdAndUpdate(
      userId,
      {
        $set: {
          activeSubscriptionId: sub._id,
          currentPlanId: planId,
          lastSubscriptionSyncAt: new Date(),
        },
      },
      { session }
    );

    const afterDoc = await Subscription.findById(sub._id).session(session);
    await createAdminAuditLog(
      {
        operationId: identity.operationId,
        adminId,
        targetUserId: userId,
        actionType: ADMIN_AUDIT_ACTION.SUBSCRIPTION_CHANGE_PLAN,
        reason: identity.reason,
        status: "completed",
        planId,
        subscriptionId: sub._id,
        before,
        after: snapshotWallet(afterDoc),
        creditGrant: {
          amount: grantInfo.amount,
          balanceBefore: grantInfo.balanceBefore,
          balanceAfter: grantInfo.balanceAfter,
          idempotencyKey: grantInfo.idempotencyKey,
          ledgerId: grantInfo.ledger?._id || null,
        },
        entitlements: loadedCreditsInput?.hasChanges
          ? getActiveAddonAmounts(afterDoc)
          : null,
      },
      session
    );

    updatedSubscription = afterDoc;
  });

  // Post-commit derived User.features only — not Subscription.addons.
  await applyUserEntitlementsForPlan(userId, plan).catch(() => {});

  return {
    ok: true,
    duplicate: false,
    subscription: updatedSubscription,
    loadedCredits: getActiveAddonAmounts(updatedSubscription),
    grant: grantInfo,
  };
}

export async function performAdminLoadEntitlements({
  userId,
  body,
  adminId,
  session: outerSession = null,
}) {
  const identity = parseAdminOperationIdentity(body);
  if (!identity.ok) {
    return { ok: false, status: 400, error: identity.error };
  }
  if (!adminId) {
    return { ok: false, status: 401, error: "admin_actor_required" };
  }

  let loadedCreditsInput;
  try {
    loadedCreditsInput = parseLoadedCreditsInput(body);
  } catch (validationErr) {
    return { ok: false, status: 400, error: validationErr.message };
  }
  if (!loadedCreditsInput.hasChanges) {
    return {
      ok: false,
      status: 400,
      error: "Provide loadedSms/loadedMinutes and/or expiry date values",
    };
  }

  const existingAudit = await findAdminAuditByOperationId(identity.operationId);
  const match = assertAuditMatchesRequest(existingAudit, {
    adminId,
    targetUserId: userId,
    actionType: ADMIN_AUDIT_ACTION.SUBSCRIPTION_LOAD_ENTITLEMENTS,
    reason: identity.reason,
  });
  if (!match.ok) {
    return { ok: false, status: match.status || 409, error: match.error };
  }
  if (match.duplicate) {
    const sub = existingAudit.subscriptionId
      ? await Subscription.findById(existingAudit.subscriptionId)
      : null;
    return {
      ok: true,
      duplicate: true,
      subscription: sub,
      loadedCredits: existingAudit.entitlements || (sub ? getActiveAddonAmounts(sub) : null),
      audit: existingAudit,
    };
  }

  const existingSub = await findAdminManagedSubscription(userId);
  if (!existingSub) {
    return { ok: false, status: 404, error: "No active subscription found" };
  }

  let updatedSubscription = null;
  let loadedCredits = null;

  await withMongoTransaction(outerSession, async (session) => {
    const sub = await Subscription.findById(existingSub._id).session(session);
    if (!sub) {
      throw new Error("No active subscription found");
    }

    const before = snapshotWallet(sub);
    applyLoadedCreditsToSubscription(sub, loadedCreditsInput);
    await sub.save({ session });
    loadedCredits = getActiveAddonAmounts(sub);

    await createAdminAuditLog(
      {
        operationId: identity.operationId,
        adminId,
        targetUserId: userId,
        actionType: ADMIN_AUDIT_ACTION.SUBSCRIPTION_LOAD_ENTITLEMENTS,
        reason: identity.reason,
        status: "completed",
        planId: sub.planId,
        subscriptionId: sub._id,
        before,
        after: snapshotWallet(sub),
        creditGrant: {
          amount: 0,
          balanceBefore: before.remainingCredits,
          balanceAfter: Number(sub.remainingCredits || 0),
          idempotencyKey: null,
          ledgerId: null,
        },
        entitlements: {
          requested: {
            loadedSms: loadedCreditsInput.loadedSms,
            loadedMinutes: loadedCreditsInput.loadedMinutes,
            loadedSmsExpiry: loadedCreditsInput.loadedSmsExpiry,
            loadedMinutesExpiry: loadedCreditsInput.loadedMinutesExpiry,
          },
          resulting: loadedCredits,
        },
      },
      session
    );

    updatedSubscription = sub;
  });

  return {
    ok: true,
    duplicate: false,
    subscription: updatedSubscription,
    loadedCredits,
  };
}

export { findAdminManagedSubscription, ADMIN_MANAGED_SUBSCRIPTION_STATUSES };
