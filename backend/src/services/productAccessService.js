/**
 * Product isolation: OTO DIAL and OTO Voice are billed separately.
 * A dialer plan never unlocks live OTO Voice, and an OTO Voice plan/wallet never unlocks the dialer.
 */
import { hasPaidDialerAccess } from "../utils/paidEntitlement.js";
import { activePlan } from "./otovoice/billing/metering.js";
import { MIN_WALLET_FOR_CALL_USD } from "./otovoice/billing/config.js";
import Subscription from "../models/Subscription.js";
import OtoVoiceWallet from "../models/otovoice/OtoVoiceWallet.js";
import { getLatestSubscription } from "./subscriptionService.js";
import { getWalletSummary } from "./dialerWalletService.js";

export const PRODUCT_LOCK_MESSAGE =
  "OTO DIAL and OTO Voice are billed separately. Subscribe or top up to activate this product.";

export const DIALER_PLAN_REQUIRED = "DIALER_PLAN_REQUIRED";
export const OTOVOICE_PLAN_REQUIRED = "OTOVOICE_PLAN_REQUIRED";

export function isAdminTrialExpired(entity, now = new Date()) {
  if (!entity?.isAdminTrial || !entity?.trialEndsAt) return false;
  return new Date(entity.trialEndsAt).getTime() <= now.getTime();
}

export function hasOtoVoiceLiveAccess(wallet, now = new Date()) {
  if (!wallet || typeof wallet !== "object") return false;
  if (wallet.adminSuspended || wallet.blocked) return false;
  if (isAdminTrialExpired(wallet, now)) return false;
  if (activePlan(wallet)) return true;
  if (Number(wallet.completedPaygDeposits || 0) > 0) return true;
  if (Number(wallet.balanceUsd || 0) >= MIN_WALLET_FOR_CALL_USD) return true;
  return false;
}

export function dialerLockPayload(subscription) {
  return {
    success: false,
    error: PRODUCT_LOCK_MESSAGE,
    code: DIALER_PLAN_REQUIRED,
    product: "otodial",
    status: subscription?.status || null,
  };
}

export function otoVoiceLockPayload(wallet) {
  return {
    success: false,
    error: PRODUCT_LOCK_MESSAGE,
    code: OTOVOICE_PLAN_REQUIRED,
    product: "otovoice",
    message: PRODUCT_LOCK_MESSAGE,
    plan: wallet?.plan || "none",
    balanceUsd: Number(wallet?.balanceUsd || 0),
  };
}

export async function loadDialerAccess(userId) {
  const sub = await getLatestSubscription(userId);
  const paid = hasPaidDialerAccess(sub) && !isAdminTrialExpired(sub);
  return { subscription: sub, paid };
}

export async function loadOtoVoiceAccess(userId) {
  const wallet = await OtoVoiceWallet.findOne({ userId }).lean();
  return { wallet, live: hasOtoVoiceLiveAccess(wallet) };
}

export async function loadProductAccess(userId) {
  const [{ subscription, paid }, { wallet, live }, dialerWallet] = await Promise.all([
    loadDialerAccess(userId),
    loadOtoVoiceAccess(userId),
    getWalletSummary(userId).catch(() => ({ balanceUsd: 0 })),
  ]);
  return {
    otodial: {
      active: paid,
      plan: subscription?.planName || subscription?.planKey || null,
      status: subscription?.status || null,
      trialEndsAt: subscription?.trialEndsAt || null,
      autoRenew: subscription?.autoRenew !== false,
      walletUsd: Number(dialerWallet?.balanceUsd || 0),
    },
    otovoice: {
      active: live,
      plan: wallet?.plan || "none",
      status: wallet?.subscriptionStatus || "none",
      balanceUsd: Number(wallet?.balanceUsd || 0),
      walletUsd: Number(wallet?.balanceUsd || 0),
      trialEndsAt: wallet?.trialEndsAt || null,
      autoRenew: wallet?.autoRenew !== false,
      suspended: Boolean(wallet?.adminSuspended || wallet?.blocked),
    },
    message: PRODUCT_LOCK_MESSAGE,
  };
}

export async function expireAdminTrials({ now = new Date() } = {}) {
  const dialer = await Subscription.updateMany(
    {
      isAdminTrial: true,
      status: "active",
      trialEndsAt: { $lte: now },
    },
    { $set: { status: "cancelled", autoRenew: false } }
  );
  const voice = await OtoVoiceWallet.updateMany(
    {
      isAdminTrial: true,
      trialEndsAt: { $lte: now },
      subscriptionStatus: { $in: ["active", "trialing"] },
    },
    {
      $set: {
        plan: "none",
        subscriptionStatus: "canceled",
        includedMinutesRemaining: 0,
        includedNumbersQuota: 0,
        aiRoutingPaused: true,
        autoRenew: false,
      },
    }
  );
  return {
    dialerExpired: dialer.modifiedCount || 0,
    voiceExpired: voice.modifiedCount || 0,
  };
}
