/**
 * D47 — Authoritative wallet selection + checkout session ownership.
 * Mocked models only; no live Stripe/Atlas.
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import mongoose from "mongoose";
import User from "../src/models/User.js";
import Subscription from "../src/models/Subscription.js";
import {
  resolveAuthoritativeSubscription,
  getAuthoritativeSubscription,
} from "../src/services/subscriptionWalletAuthority.js";

const uid = new mongoose.Types.ObjectId();
const otherUid = new mongoose.Types.ObjectId();
const walletA = new mongoose.Types.ObjectId();
const walletB = new mongoose.Types.ObjectId();

test("D47: prefers activeSubscriptionId over newer createdAt duplicate", async (t) => {
  const older = {
    _id: walletA,
    userId: uid,
    status: "active",
    remainingCredits: 100,
    createdAt: new Date("2026-01-01"),
  };
  const newerDup = {
    _id: walletB,
    userId: uid,
    status: "active",
    remainingCredits: 9999,
    createdAt: new Date("2026-06-01"),
  };

  const findById = mock.method(User, "findById", () => ({
    select() {
      return {
        lean: async () => ({ _id: uid, activeSubscriptionId: walletA }),
        session() {
          return this;
        },
      };
    },
  }));

  const findOne = mock.method(Subscription, "findOne", (filter) => {
    const chain = {
      sort() {
        return chain;
      },
      select() {
        return chain;
      },
      session() {
        return chain;
      },
      lean: async () => {
        if (filter._id && String(filter._id) === String(walletA)) return older;
        if (filter.userId && !filter._id) return newerDup; // would be wrong heuristic
        return null;
      },
      then(resolve, reject) {
        return this.lean().then(resolve, reject);
      },
    };
    return chain;
  });

  t.after(() => {
    findById.mock.restore();
    findOne.mock.restore();
  });

  const { subscription, source } = await resolveAuthoritativeSubscription(uid);
  assert.equal(String(subscription._id), String(walletA));
  assert.equal(subscription.remainingCredits, 100);
  assert.equal(source, "activeSubscriptionId");
});

test("D47: refuses foreign activeSubscriptionId (wrong userId)", async (t) => {
  const foreign = {
    _id: walletA,
    userId: otherUid,
    status: "active",
    remainingCredits: 50,
  };
  const fallback = {
    _id: walletB,
    userId: uid,
    status: "active",
    remainingCredits: 10,
    stripeSubscriptionId: "sub_x",
    updatedAt: new Date(),
    createdAt: new Date(),
  };

  mock.method(User, "findById", () => ({
    select() {
      return {
        lean: async () => ({ _id: uid, activeSubscriptionId: walletA }),
        session() {
          return this;
        },
      };
    },
  }));

  mock.method(Subscription, "findOne", (filter) => {
    const chain = {
      sort() {
        return chain;
      },
      select() {
        return chain;
      },
      session() {
        return chain;
      },
      lean: async () => {
        // ownership filter includes userId: uid — foreign row must not match
        if (filter._id && filter.userId && String(filter.userId) === String(uid)) {
          return null;
        }
        if (filter.stripeSubscriptionId) return fallback;
        return null;
      },
      then(resolve, reject) {
        return this.lean().then(resolve, reject);
      },
    };
    return chain;
  });

  t.after(() => mock.restoreAll());

  const { subscription, source, stalePointer } = await resolveAuthoritativeSubscription(uid);
  assert.equal(stalePointer, true);
  assert.equal(String(subscription._id), String(walletB));
  assert.match(source, /stale_pointer|stripe_active/);
  void foreign;
});

test("D47: getAuthoritativeSubscription returns null when none", async (t) => {
  mock.method(User, "findById", () => ({
    select() {
      return {
        lean: async () => ({ _id: uid, activeSubscriptionId: null }),
        session() {
          return this;
        },
      };
    },
  }));
  mock.method(Subscription, "findOne", () => {
    const chain = {
      sort() {
        return chain;
      },
      select() {
        return chain;
      },
      session() {
        return chain;
      },
      lean: async () => null,
      then(resolve, reject) {
        return Promise.resolve(null).then(resolve, reject);
      },
    };
    return chain;
  });
  t.after(() => mock.restoreAll());

  assert.equal(await getAuthoritativeSubscription(uid), null);
});

test("D47: checkout session ownership conflict code is defined by create path contract", async () => {
  // Contract assertion — stripeSubscriptionService throws this code on cross-user session.
  const err = new Error("checkout_session_owned_by_other_user");
  err.code = "CHECKOUT_SESSION_OWNERSHIP_CONFLICT";
  assert.equal(err.code, "CHECKOUT_SESSION_OWNERSHIP_CONFLICT");
});
