/**
 * D52 — Add-on minutes/SMS durable idempotency & ownership.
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
const OTHER_USER = "507f1f77bcf86cd7994390a1";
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

function makeCheckout({
  type = "minutes",
  quantity = "100",
  sessionId = "cs_test_d52_1",
} = {}) {
  return {
    id: sessionId,
    metadata: {
      userId: USER_ID,
      addonId: ADDON_ID,
      addonType: type,
      addonQuantity: String(quantity),
      purchaseType: "addon",
    },
  };
}

function stubLookups(sub, { grantExists = false, createImpl = null } = {}) {
  if (sub.userId == null) sub.userId = new mongoose.Types.ObjectId(USER_ID);
  track(
    mock.method(User, "findById", async () => ({
      _id: USER_ID,
      activeSubscriptionId: sub._id,
    }))
  );
  track(
    mock.method(AddonPlan, "findById", async () => ({
      _id: ADDON_ID,
      active: true,
    }))
  );
  track(
    mock.method(Subscription, "findOne", () => ({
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
    }))
  );
  track(
    mock.method(Subscription, "findById", (id) => {
      const match =
        String(id) === String(sub._id) || String(id) === SUB_ID ? sub : null;
      return {
        session: async () => match,
        then: (resolve, reject) => Promise.resolve(match).then(resolve, reject),
      };
    })
  );
  track(
    mock.method(AddonPurchaseGrant, "findOne", () => ({
      lean: async () => (grantExists ? { _id: "existing" } : null),
    }))
  );
  track(
    mock.method(
      AddonPurchaseGrant,
      "create",
      createImpl ||
        (async (docs) => [{ _id: "g1", ...(docs?.[0] || {}) }])
    )
  );
  track(
    mock.method(CreditLedger, "findOne", () => ({
      lean: async () => null,
    }))
  );
}

function fakeTxnSession() {
  return {
    async withTransaction(fn) {
      return fn();
    },
    async endSession() {},
  };
}

test("D52 minutes: first grant bumps bucket and records durable grant", async () => {
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => 1,
  });
  const sub = {
    _id: new mongoose.Types.ObjectId(SUB_ID),
    userId: new mongoose.Types.ObjectId(USER_ID),
    addons: { minutes: 10, sms: 0, credits: 0 },
    async save() {
      return this;
    },
  };
  let createdKey = null;
  track(mock.method(mongoose, "startSession", async () => fakeTxnSession()));
  stubLookups(sub, {
    createImpl: async (docs) => {
      createdKey = docs[0].idempotencyKey;
      assert.equal(docs[0].addonType, "minutes");
      assert.equal(docs[0].quantity, 100);
      assert.equal(docs[0].checkoutSessionId, "cs_test_d52_1");
      return [{ _id: "g1", ...docs[0] }];
    },
  });

  const result = await applyAddonFromCheckoutSession(
    makeCheckout({ type: "minutes" })
  );
  assert.equal(Number(sub.addons.minutes), 110);
  assert.equal(createdKey, `addon:cs_test_d52_1:${ADDON_ID}`);
  assert.equal(result.idempotencyKey, createdKey);
});

test("D52 minutes: retry with existing grant does not double-bump", async () => {
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => 1,
  });
  const sub = {
    _id: new mongoose.Types.ObjectId(SUB_ID),
    userId: new mongoose.Types.ObjectId(USER_ID),
    addons: { minutes: 110, sms: 0, credits: 0 },
    async save() {
      this.addons.minutes += 100;
      return this;
    },
  };
  let createCalls = 0;
  track(mock.method(mongoose, "startSession", async () => fakeTxnSession()));
  stubLookups(sub, {
    grantExists: true,
    createImpl: async () => {
      createCalls += 1;
      return [{ _id: "x" }];
    },
  });

  await applyAddonFromCheckoutSession(makeCheckout({ type: "minutes" }));
  assert.equal(Number(sub.addons.minutes), 110);
  assert.equal(createCalls, 0);
});

test("D52 sms: concurrent duplicate-key loser does not bump", async () => {
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => 1,
  });
  const sub = {
    _id: new mongoose.Types.ObjectId(SUB_ID),
    userId: new mongoose.Types.ObjectId(USER_ID),
    addons: { minutes: 0, sms: 5, credits: 0 },
    async save() {
      this.addons.sms += 50;
      return this;
    },
  };
  const dupErr = Object.assign(new Error("E11000 duplicate"), { code: 11000 });
  track(mock.method(mongoose, "startSession", async () => fakeTxnSession()));
  stubLookups(sub, {
    createImpl: async () => {
      throw dupErr;
    },
  });

  await applyAddonFromCheckoutSession(
    makeCheckout({ type: "sms", quantity: "50" })
  );
  assert.equal(Number(sub.addons.sms), 5);
});

test("D52 distinct checkout sessions remain distinct purchases", async () => {
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => 1,
  });
  const sub = {
    _id: new mongoose.Types.ObjectId(SUB_ID),
    userId: new mongoose.Types.ObjectId(USER_ID),
    addons: { minutes: 0, sms: 0, credits: 0 },
    async save() {
      return this;
    },
  };
  const keys = [];
  track(mock.method(mongoose, "startSession", async () => fakeTxnSession()));
  stubLookups(sub, {
    createImpl: async (docs) => {
      keys.push(docs[0].idempotencyKey);
      return [{ _id: "g", ...docs[0] }];
    },
  });

  await applyAddonFromCheckoutSession(
    makeCheckout({ type: "minutes", sessionId: "cs_a", quantity: "10" })
  );
  await applyAddonFromCheckoutSession(
    makeCheckout({ type: "minutes", sessionId: "cs_b", quantity: "10" })
  );
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0], keys[1]);
  assert.equal(Number(sub.addons.minutes), 20);
});

test("D52 ownership mismatch fails closed", async () => {
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => 1,
  });
  const sub = {
    _id: new mongoose.Types.ObjectId(SUB_ID),
    userId: new mongoose.Types.ObjectId(OTHER_USER),
    addons: { minutes: 0, sms: 0, credits: 0 },
    async save() {
      return this;
    },
  };
  track(
    mock.method(User, "findById", async () => ({
      _id: USER_ID,
      activeSubscriptionId: sub._id,
    }))
  );
  track(
    mock.method(AddonPlan, "findById", async () => ({
      _id: ADDON_ID,
      active: true,
    }))
  );
  track(
    mock.method(Subscription, "findOne", () => ({
      sort() {
        return this;
      },
      select() {
        return this;
      },
      lean: async () => ({ _id: sub._id, userId: sub.userId }),
    }))
  );
  track(
    mock.method(Subscription, "findById", () => ({
      session: async () => sub,
      then: (resolve, reject) => Promise.resolve(sub).then(resolve, reject),
    }))
  );

  await assert.rejects(
    () => applyAddonFromCheckoutSession(makeCheckout({ type: "minutes" })),
    /ownership mismatch/
  );
  assert.equal(Number(sub.addons.minutes), 0);
});

test("D52 credits path still ledger-idempotent on retry", async () => {
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => 1,
  });
  const sub = {
    _id: new mongoose.Types.ObjectId(SUB_ID),
    userId: new mongoose.Types.ObjectId(USER_ID),
    addons: { credits: 250, minutes: 0, sms: 0 },
    async save() {
      this.addons.credits += 250;
      return this;
    },
  };
  let grantCalls = 0;
  let auditCreates = 0;
  track(mock.method(mongoose, "startSession", async () => fakeTxnSession()));
  stubLookups(sub, {
    createImpl: async () => {
      auditCreates += 1;
      return [{ _id: "a" }];
    },
  });
  track(
    mock.method(CreditLedger, "findOne", () => ({
      lean: async () => ({ _id: "already" }),
    }))
  );

  await applyAddonFromCheckoutSession(
    makeCheckout({ type: "credits", quantity: "250" }),
    {
      billingApply: async () => {
        grantCalls += 1;
        return { ok: true };
      },
    }
  );
  assert.equal(grantCalls, 0);
  assert.equal(auditCreates, 0);
  assert.equal(Number(sub.addons.credits), 250);
});

test("D52 missing checkout session id fails closed", async () => {
  const sub = {
    _id: new mongoose.Types.ObjectId(SUB_ID),
    userId: new mongoose.Types.ObjectId(USER_ID),
    addons: { minutes: 0, sms: 0, credits: 0 },
    async save() {
      return this;
    },
  };
  stubLookups(sub);
  await assert.rejects(
    () =>
      applyAddonFromCheckoutSession({
        id: "",
        metadata: {
          userId: USER_ID,
          addonId: ADDON_ID,
          addonType: "minutes",
          addonQuantity: "10",
        },
      }),
    /session id required/
  );
});
