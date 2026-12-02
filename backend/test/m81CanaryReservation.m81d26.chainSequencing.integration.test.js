/**
 * M8.1-D26: Audit chain sequencing, fork prevention, concurrent append correctness.
 *
 * Opt-in via D17 multi-node runner (preferred) or:
 *   M81_D26_RESERVATION_INTEGRATION=1 M81_D17_MONGODB_URI=... M81_D17_MULTI_NODE=1 \
 *     node --test test/m81CanaryReservation.m81d26.chainSequencing.integration.test.js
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
  installAuditAppendAfterSealHookForTests,
} from "../src/services/m81CanaryReservationService.js";
import {
  ensureAuditChainTipIndexes,
} from "../src/services/m81CanaryReservationAuditIntegrity.js";
import {
  clearReservationTransactionSupportCache,
  installReservationMidTransactionFaultHookForTests,
  installReservationPostCommitAckLossHookForTests,
} from "../src/services/m81CanaryReservationAtomicity.js";
import { buildAuditCheckpointCandidate } from "../src/services/m81CanaryReservationAuditCheckpoint.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

const URI = String(
  process.env.M81_D26_MONGODB_URI ||
    process.env.M81_D25_MONGODB_URI ||
    process.env.M81_D17_MONGODB_URI ||
    ""
).trim();
const ENABLED =
  (String(process.env.M81_D26_RESERVATION_INTEGRATION || "") === "1" ||
    String(process.env.M81_D17_RESERVATION_INTEGRATION || "") === "1") &&
  Boolean(URI) &&
  String(process.env.M81_D26_ENABLED || "1") === "1";
const MULTI_NODE = String(process.env.M81_D17_MULTI_NODE || "") === "1";
const WORKERS = Math.max(
  16,
  Number(process.env.M81_D26_WORKER_COUNT || 16) || 16
);
const DENY_TOTAL = Math.max(
  50,
  Number(process.env.M81_D26_DENY_TOTAL || 50) || 50
);

const INTEGRITY_KEY =
  process.env.M81_RESERVATION_AUDIT_INTEGRITY_KEY ||
  "d26-disposable-integrity-key-32c!";

const ENV = {
  NODE_ENV: "test",
  M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: INTEGRITY_KEY,
  M81_CANARY_RESERVATION_LEASE_MS: String(120 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(30 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d26",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

const V1 = "d26-integrity-v1-material-32chars!!";
const V2 = "d26-integrity-v2-material-32chars!!";

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d26",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-d26",
    e164: "+15551110260",
    providerPhoneNumberId: "pn-d26",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d26",
    ownerUserId: "owner-d26",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d26",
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
  assert.equal(new Set(seqs).size, seqs.length, "fork: duplicate sequences");
  for (let i = 0; i < seqs.length; i++) {
    assert.equal(seqs[i], i + 1, `gap/reorder at index ${i}`);
  }
  for (let i = 1; i < audits.length; i++) {
    assert.equal(
      String(audits[i].prevRecordDigest || ""),
      String(audits[i - 1].recordDigest || ""),
      `prevDigest mismatch at seq ${seqs[i]}`
    );
  }
  const tip = await tipDoc();
  if (audits.length) {
    const last = audits[audits.length - 1];
    assert.ok(tip, "tip missing");
    assert.equal(Number(tip.tipSequence), Number(last.integritySequence));
    assert.equal(String(tip.tipDigest), String(last.recordDigest));
  }
  const integrity = await verifyReservationAuditIntegrity({
    AuditModel: M81CanaryReservationAudit,
    ReservationModel: M81CanaryReservation,
    env: ENV,
  });
  assert.equal(
    integrity.trusted,
    true,
    JSON.stringify(integrity.findings || [])
  );
  return {
    audits,
    tip,
    integrity,
    metrics: {
      records: audits.length,
      maxSequence: seqs.length ? Math.max(...seqs) : 0,
      gaps: 0,
      forks: 0,
      digestFailures: 0,
      tipMismatches: 0,
    },
  };
}

async function stepDownPrimary() {
  const client = new MongoClient(URI, { serverSelectionTimeoutMS: 10000 });
  await client.connect();
  try {
    const hello = await client.db("admin").command({ hello: 1 });
    if (!(hello.isWritablePrimary || hello.ismaster)) {
      return { ok: false, reason: "not_primary" };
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
    return { ok: true, previousPrimary: hello.me };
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
      if (hello.isWritablePrimary || hello.ismaster) {
        return { primary: hello.me || hello.primary };
      }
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
  test("M8.1-D26 chain sequencing suite (skipped)", { skip: true }, () => {});
} else {
  const identity = describeMongoUriIdentity(URI, "M81_D26_MONGODB_URI");
  if (!identity.looksLocal) {
    test("M8.1-D26 refuses non-local Mongo", () => assert.fail("non-local"));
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

    test("M8.1-D26 verifier fails closed on gap / broken prev / tip mismatch / bad digest", async () => {
      await wipe();
      const held = await acquireCanaryReservation({
        actorAdminId: "holder",
        reason: "seed",
        binding: binding(),
        env: ENV,
        operationId: `op-d26-seed-${Date.now()}`,
      });
      assert.equal(held.ok, true);
      const good = await assertStrictChain();
      assert.ok(good.metrics.records >= 1);

      // Tip mismatch
      await mongoose.connection.db
        .collection("m81_canary_reservation_audit_chain_tips")
        .updateOne(
          { slotKey: M81_CANARY_SLOT_KEY },
          { $set: { tipDigest: "0".repeat(64), tipSequence: 999 } }
        );
      let v = await verifyReservationAuditIntegrity({
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env: ENV,
      });
      assert.equal(v.trusted, false);
      assert.ok(
        v.findings.some(
          (f) =>
            f.includes("tip_digest") ||
            f.includes("tip_sequence") ||
            f.includes("audit_chain_tip")
        )
      );

      // Restore tip then break prev link on last row
      const last = good.audits[good.audits.length - 1];
      await mongoose.connection.db
        .collection("m81_canary_reservation_audit_chain_tips")
        .updateOne(
          { slotKey: M81_CANARY_SLOT_KEY },
          {
            $set: {
              tipDigest: last.recordDigest,
              tipSequence: last.integritySequence,
            },
          }
        );
      await M81CanaryReservationAudit.updateOne(
        { _id: last._id },
        { $set: { prevRecordDigest: "f".repeat(64) } }
      );
      v = await verifyReservationAuditIntegrity({
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env: ENV,
      });
      assert.equal(v.trusted, false);
      assert.ok(
        v.findings.some(
          (f) =>
            f.includes("broken_prev") ||
            f.includes("digest_mismatch") ||
            f.includes("verification_failed")
        )
      );

      // Corrupt record digest
      await wipe();
      const a2 = await acquireCanaryReservation({
        actorAdminId: "holder",
        reason: "seed2",
        binding: binding(),
        env: ENV,
        operationId: `op-d26-seed2-${Date.now()}`,
      });
      assert.equal(a2.ok, true);
      const row = await M81CanaryReservationAudit.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
      }).lean();
      await M81CanaryReservationAudit.updateOne(
        { _id: row._id },
        { $set: { recordDigest: "a".repeat(64) } }
      );
      v = await verifyReservationAuditIntegrity({
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env: ENV,
      });
      assert.equal(v.trusted, false);
      assert.ok(v.findings.some((f) => f.includes("digest_mismatch")));
    });

    test("M8.1-D26 denial-audit outer retry reseals after injected conflict", async () => {
      await wipe();
      const held = await acquireCanaryReservation({
        actorAdminId: "holder",
        reason: "hold",
        binding: binding(),
        env: ENV,
        operationId: `op-d26-reseal-hold-${Date.now()}`,
      });
      assert.equal(held.ok, true);
      const opId = `op-d26-reseal-${Date.now()}`;
      const sealSnaps = [];
      const restoreSeal = installAuditAppendAfterSealHookForTests(
        async ({ integritySequence, prevRecordDigest, operationId }) => {
          if (operationId !== opId) return;
          sealSnaps.push({ integritySequence, prevRecordDigest, operationId });
          if (sealSnaps.length === 1) {
            // Simulate integritySequence collision inside the independent denial TX.
            const err = new Error(
              "E11000 duplicate key error collection: audit index: slotKey_1_integritySequence_1_partial dup key"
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
          actorAdminId: "reseal",
          reason: "reseal",
          binding: binding({ evidenceFingerprint: "fp-reseal" }),
          env: ENV,
          operationId: opId,
        });
      } finally {
        restoreSeal();
      }
      assert.equal(denied.ok, false, JSON.stringify(denied));
      assert.equal(denied.reason, "slot_held");
      assert.ok(
        sealSnaps.length >= 2,
        `expected reseal after conflict, seals=${sealSnaps.length}`
      );
      assert.equal(sealSnaps[0].operationId, opId);
      assert.equal(sealSnaps[1].operationId, opId);
      // Same logical denial; chain fields recomputed on retry (may match if peer
      // did not advance, but must never commit two rows for one opId).
      assert.equal(
        await M81CanaryReservationAudit.countDocuments({ operationId: opId }),
        denied.auditDurable === true ? 1 : 0
      );
      if (denied.auditDurable) {
        await assertStrictChain();
      } else {
        // Fail closed: non-durable denial must not leave orphaned sealed rows.
        assert.equal(
          await M81CanaryReservationAudit.countDocuments({ operationId: opId }),
          0
        );
      }
    });

    test("M8.1-D26 competing N+1 denials serialize without fork", async () => {
      await wipe();
      const held = await acquireCanaryReservation({
        actorAdminId: "holder",
        reason: "hold",
        binding: binding(),
        env: ENV,
        operationId: `op-d26-comp-hold-${Date.now()}`,
      });
      assert.equal(held.ok, true);
      const sealByOp = new Map();
      const restoreSeal = installAuditAppendAfterSealHookForTests(
        async ({ integritySequence, prevRecordDigest, operationId }) => {
          const list = sealByOp.get(operationId) || [];
          list.push({ integritySequence, prevRecordDigest });
          sealByOp.set(operationId, list);
        }
      );
      const barrier = createBarrier(8);
      let results;
      try {
        results = await Promise.all(
          Array.from({ length: 8 }, async (_, i) => {
            await barrier();
            return acquireCanaryReservation({
              actorAdminId: `c-${i}`,
              reason: `c-${i}`,
              binding: binding({ evidenceFingerprint: `fp-c-${i}` }),
              env: ENV,
              operationId: `op-d26-comp-${Date.now()}-${i}`,
            });
          })
        );
      } finally {
        restoreSeal();
      }
      assert.ok(results.every((r) => r.ok === false && r.reason === "slot_held"));
      const chain = await assertStrictChain();
      // Any op that sealed more than once must show progression (reseal), not reuse.
      for (const [, snaps] of sealByOp) {
        if (snaps.length < 2) continue;
        assert.ok(
          snaps[snaps.length - 1].integritySequence >
            snaps[0].integritySequence ||
            snaps[snaps.length - 1].prevRecordDigest !== snaps[0].prevRecordDigest
        );
      }
      assert.ok(chain.metrics.records >= 9);
    });

    test("M8.1-D26 concurrent denials: >=16 workers, >=50 ops, no fork/gap", async () => {
      await wipe();
      const held = await acquireCanaryReservation({
        actorAdminId: "holder",
        reason: "hold",
        binding: binding(),
        env: ENV,
        operationId: `op-d26-hold-${Date.now()}`,
      });
      assert.equal(held.ok, true);
      const genBefore = held.fencingGeneration;
      const ownerBefore = held.ownerToken;

      const rounds = Math.ceil(DENY_TOTAL / WORKERS);
      const results = [];
      for (let round = 0; round < rounds; round++) {
        const batch = Math.min(WORKERS, DENY_TOTAL - results.length);
        const barrier = createBarrier(batch);
        const batchResults = await Promise.all(
          Array.from({ length: batch }, async (_, i) => {
            const n = results.length + i;
            await barrier();
            return acquireCanaryReservation({
              actorAdminId: `deny-${n}`,
              reason: `deny-${n}`,
              binding: binding({
                evidenceFingerprint: `fp-d26-${n}`,
                applicationPhoneNumberId: `app-d26-${n}`,
              }),
              env: ENV,
              operationId: `op-d26-deny-${Date.now()}-${n}`,
            });
          })
        );
        results.push(...batchResults);
      }

      assert.ok(results.length >= DENY_TOTAL);
      assert.ok(results.every((r) => r.ok === false && r.reason === "slot_held"));
      const durable = results.filter((r) => r.auditDurable === true);
      assert.ok(
        durable.length >= Math.floor(results.length * 0.9),
        `too many non-durable denials: ${durable.length}/${results.length}`
      );

      const slot = await M81CanaryReservation.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
      })
        .select("+ownerToken")
        .lean();
      assert.equal(slot.ownerToken, ownerBefore);
      assert.equal(slot.fencingGeneration, genBefore);

      const denied = await M81CanaryReservationAudit.countDocuments({
        slotKey: M81_CANARY_SLOT_KEY,
        action: "acquire_denied",
        outcome: "denied",
      });
      assert.ok(denied >= durable.length);
      const chain = await assertStrictChain();
      console.log(
        JSON.stringify({
          d26ConcurrentDenials: {
            workers: WORKERS,
            requested: results.length,
            durable: durable.length,
            deniedAuditRows: denied,
            chainRecords: chain.metrics.records,
            maxSequence: chain.metrics.maxSequence,
          },
        })
      );
    });

    test("M8.1-D26 identical replay vs conflicting fingerprint", async () => {
      await wipe();
      await acquireCanaryReservation({
        actorAdminId: "holder",
        reason: "hold",
        binding: binding(),
        env: ENV,
        operationId: `op-d26-hold2-${Date.now()}`,
      });
      const opId = `op-d26-replay-${Date.now()}`;
      const first = await acquireCanaryReservation({
        actorAdminId: "a",
        reason: "same",
        binding: binding({ evidenceFingerprint: "fp-same" }),
        env: ENV,
        operationId: opId,
      });
      assert.equal(first.ok, false);
      const replay = await acquireCanaryReservation({
        actorAdminId: "a",
        reason: "same",
        binding: binding({ evidenceFingerprint: "fp-same" }),
        env: ENV,
        operationId: opId,
      });
      assert.equal(replay.ok, false);
      const conflict = await acquireCanaryReservation({
        actorAdminId: "a",
        reason: "DIFFERENT",
        binding: binding({ evidenceFingerprint: "fp-other" }),
        env: ENV,
        operationId: opId,
      });
      assert.equal(conflict.ok, false);
      const rows = await M81CanaryReservationAudit.find({
        operationId: opId,
      }).lean();
      assert.equal(rows.length, 1);
      await assertStrictChain();
    });

    test("M8.1-D26 release vs concurrent denied acquires", async () => {
      await wipe();
      const held = await acquireCanaryReservation({
        actorAdminId: "holder",
        reason: "hold",
        binding: binding(),
        env: ENV,
        operationId: `op-d26-rel-hold-${Date.now()}`,
      });
      const barrier = createBarrier(WORKERS + 1);
      const [rel, ...denies] = await Promise.all([
        (async () => {
          await barrier();
          return releaseCanaryReservation({
            ownerToken: held.ownerToken,
            fencingGeneration: held.fencingGeneration,
            actorAdminId: "holder",
            reason: "release",
            env: ENV,
            operationId: `op-d26-rel-${Date.now()}`,
          });
        })(),
        ...Array.from({ length: WORKERS }, (_, i) =>
          (async () => {
            await barrier();
            return acquireCanaryReservation({
              actorAdminId: `d-${i}`,
              reason: `d-${i}`,
              binding: binding({ evidenceFingerprint: `fp-rel-${i}` }),
              env: ENV,
              operationId: `op-d26-rel-deny-${Date.now()}-${i}`,
            });
          })()
        ),
      ]);
      assert.equal(rel.ok, true, JSON.stringify(rel));
      assert.ok(denies.every((d) => d.ok === false || d.ok === true));
      await assertStrictChain();
    });

    test("M8.1-D26 mixed-key concurrent denials remain one valid chain", async () => {
      await wipe();
      const envV1 = {
        ...ENV,
        M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: JSON.stringify([
          { id: "v1", key: V1 },
          { id: "v2", key: V2 },
        ]),
        M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: "v1",
      };
      delete envV1.M81_RESERVATION_AUDIT_INTEGRITY_KEY;
      const held = await acquireCanaryReservation({
        actorAdminId: "holder",
        reason: "hold",
        binding: binding(),
        env: envV1,
        operationId: `op-d26-mk-hold-${Date.now()}`,
      });
      assert.equal(held.ok, true);
      const envV2 = {
        ...envV1,
        M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: "v2",
      };
      const barrier = createBarrier(12);
      const results = await Promise.all(
        Array.from({ length: 12 }, async (_, i) => {
          await barrier();
          return acquireCanaryReservation({
            actorAdminId: `mk-${i}`,
            reason: `mk-${i}`,
            binding: binding({ evidenceFingerprint: `fp-mk-${i}` }),
            env: i % 2 === 0 ? envV1 : envV2,
            operationId: `op-d26-mk-${Date.now()}-${i}`,
          });
        })
      );
      assert.ok(results.every((r) => r.ok === false));
      const rows = await M81CanaryReservationAudit.find({
        slotKey: M81_CANARY_SLOT_KEY,
      }).lean();
      for (const row of rows) {
        if (!row.recordDigest) continue;
        assert.ok(row.integrityKeyId === "v1" || row.integrityKeyId === "v2");
      }
      const integrity = await verifyReservationAuditIntegrity({
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env: envV2,
      });
      assert.equal(integrity.trusted, true, JSON.stringify(integrity.findings));

      // Missing historical key → fail closed
      const envMissing = {
        ...ENV,
        M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: JSON.stringify([
          { id: "v2", key: V2 },
        ]),
        M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: "v2",
      };
      delete envMissing.M81_RESERVATION_AUDIT_INTEGRITY_KEY;
      const missing = await verifyReservationAuditIntegrity({
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env: envMissing,
      });
      assert.equal(missing.trusted, false);
    });

    test("M8.1-D26 checkpoint export during concurrent append", async () => {
      await wipe();
      const held = await acquireCanaryReservation({
        actorAdminId: "holder",
        reason: "hold",
        binding: binding(),
        env: ENV,
        operationId: `op-d26-cp-hold-${Date.now()}`,
      });
      assert.equal(held.ok, true);
      const barrier = createBarrier(WORKERS);
      const denyPromise = Promise.all(
        Array.from({ length: WORKERS }, async (_, i) => {
          await barrier();
          return acquireCanaryReservation({
            actorAdminId: `cp-${i}`,
            reason: `cp-${i}`,
            binding: binding({ evidenceFingerprint: `fp-cp-${i}` }),
            env: ENV,
            operationId: `op-d26-cp-deny-${Date.now()}-${i}`,
          });
        })
      );
      // Race a checkpoint mid-flight
      const midCp = await buildAuditCheckpointCandidate({
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env: ENV,
        environmentIdentity: "local_disposable",
        databaseScope: {
          hostRedacted: identity.hostRedacted,
          databaseName: identity.databaseName,
          topology: MULTI_NODE
            ? "three-member-replica-set"
            : "single-node-replica-set",
        },
      });
      assert.ok(
        midCp.ok === true ||
          midCp.reason === "concurrent_chain_mutation_during_export" ||
          midCp.reason === "local_chain_not_trusted" ||
          midCp.reason === "audit_chain_empty",
        JSON.stringify(midCp)
      );
      await denyPromise;
      const finalCp = await buildAuditCheckpointCandidate({
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env: ENV,
        environmentIdentity: "local_disposable",
        databaseScope: {
          hostRedacted: identity.hostRedacted,
          databaseName: identity.databaseName,
        },
      });
      assert.equal(finalCp.ok, true, JSON.stringify(finalCp));
      await assertStrictChain();
    });

    if (MULTI_NODE) {
      test("M8.1-D26 denial append during stepdown + ack-loss indeterminate", async () => {
        await wipe();
        const held = await acquireCanaryReservation({
          actorAdminId: "holder",
          reason: "hold",
          binding: binding(),
          env: ENV,
          operationId: `op-d26-sd-hold-${Date.now()}`,
        });
        assert.equal(held.ok, true);
        const opId = `op-d26-sd-deny-${Date.now()}`;
        const restoreFault = installReservationMidTransactionFaultHookForTests(
          async ({ attempt }) => {
            if (attempt === 1) {
              await stepDownPrimary();
              const err = Object.assign(new Error("PrimarySteppedDown"), {
                code: 189,
                errorLabels: ["TransientTransactionError"],
              });
              throw err;
            }
          }
        );
        let denied;
        try {
          denied = await acquireCanaryReservation({
            actorAdminId: "deny",
            reason: "during-stepdown",
            binding: binding({ evidenceFingerprint: "fp-sd" }),
            env: ENV,
            operationId: opId,
          });
        } finally {
          restoreFault();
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

        // Ack-loss on a later denial: commit may succeed while client sees timeout.
        const opAck = `op-d26-ack-${Date.now()}`;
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
            reason: "ack-loss",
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
          assert.ok(rec);
          assert.notEqual(rec.mutationAssessment, "committed_current");
        }

        const slot = await M81CanaryReservation.findOne({
          slotKey: M81_CANARY_SLOT_KEY,
        })
          .select("+ownerToken")
          .lean();
        assert.equal(slot.ownerToken, held.ownerToken);
        assert.equal(slot.fencingGeneration, held.fencingGeneration);
        await assertStrictChain();
        console.log(
          JSON.stringify({
            d26StepdownAck: {
              stepdownAuditDurable: denied.auditDurable === true,
              ackIndeterminate:
                ackDenied.indeterminateAudit === true ||
                ackDenied.indeterminate === true,
            },
          })
        );
      });

      test("M8.1-D26 high-contention denials across election", async () => {
        await wipe();
        const held = await acquireCanaryReservation({
          actorAdminId: "holder",
          reason: "hold",
          binding: binding(),
          env: ENV,
          operationId: `op-d26-el-hold-${Date.now()}`,
        });
        const barrier = createBarrier(WORKERS);
        const denyPromise = Promise.all(
          Array.from({ length: WORKERS }, async (_, i) => {
            await barrier();
            return acquireCanaryReservation({
              actorAdminId: `el-${i}`,
              reason: `el-${i}`,
              binding: binding({ evidenceFingerprint: `fp-el-${i}` }),
              env: ENV,
              operationId: `op-d26-el-deny-${Date.now()}-${i}`,
            });
          })
        );
        await stepDownPrimary();
        const results = await denyPromise;
        await waitPrimary(90000);
        await reconnect();
        assert.ok(results.every((r) => r.ok === false));
        const chain = await assertStrictChain();
        console.log(
          JSON.stringify({
            d26ElectionContention: {
              workers: WORKERS,
              chainRecords: chain.metrics.records,
              topology: "three-member-replica-set",
            },
          })
        );
      });
    } else {
      test(
        "M8.1-D26 multi-node stepdown/election (skipped — M81_D17_MULTI_NODE!=1)",
        { skip: true },
        () => {}
      );
    }
  }
}
