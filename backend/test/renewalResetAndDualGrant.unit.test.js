import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cycleAllowanceSet, dialerPlanMinuteCap, inflatedAllowanceReport } from "../src/services/dialerCycleResetService.js";
import { computeEffectiveLimits } from "../src/config/dialerPlans.js";
import requireAdmin from "../src/middleware/requireAdmin.js";
import requireActiveSubscription from "../src/middleware/requireActiveSubscription.js";
import { processOtoVoiceEvent } from "../src/services/otovoice/billing/stripeWebhook.js";
import { isAdminPanelStripeObject } from "../src/services/adminStripeSyncService.js";
import { hasOtoVoiceLiveAccess } from "../src/services/productAccessService.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

test("Basic renewal resets included minutes to 1,500 and never stacks to 3,000", () => {
  const first = cycleAllowanceSet({ planKey: "Basic", planName: "Basic Plan", extraUserSeats: 0 });
  const leftoverAfterUse = 400;
  const stackedWouldBe = leftoverAfterUse + 1500;
  const second = cycleAllowanceSet({ planKey: "Basic", remainingCredits: stackedWouldBe, extraUserSeats: 0 });
  assert.equal(first.remainingCredits, 1500);
  assert.equal(second.remainingCredits, 1500);
  assert.notEqual(second.remainingCredits, 3000);
  assert.equal(computeEffectiveLimits("basic").monthlyFairUseMinutes, 1500);
});

test("Super renewal resets included minutes to 2,500 and SMS to 250", () => {
  const stacked = cycleAllowanceSet({
    planKey: "Super",
    planName: "Super Plan",
    remainingCredits: 5000,
    extraUserSeats: 0,
  });
  assert.equal(stacked.remainingCredits, 2500);
  assert.equal(stacked["limits.smsTotal"], 250);
  const withSeat = cycleAllowanceSet({ planKey: "Super", extraUserSeats: 1 });
  assert.equal(withSeat.remainingCredits, 3500);
});

test("inflated Basic/Super allowances are flagged above the plan cap", () => {
  const basic = inflatedAllowanceReport({ planKey: "Basic", remainingCredits: 3000, telecomCredits: 3000 });
  assert.equal(basic.cap, 1500);
  assert.ok(basic.inflated.some((row) => row.field === "remainingCredits"));
  assert.equal(inflatedAllowanceReport({ planKey: "Basic", remainingCredits: 900, telecomCredits: 1500 }), null);
  const superSms = inflatedAllowanceReport({ planKey: "Super", remainingCredits: 2500, fairUse: { includedSmsSegmentsRemaining: 500 } });
  assert.equal(superSms.smsCap, 250);
  assert.ok(superSms.inflated.some((row) => row.field === "smsRemaining"));
  assert.equal(dialerPlanMinuteCap({ planKey: "Super", extraUserSeats: 0 }), 2500);
});

test("renewal activation hard-sets remainingCredits and does not add plan credits", () => {
  const src = fs.readFileSync(path.join(root, "src/services/stripeSubscriptionService.js"), "utf8");
  assert.match(src, /target\.remainingCredits = planCredits/);
  assert.match(src, /alreadyAppliedThisInvoice/);
  assert.doesNotMatch(src, /applyRenewalCredits/);
  assert.doesNotMatch(src, /subscription_credit_grant/);
  assert.match(src, /resetDialerCycleAllowances/);
  const fair = fs.readFileSync(path.join(root, "src/services/dialerFairUseService.js"), "utf8");
  assert.match(fair, /"fairUse.monthlyMinutesUsed": 0/);
  assert.match(fair, /"fairUse.dailyOutboundCalls": 0/);
  assert.match(fair, /includedSmsSegmentsRemaining/);
});

test("admin product routes can grant either product independently", () => {
  const routes = fs.readFileSync(path.join(root, "src/routes/admin/adminProductRoutes.js"), "utf8");
  const panel = fs.readFileSync(path.join(root, "../frontend/src/pages/admin/AdminUserProductPanel.jsx"), "utf8");
  const assignVoice = fs.readFileSync(path.join(root, "src/services/adminProductControlService.js"), "utf8");
  assert.match(routes, /\/otovoice\/plan/);
  assert.match(routes, /\/otodial\/plan/);
  assert.match(routes, /\/otovoice\/wallet/);
  assert.match(routes, /\/otodial\/wallet/);
  assert.match(panel, /Assign Basic/);
  assert.match(panel, /Starter \$25/);
  assert.match(panel, /QUICK = \[15, 25, 50, 100\]/);
  assert.match(panel, /\+\$\{n\}/);
  assert.doesNotMatch(panel, /hasSubscription/);
  assert.match(assignVoice, /product: "otovoice"/);
  assert.match(assignVoice, /product: "otodial"/);
  assert.match(assignVoice, /creditOtoVoiceWallet/);
  assert.match(assignVoice, /creditDialerWallet/);
});

test("regular users get 403 on admin grant routes", async () => {
  const req = { user: { _id: "u1", role: "user", status: "active" }, userId: "u1", originalUrl: "/api/admin/products/u1/otovoice/wallet" };
  const res = mockRes();
  let nextCalled = false;
  await requireAdmin(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 403);
});

test("dialer-only access still cannot unlock unpaid dialer usage", () => {
  const req = { subscription: null, userId: "voice-only", originalUrl: "/api/calls", path: "/" };
  const res = mockRes();
  requireActiveSubscription(req, res, () => {});
  assert.equal(res.statusCode, 402);
  assert.equal(hasOtoVoiceLiveAccess({ plan: "starter", subscriptionStatus: "active", includedMinutesRemaining: 10 }), true);
});

test("admin out-of-band invoices are skipped by OTO Voice webhooks", async () => {
  assert.equal(isAdminPanelStripeObject({ metadata: { origin: "admin_panel", product: "otovoice" } }), true);
  const result = await processOtoVoiceEvent(
    {
      id: "evt_admin_voice",
      type: "invoice.paid",
      data: { object: { id: "in_admin_voice", paid: true, status: "paid", metadata: { origin: "admin_panel", product: "otovoice", app: "otovoice" }, parent: { subscription_details: { subscription: "sub_x", metadata: { app: "otovoice" } } }, lines: { data: [] } } },
    },
    { userId: "u1" },
    { env: { STRIPE_PRICE_PRO_99: "price_pro" } }
  );
  assert.equal(result.skipped, "admin_panel_invoice");
});

test("dialer invoice handler ignores OTO Voice and admin_panel invoices", () => {
  const src = fs.readFileSync(path.join(root, "src/services/stripeSubscriptionService.js"), "utf8");
  assert.match(src, /skippedAdminPanel/);
  assert.match(src, /skippedOtoVoice/);
});
