/**
 * D46 — Stripe webhook event atomic claim / concurrency.
 * Disposable mocks only — no live Stripe / Atlas.
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import StripeEvent from "../src/models/StripeEvent.js";
import {
  claimStripeWebhookEvent,
  completeStripeWebhookEventClaim,
  failStripeWebhookEventClaim,
  isStripeEventTerminalCompleted,
  STRIPE_EVENT_CLAIM_STALE_MS,
} from "../src/services/stripeEventClaimService.js";
import {
  isEventProcessed,
  markEventProcessed,
} from "../src/services/stripeSubscriptionService.js";

function makeMemoryStripeEventStore() {
  /** @type {Map<string, object>} */
  const docs = new Map();

  function clauseMatches(doc, clause) {
    for (const [key, expected] of Object.entries(clause)) {
      const actual = doc[key];
      if (expected && typeof expected === "object" && !Array.isArray(expected)) {
        if (expected.$exists === false && actual != null) return false;
        if (expected.$lte != null) {
          if (actual == null) return false;
          if (!(new Date(actual) <= new Date(expected.$lte))) return false;
        }
        if (expected.$lt != null) {
          if (actual == null) return false;
          if (!(new Date(actual) < new Date(expected.$lt))) return false;
        }
        continue;
      }
      if (expected === null) {
        if (actual != null) return false;
        continue;
      }
      if (actual !== expected) return false;
    }
    return true;
  }

  function matchesFilter(doc, filter) {
    if (!doc) return false;
    if (filter.eventId != null && doc.eventId !== filter.eventId) return false;
    if (filter.claimToken != null && doc.claimToken !== filter.claimToken) return false;
    if (typeof filter.claimStatus === "string" && doc.claimStatus !== filter.claimStatus) {
      return false;
    }
    if (filter.processed?.$ne === true && doc.processed === true) return false;
    if (filter.claimStatus?.$nin) {
      if (filter.claimStatus.$nin.includes(doc.claimStatus)) return false;
    }
    if (filter.$or) {
      if (!filter.$or.some((clause) => clauseMatches(doc, clause))) return false;
    }
    return true;
  }

  return {
    docs,
    install(t) {
      const create = mock.method(StripeEvent, "create", async (payload) => {
        if (docs.has(payload.eventId)) {
          const err = new Error("E11000 duplicate");
          err.code = 11000;
          throw err;
        }
        const doc = { ...payload };
        docs.set(doc.eventId, doc);
        return doc;
      });
      const findOneAndUpdate = mock.method(
        StripeEvent,
        "findOneAndUpdate",
        async (filter, update) => {
          const cur = docs.get(filter.eventId);
          if (!matchesFilter(cur, filter)) return null;
          const next = { ...cur };
          if (update.$set) Object.assign(next, update.$set);
          if (update.$inc) {
            for (const [k, v] of Object.entries(update.$inc)) {
              next[k] = Number(next[k] || 0) + Number(v);
            }
          }
          docs.set(filter.eventId, next);
          return next;
        }
      );
      const findOne = mock.method(StripeEvent, "findOne", (filter) => {
        const doc = docs.get(filter.eventId) || null;
        return {
          lean: async () => doc,
          then: (resolve, reject) => Promise.resolve(doc).then(resolve, reject),
        };
      });
      t.after(() => {
        create.mock.restore();
        findOneAndUpdate.mock.restore();
        findOne.mock.restore();
      });
    },
  };
}

test("D46: concurrent claim — only one worker wins", async (t) => {
  const store = makeMemoryStripeEventStore();
  store.install(t);

  const a = await claimStripeWebhookEvent({
    eventId: "evt_d46_race",
    eventType: "invoice.payment_succeeded",
  });
  const b = await claimStripeWebhookEvent({
    eventId: "evt_d46_race",
    eventType: "invoice.payment_succeeded",
  });

  assert.equal(a.claimed, true);
  assert.equal(b.claimed, false);
  assert.equal(b.reason, "in_progress");
  assert.ok(a.claimToken);
  assert.equal(store.docs.get("evt_d46_race").claimStatus, "processing");
});

test("D46: complete then redelivery skips; stale worker cannot complete after reclaim", async (t) => {
  const store = makeMemoryStripeEventStore();
  store.install(t);

  const first = await claimStripeWebhookEvent({
    eventId: "evt_d46_complete",
    eventType: "checkout.session.completed",
  });
  assert.equal(first.claimed, true);

  const done = await completeStripeWebhookEventClaim({
    eventId: "evt_d46_complete",
    claimToken: first.claimToken,
  });
  assert.equal(done.ok, true);
  assert.equal(store.docs.get("evt_d46_complete").processed, true);
  assert.equal(store.docs.get("evt_d46_complete").claimStatus, "completed");

  const again = await claimStripeWebhookEvent({
    eventId: "evt_d46_complete",
    eventType: "checkout.session.completed",
  });
  assert.equal(again.claimed, false);
  assert.equal(again.reason, "already_completed");

  const staleComplete = await completeStripeWebhookEventClaim({
    eventId: "evt_d46_complete",
    claimToken: first.claimToken,
  });
  assert.equal(staleComplete.ok, false);
});

test("D46: fail then reclaim with new token; old token cannot complete", async (t) => {
  const store = makeMemoryStripeEventStore();
  store.install(t);

  const first = await claimStripeWebhookEvent({
    eventId: "evt_d46_fail",
    eventType: "invoice.paid",
  });
  const failed = await failStripeWebhookEventClaim({
    eventId: "evt_d46_fail",
    claimToken: first.claimToken,
    error: "downstream_timeout",
  });
  assert.equal(failed.ok, true);
  assert.equal(store.docs.get("evt_d46_fail").processed, false);
  assert.equal(store.docs.get("evt_d46_fail").claimStatus, "failed");

  const second = await claimStripeWebhookEvent({
    eventId: "evt_d46_fail",
    eventType: "invoice.paid",
  });
  assert.equal(second.claimed, true);
  assert.notEqual(second.claimToken, first.claimToken);

  const stale = await completeStripeWebhookEventClaim({
    eventId: "evt_d46_fail",
    claimToken: first.claimToken,
  });
  assert.equal(stale.ok, false);
  assert.ok(
    stale.reason === "ownership_lost" || stale.reason === "not_processing_owner"
  );

  const ok = await completeStripeWebhookEventClaim({
    eventId: "evt_d46_fail",
    claimToken: second.claimToken,
  });
  assert.equal(ok.ok, true);
});

test("D46: stale lease reclaim after expiry", async (t) => {
  const store = makeMemoryStripeEventStore();
  store.install(t);

  const t0 = new Date("2026-01-01T00:00:00.000Z");
  const first = await claimStripeWebhookEvent({
    eventId: "evt_d46_stale",
    eventType: "customer.subscription.updated",
    now: t0,
    staleMs: 60_000,
  });
  assert.equal(first.claimed, true);

  const mid = await claimStripeWebhookEvent({
    eventId: "evt_d46_stale",
    eventType: "customer.subscription.updated",
    now: new Date(t0.getTime() + 30_000),
    staleMs: 60_000,
  });
  assert.equal(mid.claimed, false);
  assert.equal(mid.reason, "in_progress");

  const late = await claimStripeWebhookEvent({
    eventId: "evt_d46_stale",
    eventType: "customer.subscription.updated",
    now: new Date(t0.getTime() + 61_000),
    staleMs: 60_000,
  });
  assert.equal(late.claimed, true);
  assert.equal(late.reason, "reclaimed");
  assert.notEqual(late.claimToken, first.claimToken);

  const staleComplete = await completeStripeWebhookEventClaim({
    eventId: "evt_d46_stale",
    claimToken: first.claimToken,
  });
  assert.equal(staleComplete.ok, false);
});

test("D46: legacy processed=true is terminal; unfinished legacy is claimable", async (t) => {
  const store = makeMemoryStripeEventStore();
  store.install(t);

  store.docs.set("evt_legacy_done", {
    eventId: "evt_legacy_done",
    type: "invoice.payment_succeeded",
    processed: true,
    claimStatus: undefined,
  });
  assert.equal(isStripeEventTerminalCompleted(store.docs.get("evt_legacy_done")), true);
  const skip = await claimStripeWebhookEvent({
    eventId: "evt_legacy_done",
    eventType: "invoice.payment_succeeded",
  });
  assert.equal(skip.claimed, false);
  assert.equal(skip.reason, "already_completed");

  store.docs.set("evt_legacy_open", {
    eventId: "evt_legacy_open",
    type: "checkout.session.completed",
    processed: false,
    claimStatus: undefined,
    retryCount: 1,
  });
  const take = await claimStripeWebhookEvent({
    eventId: "evt_legacy_open",
    eventType: "checkout.session.completed",
  });
  assert.equal(take.claimed, true);
});

test("D46: isEventProcessed / markEventProcessed remain compatible", async (t) => {
  let stored = null;
  const update = mock.method(StripeEvent, "findOneAndUpdate", async (_f, updateDoc) => {
    stored = updateDoc.$set;
    return stored;
  });
  const findOne = mock.method(StripeEvent, "findOne", async () => ({
    eventId: "evt_compat",
    processed: true,
    claimStatus: "completed",
  }));
  t.after(() => {
    update.mock.restore();
    findOne.mock.restore();
  });

  assert.equal(await isEventProcessed("evt_compat"), true);
  await markEventProcessed("evt_x", "invoice.paid", false, "retry_me");
  assert.equal(stored.processed, false);
  assert.equal(stored.claimStatus, "failed");
  assert.ok(STRIPE_EVENT_CLAIM_STALE_MS >= 60_000);
});
