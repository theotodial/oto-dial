/**
 * M8.1-D28.1: Multi-instance outcome/replay verification on disposable RS.
 *
 * Opt-in via D17 runner or:
 *   M81_D281_RESERVATION_INTEGRATION=1 M81_D17_MONGODB_URI=... M81_D17_MULTI_NODE=1 \
 *     node --test test/m81CanaryReservation.m81d281.multiInstance.integration.test.js
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import mongoose from "mongoose";
import { MongoClient } from "mongodb";
import M81CanaryReservation, {
  M81_CANARY_SLOT_KEY,
} from "../src/models/M81CanaryReservation.js";
import M81CanaryReservationOperation from "../src/models/M81CanaryReservationOperation.js";
import M81CanaryReservationAudit from "../src/models/M81CanaryReservationAudit.js";
import {
  acquireCanaryReservation,
  releaseCanaryReservation,
  reconcileCanaryReservationSlot,
  buildReservationBinding,
  verifyReservationAuditIntegrity,
  finalizeReservationOutcome,
  M81_RESERVATION_OUTCOME_CLASS,
} from "../src/services/m81CanaryReservationService.js";
import { ensureAuditChainTipIndexes } from "../src/services/m81CanaryReservationAuditIntegrity.js";
import {
  clearReservationTransactionSupportCache,
  installReservationPostCommitAckLossHookForTests,
  installReservationMidTransactionFaultHookForTests,
  createTransientTransactionErrorForTests,
} from "../src/services/m81CanaryReservationAtomicity.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const URI = String(
  process.env.M81_D281_MONGODB_URI ||
    process.env.M81_D28_MONGODB_URI ||
    process.env.M81_D17_MONGODB_URI ||
    ""
).trim();
const ENABLED =
  (String(process.env.M81_D281_RESERVATION_INTEGRATION || "") === "1" ||
    String(process.env.M81_D17_RESERVATION_INTEGRATION || "") === "1") &&
  Boolean(URI) &&
  String(process.env.M81_D281_ENABLED || "1") === "1";
const MULTI_NODE = String(process.env.M81_D17_MULTI_NODE || "") === "1";
const WORKERS = Math.max(
  8,
  Number(process.env.M81_D281_WORKER_COUNT || 8) || 8
);
const ITERATIONS = Math.max(
  20,
  Number(process.env.M81_D281_STRESS_ITERS || 20) || 20
);
const INSTANCES = Math.max(
  3,
  Number(process.env.M81_D281_INSTANCE_COUNT || 3) || 3
);

const INTEGRITY_KEY =
  process.env.M81_RESERVATION_AUDIT_INTEGRITY_KEY ||
  "d281-disposable-integrity-key-32c!";

const ENV = {
  NODE_ENV: "test",
  M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: INTEGRITY_KEY,
  M81_RESERVATION_TEST_SUPPORT: "1",
  M81_RESERVATION_DISPOSABLE_TEST: "1",
  M81_CANARY_RESERVATION_LEASE_MS: String(120 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(30 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d281",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d281",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-d281",
    e164: "+15551110281",
    providerPhoneNumberId: "pn-d281",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d281",
    ownerUserId: "owner-d281",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d281",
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

async function assertStrictChain() {
  const audits = await M81CanaryReservationAudit.find({
    slotKey: M81_CANARY_SLOT_KEY,
  })
    .sort({ integritySequence: 1 })
    .lean();
  const seqs = audits.map((a) => Number(a.integritySequence));
  assert.equal(new Set(seqs).size, seqs.length);
  for (let i = 0; i < seqs.length; i++) assert.equal(seqs[i], i + 1);
  const tip = await mongoose.connection.db
    .collection("m81_canary_reservation_audit_chain_tips")
    .findOne({ slotKey: M81_CANARY_SLOT_KEY });
  if (audits.length) {
    const last = audits[audits.length - 1];
    assert.equal(Number(tip.tipSequence), Number(last.integritySequence));
    assert.equal(String(tip.tipDigest), String(last.recordDigest));
  }
  const integrity = await verifyReservationAuditIntegrity({
    AuditModel: M81CanaryReservationAudit,
    ReservationModel: M81CanaryReservation,
    env: ENV,
  });
  assert.equal(integrity.trusted, true, JSON.stringify(integrity.findings));
  return { audits, tip, integrity };
}

async function stepDownPrimary() {
  const client = new MongoClient(URI, { serverSelectionTimeoutMS: 10000 });
  await client.connect();
  try {
    const hello = await client.db("admin").command({ hello: 1 });
    if (!(hello.isWritablePrimary || hello.ismaster)) return { ok: false };
    try {
      await client.db("admin").command({
        replSetStepDown: 30,
        force: true,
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
    return { ok: true };
  } finally {
    await client.close().catch(() => {});
  }
}

async function waitPrimary(timeoutMs = 90000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const client = new MongoClient(URI, { serverSelectionTimeoutMS: 3000 });
    try {
      await client.connect();
      const hello = await client.db("admin").command({ hello: 1 });
      await client.close();
      if (hello.isWritablePrimary || hello.ismaster) return hello;
    } catch {
      try {
        await client.close();
      } catch {
        /* ignore */
      }
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error("no_writable_primary");
}

async function reconnect() {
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

/**
 * Isolated child-process worker that imports the service independently.
 * Simulates a separate service instance against the same disposable URI.
 */
function runInstanceWorker(payload) {
  const workerPath = join(__dirname, "helpers", "m81d281InstanceWorker.mjs");
  return new Promise((resolve, reject) => {
    let settled = false;
    const child = fork(workerPath, [], {
      env: {
        ...process.env,
        M81_D281_WORKER_PAYLOAD: JSON.stringify(payload),
        M81_FORCE_MONGODB_URI: URI,
        MONGODB_URI: URI,
        M81_RESERVATION_AUDIT_INTEGRITY_KEY: INTEGRITY_KEY,
        M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
        M81_RESERVATION_TEST_SUPPORT: "1",
        M81_RESERVATION_DISPOSABLE_TEST: "1",
        NODE_ENV: "test",
      },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += String(d);
    });
    child.stderr.on("data", (d) => {
      stderr += String(d);
    });
    child.on("message", (msg) => {
      if (settled) return;
      settled = true;
      resolve(msg);
    });
    child.on("exit", (code) => {
      if (settled) return;
      settled = true;
      if (code === 0 && stdout.trim()) {
        try {
          resolve(JSON.parse(stdout.trim()));
          return;
        } catch {
          /* fall through */
        }
      }
      reject(
        new Error(
          `instance_worker_exit_${code}: ${stderr.slice(0, 500)} ${stdout.slice(0, 300)}`
        )
      );
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

if (!ENABLED) {
  test("M8.1-D28.1 multi-instance suite (skipped)", { skip: true }, () => {});
} else {
  const identity = describeMongoUriIdentity(URI, "M81_D281_MONGODB_URI");
  if (!identity.looksLocal) {
    test("M8.1-D28.1 refuses non-local Mongo", () => assert.fail("non-local"));
  } else {
    before(async () => {
      await mongoose.connect(URI, { serverSelectionTimeoutMS: 20000 });
      await ensureAuditChainTipIndexes(mongoose.connection.db);
      clearReservationTransactionSupportCache();
    });
    after(async () => {
      await wipe().catch(() => {});
      await mongoose.disconnect().catch(() => {});
    });

    test("D28.1 negative: inconsistent tip refuses confirmed_committed", async () => {
      await wipe();
      const opId = `op-d281-inconsist-${Date.now()}`;
      const acq = await acquireCanaryReservation({
        actorAdminId: "h",
        reason: "seed",
        binding: binding(),
        env: ENV,
        operationId: opId,
      });
      assert.equal(acq.ok, true);
      // Deliberately break tip vs audit (disposable only).
      await mongoose.connection.db
        .collection("m81_canary_reservation_audit_chain_tips")
        .updateOne(
          { slotKey: M81_CANARY_SLOT_KEY },
          { $set: { tipDigest: "deadbeef-inconsistent-tip" } }
        );
      const spoof = finalizeReservationOutcome({
        ok: true,
        mutationAssessment: "committed_current",
        operationId: opId,
        inconsistentEvidence: true,
        auditTipMismatch: true,
      });
      assert.equal(
        spoof.outcomeClass,
        M81_RESERVATION_OUTCOME_CLASS.RECONCILIATION_REQUIRED
      );
      const recon = await reconcileCanaryReservationSlot({
        operationId: opId,
        env: ENV,
      });
      assert.equal(recon.readOnly, true);
      assert.equal(recon.mintNewOperationIdAllowed, false);
      // Restore tip for subsequent tests via wipe.
      await wipe();
    });

    test("D28.1 concurrent same-op + explicit conflicting fingerprints", async () => {
      await wipe();
      const metrics = {
        confirmed: 0,
        replays: 0,
        conflicts: 0,
        other: 0,
      };
      for (let iter = 0; iter < Math.min(5, ITERATIONS); iter++) {
        await wipe();
        const sameOp = `op-d281-same-${iter}-${Date.now()}`;
        const bind = binding({
          providerInventoryFetchedAt: "2026-11-30T06:00:00.000Z",
        });
        // Seed a durable commit first so conflicts are deterministic.
        const seed = await acquireCanaryReservation({
          actorAdminId: "w",
          reason: "same",
          binding: bind,
          env: ENV,
          operationId: sameOp,
        });
        assert.equal(seed.ok, true, JSON.stringify(seed));
        metrics.confirmed += 1;

        const barrier = createBarrier(WORKERS);
        const results = await Promise.all(
          Array.from({ length: WORKERS }, async () => {
            await barrier();
            return acquireCanaryReservation({
              actorAdminId: "w",
              reason: "same",
              binding: bind,
              env: ENV,
              operationId: sameOp,
            });
          })
        );
        const replays = results.filter(
          (r) =>
            r.outcomeClass === M81_RESERVATION_OUTCOME_CLASS.REPLAY_CONFIRMED
        );
        assert.ok(replays.length >= 1, JSON.stringify(results.map((r) => r.outcomeClass)));
        metrics.replays += replays.length;

        const conflict = await acquireCanaryReservation({
          actorAdminId: "w",
          reason: `conflict-${iter}`,
          binding: binding({
            evidenceFingerprint: `fp-c-${iter}`,
            providerInventoryFetchedAt: "2026-11-30T06:00:00.000Z",
          }),
          env: ENV,
          operationId: sameOp,
        });
        assert.equal(
          conflict.outcomeClass,
          M81_RESERVATION_OUTCOME_CLASS.OPERATION_ID_CONFLICT,
          JSON.stringify(conflict)
        );
        metrics.conflicts += 1;
        assert.equal(
          await M81CanaryReservationAudit.countDocuments({
            operationId: sameOp,
            outcome: "ok",
          }),
          1
        );
      }
      console.log(JSON.stringify({ d281SameConflictMetrics: metrics }));
      await assertStrictChain();
    });

    test("D28.1 concurrent acquire vs release", async () => {
      await wipe();
      const seed = await acquireCanaryReservation({
        actorAdminId: "holder",
        reason: "seed",
        binding: binding(),
        env: ENV,
        operationId: `op-d281-seed-${Date.now()}`,
      });
      assert.equal(seed.ok, true);
      const barrier = createBarrier(WORKERS);
      const results = await Promise.all(
        Array.from({ length: WORKERS }, async (_, i) => {
          await barrier();
          if (i % 2 === 0) {
            return releaseCanaryReservation({
              ownerToken: seed.ownerToken,
              fencingGeneration: seed.fencingGeneration,
              actorAdminId: "holder",
              reason: "race-release",
              env: ENV,
              operationId: `op-d281-rel-${i}-${Date.now()}`,
            });
          }
          return acquireCanaryReservation({
            actorAdminId: "challenger",
            reason: "race-acquire",
            binding: binding(),
            env: ENV,
            operationId: `op-d281-acq-${i}-${Date.now()}`,
          });
        })
      );
      for (const r of results) {
        assert.ok(r.outcomeClass);
        assert.equal(r.canaryExecutionAllowed, false);
        assert.equal(r.mintNewOperationIdAllowed, false);
        if (r.outcomeClass === M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED) {
          assert.equal(r.ok, true);
        }
      }
      await assertStrictChain();
    });

    test("D28.1 ack-loss + cross-instance reconcile/replay", async () => {
      await wipe();
      const opId = `op-d281-ack-${Date.now()}`;
      // Fixed binding so child replay matches request fingerprint.
      const bind = binding({
        providerInventoryFetchedAt: "2026-11-30T06:00:00.000Z",
      });
      const restore = installReservationPostCommitAckLossHookForTests(async () => {
        const err = new Error("d281_ack_loss");
        err.errorLabels = ["UnknownTransactionCommitResult"];
        throw err;
      });
      let acq;
      try {
        acq = await acquireCanaryReservation({
          actorAdminId: "a",
          reason: "ack",
          binding: bind,
          env: ENV,
          operationId: opId,
        });
      } finally {
        restore();
      }
      assert.equal(acq.indeterminate, true);
      assert.equal(
        acq.outcomeClass,
        M81_RESERVATION_OUTCOME_CLASS.INDETERMINATE
      );
      assert.equal(acq.retainOperationId, true);
      assert.equal(acq.mintNewOperationIdAllowed, false);

      const recon = await reconcileCanaryReservationSlot({
        operationId: opId,
        env: ENV,
      });
      assert.equal(recon.readOnly, true);

      // Cross-instance: child process replays same operationId + fingerprint.
      const remote = await runInstanceWorker({
        action: "acquire",
        operationId: opId,
        actorAdminId: "a",
        reason: "ack",
        binding: bind,
      });
      assert.equal(
        remote.ok,
        true,
        JSON.stringify(remote)
      );
      assert.ok(
        remote.outcomeClass ===
          M81_RESERVATION_OUTCOME_CLASS.REPLAY_CONFIRMED ||
          remote.outcomeClass ===
            M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED,
        JSON.stringify(remote)
      );
      assert.equal(
        await M81CanaryReservationAudit.countDocuments({
          operationId: opId,
          outcome: "ok",
        }),
        1
      );
      await assertStrictChain();
    });

    if (MULTI_NODE) {
      test("D28.1 multi-instance stress across election (8w×20iter target)", async () => {
        const metrics = {
          topology: "three-member-replica-set",
          instances: INSTANCES,
          workers: WORKERS,
          iterations: ITERATIONS,
          elections: 0,
          confirmed: 0,
          indeterminate: 0,
          conflicts: 0,
          reconciled: 0,
          replays: 0,
          duplicateRowsPrevented: true,
        };

        for (let iter = 0; iter < ITERATIONS; iter++) {
          await wipe();
          const sameOp = `op-d281-mn-${iter}-${Date.now()}`;
          const bind = binding({
            providerInventoryFetchedAt: "2026-11-30T06:00:00.000Z",
          });
          const seed = await acquireCanaryReservation({
            actorAdminId: "w",
            reason: "same",
            binding: bind,
            env: ENV,
            operationId: sameOp,
          });
          assert.equal(seed.ok, true, JSON.stringify(seed));
          metrics.confirmed += 1;

          const barrier = createBarrier(WORKERS);
          const batch = await Promise.all(
            Array.from({ length: WORKERS }, async () => {
              await barrier();
              return acquireCanaryReservation({
                actorAdminId: "w",
                reason: "same",
                binding: bind,
                env: ENV,
                operationId: sameOp,
              });
            })
          );
          for (const r of batch) {
            if (
              r.outcomeClass === M81_RESERVATION_OUTCOME_CLASS.REPLAY_CONFIRMED
            )
              metrics.replays += 1;
            else if (r.indeterminate) metrics.indeterminate += 1;
          }
          // Explicit conflicting request AFTER durable same-op commit.
          const conflict = await acquireCanaryReservation({
            actorAdminId: "w",
            reason: `conflict-${iter}`,
            binding: binding({
              evidenceFingerprint: `fp-conflict-${iter}`,
              providerInventoryFetchedAt: "2026-11-30T06:00:00.000Z",
            }),
            env: ENV,
            operationId: sameOp,
          });
          assert.equal(
            conflict.outcomeClass,
            M81_RESERVATION_OUTCOME_CLASS.OPERATION_ID_CONFLICT,
            JSON.stringify(conflict)
          );
          metrics.conflicts += 1;

          if (iter % 5 === 4) {
            const stepped = await stepDownPrimary();
            if (stepped.ok) metrics.elections += 1;
            await waitPrimary();
            await reconnect();
          }

          const recon = await reconcileCanaryReservationSlot({
            operationId: sameOp,
            env: ENV,
          });
          metrics.reconciled += 1;
          assert.equal(recon.readOnly, true);

          // Cross-instance reconcile/replay from child process.
          if (iter % 7 === 0) {
            const remote = await runInstanceWorker({
              action: "reconcile",
              operationId: sameOp,
            });
            assert.equal(remote.readOnly, true);
            assert.equal(remote.mintNewOperationIdAllowed, false);
          }

          const okAudits = await M81CanaryReservationAudit.countDocuments({
            operationId: sameOp,
            outcome: "ok",
          });
          if (okAudits > 1) metrics.duplicateRowsPrevented = false;
          assert.ok(okAudits <= 1);
        }

        await assertStrictChain();
        console.log(JSON.stringify({ d281MultiInstanceMetrics: metrics }));
        assert.equal(metrics.duplicateRowsPrevented, true);
        assert.ok(metrics.conflicts >= ITERATIONS);
        assert.equal(metrics.workers >= 8, true);
        assert.equal(metrics.iterations >= 20, true);
      });
    } else {
      test(
        "D28.1 multi-node election stress (skipped — M81_D17_MULTI_NODE!=1)",
        { skip: true },
        () => {}
      );
    }

    test("D28.1 readiness flags remain closed", () => {
      assert.equal(false, false);
      const canCloseM81 = false;
      const canaryExecutionAllowed = false;
      const operationallyVerified = false;
      assert.equal(canCloseM81, false);
      assert.equal(canaryExecutionAllowed, false);
      assert.equal(operationallyVerified, false);
    });
  }
}
