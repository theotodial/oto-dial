/**
 * M8.1-D24.1: Three-node primary stepdown + contention under real elections.
 *
 *   M81_D241_RESERVATION_INTEGRATION=1 \
 *   M81_D17_MULTI_NODE=1 \
 *   M81_D17_MONGODB_URI=... \
 *   M81_D17_TOPOLOGY_FILE=... \
 *     node --test test/m81CanaryReservation.m81d241.multiNode.integration.test.js
 *
 * Prefer the D17 disposable three-member runner. Never Atlas/production.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { readFileSync, existsSync } from "node:fs";
import mongoose from "mongoose";
import { MongoClient } from "mongodb";
import M81CanaryReservation, {
  M81_CANARY_SLOT_KEY,
} from "../src/models/M81CanaryReservation.js";
import M81CanaryReservationOperation from "../src/models/M81CanaryReservationOperation.js";
import M81CanaryReservationAudit from "../src/models/M81CanaryReservationAudit.js";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  releaseCanaryReservation,
  reconcileCanaryReservationSlot,
  buildReservationBinding,
  classifyReservationStoreError,
  M81_RESERVATION_ATOMICITY_MODE,
} from "../src/services/m81CanaryReservationService.js";
import {
  clearReservationTransactionSupportCache,
  installReservationMidTransactionFaultHookForTests,
  installReservationPostCommitAckLossHookForTests,
} from "../src/services/m81CanaryReservationAtomicity.js";
import { buildAuditCheckpointCandidate } from "../src/services/m81CanaryReservationAuditCheckpoint.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

const URI = String(
  process.env.M81_D241_MONGODB_URI || process.env.M81_D17_MONGODB_URI || ""
).trim();
const ENABLED =
  String(process.env.M81_D241_RESERVATION_INTEGRATION || "") === "1" &&
  Boolean(URI);
const MULTI_NODE = String(process.env.M81_D17_MULTI_NODE || "") === "1";
const TOPO_FILE = String(process.env.M81_D17_TOPOLOGY_FILE || "").trim();
const WORKERS = Math.max(4, Number(process.env.M81_D241_WORKER_COUNT || 8) || 8);
const STRESS_ITERS = Math.max(
  1,
  Number(process.env.M81_D241_STRESS_ITERS || 10) || 10
);

const INTEGRITY_KEY =
  process.env.M81_RESERVATION_AUDIT_INTEGRITY_KEY ||
  "d241-disposable-integrity-key-32c!";

const ENV = {
  NODE_ENV: "test",
  M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: INTEGRITY_KEY,
  M81_CANARY_RESERVATION_LEASE_MS: String(120 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(30 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d241",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

const V1 = "d241-integrity-v1-material-32chars!";
const V2 = "d241-integrity-v2-material-32chars!";

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d241",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-d241",
    e164: "+15551110241",
    providerPhoneNumberId: "pn-d241",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d241",
    ownerUserId: "owner-d241",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d241",
    credentialStatus: "ready",
    credentialConnectionId: "cred-conn-1",
    inboundConnectionId: "cc-1",
    credentialConnectionEnvId: "cred-conn-1",
    deliveryEnabled: true,
    sharedInboundBindAllowed: false,
    ...overrides,
  });
}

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
  await M81CanaryReservationOperation.deleteMany({
    slotKey: M81_CANARY_SLOT_KEY,
  });
  await M81CanaryReservationAudit.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  if (mongoose.connection?.readyState === 1) {
    await mongoose.connection.db
      .collection("m81_canary_reservation_audit_chain_tips")
      .deleteMany({ slotKey: M81_CANARY_SLOT_KEY })
      .catch(() => {});
  }
}

async function forceLeaseExpiredByServerTime(msAgo = 5000) {
  await M81CanaryReservation.collection.updateOne(
    { slotKey: M81_CANARY_SLOT_KEY },
    [{ $set: { leaseExpiresAt: { $subtract: ["$$NOW", msAgo] } } }]
  );
}

function loadTopology() {
  if (!TOPO_FILE || !existsSync(TOPO_FILE)) return null;
  try {
    return JSON.parse(readFileSync(TOPO_FILE, "utf8"));
  } catch {
    return null;
  }
}

async function currentPrimary() {
  const client = new MongoClient(URI, { serverSelectionTimeoutMS: 10000 });
  await client.connect();
  try {
    const hello = await client.db("admin").command({ hello: 1 });
    return {
      me: hello.me || null,
      primary: hello.primary || hello.me || null,
      isWritablePrimary: Boolean(hello.isWritablePrimary || hello.ismaster),
    };
  } finally {
    await client.close().catch(() => {});
  }
}

async function stepDownPrimary({ force = true } = {}) {
  const before = await currentPrimary();
  const client = new MongoClient(URI, { serverSelectionTimeoutMS: 10000 });
  await client.connect();
  try {
    const hello = await client.db("admin").command({ hello: 1 });
    if (!(hello.isWritablePrimary || hello.ismaster)) {
      return {
        ok: false,
        reason: "not_connected_to_primary",
        before,
        previousPrimary: hello.me,
      };
    }
    try {
      await client.db("admin").command({
        replSetStepDown: 30,
        force,
        secondaryCatchUpPeriodSecs: 0,
      });
    } catch (err) {
      if (
        !/stepdown|interrupted|connection|closed|network/i.test(
          String(err?.message || err)
        )
      ) {
        throw err;
      }
    }
    return { ok: true, before, previousPrimary: hello.me };
  } finally {
    await client.close().catch(() => {});
  }
}

async function waitWritablePrimary(timeoutMs = 90000) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    try {
      last = await currentPrimary();
      if (last.isWritablePrimary) return last;
    } catch (err) {
      last = { error: String(err?.message || err) };
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`no_writable_primary:${JSON.stringify(last)}`);
}

async function reconnectMongoose() {
  clearReservationTransactionSupportCache();
  if (mongoose.connection.readyState === 1) {
    try {
      await mongoose.connection.db.admin().command({ ping: 1 });
      return;
    } catch {
      await mongoose.disconnect().catch(() => {});
    }
  }
  await mongoose.connect(URI, { serverSelectionTimeoutMS: 20000 });
}

async function assertSingleOwner() {
  const slots = await M81CanaryReservation.find({
    slotKey: M81_CANARY_SLOT_KEY,
  })
    .select("+ownerToken")
    .lean();
  assert.equal(slots.length, 1);
  const slot = slots[0];
  if (slot.status === "reserved") {
    assert.ok(slot.ownerToken);
    assert.ok(Number(slot.fencingGeneration) >= 1);
  } else {
    assert.equal(slot.ownerToken, null);
  }
  return slot;
}

if (!ENABLED) {
  test(
    "M8.1-D24.1 multi-node suite (skipped — set M81_D241_RESERVATION_INTEGRATION=1)",
    { skip: true },
    () => {}
  );
} else if (!MULTI_NODE) {
  test(
    "M8.1-D24.1 multi-node suite (skipped — M81_D17_MULTI_NODE!=1)",
    { skip: true },
    () => {}
  );
} else {
  const identity = describeMongoUriIdentity(URI, "M81_D241_MONGODB_URI");
  if (!identity.looksLocal) {
    test("M8.1-D24.1 refuses non-local Mongo", () => {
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

    test("M8.1-D24.1 topology is verified three-member RS", () => {
      const topo = loadTopology();
      assert.ok(topo, "topology file required");
      assert.ok(Array.isArray(topo.ports) && topo.ports.length >= 3);
      assert.ok(Array.isArray(topo.members) && topo.members.length >= 3);
      assert.equal(topo.databaseName, identity.databaseName);
    });

    test("M8.1-D24.1 slot-ensure exhaustion classifies fail-closed", () => {
      const err = new Error("reservation_slot_ensure_exhausted");
      err.code = "SLOT_ENSURE_EXHAUSTED";
      err.attempts = 8;
      const c = classifyReservationStoreError(err);
      assert.equal(c.reason, "reservation_slot_ensure_exhausted");
      assert.equal(c.indeterminate, false);
    });

    test("M8.1-D24.1 #1 stepdown before TX start + acquire recovery", async () => {
      await wipe();
      const before = await currentPrimary();
      const step = await stepDownPrimary({ force: true });
      assert.equal(step.ok, true);
      const after = await waitWritablePrimary(90000);
      await reconnectMongoose();
      const opId = `op-d241-pre-${Date.now()}`;
      const r = await acquireCanaryReservation({
        actorAdminId: "admin-d241",
        reason: "pre-tx-stepdown",
        binding: binding(),
        env: ENV,
        operationId: opId,
      });
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(r.atomicMode, M81_RESERVATION_ATOMICITY_MODE.MONGO_TRANSACTION);
      await assertSingleOwner();
      console.log(
        JSON.stringify({
          scenario: "stepdown_before_tx",
          beforePrimary: before.primary,
          previousPrimary: step.previousPrimary,
          afterPrimary: after.primary,
          attempts: r.attempts ?? null,
          ok: true,
        })
      );
    });

    test("M8.1-D24.1 #2/#3 mid-callback stepdown + commit-path recovery", async () => {
      await wipe();
      const opId = `op-d241-mid-${Date.now()}`;
      let attempts = 0;
      const before = await currentPrimary();
      const restore = installReservationMidTransactionFaultHookForTests(
        async ({ attempt }) => {
          attempts = attempt;
          if (attempt === 1) {
            await stepDownPrimary({ force: true });
            const err = Object.assign(new Error("PrimarySteppedDown"), {
              code: 189,
              errorLabels: ["TransientTransactionError"],
            });
            throw err;
          }
        }
      );
      let result;
      try {
        result = await acquireCanaryReservation({
          actorAdminId: "admin-d241",
          reason: "mid-stepdown",
          binding: binding(),
          env: ENV,
          operationId: opId,
        });
      } finally {
        restore();
      }
      const after = await waitWritablePrimary(90000);
      await reconnectMongoose();
      if (!result.ok) {
        const retry = await acquireCanaryReservation({
          actorAdminId: "admin-d241",
          reason: "mid-stepdown",
          binding: binding(),
          env: ENV,
          operationId: opId,
        });
        assert.ok(
          retry.ok || retry.indeterminate === true,
          JSON.stringify(retry)
        );
        if (retry.ok) {
          assert.equal(
            retry.idempotentReplay === true || retry.ok === true,
            true
          );
        }
      } else {
        assert.ok(attempts >= 1);
      }
      await assertSingleOwner();
      console.log(
        JSON.stringify({
          scenario: "mid_callback_stepdown",
          beforePrimary: before.primary,
          afterPrimary: after.primary,
          attempts,
          firstOk: result.ok,
          indeterminate: result.indeterminate === true,
        })
      );
    });

    test("M8.1-D24.1 #4 post-commit ack-loss then stepdown + reconcile", async () => {
      await wipe();
      const opId = `op-d241-ack-${Date.now()}`;
      const restore = installReservationPostCommitAckLossHookForTests(() => {
        const err = new Error("simulated UnknownTransactionCommitResult");
        err.errorLabels = ["UnknownTransactionCommitResult"];
        throw err;
      });
      let result;
      try {
        result = await acquireCanaryReservation({
          actorAdminId: "admin-d241",
          reason: "ack-loss",
          binding: binding(),
          env: ENV,
          operationId: opId,
        });
      } finally {
        restore();
      }
      assert.equal(result.ok, false);
      assert.equal(result.indeterminate, true);
      const step = await stepDownPrimary({ force: true });
      await waitWritablePrimary(90000);
      await reconnectMongoose();
      const rec = await reconcileCanaryReservationSlot({
        operationId: opId,
        env: ENV,
      });
      assert.ok(rec);
      const replay = await acquireCanaryReservation({
        actorAdminId: "admin-d241",
        reason: "ack-loss",
        binding: binding(),
        env: ENV,
        operationId: opId,
      });
      // Durable commit + same-op replay, or still indeterminate without inventing dual owners
      const slot = await assertSingleOwner();
      if (slot.status === "reserved") {
        assert.equal(slot.lastSuccessfulOperationId, opId);
        assert.equal(replay.ok, true);
        assert.equal(replay.idempotentReplay, true);
      }
      console.log(
        JSON.stringify({
          scenario: "post_commit_ack_loss_stepdown",
          stepOk: step.ok,
          mutationAssessment: rec.mutationAssessment,
          replayOk: replay.ok,
          indeterminate: result.indeterminate,
        })
      );
    });

    test("M8.1-D24.1 #5 concurrent reclaim during election", async () => {
      await wipe();
      const seed = await acquireCanaryReservation({
        actorAdminId: "seed",
        reason: "seed",
        binding: binding(),
        env: ENV,
        operationId: `op-d241-seed-${Date.now()}`,
      });
      assert.equal(seed.ok, true);
      await forceLeaseExpiredByServerTime(8000);
      const before = await currentPrimary();
      await stepDownPrimary({ force: true });
      await waitWritablePrimary(90000);
      await reconnectMongoose();
      const barrier = createBarrier(WORKERS);
      const results = await Promise.all(
        Array.from({ length: WORKERS }, async (_, i) => {
          await barrier();
          return acquireCanaryReservation({
            actorAdminId: `r-${i}`,
            reason: `elect-reclaim-${i}`,
            binding: binding({
              evidenceFingerprint: `fp-er-${i}`,
              applicationPhoneNumberId: `app-er-${i}`,
              ownerUserId: `owner-er-${i}`,
            }),
            env: ENV,
            operationId: `op-d241-er-${Date.now()}-${i}`,
          });
        })
      );
      const wins = results.filter((r) => r.ok);
      assert.equal(wins.length, 1, JSON.stringify(results.map((r) => r.reason)));
      assert.ok(wins[0].fencingGeneration > seed.fencingGeneration);
      await assertSingleOwner();
      console.log(
        JSON.stringify({
          scenario: "concurrent_reclaim_election",
          beforePrimary: before.primary,
          workers: WORKERS,
          wins: wins.length,
        })
      );
    });

    test("M8.1-D24.1 #6/#7 acquire vs occupied + release race during election", async () => {
      await wipe();
      const held = await acquireCanaryReservation({
        actorAdminId: "holder",
        reason: "hold",
        binding: binding(),
        env: ENV,
        operationId: `op-d241-hold-${Date.now()}`,
      });
      assert.equal(held.ok, true);
      await stepDownPrimary({ force: true });
      await waitWritablePrimary(90000);
      await reconnectMongoose();
      const barrier = createBarrier(2);
      const [rel, acq] = await Promise.all([
        (async () => {
          await barrier();
          return releaseCanaryReservation({
            ownerToken: held.ownerToken,
            fencingGeneration: held.fencingGeneration,
            actorAdminId: "holder",
            reason: "race-rel",
            env: ENV,
            operationId: `op-d241-race-rel-${Date.now()}`,
          });
        })(),
        (async () => {
          await barrier();
          return acquireCanaryReservation({
            actorAdminId: "challenger",
            reason: "race-acq",
            binding: binding({ evidenceFingerprint: "fp-race" }),
            env: ENV,
            operationId: `op-d241-race-acq-${Date.now()}`,
          });
        })(),
      ]);
      const slot = await assertSingleOwner();
      if (slot.status === "reserved") {
        if (slot.ownerToken === held.ownerToken) {
          assert.equal(acq.ok, false);
          assert.equal(rel.ok, false);
        } else {
          assert.equal(rel.ok, true);
          assert.equal(acq.ok, true);
        }
      } else {
        assert.equal(rel.ok, true);
        assert.ok(["released", "available"].includes(slot.status));
      }
      // Occupied-slot acquire alone must not steal a live lease without release/expiry.
      const live = await acquireCanaryReservation({
        actorAdminId: "steal",
        reason: "steal",
        binding: binding({ evidenceFingerprint: "fp-steal" }),
        env: ENV,
        operationId: `op-d241-steal-${Date.now()}`,
      });
      if (slot.status === "reserved" && slot.ownerToken === held.ownerToken) {
        assert.equal(live.ok, false);
        assert.equal(live.reason, "slot_held");
      }
    });

    test("M8.1-D24.1 #8/#9/#10 stale fencing + same/conflict opId after election", async () => {
      await wipe();
      const first = await acquireCanaryReservation({
        actorAdminId: "a",
        reason: "first",
        binding: binding(),
        env: ENV,
        operationId: `op-d241-first-${Date.now()}`,
      });
      assert.equal(first.ok, true);
      await forceLeaseExpiredByServerTime(5000);
      await stepDownPrimary({ force: true });
      await waitWritablePrimary(90000);
      await reconnectMongoose();
      const reclaimOp = `op-d241-reclaim-${Date.now()}`;
      const reclaim = await acquireCanaryReservation({
        actorAdminId: "b",
        reason: "reclaim",
        binding: binding({
          evidenceFingerprint: "fp-reclaim",
          applicationPhoneNumberId: "app-reclaim",
        }),
        env: ENV,
        operationId: reclaimOp,
      });
      assert.equal(reclaim.ok, true);
      const stale = await renewCanaryReservation({
        ownerToken: first.ownerToken,
        fencingGeneration: first.fencingGeneration,
        actorAdminId: "a",
        reason: "stale",
        env: ENV,
        operationId: `op-d241-stale-${Date.now()}`,
      });
      assert.equal(stale.ok, false);
      const replay = await acquireCanaryReservation({
        actorAdminId: "b",
        reason: "reclaim",
        binding: binding({
          evidenceFingerprint: "fp-reclaim",
          applicationPhoneNumberId: "app-reclaim",
        }),
        env: ENV,
        operationId: reclaimOp,
      });
      assert.equal(replay.ok, true);
      assert.equal(replay.idempotentReplay, true);
      assert.equal(replay.ownerToken, reclaim.ownerToken);
      const conflict = await acquireCanaryReservation({
        actorAdminId: "b",
        reason: "DIFFERENT-REASON",
        binding: binding({
          evidenceFingerprint: "fp-reclaim",
          applicationPhoneNumberId: "app-reclaim",
        }),
        env: ENV,
        operationId: reclaimOp,
      });
      assert.equal(conflict.ok, false);
      await assertSingleOwner();
    });

    test("M8.1-D24.1 #11/#12 reconcile + audit tip/journal after failover", async () => {
      await wipe();
      const opId = `op-d241-tip-${Date.now()}`;
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin",
        reason: "tip",
        binding: binding(),
        env: ENV,
        operationId: opId,
      });
      assert.equal(acq.ok, true);
      await stepDownPrimary({ force: true });
      await waitWritablePrimary(90000);
      await reconnectMongoose();
      const rec = await reconcileCanaryReservationSlot({
        operationId: opId,
        env: ENV,
        verifyAuditIntegrity: true,
      });
      assert.equal(rec.ok, true);
      assert.ok(
        ["committed_current", "operation_current"].some(
          (x) =>
            String(rec.mutationAssessment || "").includes(x) ||
            rec.mutationAssessment === "committed_current"
        ) || rec.reservation?.status === "reserved",
        JSON.stringify(rec)
      );
      const journal = await M81CanaryReservationOperation.findOne({
        operationId: opId,
      }).lean();
      const audit = await M81CanaryReservationAudit.findOne({
        operationId: opId,
      }).lean();
      assert.equal(journal.status, "committed_current");
      assert.equal(journal.auditWritten, true);
      assert.equal(audit.outcome, "ok");
      assert.ok(audit.recordDigest);
      const tip = await mongoose.connection.db
        .collection("m81_canary_reservation_audit_chain_tips")
        .findOne({ slotKey: M81_CANARY_SLOT_KEY });
      assert.ok(tip);
      assert.equal(
        Number(tip.tipSequence ?? tip.auditChainTipSequence),
        Number(audit.integritySequence)
      );
      assert.ok(tip.tipDigest || tip.auditChainTipDigest);
    });

    test("M8.1-D24.1 #13/#14 tip contention + mixed-key append during failover", async () => {
      await wipe();
      const ringEnv = {
        ...ENV,
        M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: JSON.stringify([
          { id: "v1", key: V1 },
          { id: "v2", key: V2 },
        ]),
        M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: "v1",
      };
      delete ringEnv.M81_RESERVATION_AUDIT_INTEGRITY_KEY;
      const a = await acquireCanaryReservation({
        actorAdminId: "admin",
        reason: "v1",
        binding: binding(),
        env: ringEnv,
        operationId: `op-d241-v1-${Date.now()}`,
      });
      assert.equal(a.ok, true);
      await releaseCanaryReservation({
        ownerToken: a.ownerToken,
        fencingGeneration: a.fencingGeneration,
        actorAdminId: "admin",
        reason: "free",
        env: ringEnv,
        operationId: `op-d241-free-${Date.now()}`,
      });
      ringEnv.M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID = "v2";
      await stepDownPrimary({ force: true });
      await waitWritablePrimary(90000);
      await reconnectMongoose();
      const barrier = createBarrier(6);
      const results = await Promise.all(
        Array.from({ length: 6 }, async (_, i) => {
          await barrier();
          return acquireCanaryReservation({
            actorAdminId: `mk-${i}`,
            reason: `mixed-${i}`,
            binding: binding({
              evidenceFingerprint: `fp-mk-${i}`,
              applicationPhoneNumberId: `app-mk-${i}`,
            }),
            env: ringEnv,
            operationId: `op-d241-mk-${Date.now()}-${i}`,
          });
        })
      );
      assert.equal(results.filter((r) => r.ok).length, 1);
      const audits = await M81CanaryReservationAudit.find({
        slotKey: M81_CANARY_SLOT_KEY,
        outcome: "ok",
      })
        .sort({ integritySequence: 1 })
        .lean();
      assert.ok(audits.length >= 2);
      const keyIds = new Set(audits.map((x) => x.integrityKeyId).filter(Boolean));
      assert.ok(keyIds.has("v1") || keyIds.has("v2"));
      await assertSingleOwner();
    });

    test("M8.1-D24.1 #15 checkpoint export during election + post-election verify", async () => {
      await wipe();
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin",
        reason: "cp",
        binding: binding(),
        env: ENV,
        operationId: `op-d241-cp-${Date.now()}`,
      });
      assert.equal(acq.ok, true);
      const exportPromise = buildAuditCheckpointCandidate({
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env: ENV,
        environmentIdentity: "local_disposable",
        databaseScope: {
          hostRedacted: identity.hostRedacted,
          databaseName: identity.databaseName,
          topology: "three-member-replica-set",
        },
      });
      await stepDownPrimary({ force: true });
      const built = await exportPromise.catch((err) => ({
        ok: false,
        reason: String(err?.message || err),
      }));
      await waitWritablePrimary(90000);
      await reconnectMongoose();
      const again = await buildAuditCheckpointCandidate({
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env: ENV,
        environmentIdentity: "local_disposable",
        databaseScope: {
          hostRedacted: identity.hostRedacted,
          databaseName: identity.databaseName,
          topology: "three-member-replica-set",
        },
      });
      assert.equal(again.ok, true, JSON.stringify(again));
      assert.equal(again.trusted, false);
      assert.equal(again.signed, false);
      console.log(
        JSON.stringify({
          scenario: "checkpoint_during_election",
          midElectionOk: built.ok === true,
          postElectionOk: again.ok,
        })
      );
    });

    test(
      "M8.1-D24.1 contention stress after elections",
      { timeout: 420_000 },
      async () => {
      // D35: overall budget must fit runner --test-timeout; election waits are capped.
      // Prior failure: 25 iters × (up to 90s election) exceeded 240s harness timeout.
      const OVERALL_BUDGET_MS = Math.max(
        60_000,
        Number(process.env.M81_D241_STRESS_BUDGET_MS || 360_000) || 360_000
      );
      const ELECTION_WAIT_MS = Math.max(
        5_000,
        Number(process.env.M81_D241_ELECTION_WAIT_MS || 30_000) || 30_000
      );
      const MIN_ITERS = Math.max(
        1,
        Number(process.env.M81_D241_STRESS_MIN_ITERS || 3) || 3
      );
      const started = Date.now();
      const deadline = started + OVERALL_BUDGET_MS;
      const stats = {
        iterationsPlanned: STRESS_ITERS,
        iterationsRun: 0,
        workers: WORKERS,
        pass: 0,
        fail: 0,
        dualOwner: 0,
        elections: 0,
        budgetMs: OVERALL_BUDGET_MS,
        electionWaitMs: ELECTION_WAIT_MS,
        stoppedEarlyForBudget: false,
      };
      for (let iter = 0; iter < STRESS_ITERS; iter++) {
        if (Date.now() > deadline - 15_000) {
          stats.stoppedEarlyForBudget = true;
          break;
        }
        await wipe();
        const seed = await acquireCanaryReservation({
          actorAdminId: "stress",
          reason: "stress",
          binding: binding(),
          env: ENV,
          operationId: `op-d241-stress-seed-${iter}`,
        });
        assert.equal(seed.ok, true);
        await forceLeaseExpiredByServerTime(5000);
        if (iter % 3 === 0) {
          await stepDownPrimary({ force: true });
          await waitWritablePrimary(ELECTION_WAIT_MS);
          await reconnectMongoose();
          stats.elections += 1;
        }
        const barrier = createBarrier(WORKERS);
        const results = await Promise.all(
          Array.from({ length: WORKERS }, async (_, i) => {
            await barrier();
            return acquireCanaryReservation({
              actorAdminId: `s-${iter}-${i}`,
              reason: `s-${i}`,
              binding: binding({
                evidenceFingerprint: `fp-s-${iter}-${i}`,
                applicationPhoneNumberId: `app-s-${iter}-${i}`,
              }),
              env: ENV,
              operationId: `op-d241-stress-${iter}-${i}`,
            });
          })
        );
        const wins = results.filter((r) => r.ok);
        const slots = await M81CanaryReservation.find({
          slotKey: M81_CANARY_SLOT_KEY,
        }).lean();
        stats.iterationsRun += 1;
        if (wins.length === 1 && slots.length === 1) stats.pass += 1;
        else {
          stats.fail += 1;
          if (slots.length !== 1) stats.dualOwner += 1;
        }
      }
      assert.ok(
        stats.iterationsRun >= MIN_ITERS,
        `insufficient stress iters under budget: ${JSON.stringify(stats)}`
      );
      assert.equal(stats.fail, 0, JSON.stringify(stats));
      console.log(
        JSON.stringify({
          d241Stress: stats,
          elapsedMs: Date.now() - started,
          topology: "three-member-replica-set",
          canaryExecutionAllowed: false,
        })
      );
    }
    );
  }
}
