import Stripe from "stripe";
import mongoose from "mongoose";
import OtoVoiceWallet from "../../../models/otovoice/OtoVoiceWallet.js";
import OtoVoiceWalletLedger from "../../../models/otovoice/OtoVoiceWalletLedger.js";
import OtoVoiceStripeEvent from "../../../models/otovoice/OtoVoiceStripeEvent.js";
import { PLANS, buildPriceMap, resolvePrice } from "./config.js";
import OtoVoiceNumber from "../../../models/otovoice/OtoVoiceNumber.js";
import { provisionNumber, releaseNumber } from "../numbers/provisioning.js";
import { stripeInvoiceIsSettled } from "../../../utils/paidEntitlement.js";
import { isAdminPanelStripeObject } from "../../adminStripeSyncService.js";

/**
 * POST /api/otovoice/webhooks/stripe — OTO Voice's own Stripe endpoint (signing secret STRIPE_WEBHOOK_SECRET_OTOVOICE).
 * The OTO DIAL dialer webhook (/api/webhooks/stripe, STRIPE_WEBHOOK_SECRET) is separate and unchanged.
 * Stripe delivers every account event to every endpoint, so anything not tagged as OTO Voice is acknowledged and ignored.
 */

const round4 = (n) => Math.round(Number(n || 0) * 10000) / 10000;
const toDate = (s) => (s ? new Date(Number(s) * 1000) : null);
const isOid = (v) => mongoose.isValidObjectId(String(v || "")) && /^[a-f0-9]{24}$/i.test(String(v || ""));

let stripeSingleton = null;
function defaultStripe() {
  if (!stripeSingleton) stripeSingleton = new Stripe(process.env.STRIPE_SECRET_KEY || "sk_test_unset");
  return stripeSingleton;
}

export function invoiceSubscriptionMeta(invoice) {
  return invoice?.parent?.subscription_details?.metadata || invoice?.subscription_details?.metadata || {};
}
export function invoiceSubscriptionId(invoice) {
  const v = invoice?.parent?.subscription_details?.subscription || invoice?.subscription || "";
  return typeof v === "string" ? v : v?.id || "";
}
function linePriceId(line) {
  const p = line?.pricing?.price_details?.price || line?.price?.id || line?.price || "";
  return typeof p === "string" ? p : p?.id || "";
}
function subscriptionPriceIds(sub) {
  return (sub?.items?.data || []).map((i) => (typeof i?.price === "string" ? i.price : i?.price?.id)).filter(Boolean);
}

/** null when the event is not OTO Voice's (dialer events, other apps). */
export function otovoiceEventContext(event, env = process.env) {
  const obj = event?.data?.object || {};
  const map = buildPriceMap(env);
  if (event.type.startsWith("checkout.session.")) {
    return obj.metadata?.app === "otovoice" ? { userId: obj.metadata.otovoiceUserId || "" } : null;
  }
  if (event.type.startsWith("invoice.")) {
    const meta = invoiceSubscriptionMeta(obj);
    const ours = meta.app === "otovoice" || (obj.metadata?.app === "otovoice") || (obj.lines?.data || []).some((l) => map.has(linePriceId(l)));
    return ours ? { userId: meta.otovoiceUserId || obj.metadata?.otovoiceUserId || "" } : null;
  }
  if (event.type.startsWith("customer.subscription.")) {
    const ours = obj.metadata?.app === "otovoice" || subscriptionPriceIds(obj).some((id) => map.has(id));
    return ours ? { userId: obj.metadata?.otovoiceUserId || "" } : null;
  }
  return null;
}

async function findWallet(W, { userId, subscriptionId, customerId }) {
  if (isOid(userId)) {
    return W.findOneAndUpdate({ userId }, { $setOnInsert: { userId, balanceUsd: 0, billingMode: "payg" } }, { new: true, upsert: true });
  }
  if (subscriptionId) {
    const w = await W.findOne({ stripeSubscriptionId: subscriptionId });
    if (w) return w;
  }
  if (customerId) return W.findOne({ stripeCustomerId: customerId });
  return null;
}

async function downgrade(W, L, wallet, { status, eventId, objectId, reason, subscriptionId = "" }) {
  const paused = Number(wallet.balanceUsd || 0) <= 0;
  const set = { subscriptionStatus: status, includedMinutesRemaining: 0, includedNumbersQuota: 0, aiRoutingPaused: paused };
  if (status === "canceled") Object.assign(set, { plan: "none", stripeSubscriptionId: "", billingMode: "payg", includedMinutesTotal: 0 });
  // Extra lines billed on this plan subscription stop with it (restored by customer.subscription.updated when it is healthy again).
  if (extraLinesRideOn(wallet, subscriptionId || wallet.stripeSubscriptionId)) {
    set.extraConcurrentLines = 0;
    if (status === "canceled") Object.assign(set, { stripeExtraLineItemId: "", stripeExtraLineSubscriptionId: "" });
  }
  await W.updateOne({ _id: wallet._id }, { $set: set });
  await L.create({ userId: wallet.userId, type: "subscription_change", plan: status === "canceled" ? "none" : wallet.plan, stripeEventId: eventId, stripeObjectId: objectId, note: reason + (paused ? "; AI routing paused (wallet <= 0)" : "") });
  return { downgraded: true, paused };
}

/** Number add-on subscriptions never touch the wallet's plan subscription. */
export function isNumberAddonEvent(event, env = process.env) {
  const obj = event?.data?.object || {};
  if (event.type.startsWith("checkout.session.")) return obj.metadata?.kind === "number_addon";
  if (event.type.startsWith("invoice.")) {
    if (invoiceSubscriptionMeta(obj).kind === "number_addon") return true;
    const kinds = (obj.lines?.data || []).map((l) => resolvePrice(linePriceId(l), env)?.kind).filter(Boolean);
    return kinds.length > 0 && kinds.every((k) => k === "number_addon");
  }
  if (event.type.startsWith("customer.subscription.")) {
    if (obj.metadata?.kind === "number_addon") return true;
    const kinds = subscriptionPriceIds(obj).map((id) => resolvePrice(id, env)?.kind).filter(Boolean);
    return kinds.length > 0 && kinds.every((k) => k === "number_addon");
  }
  return false;
}

async function processNumberAddonEvent(event, deps = {}) {
  const N = deps.OtoVoiceNumber || OtoVoiceNumber;
  const obj = event.data.object || {};
  const subIdOf = (v) => (typeof v === "string" ? v : v?.id || "");
  switch (event.type) {
    case "checkout.session.completed": {
      const meta = obj.metadata || {};
      if (!isOid(meta.otovoiceNumberId) || !isOid(meta.otovoiceUserId)) return { skipped: "no_number" };
      if (obj.payment_status !== "paid") return { skipped: "not_paid" };
      const doc = await N.findOneAndUpdate(
        { _id: meta.otovoiceNumberId, userId: meta.otovoiceUserId, status: { $in: ["pending_payment", "failed"] } },
        { $set: { stripeSubscriptionId: subIdOf(obj.subscription), status: "provisioning", error: "" } },
        { new: true }
      );
      if (!doc) return { skipped: "number_not_pending" };
      const r = await (deps.provisionNumber || provisionNumber)(doc._id).catch((err) => ({ ok: false, error: err.message }));
      return { numberProvisioned: Boolean(r.ok), error: r.ok ? undefined : r.error };
    }
    case "invoice.payment_failed": {
      const sub = invoiceSubscriptionId(obj);
      if (!sub) return { skipped: "no_subscription" };
      await N.updateOne({ stripeSubscriptionId: sub, status: "active" }, { $set: { status: "past_due", error: "Monthly payment for this number failed. Update your card in Manage Billing." } });
      return { numberPastDue: true };
    }
    case "invoice.paid": {
      if (!stripeInvoiceIsSettled(obj) && obj.paid !== true && obj.status !== "paid") return { skipped: "invoice_not_settled" };
      const sub = invoiceSubscriptionId(obj);
      if (sub) await N.updateOne({ stripeSubscriptionId: sub, status: "past_due" }, { $set: { status: "active", error: "" } });
      return { numberPaid: true };
    }
    case "customer.subscription.deleted": {
      const doc = await N.findOne({ stripeSubscriptionId: obj.id, status: { $ne: "released" } }).lean();
      if (!doc) return { skipped: "number_not_found" };
      const r = await (deps.releaseNumber || releaseNumber)(doc._id).catch((err) => ({ ok: false, error: err.message }));
      if (!r.ok) throw new Error("number release failed: " + (r.error || ""));
      return { numberReleased: true };
    }
    default:
      return { skipped: "number_addon_event" };
  }
}

export function isExtraLineEvent(event, env = process.env) {
  const obj = event?.data?.object || {};
  if (event.type.startsWith("checkout.session.")) return obj.metadata?.kind === "extra_line";
  if (event.type.startsWith("invoice.")) {
    if (invoiceSubscriptionMeta(obj).kind === "extra_line") return true;
    const kinds = (obj.lines?.data || []).map((l) => resolvePrice(linePriceId(l), env)?.kind).filter(Boolean);
    return kinds.length > 0 && kinds.every((k) => k === "extra_line");
  }
  if (event.type.startsWith("customer.subscription.")) {
    if (obj.metadata?.kind === "extra_line") return true;
    const kinds = subscriptionPriceIds(obj).map((id) => resolvePrice(id, env)?.kind).filter(Boolean);
    return kinds.includes("extra_line") && !kinds.includes("plan");
  }
  return false;
}

/** Extra-line quantity and the subscription item that carries it. */
export function extraLineFromSub(sub, env = process.env) {
  let qty = 0;
  let itemId = "";
  for (const item of sub?.items?.data || []) {
    const pid = typeof item?.price === "string" ? item.price : item?.price?.id;
    if (resolvePrice(pid, env)?.kind === "extra_line") {
      qty += Math.max(0, Number(item.quantity) || 0);
      if (!itemId && item.id) itemId = String(item.id);
    }
  }
  return { qty, itemId };
}

async function extraLineQtyFromSub(sub, env) {
  return extraLineFromSub(sub, env).qty;
}

const LIVE_SUB_STATUSES = ["active", "trialing"];

/** Wallet for a standalone extra-line subscription event: metadata user, then the stored add-on subscription, then the customer. */
async function findExtraLineWallet(W, { userId, subscriptionId, customerId }) {
  if (isOid(userId)) {
    const w = await W.findOne({ userId });
    if (w) return w;
  }
  if (subscriptionId) {
    const w = await W.findOne({ stripeExtraLineSubscriptionId: subscriptionId });
    if (w) return w;
  }
  if (customerId) return W.findOne({ stripeCustomerId: customerId });
  return null;
}

/** True when the wallet's extra lines ride on this (plan) subscription rather than a separate add-on subscription. */
function extraLinesRideOn(wallet, subscriptionId) {
  const extraSub = String(wallet?.stripeExtraLineSubscriptionId || "");
  if (extraSub) return extraSub === String(subscriptionId || "");
  return Boolean(wallet?.stripeExtraLineItemId) || Number(wallet?.extraConcurrentLines || 0) > 0;
}

async function processExtraLineEvent(event, ctx, deps = {}) {
  const W = deps.OtoVoiceWallet || OtoVoiceWallet;
  const env = deps.env || process.env;
  const obj = event.data.object || {};
  const stripe = deps.stripe || defaultStripe();
  switch (event.type) {
    case "checkout.session.completed": {
      const meta = obj.metadata || {};
      if (!isOid(meta.otovoiceUserId)) return { skipped: "no_user" };
      const subId = typeof obj.subscription === "string" ? obj.subscription : obj.subscription?.id || "";
      if (obj.status && obj.status !== "complete") return { skipped: "session_not_complete" };
      let qty = 1;
      let itemId = "";
      if (subId) {
        try {
          const sub = await stripe.subscriptions.retrieve(subId);
          const ex = extraLineFromSub(sub, env);
          qty = Math.max(1, ex.qty);
          itemId = ex.itemId;
        } catch {
          qty = 1;
        }
      }
      await W.findOneAndUpdate(
        { userId: meta.otovoiceUserId },
        { $set: { extraConcurrentLines: qty, stripeExtraLineSubscriptionId: subId, stripeExtraLineItemId: itemId, ...(obj.customer ? { stripeCustomerId: String(obj.customer) } : {}) }, $setOnInsert: { balanceUsd: 0, billingMode: "payg" } },
        { upsert: true }
      );
      return { extraConcurrentLines: qty };
    }
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const wallet = await findExtraLineWallet(W, { userId: ctx.userId, subscriptionId: obj.id, customerId: obj.customer });
      if (!wallet) return { skipped: "wallet_not_found" };
      if (wallet.stripeExtraLineSubscriptionId && wallet.stripeExtraLineSubscriptionId !== obj.id) return { skipped: "other_extra_line_subscription" };
      if (event.type.endsWith("deleted") || ["canceled", "incomplete_expired"].includes(String(obj.status || ""))) {
        await W.updateOne({ _id: wallet._id }, { $set: { extraConcurrentLines: 0, stripeExtraLineSubscriptionId: "", stripeExtraLineItemId: "" } });
        return { extraConcurrentLines: 0, cleared: true };
      }
      const ex = extraLineFromSub(obj, env);
      // past_due / unpaid / paused / incomplete: no paid extra lines until Stripe reports the subscription healthy again.
      const qty = LIVE_SUB_STATUSES.includes(String(obj.status || "")) ? ex.qty : 0;
      await W.updateOne({ _id: wallet._id }, { $set: { extraConcurrentLines: qty, stripeExtraLineSubscriptionId: obj.id, stripeExtraLineItemId: ex.itemId } });
      return { extraConcurrentLines: qty, status: obj.status || "" };
    }
    case "invoice.payment_failed": {
      const subId = invoiceSubscriptionId(obj);
      const wallet = await findExtraLineWallet(W, { userId: ctx.userId, subscriptionId: subId, customerId: obj.customer });
      if (!wallet) return { skipped: "wallet_not_found" };
      if (subId && wallet.stripeExtraLineSubscriptionId && wallet.stripeExtraLineSubscriptionId !== subId) return { skipped: "other_extra_line_subscription" };
      await W.updateOne({ _id: wallet._id }, { $set: { extraConcurrentLines: 0 } });
      return { extraConcurrentLines: 0, reason: "payment_failed" };
    }
    case "invoice.paid": {
      const subId = invoiceSubscriptionId(obj);
      if (!subId) return { skipped: "not_subscription_invoice" };
      const wallet = await findExtraLineWallet(W, { userId: ctx.userId, subscriptionId: subId, customerId: obj.customer });
      if (!wallet) return { skipped: "wallet_not_found" };
      if (wallet.stripeExtraLineSubscriptionId && wallet.stripeExtraLineSubscriptionId !== subId) return { skipped: "other_extra_line_subscription" };
      try {
        const sub = await stripe.subscriptions.retrieve(subId);
        if (!LIVE_SUB_STATUSES.includes(String(sub?.status || ""))) return { skipped: "subscription_not_live" };
        const ex = extraLineFromSub(sub, env);
        await W.updateOne({ _id: wallet._id }, { $set: { extraConcurrentLines: ex.qty, stripeExtraLineSubscriptionId: subId, stripeExtraLineItemId: ex.itemId } });
        return { extraConcurrentLines: ex.qty, restored: true };
      } catch {
        return { skipped: "subscription_lookup_failed" };
      }
    }
    default:
      return { skipped: "extra_line_event" };
  }
}

export async function processOtoVoiceEvent(event, ctx, deps = {}) {
  const W = deps.OtoVoiceWallet || OtoVoiceWallet;
  const L = deps.OtoVoiceWalletLedger || OtoVoiceWalletLedger;
  const env = deps.env || process.env;
  const obj = event.data.object || {};
  if (isNumberAddonEvent(event, env)) return processNumberAddonEvent(event, deps);
  if (isExtraLineEvent(event, env)) return processExtraLineEvent(event, ctx, deps);

  switch (event.type) {
    case "checkout.session.completed": {
      const meta = obj.metadata || {};
      if (obj.mode === "payment" && meta.kind === "payg_topup") {
        if (obj.payment_status !== "paid") return { skipped: "not_paid" };
        const d = resolvePrice(meta.priceId, env);
        if (!d || d.kind !== "topup") return { skipped: "unknown_topup_price" };
        if (Number(obj.amount_total || 0) + 1 < Math.round(d.amountUsd * 100)) return { skipped: "amount_mismatch" };
        if (!isOid(meta.otovoiceUserId)) return { skipped: "no_user" };
        const key = `topup:${obj.id}`;
        try {
          await L.create({ userId: meta.otovoiceUserId, type: "topup", amountUsd: d.amountUsd, stripeEventId: event.id, stripeObjectId: obj.id, idempotencyKey: key, note: d.envName });
        } catch (err) {
          if (err?.code === 11000) return { duplicate: true };
          throw err;
        }
        const set = { aiRoutingPaused: false };
        if (obj.customer) set.stripeCustomerId = String(obj.customer);
        const w = await W.findOneAndUpdate(
          { userId: meta.otovoiceUserId },
          { $inc: { balanceUsd: d.amountUsd, completedPaygDeposits: 1, totalDepositedUsd: d.amountUsd }, $set: set, $setOnInsert: { billingMode: "payg" } },
          { new: true, upsert: true }
        );
        await L.updateOne({ idempotencyKey: key }, { $set: { balanceAfterUsd: round4(w.balanceUsd) } });
        return { credited: d.amountUsd, balanceUsd: round4(w.balanceUsd), completedPaygDeposits: w.completedPaygDeposits };
      }
      if (obj.mode === "subscription" && isOid(meta.otovoiceUserId)) {
        const set = {};
        if (obj.customer) set.stripeCustomerId = String(obj.customer);
        if (obj.subscription) set.stripeSubscriptionId = String(typeof obj.subscription === "string" ? obj.subscription : obj.subscription.id);
        await W.findOneAndUpdate({ userId: meta.otovoiceUserId }, { $set: set, $setOnInsert: { balanceUsd: 0, billingMode: "payg" } }, { upsert: true });
        return { linked: true };
      }
      return { skipped: "not_applicable" };
    }

    case "invoice.paid": {
      if (isAdminPanelStripeObject(obj)) return { skipped: "admin_panel_invoice" };
      if (!stripeInvoiceIsSettled(obj)) return { skipped: "invoice_not_settled" };
      const subscriptionId = invoiceSubscriptionId(obj);
      if (!subscriptionId) return { skipped: "not_subscription_invoice" };
      const meta = invoiceSubscriptionMeta(obj);
      const lines = obj.lines?.data || [];
      let plan = null;
      let line = null;
      for (const l of lines) {
        const d = resolvePrice(linePriceId(l), env);
        if (d?.kind === "plan" && !l.proration) { plan = PLANS[d.planKey]; line = l; }
      }
      if (!plan && PLANS[meta.planKey]) plan = PLANS[meta.planKey];
      if (!plan) return { skipped: "no_plan_line" };
      const wallet = await findWallet(W, { userId: ctx.userId || meta.otovoiceUserId, subscriptionId, customerId: obj.customer });
      if (!wallet) return { skipped: "wallet_not_found" };
      const key = `cycle:${obj.id}`;
      try {
        await L.create({ userId: wallet.userId, type: "subscription_cycle", plan: plan.key, minutes: plan.includedMinutes, amountUsd: 0, stripeEventId: event.id, stripeObjectId: obj.id, idempotencyKey: key, note: `${plan.name} cycle: ${plan.includedMinutes} min, ${plan.includedNumbers} number(s)` });
      } catch (err) {
        if (err?.code === 11000) return { duplicate: true };
        throw err;
      }
      const period = line?.period || {};
      await W.updateOne({ _id: wallet._id }, {
        $set: {
          plan: plan.key, subscriptionStatus: "active", billingMode: "subscription", stripeSubscriptionId: subscriptionId,
          ...(obj.customer ? { stripeCustomerId: String(obj.customer) } : {}),
          includedMinutesRemaining: plan.includedMinutes, includedMinutesTotal: plan.includedMinutes, includedNumbersQuota: Number(wallet.numberLimitOverride || 0) > 0 ? Number(wallet.numberLimitOverride) : 1,
          cycleStart: toDate(period.start) || new Date(), cycleEnd: toDate(period.end), lastInvoiceId: obj.id, aiRoutingPaused: false,
        },
      });
      return { reset: true, plan: plan.key, includedMinutes: plan.includedMinutes };
    }

    case "invoice.payment_failed": {
      const subscriptionId = invoiceSubscriptionId(obj);
      if (!subscriptionId) return { skipped: "not_subscription_invoice" };
      const wallet = await findWallet(W, { userId: ctx.userId, subscriptionId, customerId: obj.customer });
      if (!wallet) return { skipped: "wallet_not_found" };
      if (wallet.stripeSubscriptionId && wallet.stripeSubscriptionId !== subscriptionId) return { skipped: "other_subscription" };
      return downgrade(W, L, wallet, { status: "past_due", eventId: event.id, objectId: obj.id, reason: "Invoice payment failed", subscriptionId });
    }

    case "customer.subscription.deleted": {
      const wallet = await findWallet(W, { userId: ctx.userId, subscriptionId: obj.id, customerId: obj.customer });
      if (!wallet) return { skipped: "wallet_not_found" };
      if (wallet.stripeSubscriptionId && wallet.stripeSubscriptionId !== obj.id) return { skipped: "other_subscription" };
      return downgrade(W, L, wallet, { status: "canceled", eventId: event.id, objectId: obj.id, reason: "Subscription canceled", subscriptionId: obj.id });
    }

    case "customer.subscription.updated": {
      const wallet = await findWallet(W, { userId: ctx.userId, subscriptionId: obj.id, customerId: obj.customer });
      if (!wallet) return { skipped: "wallet_not_found" };
      if (wallet.stripeSubscriptionId && wallet.stripeSubscriptionId !== obj.id) return { skipped: "other_subscription" };
      const status = String(obj.status || "");
      if (["past_due", "unpaid", "incomplete_expired", "canceled", "paused"].includes(status)) {
        return downgrade(W, L, wallet, { status: status === "incomplete_expired" ? "canceled" : status, eventId: event.id, objectId: obj.id, reason: `Subscription ${status}`, subscriptionId: obj.id });
      }
      if (!["active", "trialing"].includes(status)) return { skipped: `status_${status}` };
      const planKey = subscriptionPriceIds(obj).map((id) => resolvePrice(id, env)).find((d) => d?.kind === "plan")?.planKey;
      const plan = PLANS[planKey];
      if (!plan) return { skipped: "no_plan_item" };
      const set = { subscriptionStatus: status, stripeSubscriptionId: obj.id, billingMode: "subscription" };
      // Only an already-active plan that changed tier is re-scoped here; first activation waits for invoice.paid.
      if (wallet.plan !== "none" && wallet.plan !== plan.key && ["active", "trialing"].includes(wallet.subscriptionStatus)) {
        const used = Math.max(0, Number(wallet.includedMinutesTotal || 0) - Number(wallet.includedMinutesRemaining || 0));
        Object.assign(set, { plan: plan.key, includedMinutesTotal: plan.includedMinutes, includedMinutesRemaining: Math.max(0, plan.includedMinutes - used), includedNumbersQuota: Number(wallet.numberLimitOverride || 0) > 0 ? Number(wallet.numberLimitOverride) : 1 });
        await L.create({ userId: wallet.userId, type: "subscription_change", plan: plan.key, stripeEventId: event.id, stripeObjectId: obj.id, note: `Plan changed ${wallet.plan} -> ${plan.key}; ${used} min already used this cycle` });
      }
      // Extra lines on the plan subscription follow its item quantity both ways (added, reduced, or removed).
      if (!wallet.stripeExtraLineSubscriptionId || wallet.stripeExtraLineSubscriptionId === obj.id) {
        const ex = extraLineFromSub(obj, env);
        Object.assign(set, { extraConcurrentLines: ex.qty, stripeExtraLineItemId: ex.itemId, stripeExtraLineSubscriptionId: ex.qty > 0 ? obj.id : "" });
      }
      await W.updateOne({ _id: wallet._id }, { $set: set });
      return { updated: true, plan: set.plan || wallet.plan, status };
    }
    default:
      return { skipped: "unhandled_type" };
  }
}

export function createOtoVoiceStripeWebhookHandler(deps = {}) {
  return async function otovoiceStripeWebhook(req, res) {
    const env = deps.env || process.env;
    const secret = String(env.STRIPE_WEBHOOK_SECRET_OTOVOICE || "").trim();
    if (!secret) return res.status(503).json({ error: "otovoice_webhook_not_configured" });
    const sig = req.headers?.["stripe-signature"];
    const raw = req.body;
    if (!sig || !(Buffer.isBuffer(raw) || typeof raw === "string")) return res.status(400).json({ error: "invalid_signature" });
    let event;
    try {
      event = (deps.stripe || defaultStripe()).webhooks.constructEvent(raw, sig, secret);
    } catch {
      return res.status(400).json({ error: "invalid_signature" });
    }
    const ctx = otovoiceEventContext(event, env);
    if (!ctx) return res.status(200).json({ received: true, ignored: true });

    const E = deps.OtoVoiceStripeEvent || OtoVoiceStripeEvent;
    try {
      await E.create({ eventId: event.id, type: event.type, status: "processing", userId: String(ctx.userId || "") });
    } catch (err) {
      if (err?.code === 11000) return res.status(200).json({ received: true, duplicate: true });
      console.error("[OtoVoice Billing] event store failed:", err.message);
      return res.status(500).json({ error: "event_store_failed" });
    }
    try {
      const result = await processOtoVoiceEvent(event, ctx, deps);
      await E.updateOne({ eventId: event.id }, { $set: { status: result?.skipped ? "ignored" : "processed", note: String(result?.skipped || "") } });
      console.log(`[OtoVoice Billing] ${event.type} ${event.id} -> ${JSON.stringify(result)}`);
      return res.status(200).json({ received: true, result });
    } catch (err) {
      // Let Stripe retry: forget the event so the retry is processed.
      await E.deleteOne({ eventId: event.id }).catch(() => {});
      console.error(`[OtoVoice Billing] ${event.type} ${event.id} failed: ${err.message}`);
      return res.status(500).json({ error: "processing_failed" });
    }
  };
}

export default createOtoVoiceStripeWebhookHandler;
