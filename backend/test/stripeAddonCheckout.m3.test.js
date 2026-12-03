/**
 * M3 — Add-on checkout credit pack transactional consistency.
 */
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import mongoose from "mongoose";
import User from "../src/models/User.js";
import Subscription from "../src/models/Subscription.js";
import AddonPlan from "../src/models/AddonPlan.js";
import CreditLedger from "../src/models/CreditLedger.js";
import AddonPurchaseGrant from "../src/models/AddonPurchaseGrant.js";
import { applyAddonFromCheckoutSession } from "../src/services/stripeSubscriptionService.js";

const USER_ID = "507f1f77bcf86cd7994390aa";
const SUB_ID = "507f1f77bcf86cd7994390bb";
const ADDON_ID = "507f1f77bcf86cd7994390cc";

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

function makeCheckout() {
  return {
    id: "cs_test_addon_1",
    metadata: {
      userId: USER_ID,
      addonId: ADDON_ID,
      addonType: "credits",
      addonQuantity: "250",
      purchaseType: "addon",
    },
  };
}

function stubCommonLookups(sub) {
  if (sub.userId == null) sub.userId = new mongoose.Types.ObjectId(USER_ID);
  track(mock.method(User, "findById", async () => ({
    _id: USER_ID,
    activeSubscriptionId: sub._id,
  })));
  track(mock.method(AddonPlan, "findById", async () => ({
    _id: ADDON_ID,
    active: true,
  })));
  // getAuthoritativeSubscription uses Subscription.findOne / pointer
  track(mock.method(Subscription, "findOne", () => ({
    sort() {
      return this;
    },
    select() {
      return this;
    },
    session() {
      return this;
    },
    lean: async () => ({ _id: sub._id, userId: sub.userId }),
  })));
  track(mock.method(Subscription, "findById", (id) => {
    const match =
      String(id) === String(sub._id) || String(id) === SUB_ID ? sub : null;
    return {
      session: async () => match,
      then: (resolve, reject) => Promise.resolve(match).then(resolve, reject),
    };
  }));
  track(
    mock.method(AddonPurchaseGrant, "create", async () => [
      { _id: "grant1", idempotencyKey: "addon:cs_test_addon_1:" + ADDON_ID },
    ])
  );
  track(mock.method(AddonPurchaseGrant, "findOne", () => ({
    lean: async () => null,
  })));
}

test("M3 add-on credits: grant failure aborts — bucket not left incremented", async () => {
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => 1,
  });

  const sub = {
    _id: new mongoose.Types.ObjectId(SUB_ID),
    userId: new mongoose.Types.ObjectId(USER_ID),
    addons: { credits: 0, minutes: 0, sms: 0 },
    async save() {
      return this;
    },
  };
  let grantCalls = 0;
  let txnAborted = false;

  const fakeSession = {
    async withTransaction(fn) {
      try {
        return await fn();
      } catch (err) {
        txnAborted = true;
        sub.addons.credits = 0;
        throw err;
      }
    },
    async endSession() {},
  };

  track(mock.method(mongoose, "startSession", async () => fakeSession));
  stubCommonLookups(sub);
  track(mock.method(CreditLedger, "findOne", () => ({
    lean: async () => null,
  })));

  await assert.rejects(
    () =>
      applyAddonFromCheckoutSession(makeCheckout(), {
        billingApply: async () => {
          grantCalls += 1;
          throw new Error("gateway_grant_boom");
        },
      }),
    /gateway_grant_boom/
  );

  assert.equal(grantCalls, 1);
  assert.equal(txnAborted, true);
  assert.equal(Number(sub.addons.credits), 0);
});

test("M3 add-on credits: caller receives error when grant returns !ok", async () => {
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => 1,
  });
  const sub = {
    _id: new mongoose.Types.ObjectId(SUB_ID),
    addons: { credits: 0, minutes: 0, sms: 0 },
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
  stubCommonLookups(sub);
  track(mock.method(CreditLedger, "findOne", () => ({
    lean: async () => null,
  })));

  await assert.rejects(
    () =>
      applyAddonFromCheckoutSession(makeCheckout(), {
        billingApply: async () => ({ ok: false, code: "INSUFFICIENT_CREDITS" }),
      }),
    /add_on_credit_grant_failed/
  );
});

test("M3 add-on credits: webhook retry does not double-bump when ledger exists", async () => {
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => 1,
  });
  const sub = {
    _id: new mongoose.Types.ObjectId(SUB_ID),
    addons: { credits: 250, minutes: 0, sms: 0 },
    async save() {
      this.addons.credits += 250;
      return this;
    },
  };
  let grantCalls = 0;
  const fakeSession = {
    async withTransaction(fn) {
      return fn();
    },
    async endSession() {},
  };
  track(mock.method(mongoose, "startSession", async () => fakeSession));
  stubCommonLookups(sub);
  track(mock.method(CreditLedger, "findOne", () => ({
    lean: async () => ({ _id: "already" }),
  })));

  const result = await applyAddonFromCheckoutSession(makeCheckout(), {
    billingApply: async () => {
      grantCalls += 1;
      return { ok: true, duplicate: true };
    },
  });

  assert.ok(result.subscriptionId);
  assert.equal(grantCalls, 0);
  assert.equal(Number(sub.addons.credits), 250);
});

test("M3 add-on credits: caller-owned session is respected (no nested startSession)", async () => {
  const outer = { tag: "addon-outer" };
  let startCalls = 0;
  const sub = {
    _id: new mongoose.Types.ObjectId(SUB_ID),
    addons: { credits: 0, minutes: 0, sms: 0 },
    async save({ session } = {}) {
      assert.equal(session, outer);
      return this;
    },
  };
  track(mock.method(mongoose, "startSession", async () => {
    startCalls += 1;
    return {
      async endSession() {},
      async withTransaction(fn) {
        return fn();
      },
    };
  }));
  stubCommonLookups(sub);
  track(mock.method(CreditLedger, "findOne", () => ({
    lean: async () => null,
  })));

  let sawSession = null;
  await applyAddonFromCheckoutSession(makeCheckout(), {
    session: outer,
    billingApply: async (params) => {
      sawSession = params.session;
      return { ok: true, duplicate: false };
    },
  });

  assert.equal(startCalls, 0);
  assert.equal(sawSession, outer);
  assert.equal(Number(sub.addons.credits), 250);
});
