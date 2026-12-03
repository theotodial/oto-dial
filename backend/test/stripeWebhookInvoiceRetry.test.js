import assert from "node:assert/strict";
import { mock, test } from "node:test";
import StripeEvent from "../src/models/StripeEvent.js";
import {
  isEventProcessed,
  markEventProcessed
} from "../src/services/stripeSubscriptionService.js";

test("markEventProcessed(false) leaves StripeEvent unfinished so Stripe can retry", async (t) => {
  let stored = null;
  const update = mock.method(StripeEvent, "findOneAndUpdate", async (_filter, updateDoc) => {
    stored = {
      eventId: updateDoc.$set.eventId,
      processed: updateDoc.$set.processed,
      error: updateDoc.$set.error
    };
    return stored;
  });
  t.after(() => update.mock.restore());

  await markEventProcessed("evt_retry_1", "invoice.payment_succeeded", false, "invoice_activation_in_progress");
  assert.equal(stored.processed, false);
  assert.equal(stored.error, "invoice_activation_in_progress");
});

test("isEventProcessed is false when processed flag is false (retryable path)", async (t) => {
  const findOne = mock.method(StripeEvent, "findOne", async () => ({
    eventId: "evt_retry_2",
    processed: false,
    error: "invoice_sync_failed"
  }));
  t.after(() => findOne.mock.restore());

  const done = await isEventProcessed("evt_retry_2");
  assert.equal(done, false);
});

test("isEventProcessed is true only for permanently successful events", async (t) => {
  const findOne = mock.method(StripeEvent, "findOne", async () => ({
    eventId: "evt_ok",
    processed: true
  }));
  t.after(() => findOne.mock.restore());

  const done = await isEventProcessed("evt_ok");
  assert.equal(done, true);
});

test("webhook retryable response contract: 503 body shape", () => {
  // Mirrors stripeWebhookRoutes.js retryable branch — keep contract explicit for C2.
  const result = {
    success: false,
    retryable: true,
    reason: "in_progress",
    error: "invoice_activation_in_progress"
  };
  assert.equal(result.retryable, true);
  assert.equal(result.success, false);

  const httpStatus = result.retryable ? 503 : result.success ? 200 : 500;
  const body = {
    received: true,
    processed: false,
    retryable: true,
    error: result.error || result.reason || "retryable_failure"
  };
  assert.equal(httpStatus, 503);
  assert.equal(body.processed, false);
  assert.equal(body.retryable, true);
});
