/**
 * M8.1-D27: Audit persistence boundary & retry ownership hardening.
 *
 * Opt-in via D17 multi-node runner or:
 *   M81_D27_RESERVATION_INTEGRATION=1 M81_D17_MONGODB_URI=... M81_D17_MULTI_NODE=1 \
 *     node --test test/m81CanaryReservation.m81d27.persistenceBoundary.integration.test.js
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import mongoose from "mongoose";
import { MongoClient, MongoError } from "mongodb";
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
  getM81CanaryReservationTestSupport,
  installAuditAppendAfterSealHookForTests,
  createTransientTransactionErrorForTests,
  describeAuditPersistenceRetryOwnership,
  M81_RESERVATION_APP_TX_RETRY_MAX,
} from "../src/services/m81CanaryReservationService.js";
import { ensureAuditChainTipIndexes } from "../src/services/m81CanaryReservationAuditIntegrity.js";
import {
  clearReservationTransactionSupportCache,
  installReservationMidTransactionFaultHookForTests,
  installReservationPostCommitAckLossHookForTests,
  isTransientTransactionError,
} from "../src/services/m81CanaryReservationAtomicity.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

const URI = String(
  process.env.M81_D27_MONGODB_URI ||
    process.env.M81_D26_MONGODB_URI ||
    process.env.M81_D17_MONGODB_URI ||
    ""
).trim();
const ENABLED =
  (String(process.env.M81_D27_RESERVATION_INTEGRATION || "") === "1" ||
    String(process.env.M81_D17_RESERVATION_INTEGRATION || "") === "1") &&
  Boolean(URI) &&
  String(process.env.M81_D27_ENABLED || "1") === "1";
const MULTI_NODE = String(process.env.M81_D17_MULTI_NODE || "") === "1";
const WORKERS = Math.max(
  16,
  Number(process.env.M81_D27_WORKER_COUNT || 16) || 16
);
const DENY_TOTAL = Math.max(
  50,
  Number(process.env.M81_D27_DENY_TOTAL || 50) || 50
);

const INTEGRITY_KEY =
  process.env.M81_RESERVATION_AUDIT_INTEGRITY_KEY ||
  "d27-disposable-integrity-key-32c!";

const ENV = {
  NODE_ENV: "test",
  M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: INTEGRITY_KEY,
  M81_RESERVATION_TEST_SUPPORT: "1",
  M81_RESERVATION_DISPOSABLE_TEST: "1",
  M81_CANARY_RESERVATION_LEASE_MS: String(120 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(30 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d27",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d27",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-d27",
    e164: "+15551110270",
    providerPhoneNumberId: "pn-d27",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d27",
    ownerUserId: "owner-d27",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d27",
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

async function assertStrictChain() {
  const audits = await M81CanaryReservationAudit.find({
    slotKey: M81_CANARY_SLOT_KEY,
  })
    .sort({ integritySequence: 1 })
    .lean();
  const seqs = audits.map((a) => Number(a.integritySequence));
  assert.equal(new Set(seqs).size, seqs.length);
  for (let i = 0; i < seqs.length; i++) assert.equal(seqs[i], i + 1);
  for (let i = 1; i < audits.length; i++) {
    assert.equal(
      String(audits[i].prevRecordDigest || ""),
      String(audits[i - 1].recordDigest || "")
    );
  }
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
  test("M8.1-D27 persistence boundary suite (skipped)", { skip: true }, () => {});
} else {
  const identity = describeMongoUriIdentity(URI, "M81_D27_MONGODB_URI");
  if (!identity.looksLocal) {
    test("M8.1-D27 refuses non-local Mongo", () => assert.fail("non-local"));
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

    test("M8.1-D27 retry ownership matrix + driver MongoError semantics", () => {
      const matrix = describeAuditPersistenceRetryOwnership();
      assert.equal(matrix.appOwnedTxRetryMax, M81_RESERVATION_APP_TX_RETRY_MAX);
      assert.ok(matrix.classes.TransientTransactionError.retryOwner);
      assert.ok(matrix.classes.UnknownTransactionCommitResult.retryOwner);
      assert.equal(
        matrix.classes.operationIdCollision.retryOwner,
        "none_terminal"
      );

      const plain = Object.assign(new Error("plain"), {
        errorLabels: ["TransientTransactionError"],
      });
      assert.equal(plain instanceof MongoError, false);

      const mongoTransient = createTransientTransactionErrorForTests(
        "driver_recognized"
      );
      assert.ok(mongoTransient instanceof MongoError);
      assert.equal(
        mongoTransient.hasErrorLabel("TransientTransactionError"),
        true
      );
      assert.equal(isTransientTransactionError(mongoTransient), true);
    });

    test("M8.1-D27 writeAudit without session uses TX (no orphan tip split)", async () => {
      await wipe();
      const support = getM81CanaryReservationTestSupport();
      assert.ok(support?.writeAudit);
      const opId = `op-d27-notx-${Date.now()}`;
      const result = await support.writeAudit(
        {
          operationId: opId,
          action: "acquire_denied",
          outcome: "denied",
          reason: "boundary",
          actorAdminIdRedacted: "a",
        },
        {
          AuditModel: M81CanaryReservationAudit,
          ReservationModel: M81CanaryReservation,
          env: ENV,
          // intentionally no session
        }
      );
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.durability, "record_and_tip");
      assert.equal(result.auditDurable, true);
      assert.notEqual(result.durability, "incomplete_record_without_tip");
      const row = await M81CanaryReservationAudit.findOne({
        operationId: opId,
      }).lean();
      assert.ok(row);
      const tip = await tipDoc();
      assert.equal(Number(tip.tipSequence), Number(row.integritySequence));
      assert.equal(String(tip.tipDigest), String(row.recordDigest));
      await assertStrictChain();
    });

    test("M8.1-D27 app-owned retry on plain Error transient (driver skips)", async () => {
      await wipe();
      let appAttemptsSeen = [];
      let injectedOnce = false;
      const restore = installReservationMidTransactionFaultHookForTests(
        async ({ appAttempt }) => {
          appAttemptsSeen.push(appAttempt);
          if (!injectedOnce) {
            injectedOnce = true;
            // Plain Error — mongodb@6 withTransaction does NOT retry these;
            // D27 app-owned outer loop must restart a new session/TX.
            throw Object.assign(new Error("plain_synthetic_transient"), {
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
          reason: "app-retry",
          binding: binding(),
          env: ENV,
          operationId: `op-d27-app-retry-${Date.now()}`,
        });
      } finally {
        restore();
      }
      assert.equal(acq.ok, true, JSON.stringify(acq));
      assert.ok(
        appAttemptsSeen.length >= 2,
        `expected app-owned restart, seen=${JSON.stringify(appAttemptsSeen)}`
      );
      assert.equal(
        await M81CanaryReservationAudit.countDocuments({
          operationId: acq.operationId,
        }),
        1
      );
      await assertStrictChain();
    });

    test("M8.1-D27 driver-recognized MongoError transient retries in-callback", async () => {
      await wipe();
      let callbackAttempts = 0;
      const restore = installReservationMidTransactionFaultHookForTests(
        async ({ attempt, appAttempt }) => {
          if (appAttempt === 1 && attempt === 1) {
            callbackAttempts += 1;
            throw createTransientTransactionErrorForTests(
              "mongoerror_transient"
            );
          }
          callbackAttempts += 1;
        }
      );
      let acq;
      try {
        acq = await acquireCanaryReservation({
          actorAdminId: "holder",
          reason: "driver-retry",
          binding: binding(),
          env: ENV,
          operationId: `op-d27-driver-retry-${Date.now()}`,
        });
      } finally {
        restore();
      }
      assert.equal(acq.ok, true, JSON.stringify(acq));
      assert.ok(callbackAttempts >= 2);
      await assertStrictChain();
    });

    test("M8.1-D27 retry exhaustion is fail-closed and observable", async () => {
      await wipe();
      const restore = installReservationMidTransactionFaultHookForTests(
        async () => {
          throw Object.assign(new Error("always_transient"), {
            errorLabels: ["TransientTransactionError"],
            code: 112,
          });
        }
      );
      let acq;
      try {
        acq = await acquireCanaryReservation({
          actorAdminId: "holder",
          reason: "exhaust",
          binding: binding(),
          env: ENV,
          operationId: `op-d27-exhaust-${Date.now()}`,
        });
      } finally {
        restore();
      }
      assert.equal(acq.ok, false);
      assert.ok(
        acq.reason === "retry_exhausted" ||
          acq.reason === "reservation_store_error" ||
          /retry_exhausted|always_transient/i.test(
            String(acq.detail || acq.reason || "")
          ),
        JSON.stringify(acq)
      );
      assert.notEqual(acq.ok, true);
      assert.equal(
        await M81CanaryReservationAudit.countDocuments({
          operationId: acq.operationId,
        }),
        0
      );
    });

    test("M8.1-D27 sequence collision reseals; opId collision terminal", async () => {
      await wipe();
      await acquireCanaryReservation({
        actorAdminId: "holder",
        reason: "hold",
        binding: binding(),
        env: ENV,
        operationId: `op-d27-hold-${Date.now()}`,
      });
      const opId = `op-d27-seq-${Date.now()}`;
      let seals = 0;
      const restore = installAuditAppendAfterSealHookForTests(
        async ({ operationId }) => {
          if (operationId !== opId) return;
          seals += 1;
          if (seals === 1) {
            const err = new Error(
              "E11000 duplicate key error index: slotKey_1_integritySequence_1_partial"
            );
            err.code = 11000;
            err.keyPattern = { slotKey: 1, integritySequence: 1 };
            throw err;
          }
        }
      );
      let denied;
      try {
        denied = await acquireCanaryReservation({
          actorAdminId: "d",
          reason: "deny",
          binding: binding({ evidenceFingerprint: "fp-seq" }),
          env: ENV,
          operationId: opId,
        });
      } finally {
        restore();
      }
      assert.equal(denied.ok, false);
      assert.equal(denied.reason, "slot_held");
      assert.ok(seals >= 2);
      assert.equal(
        await M81CanaryReservationAudit.countDocuments({ operationId: opId }),
        denied.auditDurable ? 1 : 0
      );

      // Conflicting fingerprint same opId
      const conflict = await acquireCanaryReservation({
        actorAdminId: "d",
        reason: "OTHER",
        binding: binding({ evidenceFingerprint: "fp-other" }),
        env: ENV,
        operationId: opId,
      });
      assert.equal(conflict.ok, false);
      assert.equal(
        await M81CanaryReservationAudit.countDocuments({ operationId: opId }),
        1
      );
      await assertStrictChain();
    });

    test("M8.1-D27 concurrent denials 16x50: durable appends, no fork", async () => {
      await wipe();
      const held = await acquireCanaryReservation({
        actorAdminId: "holder",
        reason: "hold",
        binding: binding(),
        env: ENV,
        operationId: `op-d27-c-hold-${Date.now()}`,
      });
      assert.equal(held.ok, true);
      const results = [];
      const rounds = Math.ceil(DENY_TOTAL / WORKERS);
      for (let round = 0; round < rounds; round++) {
        const batch = Math.min(WORKERS, DENY_TOTAL - results.length);
        const barrier = createBarrier(batch);
        const batchResults = await Promise.all(
          Array.from({ length: batch }, async (_, i) => {
            const n = results.length + i;
            await barrier();
            return acquireCanaryReservation({
              actorAdminId: `d-${n}`,
              reason: `d-${n}`,
              binding: binding({ evidenceFingerprint: `fp-${n}` }),
              env: ENV,
              operationId: `op-d27-deny-${Date.now()}-${n}`,
            });
          })
        );
        results.push(...batchResults);
      }
      const durable = results.filter((r) => r.auditDurable === true);
      assert.ok(results.every((r) => r.ok === false));
      assert.ok(durable.length >= Math.floor(results.length * 0.9));
      const slot = await M81CanaryReservation.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
      })
        .select("+ownerToken")
        .lean();
      assert.equal(slot.ownerToken, held.ownerToken);
      assert.equal(slot.fencingGeneration, held.fencingGeneration);
      const chain = await assertStrictChain();
      console.log(
        JSON.stringify({
          d27Concurrent: {
            workers: WORKERS,
            requested: results.length,
            durable: durable.length,
            chainRecords: chain.audits.length,
          },
        })
      );
    });

    test("M8.1-D27 release vs denied acquires — no starvation", async () => {
      await wipe();
      const held = await acquireCanaryReservation({
        actorAdminId: "holder",
        reason: "hold",
        binding: binding(),
        env: ENV,
        operationId: `op-d27-rel-hold-${Date.now()}`,
      });
      const barrier = createBarrier(WORKERS + 1);
      const [rel] = await Promise.all([
        (async () => {
          await barrier();
          return releaseCanaryReservation({
            ownerToken: held.ownerToken,
            fencingGeneration: held.fencingGeneration,
            actorAdminId: "holder",
            reason: "release",
            env: ENV,
            operationId: `op-d27-rel-${Date.now()}`,
          });
        })(),
        ...Array.from({ length: WORKERS }, (_, i) =>
          (async () => {
            await barrier();
            return acquireCanaryReservation({
              actorAdminId: `x-${i}`,
              reason: `x-${i}`,
              binding: binding({ evidenceFingerprint: `fp-x-${i}` }),
              env: ENV,
              operationId: `op-d27-rel-deny-${Date.now()}-${i}`,
            });
          })()
        ),
      ]);
      assert.equal(rel.ok, true, JSON.stringify(rel));
      await assertStrictChain();
    });

    if (MULTI_NODE) {
      test("M8.1-D27 stepdown + ack-loss indeterminate classifications", async () => {
        await wipe();
        const held = await acquireCanaryReservation({
          actorAdminId: "holder",
          reason: "hold",
          binding: binding(),
          env: ENV,
          operationId: `op-d27-sd-hold-${Date.now()}`,
        });
        const opId = `op-d27-sd-${Date.now()}`;
        const restore = installReservationMidTransactionFaultHookForTests(
          async ({ attempt }) => {
            if (attempt === 1) {
              await stepDownPrimary();
              throw createTransientTransactionErrorForTests("PrimarySteppedDown", {
                code: 189,
              });
            }
          }
        );
        let denied;
        try {
          denied = await acquireCanaryReservation({
            actorAdminId: "deny",
            reason: "sd",
            binding: binding({ evidenceFingerprint: "fp-sd" }),
            env: ENV,
            operationId: opId,
          });
        } finally {
          restore();
        }
        await waitPrimary(90000);
        await reconnect();
        assert.equal(denied.ok, false);
        if (denied.indeterminateAudit || denied.auditWriteFailed) {
          await reconcileCanaryReservationSlot({
            operationId: opId,
            env: ENV,
            verifyAuditIntegrity: true,
          });
        }

        const opAck = `op-d27-ack-${Date.now()}`;
        const restoreAck = installReservationPostCommitAckLossHookForTests(
          () => {
            const err = new Error("MongoNetworkTimeoutError");
            err.name = "MongoNetworkTimeoutError";
            err.errorLabels = ["UnknownTransactionCommitResult"];
            throw err;
          }
        );
        let ackDenied;
        try {
          ackDenied = await acquireCanaryReservation({
            actorAdminId: "ack",
            reason: "ack",
            binding: binding({ evidenceFingerprint: "fp-ack" }),
            env: ENV,
            operationId: opAck,
          });
        } finally {
          restoreAck();
        }
        assert.equal(ackDenied.ok, false);
        if (
          ackDenied.indeterminateAudit ||
          ackDenied.indeterminate ||
          ackDenied.auditWriteFailed
        ) {
          const rec = await reconcileCanaryReservationSlot({
            operationId: opAck,
            env: ENV,
            verifyAuditIntegrity: true,
          });
          assert.notEqual(rec.mutationAssessment, "committed_current");
        }
        const slot = await M81CanaryReservation.findOne({
          slotKey: M81_CANARY_SLOT_KEY,
        })
          .select("+ownerToken")
          .lean();
        assert.equal(slot.ownerToken, held.ownerToken);
        await assertStrictChain();
        console.log(
          JSON.stringify({
            d27StepdownAck: {
              stepdownDurable: denied.auditDurable === true,
              ackIndeterminate:
                ackDenied.indeterminate === true ||
                ackDenied.indeterminateAudit === true,
            },
          })
        );
      });
    } else {
      test(
        "M8.1-D27 multi-node stepdown/ack (skipped)",
        { skip: true },
        () => {}
      );
    }
  }
}
