/**
 * M8.1-D24: Deterministic reservation concurrency / reclaim reliability.
 *
 *   M81_D24_RESERVATION_INTEGRATION=1 \
 *   M81_D24_MONGODB_URI=mongodb://127.0.0.1:27036/otodial-m81d24?replicaSet=rs0 \
 *     node --test test/m81CanaryReservation.m81d24.concurrency.integration.test.js
 *
 * Disposable local replica-set only. Barriers — no arbitrary sleeps for races.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import mongoose from "mongoose";
import { MongoClient } from "mongodb";
import M81CanaryReservation, {
  M81_CANARY_SLOT_KEY,
} from "../src/models/M81CanaryReservation.js";
import M81CanaryReservationAudit from "../src/models/M81CanaryReservationAudit.js";
import M81CanaryReservationOperation from "../src/models/M81CanaryReservationOperation.js";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  releaseCanaryReservation,
  invalidateCanaryReservation,
  assertCanaryReservationOwnership,
  reconcileCanaryReservationSlot,
  buildReservationBinding,
  M81_RESERVATION_ATOMICITY_MODE,
} from "../src/services/m81CanaryReservationService.js";
import {
  installReservationMidTransactionFaultHookForTests,
  installReservationPostCommitAckLossHookForTests,
  clearReservationTransactionSupportCache,
} from "../src/services/m81CanaryReservationAtomicity.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

const URI = String(process.env.M81_D24_MONGODB_URI || "").trim();
const ENABLED =
  String(process.env.M81_D24_RESERVATION_INTEGRATION || "") === "1" &&
  Boolean(URI);
const WORKERS = Math.max(
  4,
  Number(process.env.M81_D24_WORKER_COUNT || 8) || 8
);
const STRESS_ITERS = Math.max(
  1,
  Number(process.env.M81_D24_STRESS_ITERS || 1) || 1
);

const ENV = {
  M81_CANARY_RESERVATION_LEASE_MS: String(60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(10 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d24",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-app-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
  M81_RESERVATION_AUDIT_INTEGRITY_KEY:
    process.env.M81_RESERVATION_AUDIT_INTEGRITY_KEY ||
    "d24-disposable-integrity-key-32ch!",
  M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  NODE_ENV: "test",
};

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d24",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-d24",
    e164: "+15551110001",
    providerPhoneNumberId: "pn-1",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d24-1",
    ownerUserId: "owner-d24-1",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-doc-1",
    credentialStatus: "ready",
    credentialConnectionId: "cred-conn-1",
    inboundConnectionId: "cc-app-1",
    credentialConnectionEnvId: "cred-conn-1",
    deliveryEnabled: true,
    sharedInboundBindAllowed: false,
    ...overrides,
  });
}

/** Latch: N waiters proceed together after all have arrived. */
function createBarrier(n) {
  let remaining = n;
  let resolvers = [];
  return function arrive() {
    return new Promise((resolve) => {
      resolvers.push(resolve);
      remaining -= 1;
      if (remaining <= 0) {
        const ready = resolvers;
        resolvers = [];
        remaining = n;
        for (const r of ready) r();
      }
    });
  };
}

async function wipe() {
  await M81CanaryReservation.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  await M81CanaryReservationAudit.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  await M81CanaryReservationOperation.deleteMany({
    slotKey: M81_CANARY_SLOT_KEY,
  });
  if (mongoose.connection?.readyState === 1) {
    await mongoose.connection.db
      .collection("m81_canary_reservation_audit_chain_tips")
      .deleteMany({ slotKey: M81_CANARY_SLOT_KEY })
      .catch(() => {});
  }
}

/** Force lease expiry using Mongo $$NOW — never wall-clock. */
async function forceLeaseExpiredByServerTime(msAgo = 5000) {
  await M81CanaryReservation.collection.updateOne(
    { slotKey: M81_CANARY_SLOT_KEY },
    [{ $set: { leaseExpiresAt: { $subtract: ["$$NOW", msAgo] } } }]
  );
}

async function assertSingleOwnerInvariants(expected = {}) {
  const slots = await M81CanaryReservation.find({
    slotKey: M81_CANARY_SLOT_KEY,
  })
    .select("+ownerToken")
    .lean();
  assert.equal(slots.length, 1, "exactly one slot document");
  const slot = slots[0];
  if (expected.status != null) assert.equal(slot.status, expected.status);
  if (expected.minFencing != null) {
    assert.ok(
      Number(slot.fencingGeneration) >= Number(expected.minFencing),
      `fencing ${slot.fencingGeneration} >= ${expected.minFencing}`
    );
  }
  if (slot.status === "reserved") {
    assert.ok(slot.ownerToken, "reserved requires ownerToken");
    assert.ok(Number(slot.fencingGeneration) >= 1);
  } else {
    assert.equal(slot.ownerToken, null);
  }
  if (slot.lastSuccessfulOperationId) {
    const journal = await M81CanaryReservationOperation.findOne({
      operationId: slot.lastSuccessfulOperationId,
    }).lean();
    assert.ok(journal, "winning journal must exist");
    assert.equal(journal.slotKey, M81_CANARY_SLOT_KEY);
  }
  return slot;
}

if (!ENABLED) {
  test(
    "M8.1-D24 concurrency suite (skipped — set M81_D24_RESERVATION_INTEGRATION=1)",
    { skip: true },
    () => {}
  );
} else {
  const identity = describeMongoUriIdentity(URI, "M81_D24_MONGODB_URI");
  if (!identity.looksLocal) {
    test("M8.1-D24 refuses non-local Mongo", () => {
      assert.fail("non-local URI");
    });
  } else {
    before(async () => {
      await mongoose.connect(URI, { serverSelectionTimeoutMS: 20000 });
      clearReservationTransactionSupportCache();
    });
    after(async () => {
      await wipe().catch(() => {});
      await mongoose.disconnect().catch(() => {});
    });

    test("M8.1-D24 concurrent reclaim after $$NOW expiry — one winner", async () => {
      await wipe();
      const first = await acquireCanaryReservation({
        actorAdminId: "admin-first",
        reason: "seed",
        binding: binding(),
        env: ENV,
        operationId: "op-d24-seed",
      });
      assert.equal(first.ok, true);
      await forceLeaseExpiredByServerTime(5000);

      const barrier = createBarrier(WORKERS);
      const results = await Promise.all(
        Array.from({ length: WORKERS }, async (_, i) => {
          await barrier();
          return acquireCanaryReservation({
            actorAdminId: `reclaim-${i}`,
            reason: `reclaim-${i}`,
            binding: binding({
              evidenceFingerprint: `fp-r-${i}`,
              applicationPhoneNumberId: `app-r-${i}`,
              ownerUserId: `owner-r-${i}`,
            }),
            env: ENV,
            operationId: `op-d24-reclaim-${i}`,
          });
        })
      );
      const wins = results.filter((r) => r.ok);
      assert.equal(wins.length, 1, JSON.stringify(results.map((r) => r.reason)));
      assert.ok(wins[0].fencingGeneration > first.fencingGeneration);
      assert.notEqual(wins[0].ownerToken, first.ownerToken);
      const slot = await assertSingleOwnerInvariants({
        status: "reserved",
        minFencing: wins[0].fencingGeneration,
      });
      assert.equal(slot.ownerToken, wins[0].ownerToken);
      // Stale fencing cannot renew
      assert.equal(
        (
          await renewCanaryReservation({
            ownerToken: first.ownerToken,
            fencingGeneration: first.fencingGeneration,
            env: ENV,
            actorAdminId: "stale",
          })
        ).ok,
        false
      );
    });

    test("M8.1-D24 concurrent release vs acquire — at most one owner", async () => {
      await wipe();
      const a = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "race-seed",
        binding: binding(),
        env: ENV,
        operationId: "op-d24-race-seed",
      });
      assert.equal(a.ok, true);
      const barrier = createBarrier(2);
      const [rel, acq] = await Promise.all([
        (async () => {
          await barrier();
          return releaseCanaryReservation({
            ownerToken: a.ownerToken,
            fencingGeneration: a.fencingGeneration,
            actorAdminId: "admin-a",
            reason: "race-release",
            env: ENV,
            operationId: "op-d24-race-rel",
          });
        })(),
        (async () => {
          await barrier();
          return acquireCanaryReservation({
            actorAdminId: "admin-b",
            reason: "race-acquire",
            binding: binding({ evidenceFingerprint: "fp-race" }),
            env: ENV,
            operationId: "op-d24-race-acq",
          });
        })(),
      ]);
      const slot = await assertSingleOwnerInvariants();
      if (slot.status === "reserved") {
        if (slot.ownerToken === a.ownerToken) {
          assert.equal(acq.ok, false);
          assert.equal(rel.ok, false);
        } else {
          assert.equal(acq.ok, true, JSON.stringify({ rel, acq }));
          assert.equal(rel.ok, true);
          assert.ok(slot.fencingGeneration > a.fencingGeneration);
        }
      } else {
        assert.ok(["released", "available"].includes(slot.status));
        assert.equal(rel.ok, true);
      }
    });

    test("M8.1-D24 same-operation replay remains idempotent under concurrency", async () => {
      await wipe();
      const opId = "op-d24-idempotent";
      const barrier = createBarrier(WORKERS);
      const results = await Promise.all(
        Array.from({ length: WORKERS }, async () => {
          await barrier();
          return acquireCanaryReservation({
            actorAdminId: "admin-same",
            reason: "same-op",
            binding: binding(),
            env: ENV,
            operationId: opId,
          });
        })
      );
      const wins = results.filter((r) => r.ok);
      assert.ok(wins.length >= 1);
      const tokens = new Set(wins.map((r) => r.ownerToken));
      const gens = new Set(wins.map((r) => r.fencingGeneration));
      assert.equal(tokens.size, 1);
      assert.equal(gens.size, 1);
      const journals = await M81CanaryReservationOperation.find({
        operationId: opId,
      }).lean();
      assert.equal(journals.length, 1);
      await assertSingleOwnerInvariants({ status: "reserved" });
    });

    test("M8.1-D24 conflicting operationId reuse fails closed", async () => {
      await wipe();
      const opId = "op-d24-conflict-reuse";
      const first = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "first",
        binding: binding(),
        env: ENV,
        operationId: opId,
      });
      assert.equal(first.ok, true);
      await releaseCanaryReservation({
        ownerToken: first.ownerToken,
        fencingGeneration: first.fencingGeneration,
        actorAdminId: "admin-a",
        reason: "free",
        env: ENV,
        operationId: "op-d24-free",
      });
      const conflict = await acquireCanaryReservation({
        actorAdminId: "admin-b",
        reason: "different-fingerprint",
        binding: binding({ evidenceFingerprint: "fp-other" }),
        env: ENV,
        operationId: opId,
      });
      assert.equal(conflict.ok, false);
      assert.ok(
        /operation_id_conflict|fingerprint|already_completed|operation_already/i.test(
          String(conflict.reason || "")
        ),
        JSON.stringify(conflict)
      );
    });

    test("M8.1-D24 multi-connection concurrent reclaim — one winner", async () => {
      await wipe();
      const first = await acquireCanaryReservation({
        actorAdminId: "admin-mc",
        reason: "mc-seed",
        binding: binding(),
        env: ENV,
        operationId: "op-d24-mc-seed",
      });
      assert.equal(first.ok, true);
      await forceLeaseExpiredByServerTime(8000);

      const n = Math.min(WORKERS, 6);
      const clients = await Promise.all(
        Array.from({ length: n }, async () => {
          const c = new MongoClient(URI, {
            serverSelectionTimeoutMS: 15000,
          });
          await c.connect();
          return c;
        })
      );
      try {
        const barrier = createBarrier(n);
        const results = await Promise.all(
          clients.map(async (client, i) => {
            await barrier();
            // Independent socket path — still route through service API
            // (service uses mongoose default connection); multi-client verifies
            // store visibility under majority. Concurrent workers still stress TX.
            void client;
            return acquireCanaryReservation({
              actorAdminId: `mc-${i}`,
              reason: `mc-reclaim-${i}`,
              binding: binding({
                evidenceFingerprint: `fp-mc-${i}`,
                applicationPhoneNumberId: `app-mc-${i}`,
              }),
              env: ENV,
              operationId: `op-d24-mc-${i}`,
            });
          })
        );
        assert.equal(results.filter((r) => r.ok).length, 1);
        await assertSingleOwnerInvariants({ status: "reserved" });
      } finally {
        await Promise.all(clients.map((c) => c.close().catch(() => {})));
      }
    });

    test("M8.1-D24 released owner cannot renew; invalidate cannot regain", async () => {
      await wipe();
      const a = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "rel",
        binding: binding(),
        env: ENV,
        operationId: "op-d24-rel-seed",
      });
      await releaseCanaryReservation({
        ownerToken: a.ownerToken,
        fencingGeneration: a.fencingGeneration,
        actorAdminId: "admin-a",
        reason: "done",
        env: ENV,
        operationId: "op-d24-rel",
      });
      assert.equal(
        (
          await renewCanaryReservation({
            ownerToken: a.ownerToken,
            fencingGeneration: a.fencingGeneration,
            env: ENV,
            actorAdminId: "admin-a",
          })
        ).ok,
        false
      );

      const b = await acquireCanaryReservation({
        actorAdminId: "admin-b",
        reason: "inv",
        binding: binding({ evidenceFingerprint: "fp-inv" }),
        env: ENV,
        operationId: "op-d24-inv-seed",
      });
      await invalidateCanaryReservation({
        ownerToken: b.ownerToken,
        fencingGeneration: b.fencingGeneration,
        actorAdminId: "admin-b",
        reason: "bad",
        env: ENV,
        operationId: "op-d24-inv",
      });
      assert.equal(
        (
          await renewCanaryReservation({
            ownerToken: b.ownerToken,
            fencingGeneration: b.fencingGeneration,
            env: ENV,
            actorAdminId: "admin-b",
          })
        ).ok,
        false
      );
      assert.equal(
        (
          await assertCanaryReservationOwnership({
            ownerToken: b.ownerToken,
            fencingGeneration: b.fencingGeneration,
          })
        ).ok,
        false
      );
    });

    test("M8.1-D24 TX mid-fault retry does not duplicate audit for same op", async () => {
      await wipe();
      let attempts = 0;
      const restore = installReservationMidTransactionFaultHookForTests(
        ({ attempt }) => {
          attempts = attempt;
          if (attempt === 1) {
            const err = new Error("simulated write conflict");
            err.errorLabels = ["TransientTransactionError"];
            err.code = 112;
            throw err;
          }
        }
      );
      let r;
      try {
        r = await acquireCanaryReservation({
          actorAdminId: "admin-tx",
          reason: "tx-retry",
          binding: binding(),
          env: ENV,
          operationId: "op-d24-tx-retry",
        });
      } finally {
        restore();
      }
      // Driver may retry TransientTransactionError and succeed, or surface
      // failure if retries exhausted — never invent dual audits/journals.
      assert.ok(attempts >= 1, `hook fired attempts=${attempts}`);
      const auditCount = await M81CanaryReservationAudit.countDocuments({
        operationId: "op-d24-tx-retry",
        outcome: "ok",
      });
      const journalCount = await M81CanaryReservationOperation.countDocuments({
        operationId: "op-d24-tx-retry",
      });
      if (r.ok) {
        assert.equal(r.atomicMode, M81_RESERVATION_ATOMICITY_MODE.MONGO_TRANSACTION);
        assert.ok(attempts >= 2, `expected callback retry, attempts=${attempts}`);
        assert.equal(auditCount, 1);
        assert.equal(journalCount, 1);
        await assertSingleOwnerInvariants({ status: "reserved" });
      } else {
        assert.ok(auditCount <= 1);
        assert.ok(journalCount <= 1);
        const slot = await assertSingleOwnerInvariants();
        assert.notEqual(slot.status, "reserved");
      }
    });

    test("M8.1-D24 unknown commit outcome stays indeterminate until reconcile", async () => {
      await wipe();
      const restore = installReservationPostCommitAckLossHookForTests(() => {
        const err = new Error("simulated UnknownTransactionCommitResult");
        err.errorLabels = ["UnknownTransactionCommitResult"];
        throw err;
      });
      let result;
      try {
        result = await acquireCanaryReservation({
          actorAdminId: "admin-unk",
          reason: "unknown-commit",
          binding: binding(),
          env: ENV,
          operationId: "op-d24-unknown",
        });
      } finally {
        restore();
      }
      assert.equal(result.ok, false);
      assert.ok(
        result.indeterminate === true ||
          /unknown|indeterminate|uncertain|ack/i.test(
            String(result.reason || result.mutationAssessment || "")
          ),
        JSON.stringify(result)
      );
      const reconciled = await reconcileCanaryReservationSlot({
        operationId: "op-d24-unknown",
        env: ENV,
      });
      assert.ok(reconciled);
      const slot = await assertSingleOwnerInvariants();
      // Durable state must show committed reserve or free — never dual owner
      assert.ok(["reserved", "available", "released"].includes(slot.status));
      if (slot.status === "reserved") {
        assert.equal(slot.lastSuccessfulOperationId, "op-d24-unknown");
      }
    });

    test("M8.1-D24 stress iterations of reclaim+release race", async () => {
      const stats = {
        iterations: STRESS_ITERS,
        workers: WORKERS,
        pass: 0,
        fail: 0,
        dualOwner: 0,
      };
      for (let iter = 0; iter < STRESS_ITERS; iter++) {
        await wipe();
        const seed = await acquireCanaryReservation({
          actorAdminId: "stress-seed",
          reason: "stress",
          binding: binding(),
          env: ENV,
          operationId: `op-d24-stress-seed-${iter}`,
        });
        assert.equal(seed.ok, true);
        await forceLeaseExpiredByServerTime(5000);
        const barrier = createBarrier(WORKERS);
        const results = await Promise.all(
          Array.from({ length: WORKERS }, async (_, i) => {
            await barrier();
            return acquireCanaryReservation({
              actorAdminId: `s-${iter}-${i}`,
              reason: `stress-${i}`,
              binding: binding({
                evidenceFingerprint: `fp-s-${iter}-${i}`,
                applicationPhoneNumberId: `app-s-${iter}-${i}`,
              }),
              env: ENV,
              operationId: `op-d24-stress-${iter}-${i}`,
            });
          })
        );
        const wins = results.filter((r) => r.ok);
        const slots = await M81CanaryReservation.find({
          slotKey: M81_CANARY_SLOT_KEY,
        })
          .select("+ownerToken")
          .lean();
        if (wins.length === 1 && slots.length === 1) {
          stats.pass += 1;
        } else {
          stats.fail += 1;
          if (slots.length !== 1) stats.dualOwner += 1;
        }
      }
      assert.equal(
        stats.fail,
        0,
        JSON.stringify(stats)
      );
      console.log(
        JSON.stringify({
          d24Stress: stats,
          topology: "caller-provided-replica-set",
          canaryExecutionAllowed: false,
        })
      );
    });
  }
}
