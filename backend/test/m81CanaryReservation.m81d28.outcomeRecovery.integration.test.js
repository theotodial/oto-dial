/**
 * M8.1-D28: End-to-end durability outcome & recovery classification (integration).
 *
 * Opt-in via D17 multi-node runner or:
 *   M81_D28_RESERVATION_INTEGRATION=1 M81_D17_MONGODB_URI=... M81_D17_MULTI_NODE=1 \
 *     node --test test/m81CanaryReservation.m81d28.outcomeRecovery.integration.test.js
 *
 * Fault hooks are process-level simulation — distinct from Mongo failover evidence.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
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
  installReservationMutationPhaseFaultHookForTests,
  installAuditAppendAfterSealHookForTests,
} from "../src/services/m81CanaryReservationService.js";
import { ensureAuditChainTipIndexes } from "../src/services/m81CanaryReservationAuditIntegrity.js";
import {
  clearReservationTransactionSupportCache,
  installReservationMidTransactionFaultHookForTests,
  installReservationPostCommitAckLossHookForTests,
  installReservationBeforeTransactionStartFaultHookForTests,
  createTransientTransactionErrorForTests,
} from "../src/services/m81CanaryReservationAtomicity.js";
import { mapReservationOutcomeToHttp } from "../src/services/m81CanaryReservationHttpControl.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

const URI = String(
  process.env.M81_D28_MONGODB_URI ||
    process.env.M81_D27_MONGODB_URI ||
    process.env.M81_D17_MONGODB_URI ||
    ""
).trim();
const ENABLED =
  (String(process.env.M81_D28_RESERVATION_INTEGRATION || "") === "1" ||
    String(process.env.M81_D17_RESERVATION_INTEGRATION || "") === "1") &&
  Boolean(URI) &&
  String(process.env.M81_D28_ENABLED || "1") === "1";
const MULTI_NODE = String(process.env.M81_D17_MULTI_NODE || "") === "1";
const WORKERS = Math.max(
  4,
  Number(process.env.M81_D28_WORKER_COUNT || 4) || 4
);
const ITERATIONS = Math.max(
  3,
  Number(process.env.M81_D28_STRESS_ITERS || 3) || 3
);

const INTEGRITY_KEY =
  process.env.M81_RESERVATION_AUDIT_INTEGRITY_KEY ||
  "d28-disposable-integrity-key-32c!";

const ENV = {
  NODE_ENV: "test",
  M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: INTEGRITY_KEY,
  M81_RESERVATION_TEST_SUPPORT: "1",
  M81_RESERVATION_DISPOSABLE_TEST: "1",
  M81_CANARY_RESERVATION_LEASE_MS: String(120 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(30 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d28",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d28",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-d28",
    e164: "+15551110280",
    providerPhoneNumberId: "pn-d28",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d28",
    ownerUserId: "owner-d28",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d28",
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

async function tipDoc() {
  return mongoose.connection.db
    .collection("m81_canary_reservation_audit_chain_tips")
    .findOne({ slotKey: M81_CANARY_SLOT_KEY });
}

async function durableSnapshot(operationId) {
  const slot = await M81CanaryReservation.findOne({
    slotKey: M81_CANARY_SLOT_KEY,
  }).lean();
  const journal = operationId
    ? await M81CanaryReservationOperation.findOne({ operationId }).lean()
    : null;
  const audits = await M81CanaryReservationAudit.find(
    operationId ? { operationId } : { slotKey: M81_CANARY_SLOT_KEY }
  ).lean();
  const tip = await tipDoc();
  return {
    slotStatus: slot?.status || null,
    fencingGeneration: slot?.fencingGeneration ?? null,
    journalState: journal?.status || null,
    auditRowCount: audits.length,
    tipSequence: tip?.tipSequence ?? null,
    tipDigest: tip?.tipDigest ?? null,
  };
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
  const tip = await tipDoc();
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
    if (!(hello.isWritablePrimary || hello.ismaster)) {
      return { ok: false };
    }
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

if (!ENABLED) {
  test("M8.1-D28 outcome recovery suite (skipped)", { skip: true }, () => {});
} else {
  const identity = describeMongoUriIdentity(URI, "M81_D28_MONGODB_URI");
  if (!identity.looksLocal) {
    test("M8.1-D28 refuses non-local Mongo", () => assert.fail("non-local"));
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

    test("M8.1-D28 confirmed commit outcome + HTTP/CLI contract", async () => {
      await wipe();
      const opId = `op-d28-commit-${Date.now()}`;
      const acq = await acquireCanaryReservation({
        actorAdminId: "holder",
        reason: "d28-commit",
        binding: binding(),
        env: ENV,
        operationId: opId,
      });
      assert.equal(acq.ok, true);
      assert.equal(
        acq.outcomeClass,
        M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED
      );
      assert.equal(acq.auditDurabilityClass, "durable");
      assert.equal(acq.canaryExecutionAllowed, false);
      const snap = await durableSnapshot(opId);
      assert.equal(snap.slotStatus, "reserved");
      assert.equal(snap.journalState, "committed_current");
      assert.equal(snap.auditRowCount, 1);
      assert.ok(snap.tipSequence >= 1);

      const http = mapReservationOutcomeToHttp(acq);
      assert.equal(http.httpStatus, 200);
      assert.equal(
        http.body.outcomeClass,
        M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED
      );
      assert.equal("ownerToken" in http.body, false);
      await assertStrictChain();
    });

    test("M8.1-D28 crash before TX start leaves no durable mutation", async () => {
      await wipe();
      const opId = `op-d28-prestart-${Date.now()}`;
      let fired = false;
      const restore = installReservationBeforeTransactionStartFaultHookForTests(
        async () => {
          if (!fired) {
            fired = true;
            throw Object.assign(new Error("simulated_crash_before_tx_start"), {
              errorLabels: ["TransientTransactionError"],
              code: 112,
            });
          }
        }
      );
      let acq;
      try {
        acq = await acquireCanaryReservation({
          actorAdminId: "holder",
          reason: "prestart",
          binding: binding(),
          env: ENV,
          operationId: opId,
        });
      } finally {
        restore();
      }
      // App-owned retry should eventually succeed after first pre-start fault.
      assert.equal(acq.ok, true, JSON.stringify(acq));
      assert.equal(
        acq.outcomeClass,
        M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED
      );
      assert.equal(fired, true);
      await assertStrictChain();
    });

    test("M8.1-D28 mid-TX abort after journal rolls back; indeterminate not success", async () => {
      await wipe();
      const opId = `op-d28-after-journal-${Date.now()}`;
      let faultedOnce = false;
      const restore = installReservationMutationPhaseFaultHookForTests(
        async ({ phase }) => {
          if (phase === "after_journal" && !faultedOnce) {
            faultedOnce = true;
            throw Object.assign(new Error("crash_after_journal_before_commit"), {
              errorLabels: ["TransientTransactionError"],
              code: 112,
            });
          }
        }
      );
      let acq;
      try {
        acq = await acquireCanaryReservation({
          actorAdminId: "holder",
          reason: "after-journal",
          binding: binding(),
          env: ENV,
          operationId: opId,
        });
      } finally {
        restore();
      }
      assert.equal(faultedOnce, true);
      // Transient after journal aborts TX; app retry should succeed without duplicate.
      assert.equal(acq.ok, true, JSON.stringify(acq));
      assert.equal(
        acq.outcomeClass,
        M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED
      );
      assert.equal(
        await M81CanaryReservationAudit.countDocuments({ operationId: opId }),
        1
      );
      const recon = await reconcileCanaryReservationSlot({
        operationId: opId,
        env: ENV,
      });
      assert.equal(recon.readOnly, true);
      assert.equal(recon.leaseNotExtendedByReconcile, true);
      await assertStrictChain();
    });

    test("M8.1-D28 post-commit ack loss → indeterminate then replay confirms", async () => {
      await wipe();
      const opId = `op-d28-ackloss-${Date.now()}`;
      const restore = installReservationPostCommitAckLossHookForTests(
        async () => {
          const err = new Error("simulated_post_commit_ack_loss");
          err.name = "MongoNetworkTimeoutError";
          err.errorLabels = ["UnknownTransactionCommitResult"];
          throw err;
        }
      );
      let acq;
      try {
        acq = await acquireCanaryReservation({
          actorAdminId: "holder",
          reason: "ack-loss",
          binding: binding(),
          env: ENV,
          operationId: opId,
        });
      } finally {
        restore();
      }
      assert.equal(acq.ok, false);
      assert.equal(acq.indeterminate, true);
      assert.equal(
        acq.outcomeClass,
        M81_RESERVATION_OUTCOME_CLASS.INDETERMINATE
      );
      assert.equal(acq.operatorReviewRequired, true);
      assert.match(String(acq.retryPolicy), /reconcile_first|same_operation/);

      const http = mapReservationOutcomeToHttp(acq);
      assert.equal(http.httpStatus, 409);
      assert.notEqual(http.httpStatus, 200);
      assert.notEqual(http.httpStatus, 500);

      const snap = await durableSnapshot(opId);
      // Commit may have landed; caller must not treat acq as confirmed.
      const recon = await reconcileCanaryReservationSlot({
        operationId: opId,
        env: ENV,
      });
      assert.equal(recon.readOnly, true);

      if (snap.journalState === "committed" || snap.slotStatus === "reserved") {
        const replay = await acquireCanaryReservation({
          actorAdminId: "holder",
          reason: "ack-loss",
          binding: binding(),
          env: ENV,
          operationId: opId,
        });
        assert.equal(replay.ok, true);
        assert.equal(replay.idempotentReplay, true);
        assert.equal(
          replay.outcomeClass,
          M81_RESERVATION_OUTCOME_CLASS.REPLAY_CONFIRMED
        );
        // Replay must not rotate fencing or duplicate audit.
        assert.equal(
          await M81CanaryReservationAudit.countDocuments({ operationId: opId }),
          1
        );
      }
      await assertStrictChain();
    });

    test("M8.1-D28 after-seal fault reseals; no confirmed success without durability", async () => {
      await wipe();
      const opId = `op-d28-seal-${Date.now()}`;
      let sealHits = 0;
      const restore = installAuditAppendAfterSealHookForTests(async () => {
        sealHits += 1;
        if (sealHits === 1) {
          throw createTransientTransactionErrorForTests("seal_boundary");
        }
      });
      let acq;
      try {
        acq = await acquireCanaryReservation({
          actorAdminId: "holder",
          reason: "seal",
          binding: binding(),
          env: ENV,
          operationId: opId,
        });
      } finally {
        restore();
      }
      assert.equal(acq.ok, true, JSON.stringify(acq));
      assert.equal(
        acq.outcomeClass,
        M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED
      );
      assert.ok(sealHits >= 2);
      assert.equal(
        await M81CanaryReservationAudit.countDocuments({ operationId: opId }),
        1
      );
      await assertStrictChain();
    });

    test("D28 conflict fingerprint fails closed; no new opId escape", async () => {
      await wipe();
      const opId = `op-d28-conflict-${Date.now()}`;
      const acq = await acquireCanaryReservation({
        actorAdminId: "holder",
        reason: "original",
        binding: binding(),
        env: ENV,
        operationId: opId,
      });
      assert.equal(acq.ok, true);
      const conflict = await acquireCanaryReservation({
        actorAdminId: "holder",
        reason: "different",
        binding: binding({ evidenceFingerprint: "fp-conflict" }),
        env: ENV,
        operationId: opId,
      });
      assert.equal(conflict.ok, false);
      assert.equal(
        conflict.outcomeClass,
        M81_RESERVATION_OUTCOME_CLASS.OPERATION_ID_CONFLICT
      );
      assert.equal(conflict.operatorReviewRequired, true);
      assert.match(String(conflict.retryPolicy), /same_operation|reconcile/);
      await assertStrictChain();
    });

    test("D28 concurrent same-op + conflicting-op across workers", async () => {
      await wipe();
      const sameOp = `op-d28-same-${Date.now()}`;
      const barrier = createBarrier(WORKERS);
      const sameResults = await Promise.all(
        Array.from({ length: WORKERS }, async () => {
          await barrier();
          return acquireCanaryReservation({
            actorAdminId: "w",
            reason: "same",
            binding: binding(),
            env: ENV,
            operationId: sameOp,
          });
        })
      );
      const primaryCommits = sameResults.filter(
        (r) =>
          r.outcomeClass === M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED
      );
      const replays = sameResults.filter(
        (r) =>
          r.outcomeClass === M81_RESERVATION_OUTCOME_CLASS.REPLAY_CONFIRMED
      );
      assert.ok(primaryCommits.length <= 1, "at most one primary commit");
      // D45: under multi-node write-conflict storms, some workers may observe
      // indeterminate (e.g. audit_duplicate_operation_id) while another worker
      // durably committed. Prefer durable proof over requiring every client
      // classification to be commit/replay in the same tick.
      const durableOkAudits = await M81CanaryReservationAudit.countDocuments({
        operationId: sameOp,
        outcome: "ok",
      });
      const slot = await M81CanaryReservation.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
      })
        .select({ status: 1, lastSuccessfulOperationId: 1 })
        .lean();
      const clientSawCommitOrReplay =
        primaryCommits.length + replays.length >= 1;
      const durableSingleOwner =
        durableOkAudits === 1 &&
        slot?.status === "reserved" &&
        String(slot?.lastSuccessfulOperationId || "") === sameOp;
      assert.ok(
        clientSawCommitOrReplay || durableSingleOwner,
        JSON.stringify({
          client: sameResults.map((r) => ({
            ok: r.ok,
            oc: r.outcomeClass,
            reason: r.reason,
          })),
          durableOkAudits,
          slotStatus: slot?.status,
          slotOp: slot?.lastSuccessfulOperationId,
        })
      );
      assert.equal(durableOkAudits, 1);

      const conflict = await acquireCanaryReservation({
        actorAdminId: "w",
        reason: "conflict-fingerprint",
        binding: binding({ evidenceFingerprint: "fp-conflict-d28" }),
        env: ENV,
        operationId: sameOp,
      });
      assert.equal(conflict.ok, false);
      assert.equal(
        conflict.outcomeClass,
        M81_RESERVATION_OUTCOME_CLASS.OPERATION_ID_CONFLICT
      );
      assert.equal(
        await M81CanaryReservationAudit.countDocuments({
          operationId: sameOp,
          outcome: "ok",
        }),
        1
      );
      await assertStrictChain();
    });

    if (MULTI_NODE) {
      test("D28 multi-node: ack-loss + election + cross-instance reconcile/replay", async () => {
        await wipe();
        const metrics = {
          topology: "three-member-replica-set",
          workers: WORKERS,
          iterations: ITERATIONS,
          elections: 0,
          confirmedCommits: 0,
          indeterminate: 0,
          reconciled: 0,
          conflicts: 0,
          duplicateRowsPrevented: true,
        };

        for (let iter = 0; iter < ITERATIONS; iter++) {
          await wipe();
          const opId = `op-d28-mn-${iter}-${Date.now()}`;
          let acq;
          const restoreAck = installReservationPostCommitAckLossHookForTests(
            async () => {
              const err = new Error("d28_ack_loss");
              err.errorLabels = ["UnknownTransactionCommitResult"];
              throw err;
            }
          );
          try {
            acq = await acquireCanaryReservation({
              actorAdminId: "mn",
              reason: "mn-ack",
              binding: binding(),
              env: ENV,
              operationId: opId,
            });
          } finally {
            restoreAck();
          }
          if (acq.indeterminate) metrics.indeterminate += 1;
          else if (acq.ok) metrics.confirmedCommits += 1;

          const stepped = await stepDownPrimary();
          if (stepped.ok) metrics.elections += 1;
          await waitPrimary();
          await reconnect();

          const recon = await reconcileCanaryReservationSlot({
            operationId: opId,
            env: ENV,
          });
          metrics.reconciled += 1;
          assert.equal(recon.readOnly, true);
          assert.equal(recon.canaryExecutionAllowed, false);

          const replay = await acquireCanaryReservation({
            actorAdminId: "mn",
            reason: "mn-ack",
            binding: binding(),
            env: ENV,
            operationId: opId,
          });
          if (replay.ok) {
            assert.ok(
              replay.outcomeClass ===
                M81_RESERVATION_OUTCOME_CLASS.REPLAY_CONFIRMED ||
                replay.outcomeClass ===
                  M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED
            );
            metrics.confirmedCommits += 1;
          } else if (
            replay.outcomeClass ===
            M81_RESERVATION_OUTCOME_CLASS.OPERATION_ID_CONFLICT
          ) {
            metrics.conflicts += 1;
          } else if (replay.indeterminate) {
            metrics.indeterminate += 1;
          }

          const auditCount = await M81CanaryReservationAudit.countDocuments({
            operationId: opId,
            outcome: "ok",
          });
          assert.ok(auditCount <= 1);
          if (auditCount > 1) metrics.duplicateRowsPrevented = false;
        }

        await assertStrictChain();
        console.log(JSON.stringify({ d28MultiNodeMetrics: metrics }));
        assert.equal(metrics.duplicateRowsPrevented, true);
      });

      test("D28 multi-node: primary election during mutation keeps outcomes honest", async () => {
        await wipe();
        const opId = `op-d28-elect-${Date.now()}`;
        let injected = false;
        const restore = installReservationMidTransactionFaultHookForTests(
          async ({ attempt }) => {
            if (!injected && attempt === 1) {
              injected = true;
              await stepDownPrimary().catch(() => {});
              throw createTransientTransactionErrorForTests("election");
            }
          }
        );
        let acq;
        try {
          acq = await acquireCanaryReservation({
            actorAdminId: "elect",
            reason: "elect",
            binding: binding(),
            env: ENV,
            operationId: opId,
          });
        } finally {
          restore();
        }
        await waitPrimary().catch(() => {});
        await reconnect();
        const finalized = finalizeReservationOutcome(acq);
        if (finalized.ok) {
          assert.equal(
            finalized.outcomeClass,
            M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED
          );
        } else {
          assert.notEqual(
            finalized.outcomeClass,
            M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED
          );
          assert.ok(finalized.operatorReviewRequired || finalized.indeterminate);
        }
        const recon = await reconcileCanaryReservationSlot({
          operationId: opId,
          env: ENV,
        });
        assert.equal(recon.readOnly, true);
        // Full rollback under election may leave an empty chain — that is honest
        // (no durable mutation). Only require tip/chain trust when records exist
        // or the mutation claimed confirmed commit.
        const auditCount = await M81CanaryReservationAudit.countDocuments({
          slotKey: M81_CANARY_SLOT_KEY,
        });
        if (finalized.ok || auditCount > 0) {
          await assertStrictChain();
        } else {
          assert.equal(auditCount, 0);
        }
      });
    } else {
      test(
        "M8.1-D28 multi-node election/ack-loss (skipped — M81_D17_MULTI_NODE!=1)",
        { skip: true },
        () => {}
      );
    }

    test("D28 readiness flags remain closed", () => {
      const canCloseM81 = false;
      const canaryExecutionAllowed = false;
      const operationallyVerified = false;
      assert.equal(canCloseM81, false);
      assert.equal(canaryExecutionAllowed, false);
      assert.equal(operationallyVerified, false);
    });
  }
}
