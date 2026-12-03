/**
 * Opt-in M4 admin assignment integration (real replica set required).
 *
 *   ADMIN_ASSIGN_M4_INTEGRATION_TEST=1 MONGODB_URI=mongodb://127.0.0.1:27017/otodial-test?replicaSet=rs0 \
 *     node --test backend/test/adminSubscriptionAssignment.m4.integration.test.js
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import mongoose from "mongoose";
import User from "../src/models/User.js";
import Plan from "../src/models/Plan.js";
import Subscription from "../src/models/Subscription.js";
import CreditLedger from "../src/models/CreditLedger.js";
import AdminAuditLog from "../src/models/AdminAuditLog.js";
import { performAdminAssignSubscription } from "../src/services/adminSubscriptionAssignmentService.js";
import { adminCreditGrantIdempotencyKey } from "../src/services/adminAuditLogService.js";
import {
  performAdminSetTrialSubscription,
  trialCreditGrantIdempotencyKey,
} from "../src/services/planInitialCreditGrantService.js";

const URI = process.env.MONGODB_URI || process.env.MONGO_URI || "";
const ENABLED = process.env.ADMIN_ASSIGN_M4_INTEGRATION_TEST === "1" && Boolean(URI);

if (!ENABLED) {
  test(
    "M4 admin assign Mongo integration (skipped — set ADMIN_ASSIGN_M4_INTEGRATION_TEST=1 and MONGODB_URI)",
    { skip: true },
    () => {}
  );
} else {
  test("M4 admin assign: ledger + audit + idempotent retry", async () => {
    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(URI, {
        serverSelectionTimeoutMS: 15_000,
        connectTimeoutMS: 15_000,
      });
    }
    const stamp = Date.now();
    const operationId = crypto.randomUUID();
    const adminId = new mongoose.Types.ObjectId();
    let userId;
    let planId;
    const keys = [];

    try {
      const user = await User.create({
        email: `m4-assign-${stamp}@example.test`,
        password: "integration-test-password-placeholder",
        remainingCredits: 0,
      });
      userId = user._id;
      const plan = await Plan.create({
        name: `m4-plan-${stamp}`,
        price: 0,
        active: true,
        limits: { minutesTotal: 10, smsTotal: 10, numbersTotal: 1, creditsTotal: 250 },
        monthlyCreditsLimit: 250,
      });
      planId = plan._id;

      const r1 = await performAdminAssignSubscription({
        userId,
        planId,
        loadedCreditsInput: { hasChanges: false },
        body: { operationId, reason: "integration assign" },
        adminId,
        stripe: null,
      });
      assert.equal(r1.ok, true);
      assert.equal(r1.duplicate, false);

      const key = adminCreditGrantIdempotencyKey(operationId);
      keys.push(key);
      const ledger = await CreditLedger.findOne({ idempotencyKey: key }).lean();
      assert.ok(ledger);
      assert.equal(Number(ledger.amount), 250);

      const audit = await AdminAuditLog.findOne({ operationId }).lean();
      assert.ok(audit);
      assert.equal(String(audit.adminId), String(adminId));

      const sub = await Subscription.findById(r1.subscription._id).lean();
      assert.equal(Number(sub.remainingCredits), 250);

      const r2 = await performAdminAssignSubscription({
        userId,
        planId,
        loadedCreditsInput: { hasChanges: false },
        body: { operationId, reason: "integration assign" },
        adminId,
        stripe: null,
      });
      assert.equal(r2.ok, true);
      assert.equal(r2.duplicate, true);
      assert.equal(await CreditLedger.countDocuments({ idempotencyKey: key }), 1);
    } finally {
      await CreditLedger.deleteMany({ idempotencyKey: { $in: keys } }).catch(() => {});
      await AdminAuditLog.deleteMany({ operationId }).catch(() => {});
      if (userId) {
        await Subscription.deleteMany({ userId }).catch(() => {});
        await User.deleteMany({ _id: userId }).catch(() => {});
      }
      if (planId) await Plan.deleteMany({ _id: planId }).catch(() => {});
      await mongoose.disconnect().catch(() => {});
    }
  });

  test("M4 trial: gateway grant exactly once; retry same subscription key is duplicate", async () => {
    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(URI, {
        serverSelectionTimeoutMS: 15_000,
        connectTimeoutMS: 15_000,
      });
    }
    const stamp = Date.now();
    let userId;
    let trialKeys = [];

    try {
      await Plan.findOneAndUpdate(
        { name: "Trial" },
        {
          $setOnInsert: {
            type: "trial",
            name: "Trial",
            planName: "Trial",
            price: 0,
            limits: { minutesTotal: 100, smsTotal: 50, numbersTotal: 1 },
            active: true,
          },
        },
        { upsert: true, new: true }
      );

      const user = await User.create({
        email: `m4-trial-${stamp}@example.test`,
        password: "integration-test-password-placeholder",
        remainingCredits: 0,
      });
      userId = user._id;

      const r1 = await performAdminSetTrialSubscription({
        userId,
        trialDays: 7,
      });
      assert.equal(r1.ok, true);
      assert.equal(Number(r1.grant?.amount), 100);

      const key = trialCreditGrantIdempotencyKey(r1.subscription._id);
      trialKeys.push(key);
      const ledger = await CreditLedger.findOne({ idempotencyKey: key }).lean();
      assert.ok(ledger);
      assert.equal(Number(ledger.amount), 100);
      assert.equal(ledger.type, "subscription_credit_grant");

      const sub = await Subscription.findById(r1.subscription._id).lean();
      assert.equal(Number(sub.remainingCredits), 100);

      // Same key cannot double-grant (simulates in-txn retry of gateway).
      const { applyBillingEvent } = await import("../src/services/billingEnforcementGateway.js");
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          const dup = await applyBillingEvent({
            userId,
            amount: 100,
            type: "subscription_credit_grant",
            reason: "admin_trial_plan_grant",
            idempotencyKey: key,
            allowNegative: true,
            sourceService: "m4.integration.retry",
            session,
          });
          assert.equal(dup.duplicate, true);
        });
      } finally {
        await session.endSession().catch(() => {});
      }

      const subAfter = await Subscription.findById(r1.subscription._id).lean();
      assert.equal(Number(subAfter.remainingCredits), 100);
      assert.equal(await CreditLedger.countDocuments({ idempotencyKey: key }), 1);
    } finally {
      await CreditLedger.deleteMany({ idempotencyKey: { $in: trialKeys } }).catch(() => {});
      if (userId) {
        await Subscription.deleteMany({ userId }).catch(() => {});
        await User.deleteMany({ _id: userId }).catch(() => {});
      }
      await mongoose.disconnect().catch(() => {});
    }
  });
}
