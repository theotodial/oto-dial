import { PLANS, PAYG_RATES, SMS_RATE_PER_SEGMENT_USD, MIN_WALLET_FOR_CALL_USD } from "./config.js";
import { cartesiaEnabled, isCartesiaVoice } from "../providers/tts/cartesia.js";

const round4 = (n) => Math.round(Number(n || 0) * 10000) / 10000;
const ACTIVE_STATUSES = new Set(["active", "trialing"]);
export const TOP_UP_PATH = "/otovoice/billing";

/** Same rule the streaming engine uses to pick TTS (resolveEngineTts): Cartesia voice or Cartesia selected. */
export function voiceTierFor(agent, integration = null, { cartesiaOn = cartesiaEnabled() } = {}) {
  if (!cartesiaOn) return "standard";
  if (isCartesiaVoice(agent?.voice || "")) return "cartesia";
  if (integration?.providers?.tts?.provider === "cartesia") return "cartesia";
  return "standard";
}

export function activePlan(wallet) {
  const p = PLANS[wallet?.plan];
  return p && ACTIVE_STATUSES.has(String(wallet?.subscriptionStatus || "")) ? p : null;
}

/** How a minute of this tier is paid for: included plan minutes first (when covered), else wallet at a rate. */
export function quote(wallet, tier = "standard") {
  const t = tier === "cartesia" ? "cartesia" : "standard";
  const plan = activePlan(wallet);
  if (!plan) return { plan: null, tier: t, covered: false, includedRemaining: 0, rateUsd: PAYG_RATES[t] };
  const covered = plan.coveredTiers.includes(t);
  return { plan: plan.key, tier: t, covered, includedRemaining: covered ? Math.max(0, Math.floor(Number(wallet?.includedMinutesRemaining || 0))) : 0, rateUsd: plan.overage[t] };
}

export function computeCallCharge(wallet, minutes, tier = "standard") {
  const m = Math.max(0, Math.ceil(Number(minutes) || 0));
  const q = quote(wallet, tier);
  const includedUsed = q.covered ? Math.min(m, q.includedRemaining) : 0;
  const walletMinutes = m - includedUsed;
  return { ...q, minutes: m, includedUsed, walletMinutes, costUsd: round4(walletMinutes * q.rateUsd) };
}

/** Seconds of talk time the account can pay for right now (zero-bleed guard for long calls). */
export function affordableSeconds(wallet, tier = "standard") {
  const q = quote(wallet, tier);
  const balance = Math.max(0, Number(wallet?.balanceUsd || 0));
  const walletMinutes = q.rateUsd > 0 ? Math.floor(round4(balance / q.rateUsd)) : 0;
  return (q.includedRemaining + walletMinutes) * 60;
}

/**
 * Gate before a billable AI call (phone outbound / inbound / API / campaign). Test-mode phone tests and
 * browser Test Lab calls never come through here as billable (free = true or sandbox modes).
 */
export function preCallCheck(wallet, tier = "standard", { free = false } = {}) {
  const balanceUsd = round4(wallet?.balanceUsd || 0);
  if (free) return { allowed: true, reason: "test_mode", balanceUsd };
  const live = Boolean(activePlan(wallet) || Number(wallet?.completedPaygDeposits || 0) > 0 || balanceUsd >= MIN_WALLET_FOR_CALL_USD);
  const trialExpired = Boolean(wallet?.isAdminTrial && wallet?.trialEndsAt && new Date(wallet.trialEndsAt).getTime() <= Date.now());
  if (!live || wallet?.adminSuspended || wallet?.blocked || trialExpired) {
    return {
      allowed: false,
      reason: "otovoice_plan_required",
      code: "OTOVOICE_PLAN_REQUIRED",
      balanceUsd,
      requiredUsd: MIN_WALLET_FOR_CALL_USD,
      tier: tier === "cartesia" ? "cartesia" : "standard",
      topUpUrl: TOP_UP_PATH,
      message: "OTO DIAL and OTO Voice are billed separately. Subscribe or top up to activate this product.",
    };
  }
  const q = quote(wallet, tier);
  if (q.covered && q.includedRemaining >= 1) return { allowed: true, reason: "included_minutes", balanceUsd, includedRemaining: q.includedRemaining };
  const requiredUsd = Math.max(MIN_WALLET_FOR_CALL_USD, q.rateUsd);
  if (balanceUsd >= requiredUsd && !(wallet?.aiRoutingPaused && balanceUsd <= 0)) return { allowed: true, reason: "wallet", balanceUsd, rateUsd: q.rateUsd };
  const paused = Boolean(wallet?.aiRoutingPaused);
  return {
    allowed: false,
    reason: paused ? "ai_routing_paused" : "insufficient_balance",
    balanceUsd,
    requiredUsd,
    tier: q.tier,
    topUpUrl: TOP_UP_PATH,
    message: q.plan && q.covered
      ? `Your ${PLANS[q.plan].name} minutes for this cycle are used up and your OTO Voice wallet has $${balanceUsd.toFixed(2)}. Top up at least $${requiredUsd.toFixed(2)} in Billing to keep calling.`
      : `Your OTO Voice wallet has $${balanceUsd.toFixed(2)}. Add funds in Billing (at least $${requiredUsd.toFixed(2)}) or choose a plan to place AI calls.`,
  };
}

/** Extra Telnyx numbers beyond the plan quota need an add-on; nothing is provisioned without quota. */
export function canProvisionNumber(wallet, ownedCount = 0) {
  const override = Number(wallet?.numberLimitOverride || 0);
  const cap = override > 0 ? Math.floor(override) : 1;
  if (Number(ownedCount) >= cap) {
    return { allowed: false, reason: "number_quota_reached", quota: cap, topUpUrl: TOP_UP_PATH, message: "OTO Voice allows 1 active number unless an admin raises the limit." };
  }
  const quota = activePlan(wallet) ? Math.min(cap, Math.max(0, Number(wallet?.includedNumbersQuota || 0))) : 0;
  if (Number(ownedCount) < quota) return { allowed: true, reason: "within_quota", quota };
  return { allowed: false, reason: quota ? "number_quota_reached" : "no_plan", quota, topUpUrl: TOP_UP_PATH, message: quota ? `Your plan includes ${quota} number${quota > 1 ? "s" : ""}. Upgrade your plan in Billing to add more.` : "Choose an OTO Voice plan in Billing to get a dedicated number." };
}

async function ensureWallet(WalletModel, userId) {
  return WalletModel.findOneAndUpdate(
    { userId },
    { $setOnInsert: { userId, balanceUsd: 0, billingMode: "payg" } },
    { new: true, upsert: true }
  );
}

/**
 * Charge a finished call exactly once (ledger idempotency key call:<callId>): included minutes first, then wallet.
 * Returns the charge actually applied.
 */
export async function applyCallCharge({ WalletModel, LedgerModel, userId, callId, minutes, tier = "standard", mode = "" }) {
  const key = `call:${callId}`;
  if (callId) {
    const prior = await LedgerModel.findOne({ idempotencyKey: key }).lean();
    if (prior) return { duplicate: true, costUsd: Math.abs(prior.amountUsd || 0), includedUsed: prior.includedMinutesUsed || 0, minutes: prior.minutes || 0, tier: prior.tier, rateUsd: prior.rateUsd };
  }
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const wallet = await ensureWallet(WalletModel, userId);
    const charge = computeCallCharge(wallet, minutes, tier);
    let ledger = null;
    if (attempt === 0) {
      try {
        ledger = await LedgerModel.create({ userId, type: "call_usage", amountUsd: -charge.costUsd, minutes: charge.minutes, includedMinutesUsed: charge.includedUsed, tier: charge.tier, rateUsd: charge.rateUsd, plan: charge.plan || "payg", callId: String(callId || ""), idempotencyKey: callId ? key : undefined, note: mode });
      } catch (err) {
        if (err?.code === 11000) return { duplicate: true, ...charge };
        throw err;
      }
    }
    const filter = { _id: wallet._id, includedMinutesRemaining: wallet.includedMinutesRemaining ?? 0 };
    if (wallet.includedMinutesRemaining == null) delete filter.includedMinutesRemaining;
    const updated = await WalletModel.findOneAndUpdate(
      filter,
      { $inc: { includedMinutesRemaining: -charge.includedUsed, balanceUsd: -charge.costUsd, totalMinutesUsed: charge.minutes, totalSpentUsd: charge.costUsd } },
      { new: true }
    );
    if (updated) {
      if (callId) {
        await LedgerModel.updateOne({ idempotencyKey: key }, { $set: { amountUsd: -charge.costUsd, includedMinutesUsed: charge.includedUsed, rateUsd: charge.rateUsd, balanceAfterUsd: round4(updated.balanceUsd), includedMinutesAfter: updated.includedMinutesRemaining } });
      } else if (ledger?._id) {
        await LedgerModel.updateOne({ _id: ledger._id }, { $set: { balanceAfterUsd: round4(updated.balanceUsd), includedMinutesAfter: updated.includedMinutesRemaining } });
      }
      return { duplicate: false, ...charge, balanceAfterUsd: round4(updated.balanceUsd), includedMinutesAfter: updated.includedMinutesRemaining };
    }
  }
  throw new Error("wallet_update_conflict");
}

/** SMS sent by an OTO Voice agent: $0.02 per segment from the wallet (email is free). */
export async function applySmsCharge({ WalletModel, LedgerModel, userId, segments = 1, ref = "" }) {
  const n = Math.max(1, Math.ceil(Number(segments) || 1));
  const costUsd = round4(n * SMS_RATE_PER_SEGMENT_USD);
  const key = ref ? `sms:${ref}` : undefined;
  try {
    await LedgerModel.create({ userId, type: "sms_usage", amountUsd: -costUsd, rateUsd: SMS_RATE_PER_SEGMENT_USD, idempotencyKey: key, note: `${n} segment(s)` });
  } catch (err) {
    if (err?.code === 11000) return { duplicate: true, costUsd };
    throw err;
  }
  await ensureWallet(WalletModel, userId);
  const updated = await WalletModel.findOneAndUpdate({ userId }, { $inc: { balanceUsd: -costUsd, totalSpentUsd: costUsd } }, { new: true });
  return { duplicate: false, costUsd, balanceAfterUsd: round4(updated?.balanceUsd) };
}
