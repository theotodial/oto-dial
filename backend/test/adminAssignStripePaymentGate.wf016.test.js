/**
 * WF-016: Stripe-configured admin assign must not grant unpaid credits.
 */
import assert from "node:assert/strict";
import { afterEach, describe, mock, test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import User from "../src/models/User.js";
import Plan from "../src/models/Plan.js";
import Subscription from "../src/models/Subscription.js";
import AdminAuditLog from "../src/models/AdminAuditLog.js";
import {
  performAdminAssignSubscription,
  syncStripeForAdminAssign,
} from "../src/services/adminSubscriptionAssignmentService.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(
  __dirname,
  "../src/services/adminSubscriptionAssignmentService.js"
);

const USER_ID = "507f1f77bcf86cd7994390aa";
const PLAN_ID = "507f1f77bcf86cd7994390bb";
const ADMIN_ID = "507f1f77bcf86cd7994390cc";
const OP_ID = "11111111-1111-4111-8111-111111111116";

const mocks = [];
function track(m) {
  mocks.push(m);
  return m;
}

describe("WF-016 admin Stripe assign payment gate", () => {
  afterEach(() => {
    while (mocks.length) mocks.pop().restore?.();
    mock.restoreAll();
  });

  test("source: Stripe assign fails closed without stripeSubscriptionId", () => {
    const src = readFileSync(SRC, "utf8");
    assert.match(src, /WF-016/);
    assert.match(src, /admin_assign_stripe_required/);
    assert.match(src, /pending_activation/);
    assert.match(src, /deferredToInvoice/);
  });

  test("syncStripeForAdminAssign surfaces stripeError on create failure", async () => {
    const stripe = {
      subscriptions: {
        list: async () => ({ data: [] }),
        create: async () => {
          throw new Error("card_declined");
        },
      },
    };
    const out = await syncStripeForAdminAssign({
      user: { _id: USER_ID, stripeCustomerId: "cus_1", email: "a@b.c", async save() {} },
      plan: {
        _id: PLAN_ID,
        name: "Pro",
        stripeProductId: "prod_1",
        stripePriceId: "price_1",
        async save() {},
      },
      userId: USER_ID,
      planId: PLAN_ID,
      stripe,
    });
    assert.equal(out.shouldUseStripe, true);
    assert.equal(out.stripeSubscriptionId, null);
    assert.match(String(out.stripeError || ""), /card_declined/);
  });

  test("performAdminAssignSubscription refuses grant when Stripe create fails", async () => {
    Object.defineProperty(mongoose.connection, "readyState", {
      configurable: true,
      get: () => 1,
    });
    track(mock.method(AdminAuditLog, "findOne", () => ({ lean: async () => null })));
    track(
      mock.method(User, "findById", async () => ({
        _id: USER_ID,
        email: "a@b.c",
        stripeCustomerId: "cus_1",
        async save() {},
      }))
    );
    track(
      mock.method(Plan, "findById", async () => ({
        _id: PLAN_ID,
        active: true,
        name: "Basic",
        price: 19.99,
        stripeProductId: "prod_1",
        stripePriceId: "price_1SlbCBCxZc7GK7QKVTtMnI97",
        limits: { minutesTotal: 100, smsTotal: 100, numbersTotal: 1, creditsTotal: 500 },
        monthlyCreditsLimit: 500,
        async save() {},
      }))
    );

    let grants = 0;
    const result = await performAdminAssignSubscription({
      userId: USER_ID,
      planId: PLAN_ID,
      loadedCreditsInput: { hasChanges: false },
      body: { operationId: OP_ID, reason: "WF016 stripe fail" },
      adminId: ADMIN_ID,
      stripe: {
        subscriptions: {
          list: async () => ({ data: [] }),
          create: async () => {
            throw new Error("no_payment_method");
          },
        },
      },
      billingApply: async () => {
        grants += 1;
        return { ok: true };
      },
    });

    assert.equal(result.ok, false, JSON.stringify(result));
    assert.equal(result.code, "admin_assign_stripe_required");
    assert.equal(grants, 0);
  });
});
