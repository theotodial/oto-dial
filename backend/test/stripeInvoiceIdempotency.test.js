import assert from "node:assert/strict";
import { mock, test } from "node:test";
import StripeInvoice from "../src/models/StripeInvoice.js";
import User from "../src/models/User.js";
import SubscriptionActivationFailure from "../src/models/SubscriptionActivationFailure.js";
import { processInvoicePaymentSucceeded } from "../src/services/stripeSubscriptionService.js";
import { generateActivationClaimToken } from "../src/services/stripeInvoiceActivationClaimService.js";

function paidInvoice(overrides = {}) {
  return {
    id: "in_idem_1",
    paid: true,
    status: "paid",
    amount_paid: 2500,
    currency: "usd",
    customer: "cus_1",
    subscription: "sub_stripe_1",
    metadata: { userId: "507f1f77bcf86cd799439011", purchaseType: "subscription" },
    lines: { data: [] },
    ...overrides
  };
}

function mockInvoiceStore({ completed = false, processing = false, claimToken = null } = {}) {
  const state = {
    completed,
    processing,
    claimToken: claimToken || null,
    claimCount: 0
  };

  const updateMock = mock.method(StripeInvoice, "findOneAndUpdate", async (filter, update) => {
    const set = update?.$set || {};

    // Claim acquisition
    if (set.activationClaimStatus === "processing" && set.activationClaimToken) {
      state.claimCount += 1;
      if (state.completed || state.processing) {
        return null;
      }
      state.processing = true;
      state.claimToken = set.activationClaimToken;
      return {
        invoiceId: filter.invoiceId,
        activationClaimStatus: "processing",
        activationClaimToken: state.claimToken
      };
    }

    // Complete
    if (set.activationClaimStatus === "completed") {
      if (filter.activationClaimToken !== state.claimToken) return null;
      state.completed = true;
      state.processing = false;
      return {
        invoiceId: filter.invoiceId,
        activationClaimStatus: "completed",
        activationCompletedAt: new Date()
      };
    }

    // Fail
    if (set.activationClaimStatus === "failed") {
      if (filter.activationClaimToken !== state.claimToken) return null;
      state.processing = false;
      return {
        invoiceId: filter.invoiceId,
        activationClaimStatus: "failed"
      };
    }

    // Fence
    if (set.activationFenceAt) {
      if (filter.activationClaimToken !== state.claimToken) return null;
      return {
        invoiceId: filter.invoiceId,
        activationClaimToken: state.claimToken,
        activationClaimStatus: "processing"
      };
    }

    // syncStripeInvoiceToMongo ($set shape)
    return { invoiceId: filter.invoiceId || set.invoiceId, status: "paid" };
  });

  const findOneInvoice = mock.method(StripeInvoice, "findOne", () => ({
    lean: async () => {
      if (state.completed) {
        return {
          invoiceId: "in_idem_1",
          activationCompletedAt: new Date(),
          activationClaimStatus: "completed"
        };
      }
      if (state.processing) {
        return {
          invoiceId: "in_idem_1",
          activationClaimStatus: "processing",
          activationClaimedAt: new Date(),
          activationClaimToken: state.claimToken
        };
      }
      return null;
    }
  }));

  return {
    state,
    restore() {
      updateMock.mock.restore();
      findOneInvoice.mock.restore();
    }
  };
}

test("unpaid invoice does not claim or activate", async () => {
  const event = {
    id: "evt_unpaid",
    type: "invoice.payment_succeeded",
    data: { object: paidInvoice({ paid: false, status: "open", amount_paid: 0 }) }
  };
  const updateMock = mock.method(StripeInvoice, "findOneAndUpdate", async () => {
    throw new Error("should not sync/claim unpaid");
  });
  try {
    const result = await processInvoicePaymentSucceeded(event, {});
    assert.equal(result.success, true);
    assert.equal(result.skippedActivation, true);
    assert.equal(result.reason, "invoice_not_paid");
    assert.equal(updateMock.mock.calls.length, 0);
  } finally {
    updateMock.mock.restore();
  }
});

test("already-completed invoices return a safe duplicate result", async () => {
  const invoice = paidInvoice();
  const store = mockInvoiceStore({ completed: true, processing: false });
  const findUserById = mock.method(User, "findById", async () => null);
  const findUserOne = mock.method(User, "findOne", async () => null);

  try {
    const second = await processInvoicePaymentSucceeded(
      {
        id: "evt_paid_different_id",
        type: "invoice.paid",
        data: { object: invoice }
      },
      { subscriptions: { retrieve: async () => null } }
    );

    assert.equal(second.success, true);
    assert.equal(second.skippedActivation, true);
    assert.equal(second.reason, "already_completed");
    assert.equal(second.retryable, undefined);

    const third = await processInvoicePaymentSucceeded(
      {
        id: "evt_payment_succeeded_retry",
        type: "invoice.payment_succeeded",
        data: { object: invoice }
      },
      { subscriptions: { retrieve: async () => null } }
    );
    assert.equal(third.success, true);
    assert.equal(third.skippedActivation, true);
    assert.equal(third.reason, "already_completed");
  } finally {
    store.restore();
    findUserById.mock.restore();
    findUserOne.mock.restore();
  }
});

test("in_progress claim is retryable and not a permanent success", async () => {
  const store = mockInvoiceStore({ processing: true, claimToken: generateActivationClaimToken() });
  const findUserById = mock.method(User, "findById", async () => null);
  const findUserOne = mock.method(User, "findOne", async () => null);

  try {
    const result = await processInvoicePaymentSucceeded(
      {
        id: "evt_in_progress",
        type: "invoice.payment_succeeded",
        data: { object: paidInvoice({ id: "in_busy" }) }
      },
      { subscriptions: { retrieve: async () => null } }
    );

    assert.equal(result.success, false);
    assert.equal(result.retryable, true);
    assert.equal(result.reason, "in_progress");
    assert.equal(result.error, "invoice_activation_in_progress");
  } finally {
    store.restore();
    findUserById.mock.restore();
    findUserOne.mock.restore();
  }
});

test("unavailable invoice claim is retryable", async () => {
  // Claim misses and findOne returns neither completed nor processing → unavailable
  const updateMock = mock.method(StripeInvoice, "findOneAndUpdate", async (_filter, update) => {
    if (update?.$set?.activationClaimStatus === "processing") return null;
    return { invoiceId: "in_missing", status: "paid" };
  });
  const findOneInvoice = mock.method(StripeInvoice, "findOne", () => ({
    lean: async () => null
  }));
  const findUserById = mock.method(User, "findById", async () => null);
  const findUserOne = mock.method(User, "findOne", async () => null);

  try {
    const result = await processInvoicePaymentSucceeded(
      {
        id: "evt_unavailable",
        type: "invoice.paid",
        data: { object: paidInvoice({ id: "in_missing" }) }
      },
      { subscriptions: { retrieve: async () => null } }
    );

    assert.equal(result.success, false);
    assert.equal(result.retryable, true);
    assert.equal(result.reason, "unavailable");
  } finally {
    updateMock.mock.restore();
    findOneInvoice.mock.restore();
    findUserById.mock.restore();
    findUserOne.mock.restore();
  }
});

test("StripeInvoice sync failure produces retryable webhook handling", async () => {
  const updateMock = mock.method(StripeInvoice, "findOneAndUpdate", async () => {
    throw new Error("mongo_sync_down");
  });
  const findUserById = mock.method(User, "findById", async () => null);
  const findUserOne = mock.method(User, "findOne", async () => null);

  try {
    const result = await processInvoicePaymentSucceeded(
      {
        id: "evt_sync_fail",
        type: "invoice.payment_succeeded",
        data: { object: paidInvoice({ id: "in_sync_fail" }) }
      },
      { subscriptions: { retrieve: async () => null } }
    );

    assert.equal(result.success, false);
    assert.equal(result.retryable, true);
    assert.equal(result.reason, "invoice_sync_failed");
    assert.equal(result.error, "invoice_sync_failed");
  } finally {
    updateMock.mock.restore();
    findUserById.mock.restore();
    findUserOne.mock.restore();
  }
});

test("different invoices remain independently claimable", async () => {
  const claimed = new Set();
  const tokens = new Map();
  const updateMock = mock.method(StripeInvoice, "findOneAndUpdate", async (filter, update) => {
    const set = update?.$set || {};
    if (set.activationClaimStatus === "processing") {
      const id = filter.invoiceId;
      if (claimed.has(id)) return null;
      claimed.add(id);
      tokens.set(id, set.activationClaimToken);
      return {
        invoiceId: id,
        activationClaimStatus: "processing",
        activationClaimToken: set.activationClaimToken
      };
    }
    if (set.activationClaimStatus === "failed") {
      return { invoiceId: filter.invoiceId, activationClaimStatus: "failed" };
    }
    return { invoiceId: filter.invoiceId || set.invoiceId, status: "paid" };
  });
  const findOneInvoice = mock.method(StripeInvoice, "findOne", () => ({
    lean: async () => null
  }));
  const findUserById = mock.method(User, "findById", async () => null);
  const findUserOne = mock.method(User, "findOne", async () => null);
  const failCreate = mock.method(SubscriptionActivationFailure, "create", async () => ({}));

  try {
    const a = await processInvoicePaymentSucceeded(
      {
        id: "evt_a",
        type: "invoice.payment_succeeded",
        data: { object: paidInvoice({ id: "in_a" }) }
      },
      { subscriptions: { retrieve: async () => null } }
    );
    const b = await processInvoicePaymentSucceeded(
      {
        id: "evt_b",
        type: "invoice.payment_succeeded",
        data: { object: paidInvoice({ id: "in_b" }) }
      },
      { subscriptions: { retrieve: async () => null } }
    );

    assert.equal(a.skippedActivation, undefined);
    assert.equal(b.skippedActivation, undefined);
    assert.equal(claimed.has("in_a"), true);
    assert.equal(claimed.has("in_b"), true);
    assert.notEqual(tokens.get("in_a"), tokens.get("in_b"));
  } finally {
    updateMock.mock.restore();
    findOneInvoice.mock.restore();
    findUserById.mock.restore();
    findUserOne.mock.restore();
    failCreate.mock.restore();
  }
});

test("both invoice.payment_succeeded and invoice.paid share the claim path", async () => {
  const types = [];
  const store = mockInvoiceStore({ completed: true });
  const findUserById = mock.method(User, "findById", async () => null);
  const findUserOne = mock.method(User, "findOne", async () => null);

  try {
    for (const type of ["invoice.payment_succeeded", "invoice.paid"]) {
      types.push(type);
      const result = await processInvoicePaymentSucceeded(
        {
          id: `evt_${type}`,
          type,
          data: { object: paidInvoice({ id: "in_shared" }) }
        },
        { subscriptions: { retrieve: async () => null } }
      );
      assert.equal(result.success, true);
      assert.equal(result.reason, "already_completed");
    }
    assert.deepEqual(types, ["invoice.payment_succeeded", "invoice.paid"]);
  } finally {
    store.restore();
    findUserById.mock.restore();
    findUserOne.mock.restore();
  }
});

test("StripeInvoice schema includes claim ownership and fence fields", () => {
  assert.ok(StripeInvoice.schema.path("activationClaimStatus"));
  assert.ok(StripeInvoice.schema.path("activationCompletedAt"));
  assert.ok(StripeInvoice.schema.path("activationClaimedAt"));
  assert.ok(StripeInvoice.schema.path("activationClaimEventId"));
  assert.ok(StripeInvoice.schema.path("activationClaimToken"));
  assert.ok(StripeInvoice.schema.path("activationFenceAt"));
});

test("permanently ineligible unpaid invoices do not request retries", async () => {
  const result = await processInvoicePaymentSucceeded(
    {
      id: "evt_void",
      type: "invoice.payment_succeeded",
      data: { object: paidInvoice({ paid: false, status: "void", amount_paid: 0 }) }
    },
    {}
  );
  assert.equal(result.success, true);
  assert.equal(result.retryable, undefined);
  assert.equal(result.reason, "invoice_not_paid");
});
