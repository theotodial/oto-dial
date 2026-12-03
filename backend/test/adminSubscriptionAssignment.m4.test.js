/**
 * M4 — Admin assign / change-plan / entitlement load (mocked).
 */
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import mongoose from "mongoose";
import User from "../src/models/User.js";
import Plan from "../src/models/Plan.js";
import Subscription from "../src/models/Subscription.js";
import AdminAuditLog from "../src/models/AdminAuditLog.js";
import {
  performAdminAssignSubscription,
  performAdminChangePlan,
  performAdminLoadEntitlements,
} from "../src/services/adminSubscriptionAssignmentService.js";
import {
  parseAdminOperationIdentity,
  adminCreditGrantIdempotencyKey,
  ADMIN_AUDIT_ACTION,
} from "../src/services/adminAuditLogService.js";
const USER_ID = "507f1f77bcf86cd7994390aa";
const ADMIN_ID = "507f1f77bcf86cd7994390dd";
const PLAN_ID = "507f1f77bcf86cd7994390cc";
const OP_ID = "11111111-1111-4111-8111-111111111111";

let mocks = [];
function track(m) {
  mocks.push(m);
  return m;
}
afterEach(() => {
  for (const m of mocks.splice(0)) {
    try {
      m.mock.restore();
    } catch {
      /* ignore */
    }
  }
});

test("M4 parseAdminOperationIdentity rejects blank reason and bad operationId", () => {
  assert.equal(parseAdminOperationIdentity({ operationId: OP_ID, reason: "" }).error, "reason_required");
  assert.equal(
    parseAdminOperationIdentity({ operationId: "not-a-uuid", reason: "ok" }).error,
    "operation_id_invalid"
  );
  assert.equal(parseAdminOperationIdentity({ operationId: OP_ID, reason: "fix" }).ok, true);
});

test("M4 credit grant idempotency key is operation-scoped", () => {
  assert.equal(
    adminCreditGrantIdempotencyKey(OP_ID),
    `admin:subscription:${OP_ID}:credit-grant`
  );
});

test("M4 assign grants via billingApply with session; writes audit", async () => {
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => 1,
  });

  const plan = {
    _id: PLAN_ID,
    name: "Pro",
    planName: "Pro",
    active: true,
    limits: { minutesTotal: 100, smsTotal: 50, numbersTotal: 1, creditsTotal: 1500 },
    monthlyCreditsLimit: 1500,
    async save() {
      return this;
    },
  };

  const createdSubs = [];
  let grantCalls = [];
  let auditDocs = [];
  const fakeSession = {
    async withTransaction(fn) {
      return fn();
    },
    async endSession() {},
  };

  track(mock.method(mongoose, "startSession", async () => fakeSession));
  track(mock.method(User, "findById", async () => ({ _id: USER_ID, email: "u@t.test" })));
  track(mock.method(Plan, "findById", async () => plan));
  track(mock.method(AdminAuditLog, "findOne", () => ({ lean: async () => null })));
  track(mock.method(Subscription, "updateMany", async () => ({ modifiedCount: 0 })));
  track(
    mock.method(Subscription, "create", async (docs) => {
      const sub = {
        ...docs[0],
        _id: new mongoose.Types.ObjectId(),
        addons: docs[0].addons || { minutes: 0, sms: 0 },
        async save() {
          return this;
        },
      };
      createdSubs.push(sub);
      return [sub];
    })
  );
  track(mock.method(Subscription, "findById", (id) => ({
    session: async () => createdSubs.find((s) => String(s._id) === String(id)) || createdSubs[0],
    then: (resolve, reject) =>
      Promise.resolve(createdSubs.find((s) => String(s._id) === String(id)) || createdSubs[0]).then(
        resolve,
        reject
      ),
  })));
  track(mock.method(User, "findByIdAndUpdate", async () => ({})));
  track(mock.method(User, "updateOne", async () => ({})));
  track(mock.method(AdminAuditLog, "create", async (docs) => {
    auditDocs.push(docs[0]);
    return [{ ...docs[0], _id: new mongoose.Types.ObjectId() }];
  }));

  const result = await performAdminAssignSubscription({
    userId: USER_ID,
    planId: PLAN_ID,
    loadedCreditsInput: { hasChanges: false },
    body: { operationId: OP_ID, reason: "Comp for outage" },
    adminId: ADMIN_ID,
    stripe: null,
    billingApply: async (params) => {
      grantCalls.push(params);
      assert.ok(params.session);
      assert.equal(params.type, "admin_adjustment");
      assert.equal(params.amount, 1500);
      assert.equal(params.idempotencyKey, adminCreditGrantIdempotencyKey(OP_ID));
      return {
        ok: true,
        duplicate: false,
        ledger: { _id: new mongoose.Types.ObjectId(), amount: 1500 },
      };
    },
  });

  assert.equal(result.ok, true);
  assert.equal(grantCalls.length, 1);
  assert.equal(auditDocs.length, 1);
  assert.equal(auditDocs[0].actionType, ADMIN_AUDIT_ACTION.SUBSCRIPTION_ASSIGN);
  assert.equal(String(auditDocs[0].adminId), ADMIN_ID);
  assert.equal(auditDocs[0].reason, "Comp for outage");
  assert.equal(createdSubs[0].remainingCredits, 0); // grant via gateway, not direct set before call
});

test("M4 assign rejects missing reason", async () => {
  const result = await performAdminAssignSubscription({
    userId: USER_ID,
    planId: PLAN_ID,
    loadedCreditsInput: { hasChanges: false },
    body: { operationId: OP_ID, reason: "   " },
    adminId: ADMIN_ID,
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, "reason_required");
});

test("M4 assign duplicate operationId returns without second grant", async () => {
  const existing = {
    operationId: OP_ID,
    adminId: ADMIN_ID,
    targetUserId: USER_ID,
    actionType: ADMIN_AUDIT_ACTION.SUBSCRIPTION_ASSIGN,
    reason: "Comp for outage",
    planId: PLAN_ID,
    status: "completed",
    subscriptionId: "507f1f77bcf86cd7994390ee",
  };
  track(mock.method(AdminAuditLog, "findOne", () => ({ lean: async () => existing })));
  track(mock.method(User, "findById", async () => ({ _id: USER_ID })));
  track(mock.method(Plan, "findById", async () => ({
    _id: PLAN_ID,
    active: true,
    name: "Pro",
    limits: { minutesTotal: 1, smsTotal: 1, numbersTotal: 1 },
  })));
  track(mock.method(Subscription, "findById", async () => ({
    _id: existing.subscriptionId,
    addons: { sms: 0, minutes: 0 },
  })));

  let grants = 0;
  const result = await performAdminAssignSubscription({
    userId: USER_ID,
    planId: PLAN_ID,
    loadedCreditsInput: { hasChanges: false },
    body: { operationId: OP_ID, reason: "Comp for outage" },
    adminId: ADMIN_ID,
    billingApply: async () => {
      grants += 1;
      return { ok: true };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.duplicate, true);
  assert.equal(grants, 0);
});

test("M4 change-plan preserves positive wallet (no grant)", async () => {
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => 1,
  });
  const plan = {
    _id: PLAN_ID,
    name: "Pro",
    active: true,
    limits: { minutesTotal: 10, smsTotal: 10, numbersTotal: 1, creditsTotal: 1000 },
    monthlyCreditsLimit: 1000,
    async save() {
      return this;
    },
  };
  const sub = {
    _id: new mongoose.Types.ObjectId(),
    userId: USER_ID,
    planId: PLAN_ID,
    status: "active",
    remainingCredits: 400,
    telecomCredits: 400,
    addons: { sms: 0, minutes: 0 },
    async save() {
      return this;
    },
  };
  const fakeSession = {
    async withTransaction(fn) {
      return fn();
    },
    async endSession() {},
  };
  track(mock.method(mongoose, "startSession", async () => fakeSession));
  track(mock.method(AdminAuditLog, "findOne", () => ({ lean: async () => null })));
  track(mock.method(Plan, "findById", async () => plan));
  track(mock.method(Subscription, "findOne", () => ({
    sort() {
      return this;
    },
    session() {
      return this;
    },
    then: (resolve, reject) => Promise.resolve(sub).then(resolve, reject),
  })));
  track(mock.method(Subscription, "findById", () => ({
    session: async () => sub,
    then: (resolve, reject) => Promise.resolve(sub).then(resolve, reject),
  })));
  track(mock.method(User, "findByIdAndUpdate", async () => ({})));
  track(mock.method(User, "updateOne", async () => ({})));
  track(mock.method(AdminAuditLog, "create", async (docs) => [{ ...docs[0] }]));

  let grants = 0;
  const result = await performAdminChangePlan({
    userId: USER_ID,
    planId: PLAN_ID,
    loadedCreditsInput: { hasChanges: false },
    body: { operationId: OP_ID, reason: "Upgrade plan" },
    adminId: ADMIN_ID,
    billingApply: async () => {
      grants += 1;
      return { ok: true, ledger: {} };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(grants, 0);
  assert.equal(result.grant?.amount, 0);
});

test("M4 load entitlements does not call billingApply; writes audit", async () => {
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => 1,
  });
  const sub = {
    _id: new mongoose.Types.ObjectId(),
    userId: USER_ID,
    planId: PLAN_ID,
    status: "active",
    remainingCredits: 100,
    telecomCredits: 100,
    addons: { sms: 0, minutes: 0 },
    async save() {
      return this;
    },
  };
  const fakeSession = {
    async withTransaction(fn) {
      return fn();
    },
    async endSession() {},
  };
  track(mock.method(mongoose, "startSession", async () => fakeSession));
  track(mock.method(AdminAuditLog, "findOne", () => ({ lean: async () => null })));
  track(mock.method(Subscription, "findOne", () => ({
    sort() {
      return this;
    },
    session() {
      return this;
    },
    then: (resolve, reject) => Promise.resolve(sub).then(resolve, reject),
  })));
  track(mock.method(Subscription, "findById", () => ({
    session: async () => sub,
  })));
  let audit = null;
  track(mock.method(AdminAuditLog, "create", async (docs) => {
    audit = docs[0];
    return [docs[0]];
  }));

  const result = await performAdminLoadEntitlements({
    userId: USER_ID,
    body: {
      operationId: OP_ID,
      reason: "Promo SMS pack",
      loadedSms: 50,
    },
    adminId: ADMIN_ID,
  });
  assert.equal(result.ok, true);
  assert.equal(sub.addons.sms, 50);
  assert.equal(sub.remainingCredits, 100);
  assert.equal(audit.actionType, ADMIN_AUDIT_ACTION.SUBSCRIPTION_LOAD_ENTITLEMENTS);
  assert.equal(audit.creditGrant.amount, 0);
});

test("M4 conflict on same operationId different reason", async () => {
  track(mock.method(AdminAuditLog, "findOne", () => ({
    lean: async () => ({
      operationId: OP_ID,
      adminId: ADMIN_ID,
      targetUserId: USER_ID,
      actionType: ADMIN_AUDIT_ACTION.SUBSCRIPTION_ASSIGN,
      reason: "Original reason",
      planId: PLAN_ID,
      status: "completed",
    }),
  })));
  track(mock.method(User, "findById", async () => ({ _id: USER_ID })));
  track(mock.method(Plan, "findById", async () => ({
    _id: PLAN_ID,
    active: true,
    name: "Pro",
    limits: { minutesTotal: 1, smsTotal: 1, numbersTotal: 1 },
  })));

  const result = await performAdminAssignSubscription({
    userId: USER_ID,
    planId: PLAN_ID,
    loadedCreditsInput: { hasChanges: false },
    body: { operationId: OP_ID, reason: "Different reason" },
    adminId: ADMIN_ID,
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, "operation_id_reason_conflict");
});
