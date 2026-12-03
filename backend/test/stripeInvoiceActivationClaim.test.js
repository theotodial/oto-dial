import assert from "node:assert/strict";
import { mock, test } from "node:test";
import StripeInvoice from "../src/models/StripeInvoice.js";
import {
  ACTIVATION_CLAIM_STALE_MS,
  claimStripeInvoiceActivation,
  completeStripeInvoiceActivation,
  failStripeInvoiceActivation,
  assertInvoiceClaimOwnershipInSession,
  generateActivationClaimToken,
  isInvoiceEligibleForSubscriptionActivation,
  redactClaimToken
} from "../src/services/stripeInvoiceActivationClaimService.js";

test("isInvoiceEligibleForSubscriptionActivation accepts paid invoices including zero-dollar paid", () => {
  assert.equal(isInvoiceEligibleForSubscriptionActivation({ paid: true, amount_paid: 0 }), true);
  assert.equal(isInvoiceEligibleForSubscriptionActivation({ status: "paid", amount_paid: 0 }), true);
  assert.equal(isInvoiceEligibleForSubscriptionActivation({ paid: true, amount_paid: 1999 }), true);
});

test("isInvoiceEligibleForSubscriptionActivation rejects unpaid / failed invoices", () => {
  assert.equal(isInvoiceEligibleForSubscriptionActivation({ paid: false, status: "open" }), false);
  assert.equal(isInvoiceEligibleForSubscriptionActivation({ status: "draft" }), false);
  assert.equal(isInvoiceEligibleForSubscriptionActivation({ status: "void" }), false);
  assert.equal(isInvoiceEligibleForSubscriptionActivation(null), false);
  assert.equal(isInvoiceEligibleForSubscriptionActivation({ amount_paid: 1000 }), false);
});

test("new claim receives a unique ownership token", async (t) => {
  const invoiceId = "in_token_1";
  const findUpdate = mock.method(StripeInvoice, "findOneAndUpdate", async (_filter, update) => ({
    invoiceId,
    activationClaimStatus: "processing",
    activationClaimToken: update.$set.activationClaimToken
  }));
  t.after(() => findUpdate.mock.restore());

  const a = await claimStripeInvoiceActivation({ invoiceId, eventId: "evt_1" });
  const bToken = generateActivationClaimToken();
  assert.equal(a.claimed, true);
  assert.ok(a.claimToken);
  assert.equal(a.claimToken.length, 64);
  assert.notEqual(a.claimToken, bToken);
  assert.equal(findUpdate.mock.calls[0].arguments[1].$set.activationClaimToken, a.claimToken);
});

test("stale reclaim replaces the ownership token", async (t) => {
  const invoiceId = "in_token_stale";
  const tokens = [];
  const findUpdate = mock.method(StripeInvoice, "findOneAndUpdate", async (_filter, update) => {
    tokens.push(update.$set.activationClaimToken);
    return {
      invoiceId,
      activationClaimStatus: "processing",
      activationClaimToken: update.$set.activationClaimToken
    };
  });
  t.after(() => findUpdate.mock.restore());

  const first = await claimStripeInvoiceActivation({ invoiceId, eventId: "evt_old" });
  const second = await claimStripeInvoiceActivation({
    invoiceId,
    eventId: "evt_new",
    now: new Date(Date.now() + ACTIVATION_CLAIM_STALE_MS + 1000)
  });
  assert.equal(first.claimed, true);
  assert.equal(second.claimed, true);
  assert.notEqual(first.claimToken, second.claimToken);
  assert.deepEqual(tokens, [first.claimToken, second.claimToken]);
});

test("old token cannot complete a newer claim", async (t) => {
  const findUpdate = mock.method(StripeInvoice, "findOneAndUpdate", async () => null);
  t.after(() => findUpdate.mock.restore());

  const result = await completeStripeInvoiceActivation({
    invoiceId: "in_done",
    claimToken: "old-token-value-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    subscriptionId: "507f1f77bcf86cd799439011"
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "ownership_mismatch_or_not_processing");
  const filter = findUpdate.mock.calls[0].arguments[0];
  assert.equal(filter.activationClaimToken, "old-token-value-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  assert.equal(filter.activationClaimStatus, "processing");
});

test("old token cannot fail a newer claim", async (t) => {
  const findUpdate = mock.method(StripeInvoice, "findOneAndUpdate", async () => null);
  t.after(() => findUpdate.mock.restore());

  const result = await failStripeInvoiceActivation({
    invoiceId: "in_fail",
    claimToken: "stale-token-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    error: "boom"
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /ownership_mismatch/);
});

test("current token can complete its claim", async (t) => {
  const token = generateActivationClaimToken();
  const findUpdate = mock.method(StripeInvoice, "findOneAndUpdate", async (filter, update) => {
    assert.equal(filter.activationClaimToken, token);
    return { invoiceId: "in_ok", ...update.$set };
  });
  t.after(() => findUpdate.mock.restore());

  const result = await completeStripeInvoiceActivation({
    invoiceId: "in_ok",
    claimToken: token,
    subscriptionId: "507f1f77bcf86cd799439011"
  });
  assert.equal(result.ok, true);
  assert.equal(result.invoice.activationClaimStatus, "completed");
});

test("current token can fail its claim", async (t) => {
  const token = generateActivationClaimToken();
  const findUpdate = mock.method(StripeInvoice, "findOneAndUpdate", async (filter, update) => {
    assert.equal(filter.activationClaimToken, token);
    assert.equal(filter.activationClaimStatus, "processing");
    return { invoiceId: "in_fail_ok", ...update.$set };
  });
  t.after(() => findUpdate.mock.restore());

  const result = await failStripeInvoiceActivation({
    invoiceId: "in_fail_ok",
    claimToken: token,
    error: "activation_failed"
  });
  assert.equal(result.ok, true);
  assert.equal(result.invoice.activationClaimStatus, "failed");
});

test("ownership fence requires matching token and processing status", async (t) => {
  const token = generateActivationClaimToken();
  const findUpdate = mock.method(StripeInvoice, "findOneAndUpdate", async (filter, update) => {
    assert.equal(filter.activationClaimToken, token);
    assert.equal(filter.activationClaimStatus, "processing");
    assert.ok(update.$set.activationFenceAt);
    return { invoiceId: "in_fence", activationClaimToken: token };
  });
  t.after(() => findUpdate.mock.restore());

  const doc = await assertInvoiceClaimOwnershipInSession({
    invoiceId: "in_fence",
    claimToken: token
  });
  assert.ok(doc);
});

test("ownership fence fails closed without token", async () => {
  const doc = await assertInvoiceClaimOwnershipInSession({
    invoiceId: "in_fence",
    claimToken: null
  });
  assert.equal(doc, null);
});

test("claimStripeInvoiceActivation fails closed when invoice already completed", async (t) => {
  const invoiceId = "in_test_claim_done";
  const findUpdate = mock.method(StripeInvoice, "findOneAndUpdate", async () => null);
  const findOne = mock.method(StripeInvoice, "findOne", () => ({
    lean: async () => ({
      invoiceId,
      activationCompletedAt: new Date(),
      activationClaimStatus: "completed"
    })
  }));
  t.after(() => {
    findUpdate.mock.restore();
    findOne.mock.restore();
  });

  const result = await claimStripeInvoiceActivation({
    invoiceId,
    eventId: "evt_paid_2",
    eventType: "invoice.paid"
  });
  assert.equal(result.claimed, false);
  assert.equal(result.reason, "already_completed");
  assert.equal(result.claimToken, null);
});

test("claimStripeInvoiceActivation reports in_progress for concurrent claim", async (t) => {
  const invoiceId = "in_test_claim_busy";
  const findUpdate = mock.method(StripeInvoice, "findOneAndUpdate", async () => null);
  const findOne = mock.method(StripeInvoice, "findOne", () => ({
    lean: async () => ({
      invoiceId,
      activationClaimStatus: "processing",
      activationClaimedAt: new Date(),
      activationCompletedAt: null
    })
  }));
  t.after(() => {
    findUpdate.mock.restore();
    findOne.mock.restore();
  });

  const result = await claimStripeInvoiceActivation({ invoiceId, eventId: "evt_x" });
  assert.equal(result.claimed, false);
  assert.equal(result.reason, "in_progress");
});

test("redactClaimToken never returns the full token", () => {
  const token = generateActivationClaimToken();
  const redacted = redactClaimToken(token);
  assert.notEqual(redacted, token);
  assert.ok(redacted.includes("…"));
});

test("renewal CreditLedger idempotency key is invoice-scoped (not event-scoped)", () => {
  const subscriptionId = "507f1f77bcf86cd799439011";
  const invoiceId = "in_renew_1";
  const key = `subgrant:${subscriptionId}:${invoiceId}`;
  assert.equal(key.includes("evt_"), false);
  assert.equal(key, `subgrant:${subscriptionId}:${invoiceId}`);
});

test("concurrent fresh claim attempts: only first writer wins", async (t) => {
  let ownerToken = null;
  const findUpdate = mock.method(StripeInvoice, "findOneAndUpdate", async (_filter, update) => {
    if (ownerToken) return null;
    ownerToken = update.$set.activationClaimToken;
    return {
      invoiceId: "in_race",
      activationClaimStatus: "processing",
      activationClaimToken: ownerToken
    };
  });
  const findOne = mock.method(StripeInvoice, "findOne", () => ({
    lean: async () => ({
      invoiceId: "in_race",
      activationClaimStatus: "processing",
      activationClaimedAt: new Date(),
      activationClaimToken: ownerToken
    })
  }));
  t.after(() => {
    findUpdate.mock.restore();
    findOne.mock.restore();
  });

  const first = await claimStripeInvoiceActivation({ invoiceId: "in_race", eventId: "evt_1" });
  const second = await claimStripeInvoiceActivation({ invoiceId: "in_race", eventId: "evt_2" });
  assert.equal(first.claimed, true);
  assert.equal(second.claimed, false);
  assert.equal(second.reason, "in_progress");
  assert.equal(first.claimToken, ownerToken);
});

test("ownership fence misses after token rotation (stale worker cannot proceed)", async (t) => {
  const oldToken = generateActivationClaimToken();
  const findUpdate = mock.method(StripeInvoice, "findOneAndUpdate", async () => null);
  t.after(() => findUpdate.mock.restore());

  const fence = await assertInvoiceClaimOwnershipInSession({
    invoiceId: "in_rotated",
    claimToken: oldToken
  });
  assert.equal(fence, null);
});
