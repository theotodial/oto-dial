/**
 * M8.1-D19.1: Disposable Mongo audit integrity + raw-driver tamper regression.
 *
 *   M81_D191_RESERVATION_INTEGRATION=1 \
 *   M81_D191_MONGODB_URI=mongodb://127.0.0.1:27037/otodial-m81d191?replicaSet=rsD191 \
 *     node --test test/m81CanaryReservation.m81d191.mongoIntegrity.test.js
 *
 * Prefer disposable local RS only. Skips by default. Never Atlas/production.
 * Raw mutations use the native driver (bypass Mongoose append-only hooks).
 */
import assert from "node:assert/strict";
import { test, after } from "node:test";
import mongoose from "mongoose";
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
  verifyReservationAuditIntegrity,
  M81_RESERVATION_ATOMICITY_MODE,
} from "../src/services/m81CanaryReservationService.js";
import {
  computeAuditRecordDigest,
  sealAuditRecordForInsert,
  timingSafeEqualHex,
} from "../src/services/m81CanaryReservationAuditIntegrity.js";
import {
  clearReservationTransactionSupportCache,
  probeReservationTransactionSupport,
} from "../src/services/m81CanaryReservationAtomicity.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

const URI = String(process.env.M81_D191_MONGODB_URI || "").trim();
const ENABLED =
  String(process.env.M81_D191_RESERVATION_INTEGRATION || "") === "1" &&
  Boolean(URI);
const INTEGRITY_KEY =
  process.env.M81_RESERVATION_AUDIT_INTEGRITY_KEY ||
  "d191-disposable-integrity-key-32c!!";

function envBase(overrides = {}) {
  return {
    NODE_ENV: "test",
    M81_RESERVATION_TEST_SUPPORT: "1",
    M81_RESERVATION_DISPOSABLE_TEST: "1",
    M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
    M81_RESERVATION_AUDIT_INTEGRITY_KEY: INTEGRITY_KEY,
    M81_CANARY_RESERVATION_LEASE_MS: String(120 * 1000),
    M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(30 * 60 * 1000),
    M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d191",
    M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
    TELNYX_CONNECTION_ID: "cred-conn-1",
    TELNYX_INBOUND_CONNECTION_ID: "cc-1",
    TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
    TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND: "false",
    ...overrides,
  };
}

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d191",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-d191",
    e164: "+15551110191",
    providerPhoneNumberId: "pn-d191",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d191",
    ownerUserId: "owner-d191",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d191",
    credentialStatus: "ready",
    credentialConnectionId: "cred-conn-1",
    inboundConnectionId: "cc-1",
    credentialConnectionEnvId: "cred-conn-1",
    deliveryEnabled: true,
    sharedInboundBindAllowed: false,
    ...overrides,
  });
}

async function wipe() {
  await M81CanaryReservation.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  await M81CanaryReservationOperation.deleteMany({
    slotKey: M81_CANARY_SLOT_KEY,
  });
  // Destructive wipe allowed under disposable test flags for setup only.
  process.env.M81_AUDIT_ALLOW_DESTRUCTIVE_FOR_TESTS = "1";
  await M81CanaryReservationAudit.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  delete process.env.M81_AUDIT_ALLOW_DESTRUCTIVE_FOR_TESTS;
  if (mongoose.connection?.readyState === 1) {
    await mongoose.connection.db
      .collection("m81_canary_reservation_audit_chain_tips")
      .deleteMany({ slotKey: M81_CANARY_SLOT_KEY })
      .catch(() => {});
  }
}

function auditColl() {
  return mongoose.connection.db.collection(
    M81CanaryReservationAudit.collection.name
  );
}

async function seedChain() {
  const env = envBase();
  const a = await acquireCanaryReservation({
    actorAdminId: "admin-d191",
    reason: "d191-seed-acquire",
    binding: binding(),
    env,
    operationId: "op-d191-acq",
  });
  assert.equal(a.ok, true, a.reason);
  const r = await renewCanaryReservation({
    actorAdminId: "admin-d191",
    reason: "d191-seed-renew",
    ownerToken: a.ownerToken,
    fencingGeneration: a.fencingGeneration,
    env,
    operationId: "op-d191-renew",
  });
  assert.equal(r.ok, true, r.reason);
  const rel = await releaseCanaryReservation({
    actorAdminId: "admin-d191",
    reason: "d191-seed-release",
    ownerToken: a.ownerToken,
    fencingGeneration: a.fencingGeneration,
    env,
    operationId: "op-d191-rel",
  });
  assert.equal(rel.ok, true, rel.reason);
  return { a, r, rel, env };
}

async function verifyEnv(env) {
  return verifyReservationAuditIntegrity({
    AuditModel: M81CanaryReservationAudit,
    ReservationModel: M81CanaryReservation,
    slotKey: M81_CANARY_SLOT_KEY,
    env,
  });
}

if (!ENABLED) {
  test(
    "M8.1-D19.1 Mongo integrity (skipped — set M81_D191_RESERVATION_INTEGRATION=1)",
    { skip: true },
    () => {}
  );
} else {
  const identity = describeMongoUriIdentity(URI, "M81_D191_MONGODB_URI");
  if (!identity.looksLocal) {
    test("M8.1-D19.1 refuses non-local Mongo URI", () => {
      assert.fail("Refusing non-local URI for D19.1 integration");
    });
  } else {
    after(async () => {
      await wipe().catch(() => {});
      await mongoose.disconnect().catch(() => {});
    });

    test("M8.1-D19.1 topology + unique integritySequence index", async () => {
      await mongoose.connect(URI, { serverSelectionTimeoutMS: 20000 });
      clearReservationTransactionSupportCache();
      const support = await probeReservationTransactionSupport({ force: true });
      assert.equal(support.ok, true);
      assert.equal(support.transactionsSupported, true);
      // Drop legacy sparse unique index if present; sync partial unique.
      try {
        await auditColl().dropIndex("slotKey_1_integritySequence_1");
      } catch {
        /* absent is fine */
      }
      await M81CanaryReservationAudit.syncIndexes();
      const indexes = await auditColl().indexes();
      const seqIdx = indexes.find(
        (ix) =>
          ix.key &&
          ix.key.slotKey === 1 &&
          ix.key.integritySequence === 1 &&
          ix.unique === true
      );
      assert.ok(seqIdx, "expected unique (slotKey, integritySequence) index");
      assert.ok(
        seqIdx.partialFilterExpression || seqIdx.sparse,
        "expected partial or sparse sequence uniqueness"
      );
    });

    test("M8.1-D19.1 concurrent conflicting acquire — one mandatory audit winner", async () => {
      await wipe();
      const env = envBase();
      const results = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          acquireCanaryReservation({
            actorAdminId: `admin-${i}`,
            reason: `d191-conflict-${i}`,
            binding: binding({ evidenceFingerprint: `fp-${i}` }),
            env,
            operationId: `op-d191-c-${i}`,
          })
        )
      );
      const wins = results.filter((x) => x.ok);
      assert.equal(wins.length, 1, JSON.stringify(results.map((x) => x.reason)));
      assert.equal(
        wins[0].atomicMode,
        M81_RESERVATION_ATOMICITY_MODE.MONGO_TRANSACTION
      );
      const okAudits = await M81CanaryReservationAudit.find({
        slotKey: M81_CANARY_SLOT_KEY,
        outcome: "ok",
        action: { $in: ["acquire", "reclaim"] },
      }).lean();
      assert.equal(okAudits.length, 1);
      const v = await verifyEnv(env);
      assert.equal(v.trusted, true, JSON.stringify(v.findings));
      assert.equal(v.canaryExecutionAllowed, false);
      assert.equal(v.classification, "database_local_tamper_evidence");
    });

    test("M8.1-D19.1 concurrent denied audits + success chain remains contiguous", async () => {
      await wipe();
      const env = envBase();
      const first = await acquireCanaryReservation({
        actorAdminId: "admin-hold",
        reason: "hold-slot",
        binding: binding(),
        env,
        operationId: "op-d191-hold",
      });
      assert.equal(first.ok, true);
      const denials = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          acquireCanaryReservation({
            actorAdminId: `admin-d-${i}`,
            reason: `deny-${i}`,
            binding: binding({ evidenceFingerprint: `fp-d-${i}` }),
            env,
            operationId: `op-d191-deny-${i}`,
          })
        )
      );
      assert.ok(denials.every((d) => d.ok === false));
      const v = await verifyEnv(env);
      assert.equal(v.trusted, true, JSON.stringify(v.findings));
      const rows = await M81CanaryReservationAudit.find({
        slotKey: M81_CANARY_SLOT_KEY,
      })
        .sort({ integritySequence: 1 })
        .lean();
      assert.equal(rows[0].integritySequence, 1);
      for (let i = 1; i < rows.length; i += 1) {
        assert.equal(rows[i].integritySequence, i + 1);
        assert.equal(rows[i].prevRecordDigest, rows[i - 1].recordDigest);
      }
    });

    test("M8.1-D19.1 duplicate operation replay does not duplicate success audit", async () => {
      await wipe();
      const env = envBase();
      const a1 = await acquireCanaryReservation({
        actorAdminId: "admin-d191",
        reason: "replay-acq",
        binding: binding(),
        env,
        operationId: "op-d191-replay",
      });
      assert.equal(a1.ok, true);
      const a2 = await acquireCanaryReservation({
        actorAdminId: "admin-d191",
        reason: "replay-acq",
        binding: binding(),
        env,
        operationId: "op-d191-replay",
      });
      assert.equal(a2.ok, true);
      const audits = await M81CanaryReservationAudit.find({
        operationId: "op-d191-replay",
      }).lean();
      assert.equal(audits.length, 1);
      const v = await verifyEnv(env);
      assert.equal(v.trusted, true, JSON.stringify(v.findings));
    });

    test("M8.1-D19.1 conflicting fingerprint cannot reuse operationId", async () => {
      await wipe();
      const env = envBase();
      const a1 = await acquireCanaryReservation({
        actorAdminId: "admin-d191",
        reason: "fp-a",
        binding: binding({ evidenceFingerprint: "fp-a" }),
        env,
        operationId: "op-d191-fp",
      });
      assert.equal(a1.ok, true);
      await releaseCanaryReservation({
        actorAdminId: "admin-d191",
        reason: "fp-rel",
        ownerToken: a1.ownerToken,
        fencingGeneration: a1.fencingGeneration,
        env,
        operationId: "op-d191-fp-rel",
      });
      const a2 = await acquireCanaryReservation({
        actorAdminId: "admin-d191",
        reason: "fp-b",
        binding: binding({ evidenceFingerprint: "fp-b" }),
        env,
        operationId: "op-d191-fp",
      });
      assert.equal(a2.ok, false);
      assert.ok(
        /conflict|fingerprint|operation_id/i.test(
          String(a2.reason || a2.mutationAssessment || "")
        )
      );
    });

    test("M8.1-D19.1 raw-driver tamper matrix (bypass Mongoose hooks)", async () => {
      await wipe();
      const { env } = await seedChain();
      let v = await verifyEnv(env);
      assert.equal(v.trusted, true, JSON.stringify(v.findings));

      const coll = auditColl();
      const matrix = [];

      const snapshot = await coll
        .find({ slotKey: M81_CANARY_SLOT_KEY })
        .sort({ integritySequence: 1 })
        .toArray();
      assert.ok(snapshot.length >= 3);

      // Restore helper between cases
      const restore = async () => {
        await coll.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
        if (snapshot.length) await coll.insertMany(snapshot.map((d) => ({ ...d })));
      };

      const expectFail = async (label, mutate) => {
        await restore();
        await mutate();
        const result = await verifyEnv(env);
        matrix.push({
          case: label,
          trusted: result.trusted,
          findings: result.findings,
        });
        assert.equal(
          result.trusted,
          false,
          `${label} should not be trusted: ${JSON.stringify(result.findings)}`
        );
      };

      await expectFail("payload_reason_alter", async () => {
        await coll.updateOne(
          { operationId: "op-d191-acq" },
          { $set: { reason: "tampered-reason" } }
        );
      });
      await expectFail("actor_alter", async () => {
        await coll.updateOne(
          { operationId: "op-d191-acq" },
          { $set: { actorAdminIdRedacted: "evil-actor" } }
        );
      });
      await expectFail("generation_alter", async () => {
        await coll.updateOne(
          { operationId: "op-d191-acq" },
          { $set: { fencingGeneration: 999 } }
        );
      });
      await expectFail("operationId_alter", async () => {
        await coll.updateOne(
          { operationId: "op-d191-acq" },
          { $set: { operationId: "op-forged-id" } }
        );
      });
      await expectFail("digest_alter", async () => {
        await coll.updateOne(
          { operationId: "op-d191-acq" },
          { $set: { recordDigest: "a".repeat(64) } }
        );
      });
      await expectFail("prev_digest_alter", async () => {
        await coll.updateOne(
          { operationId: "op-d191-renew" },
          { $set: { prevRecordDigest: "b".repeat(64) } }
        );
      });
      await expectFail("middle_delete", async () => {
        await coll.deleteOne({ operationId: "op-d191-renew" });
      });
      await expectFail("tail_delete", async () => {
        await coll.deleteOne({ operationId: "op-d191-rel" });
      });
      await expectFail("reorder_sequences", async () => {
        // Swap via temporary sequence to avoid unique-index mid-update collisions.
        await coll.updateOne(
          { operationId: "op-d191-acq" },
          { $set: { integritySequence: 100 } }
        );
        await coll.updateOne(
          { operationId: "op-d191-rel" },
          { $set: { integritySequence: 1 } }
        );
        await coll.updateOne(
          { operationId: "op-d191-acq" },
          { $set: { integritySequence: 3 } }
        );
      });
      await expectFail("fabricated_record", async () => {
        await coll.insertOne({
          operationId: "op-fabricated",
          action: "acquire",
          outcome: "ok",
          reason: "fabricated",
          slotKey: M81_CANARY_SLOT_KEY,
          fencingGeneration: 1,
          integritySequence: 99,
          prevRecordDigest: "c".repeat(64),
          recordDigest: "d".repeat(64),
          integrityAlg: "hmac-sha256-v1",
          integrityMode: "hmac_chain_v1",
          createdAt: new Date(),
        });
      });
      // Duplicate sequence must be rejected by unique index (or fail verify).
      await restore();
      {
        const head = snapshot[0];
        let preventedByIndex = false;
        try {
          await coll.insertOne({
            ...head,
            _id: new mongoose.Types.ObjectId(),
            operationId: "op-dup-seq",
            integritySequence: head.integritySequence,
          });
        } catch (err) {
          preventedByIndex =
            err?.code === 11000 || /E11000|duplicate/i.test(String(err?.message || err));
        }
        if (preventedByIndex) {
          matrix.push({
            case: "sequence_duplication",
            trusted: false,
            preventedBy: "unique_index",
          });
        } else {
          const result = await verifyEnv(env);
          matrix.push({
            case: "sequence_duplication",
            trusted: result.trusted,
            findings: result.findings,
          });
          assert.equal(result.trusted, false);
        }
      }

      // Full chain rewrite WITHOUT integrity key → untrusted
      await restore();
      await coll.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
      await coll.insertOne({
        operationId: "op-rewrite-nokey",
        action: "acquire",
        outcome: "ok",
        reason: "forged",
        slotKey: M81_CANARY_SLOT_KEY,
        fencingGeneration: 1,
        integritySequence: 1,
        prevRecordDigest: null,
        recordDigest: "e".repeat(64),
        integrityAlg: "hmac-sha256-v1",
        integrityMode: "hmac_chain_v1",
        createdAt: new Date(),
      });
      v = await verifyEnv(env);
      matrix.push({
        case: "full_rewrite_without_key",
        trusted: v.trusted,
        findings: v.findings,
      });
      assert.equal(v.trusted, false);

      // Full chain rewrite WITH the key + tip rewrite → verifies (honest residual risk)
      await coll.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
      const forged = {
        operationId: "op-rewrite-with-key",
        action: "acquire",
        outcome: "ok",
        reason: "attacker-with-key",
        actorAdminIdRedacted: "attacker",
        slotKey: M81_CANARY_SLOT_KEY,
        fencingGeneration: 1,
        statusAfter: "reserved",
        integritySequence: 1,
        prevRecordDigest: null,
        integrityAlg: "hmac-sha256-v1",
        integrityMode: "hmac_chain_v1",
        integrityKeyId: "env:M81_RESERVATION_AUDIT_INTEGRITY_KEY",
        meta: {},
      };
      forged.recordDigest = computeAuditRecordDigest(forged, INTEGRITY_KEY);
      await coll.insertOne({ ...forged, createdAt: new Date() });
      await mongoose.connection.db
        .collection("m81_canary_reservation_audit_chain_tips")
        .updateOne(
          { slotKey: M81_CANARY_SLOT_KEY },
          {
            $set: {
              slotKey: M81_CANARY_SLOT_KEY,
              tipDigest: forged.recordDigest,
              tipSequence: 1,
              updatedAt: new Date(),
            },
          },
          { upsert: true }
        );
      v = await verifyEnv(env);
      matrix.push({
        case: "full_rewrite_with_key_and_tip",
        trusted: v.trusted,
        findings: v.findings,
        classification: "database_local_tamper_evidence",
        note: "Privileged DB attacker with integrity key who also rewrites slot tip can forge a verifying chain",
      });
      assert.equal(
        v.trusted,
        true,
        "honest classification: key+tip rewrite verifies locally"
      );

      // Restore good chain for later tests
      await restore();
      console.log(
        JSON.stringify({
          d191TamperMatrix: matrix,
          classification: "database_local_tamper_evidence",
        })
      );
    });

    test("M8.1-D19.1 backup/restore: full restore verifies; partial/tail rollback detected", async () => {
      await wipe();
      const { env } = await seedChain();
      const coll = auditColl();
      const slotColl = mongoose.connection.db.collection(
        M81CanaryReservation.collection.name
      );
      const opColl = mongoose.connection.db.collection(
        M81CanaryReservationOperation.collection.name
      );

      const backup = {
        audits: await coll.find({ slotKey: M81_CANARY_SLOT_KEY }).toArray(),
        slots: await slotColl.find({ slotKey: M81_CANARY_SLOT_KEY }).toArray(),
        ops: await opColl.find({ slotKey: M81_CANARY_SLOT_KEY }).toArray(),
      };
      assert.ok(backup.audits.length >= 3);

      // Full restore
      await coll.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
      await slotColl.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
      await opColl.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
      await coll.insertMany(backup.audits.map((d) => ({ ...d })));
      await slotColl.insertMany(backup.slots.map((d) => ({ ...d })));
      await opColl.insertMany(backup.ops.map((d) => ({ ...d })));
      let v = await verifyEnv(env);
      assert.equal(v.trusted, true, JSON.stringify(v.findings));

      // Append a newer audit after backup point, then restore old audit tail
      const post = await acquireCanaryReservation({
        actorAdminId: "admin-d191",
        reason: "post-backup",
        binding: binding({ evidenceFingerprint: "fp-post" }),
        env,
        operationId: "op-d191-post",
      });
      assert.equal(post.ok, true);
      v = await verifyEnv(env);
      assert.equal(v.trusted, true);

      // Audit-only rollback to backup (slot stays at newer reserved state)
      await coll.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
      await coll.insertMany(backup.audits.map((d) => ({ ...d })));
      v = await verifyEnv(env);
      // Chain itself may verify (complete older chain) — slot/journal diverge
      const rec = await reconcileCanaryReservationSlot({
        operationId: "op-d191-post",
        env,
        verifyAuditIntegrity: true,
      });
      assert.equal(rec.leaseNotExtendedByReconcile, true);
      assert.equal(rec.canaryExecutionAllowed, false);
      // Missing audit for post-backup op / divergence must surface
      assert.ok(
        rec.auditOutcome !== "ok" ||
          rec.journalAuditDivergence ||
          rec.mutationAssessment !== "committed_current" ||
          rec.auditIntegrityTrusted === false,
        JSON.stringify({
          mutationAssessment: rec.mutationAssessment,
          divergence: rec.journalAuditDivergence,
          auditOutcome: rec.auditOutcome,
          integrity: rec.auditIntegrityStatus,
        })
      );

      // Partial restore (drop middle) — chain verify fails
      await coll.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
      await coll.insertMany(
        backup.audits
          .filter((a) => a.operationId !== "op-d191-renew")
          .map((d) => ({ ...d }))
      );
      v = await verifyEnv(env);
      assert.equal(v.trusted, false);
      assert.ok(
        v.findings.some((f) => /gap|broken_prev|digest/i.test(f)),
        JSON.stringify(v.findings)
      );

      // Empty chain after wipe
      await coll.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
      v = await verifyEnv(env);
      assert.equal(v.trusted, false);
      assert.ok(v.findings.includes("audit_chain_empty"));
    });

    test("M8.1-D19.1 reconcile remains read-only; no token leakage", async () => {
      await wipe();
      const { a, env } = await seedChain();
      const before = await auditColl().countDocuments({
        slotKey: M81_CANARY_SLOT_KEY,
      });
      const rec = await reconcileCanaryReservationSlot({
        expectedOwnerToken: a.ownerToken,
        env,
        verifyAuditIntegrity: true,
      });
      assert.equal(rec.ok, true);
      assert.equal(rec.leaseNotExtendedByReconcile, true);
      assert.equal(rec.canaryExecutionAllowed, false);
      const after = await auditColl().countDocuments({
        slotKey: M81_CANARY_SLOT_KEY,
      });
      assert.equal(after, before);
      const dump = JSON.stringify(rec);
      assert.ok(!dump.includes(a.ownerToken));
    });

    test("M8.1-D19.1 timingSafeEqualHex rejects unequal digests", () => {
      const a = "ab".repeat(32);
      const b = "cd".repeat(32);
      assert.equal(timingSafeEqualHex(a, a), true);
      assert.equal(timingSafeEqualHex(a, b), false);
      assert.equal(timingSafeEqualHex(a, a.slice(0, 60)), false);
      assert.equal(timingSafeEqualHex("", a), false);
    });

    test("M8.1-D19.1 caller-supplied digests ignored on seal against real Mongo", async () => {
      await wipe();
      const env = envBase();
      const sealed = await sealAuditRecordForInsert(
        {
          operationId: "op-seal-ignore",
          action: "acquire_denied",
          outcome: "denied",
          reason: "probe",
          slotKey: M81_CANARY_SLOT_KEY,
          recordDigest: "forged",
          prevRecordDigest: "forged-prev",
          integritySequence: 99,
        },
        {
          AuditModel: M81CanaryReservationAudit,
          env,
          slotKey: M81_CANARY_SLOT_KEY,
        }
      );
      assert.equal(sealed.doc.integritySequence, 1);
      assert.equal(sealed.doc.prevRecordDigest, null);
      assert.notEqual(sealed.doc.recordDigest, "forged");
    });

    test("M8.1-D19.1 invariants unchanged", async () => {
      const v = await verifyEnv(envBase());
      assert.equal(v.canaryExecutionAllowed, false);
      assert.equal(v.operationallyVerified, false);
      assert.equal(v.m81Status, "CRITICAL_OPEN");
      assert.equal(v.classification, "database_local_tamper_evidence");
    });
  }
}
