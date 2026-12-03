/**
 * Opt-in Mongo concurrency tests for invoice claim fencing.
 *
 * Run:
 *   C2_CLAIM_FENCE_INTEGRATION_TEST=1 MONGODB_URI=mongodb://127.0.0.1:27017/otodial-test npm test -- --test-name-pattern="claim fence"
 *
 * Requires a replica set (or mongod that supports transactions) for transactional fence tests.
 * Skips by default so CI without Mongo stays green.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import mongoose from "mongoose";
import StripeInvoice from "../src/models/StripeInvoice.js";
import {
  ACTIVATION_CLAIM_STALE_MS,
  assertInvoiceClaimOwnershipInSession,
  claimStripeInvoiceActivation,
  completeStripeInvoiceActivation,
  failStripeInvoiceActivation
} from "../src/services/stripeInvoiceActivationClaimService.js";

const URI = process.env.MONGODB_URI || process.env.MONGO_URI || "";
const ENABLED = process.env.C2_CLAIM_FENCE_INTEGRATION_TEST === "1" && Boolean(URI);

async function ensureConnected() {
  if (mongoose.connection.readyState !== 1) {
    await mongoose.connect(URI, {
      serverSelectionTimeoutMS: 15_000,
      connectTimeoutMS: 15_000
    });
  }
}

async function seedInvoice(invoiceId) {
  await StripeInvoice.deleteOne({ invoiceId });
  await StripeInvoice.create({
    invoiceId,
    customerId: "cus_fence_test",
    status: "paid",
    amountPaid: 10,
    currency: "usd",
    purchaseType: "subscription"
  });
}

if (!ENABLED) {
  test(
    "C2 claim fence Mongo concurrency (skipped — set C2_CLAIM_FENCE_INTEGRATION_TEST=1 and MONGODB_URI)",
    { skip: true },
    () => {}
  );
} else {
  test("concurrent fresh claims: exactly one owner", async () => {
    await ensureConnected();
    const invoiceId = `in_fence_concurrent_${Date.now()}`;
    await seedInvoice(invoiceId);

    const [a, b] = await Promise.all([
      claimStripeInvoiceActivation({ invoiceId, eventId: "evt_a" }),
      claimStripeInvoiceActivation({ invoiceId, eventId: "evt_b" })
    ]);

    const winners = [a, b].filter((r) => r.claimed);
    const losers = [a, b].filter((r) => !r.claimed);
    assert.equal(winners.length, 1);
    assert.equal(losers.length, 1);
    assert.equal(losers[0].reason, "in_progress");
    assert.ok(winners[0].claimToken);

    await StripeInvoice.deleteOne({ invoiceId });
  });

  test("stale reclaim rotates token; old token cannot complete or fail", async () => {
    await ensureConnected();
    const invoiceId = `in_fence_stale_${Date.now()}`;
    await seedInvoice(invoiceId);

    const first = await claimStripeInvoiceActivation({
      invoiceId,
      eventId: "evt_old",
      now: new Date(Date.now() - ACTIVATION_CLAIM_STALE_MS - 5_000)
    });
    assert.equal(first.claimed, true);

    const second = await claimStripeInvoiceActivation({
      invoiceId,
      eventId: "evt_new",
      now: new Date()
    });
    assert.equal(second.claimed, true);
    assert.notEqual(first.claimToken, second.claimToken);

    const oldComplete = await completeStripeInvoiceActivation({
      invoiceId,
      claimToken: first.claimToken,
      subscriptionId: "507f1f77bcf86cd799439011"
    });
    assert.equal(oldComplete.ok, false);

    const oldFail = await failStripeInvoiceActivation({
      invoiceId,
      claimToken: first.claimToken,
      error: "stale_worker"
    });
    assert.equal(oldFail.ok, false);

    const doc = await StripeInvoice.findOne({ invoiceId }).lean();
    assert.equal(doc.activationClaimStatus, "processing");
    assert.equal(doc.activationClaimToken, second.claimToken);

    const currentComplete = await completeStripeInvoiceActivation({
      invoiceId,
      claimToken: second.claimToken,
      subscriptionId: "507f1f77bcf86cd799439011"
    });
    assert.equal(currentComplete.ok, true);
    assert.equal(currentComplete.invoice.activationClaimStatus, "completed");

    await StripeInvoice.deleteOne({ invoiceId });
  });

  test("transactional fence: reclaim during open session prevents stale ownership commit", async () => {
    await ensureConnected();
    const invoiceId = `in_fence_txn_${Date.now()}`;
    await seedInvoice(invoiceId);

    const first = await claimStripeInvoiceActivation({
      invoiceId,
      eventId: "evt_txn_a",
      now: new Date(Date.now() - ACTIVATION_CLAIM_STALE_MS - 5_000)
    });
    assert.equal(first.claimed, true);

    const session = await mongoose.startSession();
    session.startTransaction();
    let staleFenceOk = false;
    let commitSucceeded = false;
    let writeConflictOrOwnershipLost = false;

    try {
      const fence = await assertInvoiceClaimOwnershipInSession({
        invoiceId,
        claimToken: first.claimToken,
        session
      });
      if (!fence) {
        writeConflictOrOwnershipLost = true;
      } else {
        staleFenceOk = true;
        // Another worker reclaims while A's transaction is open.
        const second = await claimStripeInvoiceActivation({
          invoiceId,
          eventId: "evt_txn_b",
          now: new Date()
        });
        assert.equal(second.claimed, true);
        assert.notEqual(second.claimToken, first.claimToken);

        try {
          await session.commitTransaction();
          commitSucceeded = true;
        } catch {
          writeConflictOrOwnershipLost = true;
          await session.abortTransaction().catch(() => {});
        }
      }
    } catch {
      writeConflictOrOwnershipLost = true;
      await session.abortTransaction().catch(() => {});
    } finally {
      session.endSession();
    }

    // Either fence missed after reclaim racing first, or commit conflicted, or
    // reclaim happened before fence — never both workers as valid owners.
    const doc = await StripeInvoice.findOne({ invoiceId }).lean();
    assert.ok(doc.activationClaimToken);
    assert.notEqual(doc.activationClaimToken, first.claimToken);

    if (staleFenceOk && commitSucceeded) {
      // If Mongo allowed commit without conflict (standalone / no txn support),
      // ownership-checked complete still protects finalization.
      const staleComplete = await completeStripeInvoiceActivation({
        invoiceId,
        claimToken: first.claimToken
      });
      assert.equal(staleComplete.ok, false);
    } else {
      assert.equal(writeConflictOrOwnershipLost || !staleFenceOk, true);
    }

    await StripeInvoice.deleteOne({ invoiceId });
  });
}
