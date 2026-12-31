/**
 * Admin-only grants for OTO DIAL and OTO Voice. Card collection is bypassed;
 * Stripe still receives a paid_out_of_band invoice. Every action writes admin_audit_logs.
 */
import User from "../models/User.js";
import Plan from "../models/Plan.js";
import Subscription from "../models/Subscription.js";
import PhoneNumber from "../models/PhoneNumber.js";
import AdminAuditLog from "../models/AdminAuditLog.js";
import OtoVoiceWallet from "../models/otovoice/OtoVoiceWallet.js";
import OtoVoiceWalletLedger from "../models/otovoice/OtoVoiceWalletLedger.js";
import OtoVoiceNumber from "../models/otovoice/OtoVoiceNumber.js";
import { DIALER_PLAN_SPECS } from "../config/dialerPlans.js";
import { usdToMills } from "../config/dialerPlans.js";
import { PLANS } from "./otovoice/billing/config.js";
import { getStripe } from "../../config/stripe.js";
import { creditWallet, getWalletSummary } from "./dialerWalletService.js";
import { applyPlanSnapshotToSubscription } from "./subscriptionPlanSnapshotService.js";
import { applyUserEntitlementsForPlan } from "./userPlanEntitlementsService.js";
import { getServerDayKey } from "./unlimitedUsageService.js";
import { syncTelnyxMessagingProfile } from "./dialerSmsCapabilityService.js";
import { releaseNumber as releaseOtoVoiceNumber } from "./otovoice/numbers/provisioning.js";
import { releaseNumberEverywhere } from "./telnyxNumberSyncService.js";
import { createPaidOutOfBandInvoice, ensureStripeCustomer } from "./adminStripeSyncService.js";

function fail(status, error) {
  const err = new Error(error);
  err.status = status;
  return err;
}

function requireReason(reason) {
  const text = String(reason || "").trim();
  if (text.length < 3) throw fail(400, "A reason note is required");
  return text.slice(0, 500);
}

async function writeAudit(entry) {
  return AdminAuditLog.create(entry);
}

async function findDialerPlan(planKey) {
  const spec = DIALER_PLAN_SPECS[planKey];
  if (!spec) throw fail(400, "Plan must be basic or super");
  const plan = await Plan.findOne({
    $or: [{ stripePriceId: spec.stripePriceId }, { name: spec.mongoName }, { name: spec.displayName }],
    active: { $ne: false },
  });
  if (!plan) throw fail(404, `${spec.displayName} plan not found`);
  return { spec, plan };
}

async function stripeCustomerForDialer(user, stripe) {
  const out = await ensureStripeCustomer({
    stripe,
    email: user.email,
    name: user.name || user.fullName,
    existingId: user.stripeCustomerId,
    metadata: { userId: String(user._id), app: "otodial" },
  });
  if (out.created) {
    user.stripeCustomerId = out.customerId;
    await user.save();
  }
  return out.customerId;
}

async function stripeCustomerForVoice(user, wallet, stripe) {
  const out = await ensureStripeCustomer({
    stripe,
    email: user.email,
    name: user.name || user.fullName,
    existingId: wallet.stripeCustomerId,
    metadata: { otovoiceUserId: String(user._id), app: "otovoice" },
  });
  if (out.created) {
    wallet.stripeCustomerId = out.customerId;
    await wallet.save();
  }
  return out.customerId;
}

async function syncAdminInvoice({ stripe, customerId, amountUsd, description, metadata }) {
  try {
    return await createPaidOutOfBandInvoice({ stripe, customerId, amountUsd, description, metadata });
  } catch (err) {
    return { skipped: true, invoiceId: "", reason: err.message };
  }
}

export async function getAdminProductSnapshot(userId) {
  const user = await User.findById(userId).lean();
  if (!user) throw fail(404, "User not found");
  const [subscription, wallet, dialerWallet, dialerNumbers, voiceNumbers, audit] = await Promise.all([
    Subscription.findOne({ userId }).sort({ createdAt: -1 }).lean(),
    OtoVoiceWallet.findOne({ userId }).lean(),
    getWalletSummary(userId),
    PhoneNumber.find({ userId, status: { $in: ["active", "pending_order", "orphan_quarantine"] } }).lean(),
    OtoVoiceNumber.find({ userId, status: { $ne: "released" } }).lean(),
    AdminAuditLog.find({ targetUserId: userId }).sort({ createdAt: -1 }).limit(50).lean(),
  ]);
  return {
    user: { id: String(user._id), email: user.email, name: user.name, status: user.status, role: user.role },
    otodial: {
      plan: subscription?.planName || subscription?.planKey || null,
      status: subscription?.status || null,
      periodEnd: subscription?.periodEnd || null,
      trialEndsAt: subscription?.trialEndsAt || null,
      autoRenew: subscription?.autoRenew !== false,
      isAdminTrial: Boolean(subscription?.isAdminTrial),
      walletUsd: dialerWallet.balanceUsd,
      numbers: dialerNumbers.map((n) => ({ id: String(n._id), phoneNumber: n.phoneNumber, status: n.status })),
    },
    otovoice: {
      plan: wallet?.plan || "none",
      status: wallet?.subscriptionStatus || "none",
      balanceUsd: Number(wallet?.balanceUsd || 0),
      trialEndsAt: wallet?.trialEndsAt || null,
      autoRenew: wallet?.autoRenew !== false,
      isAdminTrial: Boolean(wallet?.isAdminTrial),
      suspended: Boolean(wallet?.adminSuspended),
      blocked: Boolean(wallet?.blocked),
      numberLimitOverride: Number(wallet?.numberLimitOverride || 0),
      numbers: voiceNumbers.map((n) => ({ id: String(n._id), phoneNumber: n.phoneNumber, status: n.status, source: n.source })),
    },
    audit,
  };
}

export async function assignDialerPlan({ adminId, userId, planKey, autoRenew = true, reason, stripe = getStripe() }) {
  const note = requireReason(reason);
  const user = await User.findById(userId);
  if (!user) throw fail(404, "User not found");
  const { spec, plan } = await findDialerPlan(planKey);
  const now = new Date();
  const periodEnd = new Date(now);
  periodEnd.setMonth(periodEnd.getMonth() + 1);

  await Subscription.updateMany({ userId, status: { $in: ["active", "pending_activation", "past_due", "incomplete", "suspended"] } }, { $set: { status: "cancelled" } });

  const limits = plan.limits || {};
  const subscription = await Subscription.create({
    userId,
    planId: plan._id,
    stripePriceId: spec.stripePriceId,
    planKey: spec.displayName,
    planName: spec.mongoName,
    status: "active",
    periodStart: now,
    periodEnd,
    autoRenew: autoRenew !== false,
    isAdminTrial: false,
    adminGranted: true,
    usage: { minutesUsed: 0, smsUsed: 0 },
    limits: {
      minutesTotal: Number(limits.minutesTotal || spec.monthlyFairUseMinutes || 0),
      smsTotal: Number(limits.smsTotal || spec.includedSmsSegments || 0),
      numbersTotal: Number(limits.numbersTotal || spec.includedNumbers || 1),
    },
    addons: { minutes: 0, sms: 0 },
    ratePerMinute: 0.0065,
    usageWindowDateKey: getServerDayKey(),
  });
  applyPlanSnapshotToSubscription(subscription, plan);
  await subscription.save();
  const { resetDialerCycleAllowances } = await import("./dialerCycleResetService.js");
  await resetDialerCycleAllowances(subscription._id, { resetUsage: true });
  await User.findByIdAndUpdate(userId, { $set: { activeSubscriptionId: subscription._id, currentPlanId: plan._id, lastSubscriptionSyncAt: now } });
  await applyUserEntitlementsForPlan(userId, plan);
  await syncTelnyxMessagingProfile(userId).catch(() => {});

  const customerId = await stripeCustomerForDialer(user, stripe);
  const invoice = await syncAdminInvoice({
    stripe,
    customerId,
    amountUsd: spec.price,
    description: `Admin grant OTO DIAL ${spec.displayName}`,
    metadata: { origin: "admin_panel", product: "otodial", adminId: String(adminId), reason: note, userId: String(userId), kind: "plan_grant" },
  });

  await writeAudit({
    adminId,
    targetUserId: userId,
    product: "otodial",
    action: "assign_plan",
    amountUsd: spec.price,
    stripeInvoiceId: invoice.invoiceId || "",
    stripeCustomerId: customerId || "",
    reason: note,
    payload: { planKey, autoRenew: autoRenew !== false, stripeSkipped: Boolean(invoice.skipped) },
  });
  return { subscription, invoice };
}

export async function grantDialerTrial({ adminId, userId, days = 7, planKey = "basic", reason, stripe = getStripe() }) {
  const note = requireReason(reason);
  const trialDays = Math.min(90, Math.max(1, Number(days) || 7));
  const user = await User.findById(userId);
  if (!user) throw fail(404, "User not found");
  const { spec, plan } = await findDialerPlan(planKey === "super" ? "super" : "basic");
  const now = new Date();
  const trialEndsAt = new Date(now.getTime() + trialDays * 24 * 60 * 60 * 1000);
  await Subscription.updateMany({ userId, status: { $in: ["active", "pending_activation", "past_due", "incomplete", "suspended"] } }, { $set: { status: "cancelled" } });
  const subscription = await Subscription.create({
    userId,
    planId: plan._id,
    planKey: spec.displayName,
    planName: spec.mongoName,
    status: "active",
    periodStart: now,
    periodEnd: trialEndsAt,
    trialEndsAt,
    isAdminTrial: true,
    adminGranted: true,
    autoRenew: false,
    usage: { minutesUsed: 0, smsUsed: 0 },
    limits: {
      minutesTotal: spec.monthlyFairUseMinutes,
      smsTotal: spec.includedSmsSegments,
      numbersTotal: 1,
    },
    addons: { minutes: 0, sms: 0 },
    ratePerMinute: 0.0065,
    usageWindowDateKey: getServerDayKey(),
  });
  applyPlanSnapshotToSubscription(subscription, plan);
  await subscription.save();
  const { resetDialerCycleAllowances } = await import("./dialerCycleResetService.js");
  await resetDialerCycleAllowances(subscription._id, { resetUsage: true });
  await applyUserEntitlementsForPlan(userId, plan);
  await syncTelnyxMessagingProfile(userId).catch(() => {});
  const customerId = await stripeCustomerForDialer(user, stripe);
  const invoice = await syncAdminInvoice({
    stripe,
    customerId,
    amountUsd: 0,
    description: `Admin trial OTO DIAL ${trialDays} days`,
    metadata: { origin: "admin_panel", product: "otodial", adminId: String(adminId), reason: note, userId: String(userId), kind: "trial" },
  });
  await writeAudit({
    adminId, targetUserId: userId, product: "otodial", action: "grant_trial", amountUsd: 0,
    stripeInvoiceId: invoice.invoiceId || "", stripeCustomerId: customerId || "", reason: note,
    payload: { days: trialDays, planKey: spec.key, trialEndsAt },
  });
  return { subscription, trialEndsAt, invoice };
}

export async function setDialerAutoRenew({ adminId, userId, autoRenew, reason, stripe = getStripe() }) {
  const note = requireReason(reason);
  const subscription = await Subscription.findOne({ userId, status: { $in: ["active", "past_due", "suspended"] } }).sort({ createdAt: -1 });
  if (!subscription) throw fail(404, "No dialer subscription found");
  subscription.autoRenew = Boolean(autoRenew);
  await subscription.save();
  if (stripe && subscription.stripeSubscriptionId) {
    await stripe.subscriptions.update(subscription.stripeSubscriptionId, { cancel_at_period_end: !autoRenew }).catch(() => {});
  }
  await writeAudit({
    adminId, targetUserId: userId, product: "otodial", action: autoRenew ? "auto_renew_on" : "auto_renew_off",
    amountUsd: 0, reason: note, payload: { autoRenew: Boolean(autoRenew) },
  });
  return { subscription };
}

export async function creditDialerWallet({ adminId, userId, amountUsd, reason, stripe = getStripe() }) {
  const note = requireReason(reason);
  const amount = Number(amountUsd);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10000) throw fail(400, "Amount must be between $0.01 and $10000");
  const user = await User.findById(userId);
  if (!user) throw fail(404, "User not found");
  const idempotencyKey = `admin_otodial_credit:${userId}:${Date.now()}:${Math.round(amount * 100)}`;
  const credited = await creditWallet({
    userId,
    amountMills: usdToMills(amount),
    type: "admin_adjust",
    idempotencyKey,
    description: note,
    actorUserId: adminId,
    meta: { origin: "admin_panel", product: "otodial" },
  });
  const customerId = await stripeCustomerForDialer(user, stripe);
  const invoice = await syncAdminInvoice({
    stripe, customerId, amountUsd: amount, description: `Admin OTO DIAL wallet credit $${amount.toFixed(2)}`,
    metadata: { origin: "admin_panel", product: "otodial", adminId: String(adminId), reason: note, userId: String(userId), kind: "wallet_credit" },
  });
  await writeAudit({
    adminId, targetUserId: userId, product: "otodial", action: "wallet_credit", amountUsd: amount,
    stripeInvoiceId: invoice.invoiceId || "", stripeCustomerId: customerId || "", reason: note,
    payload: { duplicate: Boolean(credited?.duplicate) },
  });
  return { credited, invoice, wallet: await getWalletSummary(userId) };
}

export async function setDialerAccess({ adminId, userId, mode, reason }) {
  const note = requireReason(reason);
  const subscription = await Subscription.findOne({ userId }).sort({ createdAt: -1 });
  if (!subscription) throw fail(404, "No dialer subscription found");
  if (mode === "suspend" || mode === "block") subscription.status = "suspended";
  else if (mode === "unsuspend" || mode === "unblock") subscription.status = "active";
  else throw fail(400, "mode must be suspend, unsuspend, block, or unblock");
  await subscription.save();
  await syncTelnyxMessagingProfile(userId).catch(() => {});
  await writeAudit({
    adminId, targetUserId: userId, product: "otodial", action: mode, amountUsd: 0, reason: note, payload: { status: subscription.status },
  });
  return { subscription };
}

export async function assignOtoVoicePlan({ adminId, userId, planKey, autoRenew = true, reason, stripe = getStripe() }) {
  const note = requireReason(reason);
  const user = await User.findById(userId);
  if (!user) throw fail(404, "User not found");
  const wallet = await OtoVoiceWallet.findOneAndUpdate(
    { userId },
    { $setOnInsert: { userId, balanceUsd: 0, billingMode: "payg" } },
    { new: true, upsert: true }
  );
  if (planKey === "payg") {
    wallet.plan = "none";
    wallet.subscriptionStatus = "none";
    wallet.billingMode = "payg";
    wallet.includedMinutesRemaining = 0;
    wallet.includedMinutesTotal = 0;
    wallet.includedNumbersQuota = 0;
  } else {
    const plan = PLANS[planKey];
    if (!plan) throw fail(400, "Plan must be payg, starter, pro, or elite");
    wallet.plan = plan.key;
    wallet.subscriptionStatus = "active";
    wallet.billingMode = "subscription";
    wallet.includedMinutesRemaining = plan.includedMinutes;
    wallet.includedMinutesTotal = plan.includedMinutes;
    wallet.includedNumbersQuota = 1;
  }
  wallet.autoRenew = autoRenew !== false;
  wallet.isAdminTrial = false;
  wallet.adminGranted = true;
  wallet.adminSuspended = false;
  wallet.blocked = false;
  wallet.aiRoutingPaused = false;
  wallet.trialEndsAt = null;
  const now = new Date();
  wallet.cycleStart = now;
  wallet.cycleEnd = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  await wallet.save();

  const amountUsd = planKey === "payg" ? 0 : PLANS[planKey].monthlyUsd;
  const customerId = await stripeCustomerForVoice(user, wallet, stripe);
  const invoice = await syncAdminInvoice({
    stripe, customerId, amountUsd, description: `Admin grant OTO Voice ${planKey}`,
    metadata: { origin: "admin_panel", product: "otovoice", adminId: String(adminId), reason: note, userId: String(userId), kind: "plan_grant", app: "otovoice" },
  });
  await OtoVoiceWalletLedger.create({
    userId, type: "subscription_change", plan: wallet.plan, amountUsd: 0, note: `Admin grant ${planKey}: ${note}`,
    idempotencyKey: `admin_voice_plan:${userId}:${Date.now()}`,
  }).catch(() => {});
  await writeAudit({
    adminId, targetUserId: userId, product: "otovoice", action: "assign_plan", amountUsd,
    stripeInvoiceId: invoice.invoiceId || "", stripeCustomerId: customerId || "", reason: note, payload: { planKey },
  });
  return { wallet, invoice };
}

export async function grantOtoVoiceTrial({ adminId, userId, days = 7, planKey = "starter", reason, stripe = getStripe() }) {
  const note = requireReason(reason);
  const trialDays = Math.min(90, Math.max(1, Number(days) || 7));
  const key = PLANS[planKey] ? planKey : "starter";
  const result = await assignOtoVoicePlan({ adminId, userId, planKey: key, autoRenew: false, reason: note, stripe });
  const trialEndsAt = new Date(Date.now() + trialDays * 24 * 60 * 60 * 1000);
  result.wallet.isAdminTrial = true;
  result.wallet.trialEndsAt = trialEndsAt;
  result.wallet.autoRenew = false;
  await result.wallet.save();
  await writeAudit({
    adminId, targetUserId: userId, product: "otovoice", action: "grant_trial", amountUsd: 0,
    stripeInvoiceId: result.invoice?.invoiceId || "", reason: note, payload: { days: trialDays, planKey: key, trialEndsAt },
  });
  return { ...result, trialEndsAt };
}

export async function setOtoVoiceAutoRenew({ adminId, userId, autoRenew, reason, stripe = getStripe() }) {
  const note = requireReason(reason);
  const wallet = await OtoVoiceWallet.findOne({ userId });
  if (!wallet) throw fail(404, "No OTO Voice wallet found");
  wallet.autoRenew = Boolean(autoRenew);
  await wallet.save();
  if (stripe && wallet.stripeSubscriptionId) {
    await stripe.subscriptions.update(wallet.stripeSubscriptionId, { cancel_at_period_end: !autoRenew }).catch(() => {});
  }
  await writeAudit({
    adminId, targetUserId: userId, product: "otovoice", action: autoRenew ? "auto_renew_on" : "auto_renew_off",
    amountUsd: 0, reason: note, payload: { autoRenew: Boolean(autoRenew) },
  });
  return { wallet };
}

export async function creditOtoVoiceWallet({ adminId, userId, amountUsd, reason, stripe = getStripe() }) {
  const note = requireReason(reason);
  const amount = Math.round(Number(amountUsd) * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10000) throw fail(400, "Amount must be between $0.01 and $10000");
  const user = await User.findById(userId);
  if (!user) throw fail(404, "User not found");
  const key = `admin_otovoice_credit:${userId}:${Date.now()}:${Math.round(amount * 100)}`;
  try {
    await OtoVoiceWalletLedger.create({
      userId, type: "adjustment", amountUsd: amount, idempotencyKey: key, note,
    });
  } catch (err) {
    if (err?.code === 11000) throw fail(409, "Duplicate wallet credit");
    throw err;
  }
  const wallet = await OtoVoiceWallet.findOneAndUpdate(
    { userId },
    { $inc: { balanceUsd: amount }, $set: { aiRoutingPaused: false }, $setOnInsert: { billingMode: "payg" } },
    { new: true, upsert: true }
  );
  await OtoVoiceWalletLedger.updateOne({ idempotencyKey: key }, { $set: { balanceAfterUsd: wallet.balanceUsd } });
  const customerId = await stripeCustomerForVoice(user, wallet, stripe);
  const invoice = await syncAdminInvoice({
    stripe, customerId, amountUsd: amount, description: `Admin OTO Voice wallet credit $${amount.toFixed(2)}`,
    metadata: { origin: "admin_panel", product: "otovoice", adminId: String(adminId), reason: note, userId: String(userId), kind: "wallet_credit", app: "otovoice" },
  });
  await writeAudit({
    adminId, targetUserId: userId, product: "otovoice", action: "wallet_credit", amountUsd: amount,
    stripeInvoiceId: invoice.invoiceId || "", stripeCustomerId: customerId || "", reason: note, payload: { balanceUsd: wallet.balanceUsd },
  });
  return { wallet, invoice };
}

export async function setOtoVoiceAccess({ adminId, userId, mode, reason }) {
  const note = requireReason(reason);
  const wallet = await OtoVoiceWallet.findOneAndUpdate(
    { userId },
    { $setOnInsert: { userId, balanceUsd: 0, billingMode: "payg" } },
    { new: true, upsert: true }
  );
  if (mode === "suspend") {
    wallet.adminSuspended = true;
    wallet.aiRoutingPaused = true;
  } else if (mode === "unsuspend") {
    wallet.adminSuspended = false;
    wallet.aiRoutingPaused = false;
  } else if (mode === "block") {
    wallet.blocked = true;
    wallet.adminSuspended = true;
    wallet.aiRoutingPaused = true;
  } else if (mode === "unblock") {
    wallet.blocked = false;
    wallet.adminSuspended = false;
    wallet.aiRoutingPaused = false;
  } else {
    throw fail(400, "mode must be suspend, unsuspend, block, or unblock");
  }
  await wallet.save();
  await writeAudit({
    adminId, targetUserId: userId, product: "otovoice", action: mode, amountUsd: 0, reason: note,
    payload: { suspended: wallet.adminSuspended, blocked: wallet.blocked },
  });
  return { wallet };
}

export async function setOtoVoiceNumberLimit({ adminId, userId, limit, reason }) {
  const note = requireReason(reason);
  const cap = Math.max(1, Math.min(10, Number(limit) || 1));
  const wallet = await OtoVoiceWallet.findOneAndUpdate(
    { userId },
    { $set: { numberLimitOverride: cap }, $setOnInsert: { balanceUsd: 0, billingMode: "payg" } },
    { new: true, upsert: true }
  );
  await writeAudit({
    adminId, targetUserId: userId, product: "otovoice", action: "number_limit_override", amountUsd: 0, reason: note, payload: { limit: cap },
  });
  return { wallet };
}

export async function releaseAdminNumber({ adminId, userId, product, numberId, reason }) {
  const note = requireReason(reason);
  if (product === "otovoice") {
    const doc = await OtoVoiceNumber.findOne({ _id: numberId, userId });
    if (!doc) throw fail(404, "Number not found");
    const r = await releaseOtoVoiceNumber(doc._id);
    if (!r.ok) throw fail(502, r.error || "Release failed");
  } else {
    const doc = await PhoneNumber.findOne({ _id: numberId, userId });
    if (!doc) throw fail(404, "Number not found");
    await releaseNumberEverywhere(doc, "admin_release");
    await syncTelnyxMessagingProfile(userId).catch(() => {});
  }
  await writeAudit({
    adminId, targetUserId: userId, product: product === "otovoice" ? "otovoice" : "otodial",
    action: "release_number", amountUsd: 0, reason: note, payload: { numberId: String(numberId) },
  });
  return { ok: true };
}

export async function listAuditLogs(userId, limit = 50) {
  return AdminAuditLog.find({ targetUserId: userId }).sort({ createdAt: -1 }).limit(Math.min(200, Number(limit) || 50)).lean();
}
