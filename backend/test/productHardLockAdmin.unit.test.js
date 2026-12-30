import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import requireActiveSubscription from "../src/middleware/requireActiveSubscription.js";
import requireAdmin from "../src/middleware/requireAdmin.js";
import { hasPaidDialerAccess } from "../src/utils/paidEntitlement.js";
import { hasOtoVoiceLiveAccess, DIALER_PLAN_REQUIRED, OTOVOICE_PLAN_REQUIRED } from "../src/services/productAccessService.js";
import { preCallCheck, canProvisionNumber } from "../src/services/otovoice/billing/metering.js";
import { processOtoVoiceEvent } from "../src/services/otovoice/billing/stripeWebhook.js";
import { isAdminPanelStripeObject } from "../src/services/adminStripeSyncService.js";
import { otoVoiceNumberCap } from "../src/services/otovoice/numbers/provisioningLock.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

test("active OTO DIAL plan does not unlock live OTO Voice", () => {
  const dialer = { id: "sub1", _id: "sub1", status: "active", active: true };
  assert.equal(hasPaidDialerAccess(dialer), true);
  assert.equal(hasOtoVoiceLiveAccess({ plan: "none", balanceUsd: 0, completedPaygDeposits: 0 }), false);
  const gate = preCallCheck({ plan: "none", balanceUsd: 0 }, "standard");
  assert.equal(gate.allowed, false);
  assert.equal(gate.code, OTOVOICE_PLAN_REQUIRED);
});

test("active OTO Voice plan or wallet does not unlock OTO DIAL", () => {
  const req = { subscription: null, userId: "voice-only", originalUrl: "/api/calls", path: "/" };
  const res = mockRes();
  let nextCalled = false;
  requireActiveSubscription(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 402);
  assert.equal(res.body.code, DIALER_PLAN_REQUIRED);
  assert.equal(hasOtoVoiceLiveAccess({ plan: "starter", subscriptionStatus: "active", includedMinutesRemaining: 10 }), true);
  assert.equal(hasPaidDialerAccess(null), false);
});

test("Test Lab stays free without an OTO Voice plan", () => {
  assert.equal(preCallCheck({ balanceUsd: 0 }, "standard", { free: true }).allowed, true);
});

test("OTO Voice 1-number cap rejects a second number", () => {
  assert.equal(otoVoiceNumberCap({}), 1);
  assert.equal(canProvisionNumber({ plan: "pro", subscriptionStatus: "active", includedNumbersQuota: 1 }, 1).allowed, false);
  assert.equal(canProvisionNumber({ plan: "elite", subscriptionStatus: "active", includedNumbersQuota: 2, numberLimitOverride: 2 }, 1).allowed, true);
});

test("regular users get 403 on admin product routes", async () => {
  const req = { user: { _id: "u1", role: "user", status: "active" }, userId: "u1", originalUrl: "/api/admin/products/u1/otodial/wallet" };
  const res = mockRes();
  let nextCalled = false;
  await requireAdmin(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 403);
});

test("admin product routes are mounted behind requireAdmin", () => {
  const routes = fs.readFileSync(path.join(root, "src/routes/admin/adminProductRoutes.js"), "utf8");
  const mounts = fs.readFileSync(path.join(root, "src/routes/admin/adminRoutes.js"), "utf8");
  assert.match(routes, /requireAdmin/);
  assert.match(mounts, /adminProductRoutes/);
  for (const needle of ["/otodial/plan", "/otodial/trial", "/otodial/wallet", "/otovoice/plan", "/otovoice/wallet", "/numbers/release"]) {
    assert.match(routes, new RegExp(needle.replace("/", "\\/")));
  }
});

test("admin Stripe invoices are ignored by OTO Voice credit handlers", async () => {
  assert.equal(isAdminPanelStripeObject({ metadata: { origin: "admin_panel" } }), true);
  const result = await processOtoVoiceEvent(
    {
      id: "evt_admin",
      type: "invoice.paid",
      data: { object: { id: "in_admin", paid: true, status: "paid", metadata: { origin: "admin_panel", app: "otovoice", product: "otovoice" }, parent: { subscription_details: { subscription: "sub_x", metadata: { app: "otovoice" } } }, lines: { data: [] } } },
    },
    { userId: "u1" },
    { env: { STRIPE_PRICE_PRO_99: "price_pro" } }
  );
  assert.equal(result.skipped, "admin_panel_invoice");
});

test("OTO Voice invoice.paid requires a settled invoice", async () => {
  const result = await processOtoVoiceEvent(
    {
      id: "evt_open",
      type: "invoice.paid",
      data: { object: { id: "in_open", paid: false, status: "open", parent: { subscription_details: { subscription: "sub_x", metadata: { app: "otovoice", planKey: "pro" } } }, lines: { data: [{ pricing: { price_details: { price: "price_pro" } } }] } } },
    },
    { userId: "u1" },
    { env: { STRIPE_PRICE_PRO_99: "price_pro" } }
  );
  assert.equal(result.skipped, "invoice_not_settled");
});

test("dialer fair-use and paid-lock source guards remain in place", () => {
  const fair = fs.readFileSync(path.join(root, "src/services/dialerFairUseService.js"), "utf8");
  const paid = fs.readFileSync(path.join(root, "src/utils/paidEntitlement.js"), "utf8");
  const numbers = fs.readFileSync(path.join(root, "src/routes/otovoiceNumbersRoutes.js"), "utf8");
  const provision = fs.readFileSync(path.join(root, "src/services/otovoice/numbers/provisioning.js"), "utf8");
  assert.match(fair, /dailyOutboundCallCap|fair.?use/i);
  assert.match(paid, /invoice.paid|stripeInvoiceIsSettled/);
  assert.match(numbers, /OTOVOICE_NUMBER_LIMIT/);
  assert.match(numbers, /hasOtoVoiceLiveAccess/);
  assert.match(provision, /rollbackFailedOtoVoiceNumberPurchase|persistFail/);
});
