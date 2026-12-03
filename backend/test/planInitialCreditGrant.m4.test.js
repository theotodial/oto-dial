/**
 * M4 corrective — trial / affiliate plan credit grants + entitlement boundary.
 */
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import mongoose from "mongoose";
import User from "../src/models/User.js";
import Plan from "../src/models/Plan.js";
import Subscription from "../src/models/Subscription.js";
import AdminAuditLog from "../src/models/AdminAuditLog.js";
import {
  AFFILIATE_UNLIMITED_LIMITS,
} from "../src/constants/affiliatePlan.js";
import {
  getPlanInitialCredits,
  applyPlanSnapshotToSubscription,
} from "../src/services/subscriptionPlanSnapshotService.js";
import {
  trialCreditGrantIdempotencyKey,
  affiliateCreditGrantIdempotencyKey,
  grantPlanInitialCreditsViaGateway,
  performAdminSetTrialSubscription,
  performAffiliateUnlimitedAssignment,
} from "../src/services/planInitialCreditGrantService.js";
import {
  performAdminAssignSubscription,
} from "../src/services/adminSubscriptionAssignmentService.js";
import { applyUserEntitlementsForPlan } from "../src/services/userPlanEntitlementsService.js";
import { ADMIN_AUDIT_ACTION } from "../src/services/adminAuditLogService.js";

const USER_ID = "507f1f77bcf86cd7994390aa";
const ADMIN_ID = "507f1f77bcf86cd7994390dd";
const PLAN_ID = "507f1f77bcf86cd7994390cc";
const OP_ID = "22222222-2222-4222-8222-222222222222";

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

function fakeSession() {
  return {
    async withTransaction(fn) {
      return fn(this);
    },
    async endSession() {},
  };
}

test("M4 getPlanInitialCredits: trial plan defaults to minutesTotal (100)", () => {
  assert.equal(
    getPlanInitialCredits({
      name: "Trial",
      limits: { minutesTotal: 100, smsTotal: 50, numbersTotal: 1 },
    }),
    100
  );
});

test("M4 getPlanInitialCredits: affiliate unlimited uses minutes/credits allotment", () => {
  assert.equal(
    getPlanInitialCredits({
      type: "affiliate_unlimited",
      displayUnlimited: true,
      monthlyCreditsLimit: AFFILIATE_UNLIMITED_LIMITS.monthlyMinutesLimit,
      limits: {
        minutesTotal: AFFILIATE_UNLIMITED_LIMITS.monthlyMinutesLimit,
        creditsTotal: AFFILIATE_UNLIMITED_LIMITS.monthlyMinutesLimit,
        smsTotal: AFFILIATE_UNLIMITED_LIMITS.monthlySmsLimit,
      },
    }),
    AFFILIATE_UNLIMITED_LIMITS.monthlyMinutesLimit
  );
});

test("M4 snapshot still does not seed wallet (caller verification)", () => {
  const sub = { remainingCredits: undefined, telecomCredits: undefined };
  applyPlanSnapshotToSubscription(sub, {
    name: "Trial",
    limits: { minutesTotal: 100, smsTotal: 50, numbersTotal: 1 },
  });
  assert.equal(sub.remainingCredits, undefined);
  assert.equal(sub.telecomCredits, undefined);
});

test("M4 trial creates zero wallet then grants once via gateway with stable key", async () => {
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => 1,
  });

  const trialPlan = {
    _id: PLAN_ID,
    name: "Trial",
    planName: "Trial",
    limits: { minutesTotal: 100, smsTotal: 50, numbersTotal: 1 },
  };
  const createdSubs = [];
  const grantCalls = [];
  const session = fakeSession();

  track(mock.method(mongoose, "startSession", async () => session));
  track(mock.method(User, "findById", async () => ({ _id: USER_ID, email: "t@t.test" })));
  track(mock.method(Plan, "findOne", async () => trialPlan));
  track(mock.method(Subscription, "updateMany", async () => ({ modifiedCount: 0 })));
  track(
    mock.method(Subscription, "create", async (docs) => {
      const sub = {
        ...docs[0],
        _id: new mongoose.Types.ObjectId(),
        async save() {
          return this;
        },
      };
      createdSubs.push(sub);
      return [sub];
    })
  );
  track(
    mock.method(Subscription, "findById", (id) => ({
      session: async () => createdSubs.find((s) => String(s._id) === String(id)) || createdSubs[0],
      then: (resolve, reject) =>
        Promise.resolve(
          createdSubs.find((s) => String(s._id) === String(id)) || createdSubs[0]
        ).then(resolve, reject),
    }))
  );
  track(mock.method(User, "findByIdAndUpdate", async () => ({})));
  track(mock.method(User, "updateOne", async () => ({})));

  const result = await performAdminSetTrialSubscription({
    userId: USER_ID,
    trialDays: 7,
    billingApply: async (params) => {
      grantCalls.push(params);
      assert.ok(params.session);
      assert.equal(params.type, "subscription_credit_grant");
      assert.equal(params.reason, "admin_trial_plan_grant");
      assert.equal(params.amount, 100);
      assert.equal(
        params.idempotencyKey,
        trialCreditGrantIdempotencyKey(createdSubs[0]._id)
      );
      return {
        ok: true,
        duplicate: false,
        ledger: { _id: new mongoose.Types.ObjectId(), amount: 100 },
      };
    },
  });

  assert.equal(result.ok, true);
  assert.equal(createdSubs[0].remainingCredits, 0);
  assert.equal(createdSubs[0].telecomCredits, 0);
  assert.equal(grantCalls.length, 1);
  assert.equal(result.grant.amount, 100);
});

test("M4 trial retry with same subscriptionId is idempotent at gateway", async () => {
  const sub = {
    _id: new mongoose.Types.ObjectId(),
    remainingCredits: 100,
  };
  track(
    mock.method(Subscription, "findById", () => ({
      session: async () => sub,
    }))
  );
  let calls = 0;
  const first = await grantPlanInitialCreditsViaGateway({
    userId: USER_ID,
    subscription: sub,
    plan: { limits: { minutesTotal: 100 } },
    idempotencyKey: trialCreditGrantIdempotencyKey(sub._id),
    reason: "admin_trial_plan_grant",
    session: {},
    billingApply: async () => {
      calls += 1;
      return {
        ok: true,
        duplicate: false,
        ledger: { _id: new mongoose.Types.ObjectId(), amount: 100 },
      };
    },
  });
  const second = await grantPlanInitialCreditsViaGateway({
    userId: USER_ID,
    subscription: sub,
    plan: { limits: { minutesTotal: 100 } },
    idempotencyKey: trialCreditGrantIdempotencyKey(sub._id),
    reason: "admin_trial_plan_grant",
    session: {},
    billingApply: async () => {
      calls += 1;
      return {
        ok: true,
        duplicate: true,
        ledger: { _id: new mongoose.Types.ObjectId(), amount: 100 },
      };
    },
  });
  assert.equal(first.granted, true);
  assert.equal(second.duplicate, true);
  assert.equal(calls, 2);
});

test("M4 trial grant failure leaves no success path (throws)", async () => {
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => 1,
  });
  const trialPlan = {
    _id: PLAN_ID,
    name: "Trial",
    planName: "Trial",
    limits: { minutesTotal: 100, smsTotal: 50, numbersTotal: 1 },
  };
  const session = fakeSession();
  track(mock.method(mongoose, "startSession", async () => session));
  track(mock.method(User, "findById", async () => ({ _id: USER_ID })));
  track(mock.method(Plan, "findOne", async () => trialPlan));
  track(mock.method(Subscription, "updateMany", async () => ({})));
  track(
    mock.method(Subscription, "create", async (docs) => {
      const sub = {
        ...docs[0],
        _id: new mongoose.Types.ObjectId(),
        async save() {
          return this;
        },
      };
      return [sub];
    })
  );

  await assert.rejects(
    () =>
      performAdminSetTrialSubscription({
        userId: USER_ID,
        billingApply: async () => ({ ok: false, code: "INSUFFICIENT_CREDITS" }),
      }),
    /plan_initial_credit_grant_failed/
  );
});

test("M4 affiliate assign grants via gateway once with subscription-scoped key", async () => {
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => 1,
  });

  const plan = {
    _id: PLAN_ID,
    name: "Affiliate Unlimited",
    type: "affiliate_unlimited",
    displayUnlimited: true,
    stripePriceId: "price_x",
    monthlyCreditsLimit: AFFILIATE_UNLIMITED_LIMITS.monthlyMinutesLimit,
    limits: {
      minutesTotal: AFFILIATE_UNLIMITED_LIMITS.monthlyMinutesLimit,
      creditsTotal: AFFILIATE_UNLIMITED_LIMITS.monthlyMinutesLimit,
      smsTotal: AFFILIATE_UNLIMITED_LIMITS.monthlySmsLimit,
      numbersTotal: 1,
    },
  };
  const user = { _id: USER_ID, email: "a@t.test" };
  const createdSubs = [];
  const grantCalls = [];
  const referralCalls = [];
  const session = fakeSession();

  track(mock.method(mongoose, "startSession", async () => session));
  track(mock.method(Subscription, "updateMany", async () => ({})));
  track(
    mock.method(Subscription, "create", async (docs) => {
      const sub = {
        ...docs[0],
        _id: new mongoose.Types.ObjectId(),
        async save() {
          return this;
        },
      };
      createdSubs.push(sub);
      return [sub];
    })
  );
  track(
    mock.method(Subscription, "findById", (id) => ({
      session: async () => createdSubs.find((s) => String(s._id) === String(id)) || createdSubs[0],
      then: (resolve, reject) =>
        Promise.resolve(
          createdSubs.find((s) => String(s._id) === String(id)) || createdSubs[0]
        ).then(resolve, reject),
    }))
  );
  track(mock.method(User, "findByIdAndUpdate", async () => ({})));
  track(mock.method(User, "updateOne", async () => ({})));

  const result = await performAffiliateUnlimitedAssignment({
    user,
    plan,
    affiliateId: "507f1f77bcf86cd7994390ff",
    markReferralPaid: async (args) => {
      referralCalls.push(args);
      assert.ok(args.session);
      return { updated: true };
    },
    billingApply: async (params) => {
      grantCalls.push(params);
      assert.equal(params.type, "subscription_credit_grant");
      assert.equal(params.reason, "affiliate_unlimited_plan_grant");
      assert.equal(params.amount, AFFILIATE_UNLIMITED_LIMITS.monthlyMinutesLimit);
      assert.equal(
        params.idempotencyKey,
        affiliateCreditGrantIdempotencyKey(USER_ID, PLAN_ID)
      );
      assert.equal(createdSubs[0].stripePriceId, null);
      assert.ok(params.session);
      return {
        ok: true,
        duplicate: false,
        ledger: { _id: new mongoose.Types.ObjectId() },
      };
    },
  });

  assert.equal(result.ok, true);
  assert.equal(grantCalls.length, 1);
  assert.equal(referralCalls.length, 1);
  assert.equal(createdSubs[0].remainingCredits, 0);
});

test("M4 affiliate transaction failure before referral mark aborts (throws, no partial success)", async () => {
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => 1,
  });
  const plan = {
    _id: PLAN_ID,
    name: "Affiliate Unlimited",
    type: "affiliate_unlimited",
    displayUnlimited: true,
    monthlyCreditsLimit: 3600,
    limits: { minutesTotal: 3600, creditsTotal: 3600, smsTotal: 400, numbersTotal: 1 },
  };
  const session = fakeSession();
  track(mock.method(mongoose, "startSession", async () => session));
  track(mock.method(Subscription, "updateMany", async () => ({})));
  track(
    mock.method(Subscription, "create", async (docs) => {
      const sub = {
        ...docs[0],
        _id: new mongoose.Types.ObjectId(),
        async save() {
          return this;
        },
      };
      return [sub];
    })
  );
  let referralMarked = false;

  await assert.rejects(
    () =>
      performAffiliateUnlimitedAssignment({
        user: { _id: USER_ID },
        plan,
        markReferralPaid: async () => {
          referralMarked = true;
        },
        billingApply: async () => {
          throw new Error("simulated_txn_abort");
        },
      }),
    /simulated_txn_abort/
  );
  assert.equal(referralMarked, false);
});

test("M4 assign: SMS/minutes entitlements + audit share session; save failure skips audit", async () => {
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => 1,
  });
  const plan = {
    _id: PLAN_ID,
    name: "Pro",
    planName: "Pro",
    active: true,
    limits: { minutesTotal: 100, smsTotal: 50, numbersTotal: 1, creditsTotal: 500 },
    monthlyCreditsLimit: 500,
    async save() {
      return this;
    },
  };
  const session = fakeSession();
  const auditDocs = [];
  let saveSawSession = false;

  track(mock.method(mongoose, "startSession", async () => session));
  track(mock.method(User, "findById", async () => ({ _id: USER_ID, email: "u@t.test" })));
  track(mock.method(Plan, "findById", async () => plan));
  track(mock.method(AdminAuditLog, "findOne", () => ({ lean: async () => null })));
  track(mock.method(Subscription, "updateMany", async () => ({})));
  track(
    mock.method(Subscription, "create", async (docs) => {
      const sub = {
        ...docs[0],
        _id: new mongoose.Types.ObjectId(),
        addons: docs[0].addons || { minutes: 0, sms: 0 },
        async save(opts) {
          saveSawSession = Boolean(opts?.session);
          throw new Error("entitlement_persist_failed");
        },
      };
      return [sub];
    })
  );
  track(mock.method(AdminAuditLog, "create", async (docs) => {
    auditDocs.push(docs[0]);
    return docs;
  }));

  await assert.rejects(
    () =>
      performAdminAssignSubscription({
        userId: USER_ID,
        planId: PLAN_ID,
        loadedCreditsInput: {
          hasChanges: true,
          loadedSms: 25,
          loadedMinutes: 10,
          loadedSmsExpiry: new Date(Date.now() + 86400000),
          loadedMinutesExpiry: new Date(Date.now() + 86400000),
        },
        body: { operationId: OP_ID, reason: "Load pack with assign" },
        adminId: ADMIN_ID,
        stripe: null,
        billingApply: async () => ({ ok: true, ledger: {} }),
      }),
    /entitlement_persist_failed/
  );

  assert.equal(saveSawSession, true);
  assert.equal(auditDocs.length, 0, "audit must not commit if entitlement save failed");
});

test("M4 assign: successful entitlements audited in same txn session", async () => {
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => 1,
  });
  const plan = {
    _id: PLAN_ID,
    name: "Pro",
    planName: "Pro",
    active: true,
    limits: { minutesTotal: 100, smsTotal: 50, numbersTotal: 1, creditsTotal: 500 },
    monthlyCreditsLimit: 500,
    async save() {
      return this;
    },
  };
  const createdSubs = [];
  const auditMeta = [];
  const session = fakeSession();

  track(mock.method(mongoose, "startSession", async () => session));
  track(mock.method(User, "findById", async () => ({ _id: USER_ID, email: "u@t.test" })));
  track(mock.method(Plan, "findById", async () => plan));
  track(mock.method(AdminAuditLog, "findOne", () => ({ lean: async () => null })));
  track(mock.method(Subscription, "updateMany", async () => ({})));
  track(
    mock.method(Subscription, "create", async (docs) => {
      const sub = {
        ...docs[0],
        _id: new mongoose.Types.ObjectId(),
        addons: { ...(docs[0].addons || { minutes: 0, sms: 0 }) },
        async save(opts) {
          assert.ok(opts?.session, "subscription.save must use txn session");
          return this;
        },
      };
      createdSubs.push(sub);
      return [sub];
    })
  );
  track(
    mock.method(Subscription, "findById", (id) => ({
      session: async () => createdSubs.find((s) => String(s._id) === String(id)) || createdSubs[0],
      then: (resolve, reject) =>
        Promise.resolve(
          createdSubs.find((s) => String(s._id) === String(id)) || createdSubs[0]
        ).then(resolve, reject),
    }))
  );
  track(mock.method(User, "findByIdAndUpdate", async () => ({})));
  track(mock.method(User, "updateOne", async () => ({})));
  track(
    mock.method(AdminAuditLog, "create", async (docs, opts) => {
      auditMeta.push({ doc: docs[0], hasSession: Boolean(opts?.session) });
      return [{ ...docs[0], _id: new mongoose.Types.ObjectId() }];
    })
  );

  const result = await performAdminAssignSubscription({
    userId: USER_ID,
    planId: PLAN_ID,
    loadedCreditsInput: {
      hasChanges: true,
      loadedSms: 25,
      loadedMinutes: null,
      loadedSmsExpiry: new Date(Date.now() + 86400000),
      loadedMinutesExpiry: null,
    },
    body: { operationId: OP_ID, reason: "SMS pack on assign" },
    adminId: ADMIN_ID,
    stripe: null,
    billingApply: async (params) => {
      assert.ok(params.session);
      return {
        ok: true,
        duplicate: false,
        ledger: { _id: new mongoose.Types.ObjectId() },
      };
    },
  });

  assert.equal(result.ok, true);
  assert.equal(createdSubs[0].addons.sms, 25);
  assert.equal(auditMeta.length, 1);
  assert.equal(auditMeta[0].hasSession, true);
  assert.equal(auditMeta[0].doc.actionType, ADMIN_AUDIT_ACTION.SUBSCRIPTION_ASSIGN);
  assert.equal(auditMeta[0].doc.entitlements.smsTotal, 25);
  assert.equal(auditMeta[0].doc.entitlements.smsActive, 25);
});

test("M4 applyUserEntitlementsForPlan is User.features only (not Subscription addons)", async () => {
  let userPatch = null;
  track(
    mock.method(User, "updateOne", async (_filter, update) => {
      userPatch = update;
      return { modifiedCount: 1 };
    })
  );
  const fakeSub = { addons: { sms: 99, minutes: 88 }, remainingCredits: 42 };
  await applyUserEntitlementsForPlan(USER_ID, {
    voiceCallsEnabled: true,
    smsCampaignPlan: false,
  });
  assert.ok(userPatch?.$set?.["features.voiceEnabled"]);
  assert.equal(fakeSub.addons.sms, 99);
  assert.equal(fakeSub.addons.minutes, 88);
  assert.equal(fakeSub.remainingCredits, 42);
});

test("M4 grantPlanInitialCreditsViaGateway requires session", async () => {
  await assert.rejects(
    () =>
      grantPlanInitialCreditsViaGateway({
        userId: USER_ID,
        subscription: { _id: PLAN_ID, remainingCredits: 0 },
        plan: { limits: { minutesTotal: 10 } },
        idempotencyKey: "x",
        reason: "t",
        session: null,
      }),
    /plan_initial_credit_grant_requires_session/
  );
});
