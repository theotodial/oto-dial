/**
 * Admin-only Stripe accounting sync. Creates a real invoice marked paid_out_of_band.
 * Never charges the customer's card. Never creates or deletes catalog products/prices/webhooks.
 */
import { getStripe } from "../../config/stripe.js";

export function isAdminPanelStripeObject(obj) {
  const meta = obj?.metadata || {};
  const subMeta = obj?.parent?.subscription_details?.metadata || obj?.subscription_details?.metadata || {};
  return meta.origin === "admin_panel" || subMeta.origin === "admin_panel";
}

export async function ensureStripeCustomer({ stripe, email, name, existingId, metadata }) {
  if (!stripe) return { customerId: existingId || "", skipped: true };
  if (existingId) return { customerId: existingId, created: false };
  const customer = await stripe.customers.create({
    email: email || undefined,
    name: name || undefined,
    metadata: metadata || {},
  });
  return { customerId: customer.id, created: true };
}

export async function createPaidOutOfBandInvoice({
  stripe = getStripe(),
  customerId,
  amountUsd,
  description,
  metadata = {},
} = {}) {
  if (!stripe) return { skipped: true, invoiceId: "", reason: "stripe_not_configured" };
  if (!customerId) return { skipped: true, invoiceId: "", reason: "no_customer" };
  const cents = Math.max(0, Math.round(Number(amountUsd || 0) * 100));
  const invoice = await stripe.invoices.create({
    customer: customerId,
    auto_advance: false,
    collection_method: "send_invoice",
    days_until_due: 0,
    metadata: { origin: "admin_panel", ...metadata },
  });
  if (cents > 0) {
    await stripe.invoiceItems.create({
      customer: customerId,
      invoice: invoice.id,
      amount: cents,
      currency: "usd",
      description: description || "Admin panel grant",
      metadata: { origin: "admin_panel", ...metadata },
    });
  }
  const finalized = await stripe.invoices.finalizeInvoice(invoice.id);
  let paid = finalized;
  try {
    paid = await stripe.invoices.pay(finalized.id, { paid_out_of_band: true });
  } catch (err) {
    if (!String(err?.message || "").includes("already paid") && finalized.status !== "paid") throw err;
  }
  return {
    skipped: false,
    invoiceId: paid.id || finalized.id,
    status: paid.status || finalized.status,
    amountUsd: cents / 100,
  };
}
