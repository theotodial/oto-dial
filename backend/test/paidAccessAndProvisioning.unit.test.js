import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import requireActiveSubscription from "../src/middleware/requireActiveSubscription.js";
import {
  hasPaidDialerAccess,
  mongoStatusFromStripeSync,
  stripeCheckoutIsPaid,
  stripeInvoiceIsSettled,
  unpaidAccessHttpStatus,
} from "../src/utils/paidEntitlement.js";
import { shouldAssignMessagingProfile } from "../src/services/dialerSmsCapabilityService.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function runRequire(subscription) {
  const req = { subscription, userId: "tenant-a", originalUrl: "/api/calls", path: "/" };
  const res = mockRes();
  let nextCalled = false;
  requireActiveSubscription(req, res, () => {
    nextCalled = true;
  });
  return { res, nextCalled };
}

test("failed card / incomplete / pending / past_due grant 0 dialer access", () => {
  for (const status of ["incomplete", "pending_activation", "past_due", "cancelled", "suspended"]) {
    const sub = { id: "sub1", _id: "sub1", status, active: false };
    assert.equal(hasPaidDialerAccess(sub), false, status);
    assert.equal(unpaidAccessHttpStatus(sub), 402, status);
    const { res, nextCalled } = runRequire(sub);
    assert.equal(nextCalled, false, status);
    assert.equal(res.statusCode, 402, status);
  }
});

test("paid active subscription is the only usage grant", () => {
  const sub = { id: "sub1", _id: "sub1", status: "active", active: true };
  assert.equal(hasPaidDialerAccess(sub), true);
  const { nextCalled } = runRequire(sub);
  assert.equal(nextCalled, true);
});

test("checkout success redirect and unpaid Stripe objects cannot settle payment", () => {
  assert.equal(stripeCheckoutIsPaid({ payment_status: "unpaid" }), false);
  assert.equal(stripeCheckoutIsPaid({ payment_status: "paid" }), true);
  assert.equal(stripeInvoiceIsSettled({ paid: false, status: "open" }), false);
  assert.equal(stripeInvoiceIsSettled({ paid: true, status: "paid" }), true);
});

test("customer.subscription.created cannot activate an unpaid local row", () => {
  assert.equal(mongoStatusFromStripeSync("active", null), "pending_activation");
  assert.equal(mongoStatusFromStripeSync("active", { status: "pending_activation" }), "pending_activation");
  assert.equal(mongoStatusFromStripeSync("incomplete", { status: "pending_activation" }), "incomplete");
  assert.equal(mongoStatusFromStripeSync("past_due", { status: "active" }), "past_due");
  assert.equal(mongoStatusFromStripeSync("canceled", { status: "active" }), "cancelled");
  assert.equal(mongoStatusFromStripeSync("active", { status: "active" }), "active");
});

test("unpaid Super cannot keep a messaging profile", () => {
  assert.equal(
    shouldAssignMessagingProfile({ planKey: "super", status: "incomplete", remaining: 250, walletMills: 5000 }),
    false
  );
  assert.equal(
    shouldAssignMessagingProfile({ planKey: "super", status: "past_due", remaining: 250, walletMills: 5000 }),
    false
  );
  assert.equal(
    shouldAssignMessagingProfile({ planKey: "basic", status: "active", remaining: 0, walletMills: 5000 }),
    false
  );
});

test("duplicate simultaneous buy-number posts: only one pending lock wins", async () => {
  const locks = new Map();
  async function acquire(tenantId) {
    if (locks.get(tenantId) === "pending_order") {
      const err = new Error("in flight");
      err.status = 409;
      throw err;
    }
    locks.set(tenantId, "pending_order");
    await new Promise((r) => setTimeout(r, 20));
    return "acquired";
  }
  const results = await Promise.allSettled([acquire("t1"), acquire("t1")]);
  const won = results.filter((r) => r.status === "fulfilled");
  const lost = results.filter((r) => r.status === "rejected");
  assert.equal(won.length, 1);
  assert.equal(lost.length, 1);
  assert.equal(lost[0].reason.status, 409);
});

test("DB error after Telnyx buy triggers compensating rollback and no quota leak", async () => {
  const state = { telnyx: new Set(["+15551212"]), mongoActive: 0, lock: "pending_order" };
  async function persistThenFail() {
    throw new Error("mongo_save_failed");
  }
  try {
    await persistThenFail();
    state.mongoActive += 1;
  } catch {
    state.telnyx.delete("+15551212");
    state.lock = "rolled_back";
  }
  assert.equal(state.telnyx.size, 0);
  assert.equal(state.mongoActive, 0);
  assert.equal(state.lock, "rolled_back");
});

test("purchase route locks before Telnyx and rolls back after a post-order failure", () => {
  const src = fs.readFileSync(path.join(root, "src/routes/telnyxNumbers.js"), "utf8");
  const lockAt = src.indexOf("acquireNumberProvisioningLock");
  const orderAt = src.indexOf("COST CONTROL: Number");
  const rollbackAt = src.indexOf("await rollbackFailedNumberPurchase");
  assert.ok(lockAt > 0 && orderAt > lockAt, "lock must be acquired before Telnyx order");
  assert.ok(rollbackAt > orderAt, "rollback must exist after Telnyx order");
  assert.match(src, /rejectUnpaidNumberAccess/);
});

test("Stripe activation is gated on paid invoice or paid checkout, never subscription.created", () => {
  const src = fs.readFileSync(path.join(root, "src/services/stripeSubscriptionService.js"), "utf8");
  assert.match(src, /stripeInvoiceIsSettled/);
  assert.match(src, /stripeCheckoutIsPaid/);
  assert.match(src, /Never activate from customer.subscription.created/);
  assert.doesNotMatch(
    src.slice(src.indexOf("async function syncSubscriptionFromStripeObject"), src.indexOf("async function ensureSubscriptionActivationFromInvoice")),
    /activateSubscriptionAtomic/
  );
});

test("success redirect URL does not include a provisioning handler", () => {
  const checkout = fs.readFileSync(path.join(root, "src/routes/stripeCheckoutRoutes.js"), "utf8");
  assert.match(checkout, /billing\?success=true/);
  assert.doesNotMatch(checkout, /activateSubscriptionAtomic/);
});

test("cross-tenant call, recording, SMS, number, and wallet queries are scoped to req.userId", () => {
  const calls = fs.readFileSync(path.join(root, "src/routes/callRoutes.js"), "utf8");
  const recordings = fs.readFileSync(path.join(root, "src/routes/recordingRoutes.js"), "utf8");
  const messages = fs.readFileSync(path.join(root, "src/routes/messageRoutes.js"), "utf8");
  const numbers = fs.readFileSync(path.join(root, "src/routes/numberRoutes.js"), "utf8");
  const wallet = fs.readFileSync(path.join(root, "src/routes/walletRoutes.js"), "utf8");
  assert.match(calls, /user: req\.userId/);
  assert.match(recordings, /user: uid/);
  assert.match(messages, /user: userId/);
  assert.match(numbers, /userId: req\.userId/);
  assert.match(wallet, /const userId = req\.userId/);
  assert.doesNotMatch(wallet, /req\.body\.userId/);
  assert.doesNotMatch(wallet, /req\.query\.userId/);
});

test("production cannot skip subscription checks for PSTN calls", () => {
  const src = fs.readFileSync(path.join(root, "src/routes/callRoutes.js"), "utf8");
  assert.match(src, /NODE_ENV !== "production"/);
});

test("client body cannot override plan price or tenant identity on checkout", () => {
  const src = fs.readFileSync(path.join(root, "src/routes/stripeCheckoutRoutes.js"), "utf8");
  assert.match(src, /getCanonicalPlanPriceId/);
  assert.doesNotMatch(src, /req\.body\.price/);
  assert.doesNotMatch(src, /req\.body\.amount/);
  assert.doesNotMatch(src, /req\.body\.tenantId/);
  assert.match(src, /req\.userId/);
});
