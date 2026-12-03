/**
 * H2 corrective: ownership fencing, Redis/Mongo semantics, concurrent acquire.
 */
import assert from "node:assert/strict";
import { test, describe } from "node:test";
import crypto from "node:crypto";

import { resolveVoiceWebhookFailureAck } from "../src/routes/webhooks/telnyxVoice.js";
import {
  normalizeWebhookClaimStatus,
  isWebhookLeaseExpired,
  isWebhookFailedRetryEligible,
  WEBHOOK_CLAIM_LEASE_MS,
  resolveWebhookEventId,
  _resetWebhookDedupMemoryForTests,
} from "../src/services/distributedWebhookDedupService.js";

test("normalizeWebhookClaimStatus treats legacy docs as completed", () => {
  assert.equal(normalizeWebhookClaimStatus({}), "completed");
  assert.equal(normalizeWebhookClaimStatus({ status: "processing" }), "processing");
  assert.equal(normalizeWebhookClaimStatus({ status: "failed" }), "failed");
});

test("lease expiry and failed retry eligibility helpers", () => {
  const now = new Date("2026-01-01T00:02:00.000Z");
  assert.equal(
    isWebhookLeaseExpired(
      {
        status: "processing",
        leaseExpiresAt: new Date("2026-01-01T00:01:00.000Z"),
      },
      now
    ),
    true
  );
  assert.equal(
    isWebhookLeaseExpired(
      {
        status: "processing",
        leaseExpiresAt: new Date("2026-01-01T00:03:00.000Z"),
      },
      now
    ),
    false
  );
  assert.equal(
    isWebhookFailedRetryEligible(
      {
        status: "failed",
        retryable: true,
        requiresOperatorReview: false,
        nextAttemptAt: new Date("2026-01-01T00:01:00.000Z"),
      },
      now
    ),
    true
  );
  assert.equal(
    isWebhookFailedRetryEligible(
      {
        status: "failed",
        retryable: true,
        requiresOperatorReview: true,
      },
      now
    ),
    false
  );
  assert.ok(WEBHOOK_CLAIM_LEASE_MS >= 30_000);
});

test("resolveWebhookEventId prefers provider event id", () => {
  const a = resolveWebhookEventId({ eventId: "evt-1", payload: { x: 1 } });
  assert.equal(a.eventId, "evt-1");
});

/**
 * In-process atomic claim simulator — genuine concurrent Promise.all against
 * a mutex-guarded map (not sequential mock choreography).
 */
function createAtomicClaimStore() {
  /** @type {Map<string, any>} */
  const docs = new Map();
  let chain = Promise.resolve();
  const withLock = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };

  return {
    docs,
    async insertProcessing(key, token, leaseMs) {
      return withLock(async () => {
        if (docs.has(key)) return { ok: false, reason: "exists" };
        docs.set(key, {
          status: "processing",
          claimToken: token,
          leaseExpiresAt: new Date(Date.now() + leaseMs),
          attemptCount: 1,
        });
        return { ok: true, token };
      });
    },
    async reclaimIfEligible(key, token, now = new Date()) {
      return withLock(async () => {
        const doc = docs.get(key);
        if (!doc) return { ok: false, reason: "missing" };
        if (doc.status === "completed") return { ok: false, reason: "completed" };
        if (
          doc.status === "processing" &&
          doc.leaseExpiresAt.getTime() > now.getTime()
        ) {
          return { ok: false, reason: "processing" };
        }
        if (doc.status === "failed" && doc.requiresOperatorReview) {
          return { ok: false, reason: "needs_review" };
        }
        docs.set(key, {
          ...doc,
          status: "processing",
          claimToken: token,
          leaseExpiresAt: new Date(now.getTime() + 120_000),
          attemptCount: (doc.attemptCount || 1) + 1,
        });
        return { ok: true, token };
      });
    },
    async complete(key, token) {
      return withLock(async () => {
        const doc = docs.get(key);
        if (!doc || doc.status !== "processing" || doc.claimToken !== token) {
          return { ok: false, reason: "ownership_lost" };
        }
        docs.set(key, { ...doc, status: "completed", claimToken: null });
        return { ok: true };
      });
    },
  };
}

test("concurrent claim attempts: exactly one owner", async () => {
  const store = createAtomicClaimStore();
  const key = "telnyx:voice:evt-concurrent-1";
  const attempts = Array.from({ length: 40 }, () =>
    store.insertProcessing(key, crypto.randomBytes(8).toString("hex"), 120_000)
  );
  const results = await Promise.all(attempts);
  const winners = results.filter((r) => r.ok);
  assert.equal(winners.length, 1);
  assert.equal(store.docs.get(key).status, "processing");
});

test("lease expiry allows reclaim; old token cannot complete new owner claim", async () => {
  const store = createAtomicClaimStore();
  const key = "telnyx:voice:evt-lease-1";
  const tokenA = "token-a";
  await store.insertProcessing(key, tokenA, 1);
  await new Promise((r) => setTimeout(r, 5));
  const now = new Date(Date.now() + 10);
  const tokenB = "token-b";
  const reclaim = await store.reclaimIfEligible(key, tokenB, now);
  assert.equal(reclaim.ok, true);
  const oldComplete = await store.complete(key, tokenA);
  assert.equal(oldComplete.ok, false);
  assert.equal(oldComplete.reason, "ownership_lost");
  const newComplete = await store.complete(key, tokenB);
  assert.equal(newComplete.ok, true);
  assert.equal(store.docs.get(key).status, "completed");
  const reclaimDone = await store.reclaimIfEligible(key, "token-c", new Date());
  assert.equal(reclaimDone.ok, false);
  assert.equal(reclaimDone.reason, "completed");
});

test("failure ack: pre-claim, retryable fail, needs review, ownership lost, persist unavailable", () => {
  assert.equal(
    resolveVoiceWebhookFailureAck({ eventClaimed: false }).status,
    503
  );
  assert.equal(
    resolveVoiceWebhookFailureAck({
      eventClaimed: true,
      failResult: { ok: true, retryEligible: true },
    }).recovery,
    "failed_retryable"
  );
  assert.equal(
    resolveVoiceWebhookFailureAck({
      eventClaimed: true,
      failResult: {
        ok: true,
        retryEligible: false,
        requiresOperatorReview: true,
      },
    }).recovery,
    "failed_needs_operator_review"
  );
  assert.equal(
    resolveVoiceWebhookFailureAck({
      eventClaimed: true,
      failResult: { ok: false, reason: "ownership_lost" },
    }).recovery,
    "ownership_lost"
  );
  assert.equal(
    resolveVoiceWebhookFailureAck({
      eventClaimed: true,
      failResult: { ok: false, reason: "mongo_fail_transition_failed" },
    }).recovery,
    "fail_persist_unavailable"
  );
  assert.equal(
    resolveVoiceWebhookFailureAck({
      eventClaimed: true,
      failResult: { ok: false, reason: "already_completed" },
    }).status,
    200
  );
});

test("releaseWebhookEventClaim without token is rejected (no identity-only delete)", async () => {
  const dedup = await import("../src/services/distributedWebhookDedupService.js");
  const out = await dedup.releaseWebhookEventClaim({
    provider: "telnyx:voice",
    eventId: "evt-no-token",
  });
  assert.equal(out.released, false);
  assert.equal(out.reason, "missing_claim_token");
});

test("Redis compare-and-delete rejects empty token", async () => {
  const dedup = await import("../src/services/distributedWebhookDedupService.js");
  assert.equal(typeof dedup.redisCompareAndDelete, "function");
  const missing = await dedup.redisCompareAndDelete("p", "e", "");
  assert.equal(missing.deleted, false);
});

describe("live Mongo ownership (optional)", () => {
  test("acquire/complete/fail fencing against MONGODB_URI when available", async (t) => {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
      t.skip("MONGODB_URI not set — live Mongo ownership not executed");
      return;
    }

    // Safety: only disposable local Mongo (D17 runner / local mongod). Never Atlas/prod.
    const { describeMongoUriIdentity } = await import(
      "../src/utils/mongoConnectionIdentity.js"
    );
    const identity = describeMongoUriIdentity(uri, "MONGODB_URI");
    if (!identity.looksLocal) {
      t.skip("Refusing non-local MONGODB_URI for webhook ownership regression");
      return;
    }

    let mongoose;
    try {
      mongoose = (await import("mongoose")).default;
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 4000 });
    } catch (e) {
      t.skip(`Mongo unavailable: ${e?.message || e}`);
      return;
    }

    // Fresh disposable DBs need unique indexes before fencing assertions.
    try {
      const ProcessedWebhookEvent = (
        await import("../src/models/ProcessedWebhookEvent.js")
      ).default;
      if (typeof ProcessedWebhookEvent.createCollection === "function") {
        await ProcessedWebhookEvent.createCollection().catch(() => {});
      }
      if (typeof ProcessedWebhookEvent.syncIndexes === "function") {
        await ProcessedWebhookEvent.syncIndexes().catch(() => {});
      } else if (typeof ProcessedWebhookEvent.createIndexes === "function") {
        await ProcessedWebhookEvent.createIndexes().catch(() => {});
      }
    } catch (e) {
      t.skip(`Webhook index prep failed: ${e?.message || e}`);
      return;
    }

    const dedup = await import("../src/services/distributedWebhookDedupService.js");
    _resetWebhookDedupMemoryForTests();
    const provider = `test:h2:${Date.now()}`;
    const eventId = `evt-${crypto.randomBytes(6).toString("hex")}`;

    try {
      const a = await dedup.claimWebhookEvent({
        provider,
        eventId,
        eventType: "test.event",
        payload: { n: 1 },
        mode: "lease",
      });
      assert.equal(a.accepted, true);
      assert.ok(a.claimToken);

      const b = await dedup.claimWebhookEvent({
        provider,
        eventId,
        eventType: "test.event",
        payload: { n: 1 },
        mode: "lease",
      });
      assert.equal(b.accepted, false);
      assert.equal(b.reason, "processing");

      const staleFail = await dedup.failWebhookEventClaim({
        provider,
        eventId,
        claimToken: "not-the-owner",
        error: "nope",
      });
      assert.equal(staleFail.ok, false);
      assert.equal(staleFail.reason, "ownership_lost");

      const fail = await dedup.failWebhookEventClaim({
        provider,
        eventId,
        claimToken: a.claimToken,
        error: "boom",
        retryable: true,
        requiresOperatorReview: false,
      });
      assert.equal(fail.ok, true);
      assert.equal(fail.retryEligible, true);

      const ProcessedWebhookEvent = (
        await import("../src/models/ProcessedWebhookEvent.js")
      ).default;
      await ProcessedWebhookEvent.updateOne(
        { provider, eventId },
        { $set: { nextAttemptAt: new Date(Date.now() - 1000) } }
      );

      const c = await dedup.claimWebhookEvent({
        provider,
        eventId,
        eventType: "test.event",
        payload: { n: 1 },
        mode: "lease",
      });
      assert.equal(c.accepted, true);
      assert.notEqual(c.claimToken, a.claimToken);

      const oldComplete = await dedup.completeWebhookEventClaim({
        provider,
        eventId,
        claimToken: a.claimToken,
      });
      assert.equal(oldComplete.ok, false);

      const done = await dedup.completeWebhookEventClaim({
        provider,
        eventId,
        claimToken: c.claimToken,
      });
      assert.equal(done.ok, true);

      const again = await dedup.claimWebhookEvent({
        provider,
        eventId,
        eventType: "test.event",
        payload: { n: 1 },
        mode: "lease",
      });
      assert.equal(again.accepted, false);
      assert.equal(again.reason, "completed");

      const redrive = await dedup.acquireWebhookEventForRedrive({
        provider,
        eventId,
        acknowledgeSideEffects: true,
      });
      assert.equal(redrive.ok, false);
      assert.equal(redrive.reason, "completed_not_replayable");
    } finally {
      const ProcessedWebhookEvent = (
        await import("../src/models/ProcessedWebhookEvent.js")
      ).default;
      await ProcessedWebhookEvent.deleteMany({ provider }).catch(() => {});
      await mongoose.disconnect().catch(() => {});
    }
  });
});
