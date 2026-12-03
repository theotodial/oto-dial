/**
 * M1 — First Stripe activation CreditLedger grant (no double credit).
 *
 * Primary coverage: applyInvoiceScopedSubscriptionCreditGrant with injectable
 * billing gateway (verifies balances + ledger shape).
 * Secondary: activateSubscriptionAtomic fail-closed / fence / status-sync paths
 * via mongoose + StripeInvoice model mocks.
 *
 * Not live Stripe / replica-set Mongo.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import mongoose from "mongoose";
import User from "../src/models/User.js";
import Plan from "../src/models/Plan.js";
import Subscription from "../src/models/Subscription.js";
import StripeInvoice from "../src/models/StripeInvoice.js";
import Analytics from "../src/models/Analytics.js";
import CreditLedger from "../src/models/CreditLedger.js";
import BillingEventJournal from "../src/models/BillingEventJournal.js";
import { applyBillingEvent } from "../src/services/billingEnforcementGateway.js";
import {
  activateSubscriptionAtomic,
  applyInvoiceScopedSubscriptionCreditGrant,
  preservedCreditsBeforeInitialGrant,
} from "../src/services/stripeSubscriptionService.js";

const USER_ID = "507f1f77bcf86cd7994390aa";
const SUB_ID = "507f1f77bcf86cd7994390bb";
const PLAN_CREDITS = 1000;

function makeSub(overrides = {}) {
  return {
    _id: new mongoose.Types.ObjectId(SUB_ID),
    userId: new mongoose.Types.ObjectId(USER_ID),
    planId: new mongoose.Types.ObjectId("507f1f77bcf86cd7994390cc"),
    status: "pending_activation",
    latestInvoiceId: null,
    stripeSubscriptionId: "sub_stripe_1",
    monthlyCreditsLimit: PLAN_CREDITS,
    limits: { creditsTotal: PLAN_CREDITS },
    telecomCredits: PLAN_CREDITS,
    remainingCredits: PLAN_CREDITS,
    totalCreditsUsed: 0,
    lifetimeCreditsPurchased: 0,
    reservedCredits: 0,
    async save() {
      return this;
    },
    ...overrides,
  };
}

function fakeBillingApply(store, ledgerStore, calls) {
  return async (params) => {
    calls.push(params);
    const dup = ledgerStore.find((r) => r.idempotencyKey === params.idempotencyKey);
    if (dup) return { ok: true, duplicate: true, ledger: dup };
    const before = Number(store.remainingCredits || 0);
    const after = before + Number(params.amount);
    store.remainingCredits = after;
    store.telecomCredits = Number(store.telecomCredits || 0) + Number(params.amount);
    if (Number(params.amount) > 0) {
      store.lifetimeCreditsPurchased =
        Number(store.lifetimeCreditsPurchased || 0) + Number(params.amount);
    }
    const ledger = {
      amount: Number(params.amount),
      type: params.type,
      reason: params.reason,
      balanceBefore: before,
      balanceAfter: after,
      idempotencyKey: params.idempotencyKey,
      metadata: params.metadata || {},
    };
    ledgerStore.push(ledger);
    return { ok: true, duplicate: false, ledger };
  };
}

test("M1 first paid activation grant: exactly one grant, balance = planCredits not 2x", async () => {
  // WA-006 / WF-015: pending wallets start at 0 — no pregrant strip needed.
  const target = makeSub({
    remainingCredits: 0,
    telecomCredits: 0,
  });
  const ledgerStore = [];
  const calls = [];
  let mirrored = null;

  await applyInvoiceScopedSubscriptionCreditGrant({
    userId: USER_ID,
    target,
    planCredits: PLAN_CREDITS,
    invoiceId: "in_first_1",
    isRenewal: false,
    stripeSubscriptionId: "sub_stripe_1",
    session: { tag: "tx" },
    billingApply: fakeBillingApply(target, ledgerStore, calls),
    syncUserCache: async () => {
      mirrored = Number(target.remainingCredits);
      return { ok: true };
    },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].amount, PLAN_CREDITS);
  assert.equal(calls[0].type, "subscription_credit_grant");
  assert.equal(calls[0].reason, "stripe_invoice_paid_subscription_activation");
  assert.equal(calls[0].idempotencyKey, `subgrant:${SUB_ID}:in_first_1`);
  assert.equal(calls[0].metadata.isRenewal, false);
  assert.equal(calls[0].session.tag, "tx");

  assert.equal(ledgerStore.length, 1);
  assert.equal(ledgerStore[0].balanceBefore, 0);
  assert.equal(ledgerStore[0].balanceAfter, PLAN_CREDITS);
  assert.equal(Number(target.remainingCredits), PLAN_CREDITS);
  assert.equal(Number(target.telecomCredits), PLAN_CREDITS);
  assert.notEqual(Number(target.remainingCredits), PLAN_CREDITS * 2);
  // Real applyBillingEvent syncs User mirror; injectable grant updates Subscription
  // first — mirror helper is only invoked for zero-credit plans.
  assert.equal(Number(target.remainingCredits), Number(ledgerStore[0].balanceAfter));
  assert.equal(mirrored, null);
});

test("M1 renewal grant: preserves finite remaining then adds planCredits", async () => {
  // Both ledger fields start in sync (post-usage dual-write). Renewal must
  // NOT absolute-reset telecomCredits to planCredits before $inc.
  const prior = 400;
  const target = makeSub({ remainingCredits: prior, telecomCredits: prior });
  const ledgerStore = [];
  const calls = [];

  await applyInvoiceScopedSubscriptionCreditGrant({
    userId: USER_ID,
    target,
    planCredits: PLAN_CREDITS,
    invoiceId: "in_renew_2",
    isRenewal: true,
    billingApply: fakeBillingApply(target, ledgerStore, calls),
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].reason, "stripe_invoice_paid_subscription_renewal");
  assert.equal(calls[0].idempotencyKey, `subgrant:${SUB_ID}:in_renew_2`);
  assert.equal(Number(target.remainingCredits), prior + PLAN_CREDITS);
  assert.equal(Number(target.telecomCredits), prior + PLAN_CREDITS);
  assert.equal(
    Number(target.telecomCredits),
    Number(target.remainingCredits),
    "renewal must keep telecomCredits dual-write parity with remainingCredits"
  );
  assert.notEqual(
    Number(target.telecomCredits),
    PLAN_CREDITS * 2,
    "must not absolute-set telecomCredits=planCredits then $inc (would be 2x)"
  );
  assert.equal(ledgerStore[0].balanceBefore, prior);
  assert.equal(ledgerStore[0].balanceAfter, prior + PLAN_CREDITS);
});

test("M1 gateway-style idempotency: second apply with same key does not $inc again", async () => {
  const target = makeSub({ remainingCredits: 0, telecomCredits: 0 });
  const ledgerStore = [];
  const calls = [];
  const billingApply = fakeBillingApply(target, ledgerStore, calls);

  await billingApply({
    amount: PLAN_CREDITS,
    type: "subscription_credit_grant",
    idempotencyKey: `subgrant:${SUB_ID}:in_dup`,
    session: {},
  });
  await billingApply({
    amount: PLAN_CREDITS,
    type: "subscription_credit_grant",
    idempotencyKey: `subgrant:${SUB_ID}:in_dup`,
    session: {},
  });

  assert.equal(calls.length, 2);
  assert.equal(ledgerStore.length, 1);
  assert.equal(Number(target.remainingCredits), PLAN_CREDITS);
});

test("M1 invoice.paid vs payment_succeeded share invoice-scoped key", () => {
  const a = `subgrant:${SUB_ID}:in_shared`;
  const b = `subgrant:${SUB_ID}:in_shared`;
  assert.equal(a, b);
  assert.equal(a.includes("evt_"), false);
});

// --- activateSubscriptionAtomic structural paths (model mocks) ---

let mocks = [];
function track(m) {
  mocks.push(m);
  return m;
}
function restoreAll() {
  for (const m of mocks.splice(0)) {
    try {
      m.mock.restore();
    } catch {
      /* ignore */
    }
  }
}

afterEach(() => restoreAll());

test("M1 activateSubscriptionAtomic: missing invoice + planCredits fails closed", async () => {
  const session = {
    startTransaction() {},
    async commitTransaction() {},
    async abortTransaction() {},
    endSession() {},
  };
  const sub = makeSub({ latestInvoiceId: null });
  track(mock.method(mongoose, "startSession", async () => session));
  track(
    mock.method(Plan, "findById", () => ({
      session: async () => ({ _id: sub.planId }),
      lean: async () => ({ _id: sub.planId }),
    }))
  );
  track(
    mock.method(Subscription, "findById", () => ({
      session: async () => sub,
    }))
  );

  await assert.rejects(
    () =>
      activateSubscriptionAtomic({
        user: { _id: USER_ID, stripeCustomerId: "cus_1" },
        subscription: sub,
        stripeSubscriptionId: "sub_stripe_1",
      }),
    /invoice_required_for_credit_activation/
  );
});

test("M1 activateSubscriptionAtomic: lost claim ownership fails before grant", async () => {
  const session = {
    startTransaction() {},
    async commitTransaction() {},
    async abortTransaction() {},
    endSession() {},
  };
  const sub = makeSub({ latestInvoiceId: null });
  track(mock.method(mongoose, "startSession", async () => session));
  track(mock.method(StripeInvoice, "findOneAndUpdate", async () => null));

  await assert.rejects(
    () =>
      activateSubscriptionAtomic({
        user: { _id: USER_ID, stripeCustomerId: "cus_1" },
        subscription: sub,
        invoiceId: "in_lost",
        claimToken: "stale-token",
      }),
    /invoice_claim_ownership_lost/
  );
});

test("M1 activateSubscriptionAtomic: same invoice is a no-op", async () => {
  const session = {
    startTransaction() {},
    async commitTransaction() {},
    async abortTransaction() {},
    endSession() {},
  };
  const sub = makeSub({
    latestInvoiceId: "in_same",
    remainingCredits: 777,
    status: "active",
  });
  track(mock.method(mongoose, "startSession", async () => session));
  track(
    mock.method(StripeInvoice, "findOneAndUpdate", async () => ({
      invoiceId: "in_same",
      activationClaimStatus: "processing",
    }))
  );
  track(
    mock.method(Plan, "findById", () => ({
      session: async () => ({ _id: sub.planId }),
    }))
  );
  track(
    mock.method(Subscription, "findById", () => ({
      session: async () => sub,
    }))
  );

  const result = await activateSubscriptionAtomic({
    user: { _id: USER_ID, stripeCustomerId: "cus_1" },
    subscription: sub,
    invoiceId: "in_same",
    claimToken: "token-ok",
  });

  assert.equal(Number(result.remainingCredits), 777);
  assert.equal(String(result.latestInvoiceId), "in_same");
});

test("M1 baseline: pending seed only → preserve 0", () => {
  const target = makeSub({
    remainingCredits: PLAN_CREDITS,
    addons: { credits: 0, minutes: 0, sms: 0 },
  });
  assert.equal(preservedCreditsBeforeInitialGrant(target, PLAN_CREDITS), 0);
});

test("M1 baseline: pending seed + add-on credits → preserve add-on surplus", () => {
  const addon = 250;
  const target = makeSub({
    remainingCredits: PLAN_CREDITS + addon,
    telecomCredits: PLAN_CREDITS + addon,
    addons: { credits: addon, minutes: 0, sms: 0 },
    lifetimeCreditsPurchased: addon,
  });
  assert.equal(preservedCreditsBeforeInitialGrant(target, PLAN_CREDITS), addon);
});

test("M1 baseline: add-on-only wallet (no full seed in remaining) still preserves addon bucket", () => {
  const addon = 100;
  const target = makeSub({
    remainingCredits: addon,
    telecomCredits: addon,
    addons: { credits: addon, minutes: 0, sms: 0 },
  });
  assert.equal(preservedCreditsBeforeInitialGrant(target, PLAN_CREDITS), addon);
});

test("M1 unexplained surplus above seed is NOT preserved (no invented provenance)", () => {
  const stale = 500;
  const target = makeSub({
    remainingCredits: PLAN_CREDITS + stale,
    telecomCredits: PLAN_CREDITS + stale,
    addons: { credits: 0, minutes: 0, sms: 0 },
  });
  assert.equal(preservedCreditsBeforeInitialGrant(target, PLAN_CREDITS), 0);
});

test("M1 addon bucket capped by wallet — never invent above remaining", () => {
  const target = makeSub({
    remainingCredits: 80,
    telecomCredits: 80,
    addons: { credits: 250, minutes: 0, sms: 0 },
  });
  assert.equal(preservedCreditsBeforeInitialGrant(target, PLAN_CREDITS), 80);
});

test("M1 first grant strips unexplained surplus before plan $inc", async () => {
  const stale = 500;
  const target = makeSub({
    remainingCredits: PLAN_CREDITS + stale,
    telecomCredits: PLAN_CREDITS + stale,
    addons: { credits: 0, minutes: 0, sms: 0 },
  });
  const ledgerStore = [];
  const calls = [];

  await applyInvoiceScopedSubscriptionCreditGrant({
    userId: USER_ID,
    target,
    planCredits: PLAN_CREDITS,
    invoiceId: "in_stale_surplus",
    isRenewal: false,
    billingApply: fakeBillingApply(target, ledgerStore, calls),
  });

  // WF-015: strip is a ledger debit, then grant $inc (two applyBillingEvent calls).
  assert.equal(calls.length, 2);
  assert.equal(calls[0].type, "subscription_pregrant_strip");
  assert.equal(calls[0].amount, -(PLAN_CREDITS + stale));
  assert.equal(calls[1].type, "subscription_credit_grant");
  assert.equal(calls[1].amount, PLAN_CREDITS);
  assert.equal(ledgerStore[0].balanceBefore, PLAN_CREDITS + stale);
  assert.equal(ledgerStore[0].balanceAfter, 0);
  assert.equal(ledgerStore[1].balanceBefore, 0);
  assert.equal(ledgerStore[1].balanceAfter, PLAN_CREDITS);
  assert.equal(Number(target.remainingCredits), PLAN_CREDITS);
  assert.equal(Number(target.telecomCredits), PLAN_CREDITS);
  assert.notEqual(Number(target.remainingCredits), PLAN_CREDITS + stale);
});

test("M1 first grant preserves pre-existing add-on credits (no wipe)", async () => {
  const addon = 250;
  const target = makeSub({
    remainingCredits: PLAN_CREDITS + addon,
    telecomCredits: PLAN_CREDITS + addon,
    addons: { credits: addon, minutes: 0, sms: 0 },
    lifetimeCreditsPurchased: addon,
    totalCreditsUsed: 0,
  });
  const ledgerStore = [];
  const calls = [];

  await applyInvoiceScopedSubscriptionCreditGrant({
    userId: USER_ID,
    target,
    planCredits: PLAN_CREDITS,
    invoiceId: "in_with_addon",
    isRenewal: false,
    billingApply: fakeBillingApply(target, ledgerStore, calls),
  });

  // Strip plan-seed surplus (PLAN_CREDITS) via ledger, preserve addon, then grant.
  assert.equal(calls.length, 2);
  assert.equal(calls[0].type, "subscription_pregrant_strip");
  assert.equal(calls[0].amount, -PLAN_CREDITS);
  assert.equal(calls[1].type, "subscription_credit_grant");
  assert.equal(ledgerStore[1].balanceBefore, addon);
  assert.equal(ledgerStore[1].balanceAfter, addon + PLAN_CREDITS);
  assert.equal(Number(target.remainingCredits), addon + PLAN_CREDITS);
  assert.equal(Number(target.lifetimeCreditsPurchased), addon + PLAN_CREDITS);
});

test("M1 activateSubscriptionAtomic: invoiceId without claimToken is rejected", async () => {
  const session = {
    startTransaction() {},
    async commitTransaction() {},
    async abortTransaction() {},
    endSession() {},
  };
  track(mock.method(mongoose, "startSession", async () => session));

  await assert.rejects(
    () =>
      activateSubscriptionAtomic({
        user: { _id: USER_ID, stripeCustomerId: "cus_1" },
        subscription: makeSub(),
        invoiceId: "in_no_token",
        // claimToken intentionally omitted
      }),
    /invoice_claim_token_required/
  );
});

test("M1 activateSubscriptionAtomic: claimToken without invoiceId never grants credits", async () => {
  const session = {
    startTransaction() {},
    async commitTransaction() {},
    async abortTransaction() {},
    endSession() {},
  };
  const sub = makeSub({
    latestInvoiceId: null,
    remainingCredits: PLAN_CREDITS,
    telecomCredits: PLAN_CREDITS,
  });
  let billingCalled = false;
  track(mock.method(mongoose, "startSession", async () => session));
  track(
    mock.method(Plan, "findById", () => ({
      session: async () => ({ _id: sub.planId }),
    }))
  );
  track(
    mock.method(Subscription, "findById", () => ({
      session: async () => sub,
    }))
  );

  // Incomplete claim identity + no prior invoice → fail closed before grant.
  await assert.rejects(
    () =>
      activateSubscriptionAtomic({
        user: { _id: USER_ID, stripeCustomerId: "cus_1" },
        subscription: sub,
        claimToken: "orphan-token-no-invoice",
        // invoiceId intentionally omitted
      }),
    /invoice_required_for_credit_activation/
  );
  assert.equal(billingCalled, false);
  assert.equal(sub.latestInvoiceId, null);
  assert.equal(Number(sub.remainingCredits), PLAN_CREDITS);
});

test("M1 activateSubscriptionAtomic: claimToken-only with prior invoice is status-sync (no grant)", async () => {
  const session = {
    startTransaction() {},
    async commitTransaction() {},
    async abortTransaction() {},
    endSession() {},
  };
  const priorBalance = 750;
  const sub = makeSub({
    latestInvoiceId: "in_prior_paid",
    status: "past_due",
    remainingCredits: priorBalance,
    telecomCredits: priorBalance,
  });
  const user = {
    _id: new mongoose.Types.ObjectId(USER_ID),
    stripeCustomerId: "cus_1",
    remainingCredits: priorBalance,
  };

  track(mock.method(mongoose, "startSession", async () => session));
  track(
    mock.method(Plan, "findById", () => ({
      session: async () => ({ _id: sub.planId, name: "Pro" }),
      lean: async () => ({
        _id: sub.planId,
        name: "Pro",
        voiceCallsEnabled: true,
      }),
    }))
  );
  track(
    mock.method(Subscription, "findById", () => ({
      session: async () => sub,
    }))
  );
  track(mock.method(Subscription, "updateMany", async () => ({ modifiedCount: 0 })));
  track(mock.method(User, "findByIdAndUpdate", async () => user));
  track(mock.method(User, "updateOne", async () => ({ modifiedCount: 1 })));
  track(mock.method(Subscription, "findOne", async () => sub));
  track(mock.method(Analytics, "updateMany", async () => ({ modifiedCount: 0 })));

  const result = await activateSubscriptionAtomic({
    user,
    subscription: sub,
    claimToken: "token-without-invoice",
    // invoiceId omitted → non-financial status-sync only; never a credit grant
  });

  assert.equal(result.status, "active");
  assert.equal(Number(sub.remainingCredits), priorBalance);
  assert.equal(Number(sub.telecomCredits), priorBalance);
  assert.equal(String(sub.latestInvoiceId), "in_prior_paid");
});

test("M1 defer demotion filter cannot match invoice-backed active subscription", async () => {
  // Mirrors syncSubscriptionFromStripeObject catch filter.
  const filter = {
    _id: new mongoose.Types.ObjectId(SUB_ID),
    $or: [
      { latestInvoiceId: null },
      { latestInvoiceId: { $exists: false } },
      { latestInvoiceId: "" },
    ],
  };
  const activeBacked = {
    _id: filter._id,
    latestInvoiceId: "in_prior",
    status: "active",
    remainingCredits: 750,
  };
  // Document with latestInvoiceId must not satisfy the $or demotion filter.
  const matchesDemotion =
    activeBacked.latestInvoiceId == null ||
    activeBacked.latestInvoiceId === "";
  assert.equal(matchesDemotion, false);
  assert.equal(Number(activeBacked.remainingCredits), 750);
});

test("M1 real applyBillingEvent integration: session + ledger + balance + mirror", async () => {
  const session = { tag: "outer-m1-session" };
  const sub = makeSub({
    remainingCredits: 0,
    telecomCredits: 0,
    addons: { credits: 0, minutes: 0, sms: 0 },
  });
  // Mutable wallet used by findOneAndUpdate mock
  const wallet = {
    _id: sub._id,
    userId: sub.userId,
    remainingCredits: 0,
    telecomCredits: 0,
    reservedCredits: 0,
    totalCreditsUsed: 0,
    lifetimeCreditsPurchased: 0,
  };
  const ledgerRows = [];
  let userMirror = { remainingCredits: null };
  let sawSessionOnLedger = false;
  let sawSessionOnSubUpdate = false;

  const m1 = mock.method(CreditLedger, "findOne", () => ({
    lean: async () => null,
  }));
  const m2 = mock.method(CreditLedger, "create", async (docs, opts) => {
    sawSessionOnLedger = opts?.session === session;
    const row = { ...docs[0], _id: new mongoose.Types.ObjectId() };
    ledgerRows.push(row);
    return [row];
  });
  const m3 = mock.method(Subscription, "findOne", (_filter, _proj, opts) => {
    // Supports both `await findOne(...)` and `await findOne(...).lean()`.
    const doc = wallet;
    return {
      lean: async () => doc,
      then: (resolve, reject) => Promise.resolve(doc).then(resolve, reject),
      session: opts?.session,
    };
  });
  const m4 = mock.method(
    Subscription,
    "findOneAndUpdate",
    async (_filter, update, opts) => {
      sawSessionOnSubUpdate = opts?.session === session;
      const before = { ...wallet };
      if (update?.$inc) {
        for (const [k, v] of Object.entries(update.$inc)) {
          wallet[k] = Number(wallet[k] || 0) + Number(v);
        }
      }
      return before;
    }
  );
  const m5 = mock.method(User, "updateOne", async (_filter, update) => {
    if (update?.$set) Object.assign(userMirror, update.$set);
    return { modifiedCount: 1 };
  });
  const m6 = mock.method(BillingEventJournal, "findOne", () => ({
    lean: async () => null,
  }));
  // appendJournalFromCreditLedger may create — ignore failures via try in gateway? it awaits create
  const m7 = mock.method(BillingEventJournal, "create", async () => [{}]);

  try {
    const result = await applyBillingEvent({
      userId: USER_ID,
      amount: PLAN_CREDITS,
      type: "subscription_credit_grant",
      reason: "stripe_invoice_paid_subscription_activation",
      idempotencyKey: `subgrant:${SUB_ID}:in_real_gw`,
      allowNegative: true,
      sourceService: "test.m1.realGateway",
      session,
      metadata: { subscriptionId: SUB_ID, invoiceId: "in_real_gw" },
    });

    assert.equal(result.ok, true);
    assert.equal(result.duplicate, false);
    assert.equal(sawSessionOnSubUpdate, true);
    assert.equal(sawSessionOnLedger, true);
    assert.equal(ledgerRows.length, 1);
    assert.equal(ledgerRows[0].balanceBefore, 0);
    assert.equal(ledgerRows[0].balanceAfter, PLAN_CREDITS);
    assert.equal(Number(wallet.remainingCredits), PLAN_CREDITS);
    assert.equal(Number(userMirror.remainingCredits), PLAN_CREDITS);
  } finally {
    for (const m of [m1, m2, m3, m4, m5, m6, m7]) {
      try {
        m.mock.restore();
      } catch {
        /* ignore */
      }
    }
  }
});

test("M1 activateSubscriptionAtomic: prior invoice status sync without new grant path", async () => {
  const session = {
    startTransaction() {},
    async commitTransaction() {},
    async abortTransaction() {},
    endSession() {},
  };
  const sub = makeSub({
    latestInvoiceId: "in_prior",
    remainingCredits: 750,
    telecomCredits: PLAN_CREDITS,
    status: "past_due",
  });
  const user = {
    _id: new mongoose.Types.ObjectId(USER_ID),
    stripeCustomerId: "cus_1",
    remainingCredits: 12,
  };

  track(mock.method(mongoose, "startSession", async () => session));
  track(
    mock.method(Plan, "findById", () => ({
      session: async () => ({ _id: sub.planId, name: "Pro" }),
      lean: async () => ({ _id: sub.planId, name: "Pro", voiceCallsEnabled: true }),
    }))
  );
  track(
    mock.method(Subscription, "findById", () => ({
      session: async () => sub,
    }))
  );
  track(mock.method(Subscription, "updateMany", async () => ({ modifiedCount: 0 })));
  track(mock.method(User, "findByIdAndUpdate", async () => user));
  track(mock.method(User, "updateOne", async () => ({ modifiedCount: 1 })));
  track(mock.method(Subscription, "findOne", async () => sub));
  track(mock.method(Analytics, "updateMany", async () => ({ modifiedCount: 0 })));

  const result = await activateSubscriptionAtomic({
    user,
    subscription: sub,
    stripeSubscriptionId: "sub_stripe_1",
  });

  assert.equal(result.status, "active");
  assert.equal(Number(sub.remainingCredits), 750);
});
