/**
 * M8.1-D17 multi-node / TX failover integration (opt-in).
 *
 *   M81_D17_RESERVATION_INTEGRATION=1 \
 *   M81_D17_MONGODB_URI=mongodb://127.0.0.1:27040,127.0.0.1:27041,127.0.0.1:27042/otodial-m81d17?replicaSet=rsD17 \
 *   M81_D17_MULTI_NODE=1 \
 *     node --test test/m81CanaryReservation.m81d17.integration.test.js
 *
 * Prefer disposable local 3-member RS only. Skips by default. Never Atlas/production.
 */
import assert from "node:assert/strict";
import { test, after } from "node:test";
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
  invalidateCanaryReservation,
  reconcileCanaryReservationSlot,
  buildReservationBinding,
  describeReservationAtomicitySupport,
  M81_RESERVATION_ATOMICITY_MODE,
  M81_RESERVATION_TRANSACTION_OPTIONS,
} from "../src/services/m81CanaryReservationService.js";
import {
  clearReservationTransactionSupportCache,
  probeReservationTransactionSupport,
  installReservationMidTransactionFaultHookForTests,
  installReservationPostCommitAckLossHookForTests,
} from "../src/services/m81CanaryReservationAtomicity.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

const URI = String(process.env.M81_D17_MONGODB_URI || "").trim();
const ENABLED =
  String(process.env.M81_D17_RESERVATION_INTEGRATION || "") === "1" &&
  Boolean(URI);
const MULTI_NODE = String(process.env.M81_D17_MULTI_NODE || "") === "1";
const TOPO_FILE = String(process.env.M81_D17_TOPOLOGY_FILE || "").trim();

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d17-int",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-d17",
    e164: "+15551110001",
    providerPhoneNumberId: "pn-d17",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d17",
    ownerUserId: "owner-d17",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d17",
    credentialStatus: "ready",
    credentialConnectionId: "cred-conn-1",
    inboundConnectionId: "cc-1",
    credentialConnectionEnvId: "cred-conn-1",
    deliveryEnabled: true,
    sharedInboundBindAllowed: false,
    ...overrides,
  });
}

const ENV = {
  M81_CANARY_RESERVATION_LEASE_MS: String(120 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(30 * 60 * 1000),
};

async function wipe() {
  await M81CanaryReservation.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  await M81CanaryReservationOperation.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  await M81CanaryReservationAudit.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
}

function loadTopology() {
  if (!TOPO_FILE || !existsSync(TOPO_FILE)) return null;
  try {
    return JSON.parse(readFileSync(TOPO_FILE, "utf8"));
  } catch {
    return null;
  }
}

async function stepDownPrimary({ force = true, secondaryCatchUpPeriodSecs = 0 } = {}) {
  const client = new MongoClient(URI, { serverSelectionTimeoutMS: 10000 });
  await client.connect();
  try {
    const hello = await client.db("admin").command({ hello: 1 });
    if (!(hello.isWritablePrimary || hello.ismaster)) {
      return { ok: false, reason: "not_connected_to_primary", me: hello.me };
    }
    try {
      await client.db("admin").command({
        replSetStepDown: 30,
        force,
        secondaryCatchUpPeriodSecs,
      });
    } catch (err) {
      // Stepdown closes connections; treat as success signal.
      if (!/stepdown|interrupted|connection|closed|network/i.test(String(err?.message || err))) {
        throw err;
      }
    }
    return { ok: true, previousPrimary: hello.me };
  } finally {
    await client.close().catch(() => {});
  }
}

async function waitWritablePrimary(timeoutMs = 90000) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    const client = new MongoClient(URI, { serverSelectionTimeoutMS: 3000 });
    try {
      await client.connect();
      const hello = await client.db("admin").command({ hello: 1 });
      await client.close();
      if (hello.isWritablePrimary || hello.ismaster) {
        return hello.me || hello.primary || "primary";
      }
      last = hello;
    } catch (err) {
      last = err;
      try {
        await client.close();
      } catch {
        /* ignore */
      }
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`no writable primary: ${String(last?.message || last)}`);
}

if (!ENABLED) {
  test(
    "M8.1-D17 Mongo failover integration (skipped — set M81_D17_RESERVATION_INTEGRATION=1)",
    { skip: true },
    () => {}
  );
} else {
  const identity = describeMongoUriIdentity(URI, "M81_D17_MONGODB_URI");
  if (!identity.looksLocal) {
    test("M8.1-D17 refuses non-local Mongo URI", () => {
      assert.fail("Refusing non-local URI for D17 integration");
    });
  } else {
    after(async () => {
      await wipe().catch(() => {});
      await mongoose.disconnect().catch(() => {});
    });

    test("M8.1-D17 A: normal acquire/renew/release/invalidate + majority options", async () => {
      await mongoose.connect(URI, { serverSelectionTimeoutMS: 20000 });
      clearReservationTransactionSupportCache();
      const support = await probeReservationTransactionSupport({ force: true });
      assert.equal(support.ok, true);
      assert.equal(M81_RESERVATION_TRANSACTION_OPTIONS.writeConcern.w, "majority");
      const diag = await describeReservationAtomicitySupport({ force: true });
      assert.equal(diag.canaryExecutionAllowed, false);

      await wipe();
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-d17",
        reason: "d17-life",
        binding: binding(),
        env: ENV,
        operationId: "op-d17-life-acq",
      });
      assert.equal(acq.ok, true, acq.reason);
      assert.equal(acq.atomicMode, M81_RESERVATION_ATOMICITY_MODE.MONGO_TRANSACTION);

      const ren = await renewCanaryReservation({
        ownerToken: acq.ownerToken,
        fencingGeneration: acq.fencingGeneration,
        actorAdminId: "admin-d17",
        reason: "d17-renew",
        env: ENV,
        operationId: "op-d17-life-ren",
      });
      assert.equal(ren.ok, true);

      const rel = await releaseCanaryReservation({
        ownerToken: acq.ownerToken,
        fencingGeneration: acq.fencingGeneration,
        actorAdminId: "admin-d17",
        reason: "d17-rel",
        operationId: "op-d17-life-rel",
      });
      assert.equal(rel.ok, true);

      const acq2 = await acquireCanaryReservation({
        actorAdminId: "admin-d17",
        reason: "d17-life-2",
        binding: binding({ evidenceFingerprint: "fp-d17-int-2" }),
        env: ENV,
        operationId: "op-d17-life-acq2",
      });
      assert.equal(acq2.ok, true);
      const inv = await invalidateCanaryReservation({
        ownerToken: acq2.ownerToken,
        fencingGeneration: acq2.fencingGeneration,
        actorAdminId: "admin-d17",
        reason: "d17-inv",
        operationId: "op-d17-life-inv",
      });
      assert.equal(inv.ok, true);

      const audits = await M81CanaryReservationAudit.find({
        operationId: {
          $in: [
            "op-d17-life-acq",
            "op-d17-life-ren",
            "op-d17-life-rel",
            "op-d17-life-acq2",
            "op-d17-life-inv",
          ],
        },
      }).lean();
      assert.equal(audits.length, 5);
      assert.ok(audits.every((a) => a.outcome === "ok"));
      assert.ok(!JSON.stringify(audits).includes(acq.ownerToken));
    });

    test("M8.1-D17 F/H: post-commit ack-loss + same-op replay after recovery", async () => {
      await wipe();
      const opId = `op-d17-ack-${Date.now()}`;
      const restore = installReservationPostCommitAckLossHookForTests(() => {
        const err = new Error("simulated post-commit ack loss");
        err.name = "MongoNetworkTimeoutError";
        throw err;
      });
      let lost;
      try {
        lost = await acquireCanaryReservation({
          actorAdminId: "admin-d17",
          reason: "ack-loss",
          binding: binding(),
          env: ENV,
          operationId: opId,
        });
      } finally {
        restore();
      }
      assert.equal(lost.ok, false);
      assert.equal(lost.indeterminate, true);

      const slot = await M81CanaryReservation.findOne({ slotKey: M81_CANARY_SLOT_KEY })
        .select("+ownerToken")
        .lean();
      assert.equal(slot.status, "reserved");
      assert.equal(slot.lastSuccessfulOperationId, opId);

      const journal = await M81CanaryReservationOperation.findOne({
        operationId: opId,
      }).lean();
      const audit = await M81CanaryReservationAudit.findOne({
        operationId: opId,
      }).lean();
      assert.equal(journal.status, "committed_current");
      assert.equal(audit.outcome, "ok");

      const replay = await acquireCanaryReservation({
        actorAdminId: "admin-d17",
        reason: "ack-loss",
        binding: binding(),
        env: ENV,
        operationId: opId,
      });
      assert.equal(replay.ok, true);
      assert.equal(replay.idempotentReplay, true);
      assert.equal(replay.ownerToken, slot.ownerToken);
      assert.equal(replay.fencingGeneration, slot.fencingGeneration);

      // Exactly one audit for this operationId (no duplicate from replay).
      const auditCount = await M81CanaryReservationAudit.countDocuments({
        operationId: opId,
      });
      assert.equal(auditCount, 1);
    });

    test("M8.1-D17 E/M: mid-TX fault aborts; retry does not duplicate audit", async () => {
      await wipe();
      let fired = 0;
      const restore = installReservationMidTransactionFaultHookForTests(({ attempt }) => {
        fired += 1;
        if (attempt === 1) {
          const err = new Error("simulated write conflict");
          err.errorLabels = ["TransientTransactionError"];
          throw err;
        }
      });
      let result;
      try {
        result = await acquireCanaryReservation({
          actorAdminId: "admin-d17",
          reason: "mid-retry",
          binding: binding(),
          env: ENV,
          operationId: "op-d17-mid-retry",
        });
      } finally {
        restore();
      }
      // Driver may retry TransientTransactionError and succeed on attempt 2,
      // or surface failure if retries exhausted — either way no duplicate audits.
      const audits = await M81CanaryReservationAudit.countDocuments({
        operationId: "op-d17-mid-retry",
      });
      if (result.ok) {
        assert.equal(audits, 1);
        assert.ok(fired >= 1);
      } else {
        assert.ok(audits === 0 || audits === 1);
      }
    });

    test("M8.1-D17 I/K/N: conflicting op + stale fencing after concurrent reclaim", async () => {
      await wipe();
      const first = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "first",
        binding: binding(),
        env: ENV,
        operationId: "op-d17-first",
      });
      assert.equal(first.ok, true);
      await M81CanaryReservation.collection.updateOne(
        { slotKey: M81_CANARY_SLOT_KEY },
        [{ $set: { leaseExpiresAt: { $subtract: ["$$NOW", 60_000] } } }]
      );
      const reclaim = await acquireCanaryReservation({
        actorAdminId: "admin-b",
        reason: "reclaim",
        binding: binding({
          evidenceFingerprint: "fp-reclaim",
          applicationPhoneNumberId: "app-reclaim",
          ownerUserId: "owner-reclaim",
        }),
        env: ENV,
        operationId: "op-d17-reclaim",
      });
      assert.equal(reclaim.ok, true);
      assert.ok(reclaim.fencingGeneration > first.fencingGeneration);

      const stale = await renewCanaryReservation({
        ownerToken: first.ownerToken,
        fencingGeneration: first.fencingGeneration,
        actorAdminId: "admin-a",
        reason: "stale",
        env: ENV,
        operationId: "op-d17-stale",
      });
      assert.equal(stale.ok, false);

      const conflict = await acquireCanaryReservation({
        actorAdminId: "admin-b",
        reason: "DIFFERENT",
        binding: binding({ evidenceFingerprint: "fp-reclaim" }),
        env: ENV,
        operationId: "op-d17-reclaim",
      });
      assert.equal(conflict.ok, false);

      const dump = JSON.stringify({
        reclaim: reclaim.reservation,
        reconcile: await reconcileCanaryReservationSlot({
          operationId: "op-d17-reclaim",
        }),
      });
      assert.ok(!dump.includes(reclaim.ownerToken));
      assert.ok(!dump.includes(first.ownerToken));
    });

    test("M8.1-D17 L/O: journal/audit consistency + missing/duplicate audit classification", async () => {
      await wipe();
      const opId = "op-d17-audit-consistency";
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-d17",
        reason: "audit",
        binding: binding(),
        env: ENV,
        operationId: opId,
      });
      assert.equal(acq.ok, true);
      const journal = await M81CanaryReservationOperation.findOne({
        operationId: opId,
      }).lean();
      const audit = await M81CanaryReservationAudit.findOne({
        operationId: opId,
      }).lean();
      assert.equal(journal.auditWritten, true);
      assert.equal(audit.outcome, "ok");
      assert.equal(journal.ownerTokenCurrent ?? null, null);
      assert.ok(journal.ownerTokenHash);

      // Conflicting audit action vs journal → reconcile conflict.
      await M81CanaryReservationAudit.updateOne(
        { operationId: opId },
        { $set: { action: "renew" } }
      );
      const rec = await reconcileCanaryReservationSlot({ operationId: opId });
      assert.equal(rec.mutationAssessment, "operation_id_conflict");
      assert.equal(rec.journalAuditDivergence, "audit_action_mismatch");
      assert.equal(rec.leaseNotExtendedByReconcile, true);
    });

    if (!MULTI_NODE) {
      test(
        "M8.1-D17 B–D/G/J multi-node primary stepdown (skipped — M81_D17_MULTI_NODE!=1)",
        { skip: true },
        () => {}
      );
    } else {
      test("M8.1-D17 topology is multi-member replica set", () => {
        const topo = loadTopology();
        assert.ok(topo, "topology file required for multi-node coverage");
        assert.ok(Array.isArray(topo.ports) && topo.ports.length >= 3);
        assert.ok(Array.isArray(topo.members) && topo.members.length >= 3);
      });

      test("M8.1-D17 B/G/H: stepdown before commit + recovery + replay", async () => {
        await wipe();
        const opId = `op-d17-step-${Date.now()}`;
        let attempts = 0;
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
            actorAdminId: "admin-d17",
            reason: "stepdown-before-commit",
            binding: binding(),
            env: ENV,
            operationId: opId,
          });
        } finally {
          restore();
        }
        await waitWritablePrimary(90000);
        // Reconnect mongoose after election.
        if (mongoose.connection.readyState !== 1) {
          await mongoose.connect(URI, { serverSelectionTimeoutMS: 20000 });
        }

        if (!result.ok) {
          // Election may exhaust retries; durable outcome must not leave a half-write.
          const slot = await M81CanaryReservation.findOne({
            slotKey: M81_CANARY_SLOT_KEY,
          }).lean();
          const journal = await M81CanaryReservationOperation.findOne({
            operationId: opId,
          }).lean();
          const audit = await M81CanaryReservationAudit.findOne({
            operationId: opId,
          }).lean();
          if (slot?.lastSuccessfulOperationId === opId) {
            assert.ok(journal);
            assert.ok(audit);
          } else {
            assert.ok(!journal || journal.status !== "committed_current");
          }
          // Safe same-op retry after election.
          const retry = await acquireCanaryReservation({
            actorAdminId: "admin-d17",
            reason: "stepdown-before-commit",
            binding: binding(),
            env: ENV,
            operationId: opId,
          });
          if (retry.ok) {
            assert.equal(retry.atomicMode, M81_RESERVATION_ATOMICITY_MODE.MONGO_TRANSACTION);
          }
        } else {
          assert.ok(attempts >= 1);
          assert.equal(result.ok, true);
          const replay = await acquireCanaryReservation({
            actorAdminId: "admin-d17",
            reason: "stepdown-before-commit",
            binding: binding(),
            env: ENV,
            operationId: opId,
          });
          assert.equal(replay.ok, true);
          assert.equal(replay.idempotentReplay, true);
        }
      });

      test("M8.1-D17 D: stepdown immediately after successful commit", async () => {
        await wipe();
        const opId = `op-d17-after-${Date.now()}`;
        const acq = await acquireCanaryReservation({
          actorAdminId: "admin-d17",
          reason: "after-commit-step",
          binding: binding(),
          env: ENV,
          operationId: opId,
        });
        assert.equal(acq.ok, true);
        await stepDownPrimary({ force: true });
        await waitWritablePrimary(90000);
        if (mongoose.connection.readyState !== 1) {
          await mongoose.connect(URI, { serverSelectionTimeoutMS: 20000 });
        }
        const replay = await acquireCanaryReservation({
          actorAdminId: "admin-d17",
          reason: "after-commit-step",
          binding: binding(),
          env: ENV,
          operationId: opId,
        });
        assert.equal(replay.ok, true);
        assert.equal(replay.idempotentReplay, true);
        assert.equal(replay.ownerToken, acq.ownerToken);
        assert.equal(replay.fencingGeneration, acq.fencingGeneration);
      });

      test("M8.1-D17 J: concurrent reclaim during/after election", async () => {
        await wipe();
        const seed = await acquireCanaryReservation({
          actorAdminId: "admin-seed",
          reason: "seed",
          binding: binding(),
          env: ENV,
          operationId: `op-d17-seed-${Date.now()}`,
        });
        assert.equal(seed.ok, true);
        await M81CanaryReservation.collection.updateOne(
          { slotKey: M81_CANARY_SLOT_KEY },
          [{ $set: { leaseExpiresAt: { $subtract: ["$$NOW", 60_000] } } }]
        );
        await stepDownPrimary({ force: true });
        await waitWritablePrimary(90000);
        if (mongoose.connection.readyState !== 1) {
          await mongoose.connect(URI, { serverSelectionTimeoutMS: 20000 });
        }
        const results = await Promise.all(
          Array.from({ length: 4 }, (_, i) =>
            acquireCanaryReservation({
              actorAdminId: `admin-${i}`,
              reason: `elect-reclaim-${i}`,
              binding: binding({
                evidenceFingerprint: `fp-elect-${i}`,
                applicationPhoneNumberId: `app-${i}`,
                ownerUserId: `owner-${i}`,
              }),
              env: ENV,
              operationId: `op-d17-elect-${Date.now()}-${i}`,
            })
          )
        );
        const wins = results.filter((r) => r.ok);
        assert.equal(wins.length, 1);
        assert.ok(wins[0].fencingGeneration > seed.fencingGeneration);
      });
    }
  }
}
