/**
 * M8.1-D21 disposable Mongo checkpoint compare (single-node RS).
 *
 *   M81_D21_RESERVATION_INTEGRATION=1 \
 *   M81_D21_MONGODB_URI=mongodb://127.0.0.1:27038/otodial-m81d21?replicaSet=rsD21 \
 *     node --test test/m81CanaryReservation.m81d21.mongoCheckpoint.test.js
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
  buildReservationBinding,
} from "../src/services/m81CanaryReservationService.js";
import {
  buildAuditCheckpointCandidate,
  signAuditCheckpointForTests,
  compareAuditCheckpointToLocalChain,
  generateEphemeralCheckpointTestKeyPair,
  buildCheckpointTrustAnchor,
  M81_AUDIT_CHECKPOINT_COMPARE,
} from "../src/services/m81CanaryReservationAuditCheckpoint.js";
import {
  buildCheckpointTrustPolicyForTests,
  checkpointPolicyKeyFromTestKeyPair,
  M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV,
} from "../src/services/m81CanaryReservationAuditCheckpointTrust.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

const URI = String(process.env.M81_D21_MONGODB_URI || "").trim();
const ENABLED =
  String(process.env.M81_D21_RESERVATION_INTEGRATION || "") === "1" && Boolean(URI);
const HMAC_KEY =
  process.env.M81_RESERVATION_AUDIT_INTEGRITY_KEY ||
  "d21-disposable-hmac-key-32chars!!";

function envBase() {
  return {
    M81_RESERVATION_TEST_SUPPORT: "1",
    M81_RESERVATION_DISPOSABLE_TEST: "1",
    NODE_ENV: "test",
    M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
    M81_RESERVATION_AUDIT_INTEGRITY_KEY: HMAC_KEY,
    M81_PROVENANCE_ALLOW_TEST_SIGNING: "1",
    M81_CANARY_RESERVATION_LEASE_MS: String(120 * 1000),
    M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(30 * 60 * 1000),
  };
}

function binding() {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d21-mongo",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-d21",
    e164: "+15551110211",
    providerPhoneNumberId: "pn-d21",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d21",
    ownerUserId: "owner-d21",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d21",
    credentialStatus: "ready",
    credentialConnectionId: "cred-conn-1",
    inboundConnectionId: "cc-1",
    credentialConnectionEnvId: "cred-conn-1",
    deliveryEnabled: true,
    sharedInboundBindAllowed: false,
  });
}

async function wipe() {
  await M81CanaryReservation.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  await M81CanaryReservationOperation.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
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

if (!ENABLED) {
  test(
    "M8.1-D21 Mongo checkpoint (skipped — set M81_D21_RESERVATION_INTEGRATION=1)",
    { skip: true },
    () => {}
  );
} else {
  const identity = describeMongoUriIdentity(URI, "M81_D21_MONGODB_URI");
  if (!identity.looksLocal) {
    test("M8.1-D21 refuses non-local Mongo URI", () => {
      assert.fail("Refusing non-local URI");
    });
  } else {
    after(async () => {
      await wipe().catch(() => {});
      await mongoose.disconnect().catch(() => {});
    });

    test("M8.1-D21 Mongo: checkpoint covers chain; truncation detected; local ahead unanchored", async () => {
      process.env.M81_PROVENANCE_ALLOW_TEST_SIGNING = "1";
      await mongoose.connect(URI, { serverSelectionTimeoutMS: 20000 });
      await wipe();
      const env = envBase();
      const a = await acquireCanaryReservation({
        actorAdminId: "admin-d21",
        reason: "d21-mongo-acq",
        binding: binding(),
        env,
        operationId: "op-d21-m-acq",
      });
      assert.equal(a.ok, true);
      await renewCanaryReservation({
        ownerToken: a.ownerToken,
        fencingGeneration: a.fencingGeneration,
        actorAdminId: "admin-d21",
        reason: "d21-mongo-ren",
        env,
        operationId: "op-d21-m-ren",
      });

      const kp = generateEphemeralCheckpointTestKeyPair();
      const anchors = [
        buildCheckpointTrustAnchor({
          keyId: "d21-mongo-signer",
          publicKeySpkiDerBase64: kp.publicKeySpkiDerBase64,
          allowedEnvironments: ["local_disposable"],
          allowedSlotKeys: [M81_CANARY_SLOT_KEY],
        }),
      ];
      assert.equal(anchors[0].ok, true);
      const policy = buildCheckpointTrustPolicyForTests({
        permittedEnvironments: ["local_disposable"],
        permittedSlotKeys: [M81_CANARY_SLOT_KEY],
        keys: [
          checkpointPolicyKeyFromTestKeyPair(kp, "d21-mongo-signer", {
            allowedEnvironments: ["local_disposable"],
            allowedSlotKeys: [M81_CANARY_SLOT_KEY],
          }),
        ],
      });
      const pinEnv = {
        ...env,
        [M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV]: policy.policyDigest,
      };

      const built = await buildAuditCheckpointCandidate({
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env,
        environmentIdentity: "local_disposable",
        databaseScope: {
          hostRedacted: identity.hostRedacted,
          databaseName: identity.databaseName,
          topology: "single-node-replica-set",
        },
      });
      assert.equal(built.ok, true, JSON.stringify(built));
      const signed = signAuditCheckpointForTests({
        candidate: built.candidate,
        testSigningOnly: true,
        signingCapability: kp.signingCapability,
        privateKeyPkcs8DerBase64: kp._testPrivateKeyPkcs8DerBase64,
        signingKeyId: "d21-mongo-signer",
      });
      assert.equal(signed.ok, true);

      let cmp = await compareAuditCheckpointToLocalChain({
        envelope: signed.envelope,
        trustAnchors: anchors,
        trustPolicy: policy,
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env: pinEnv,
        expectedEnvironmentIdentity: "local_disposable",
        expectedSlotKey: M81_CANARY_SLOT_KEY,
      });
      assert.equal(cmp.status, M81_AUDIT_CHECKPOINT_COMPARE.VALID_COVERED);

      // Advance local beyond checkpoint
      await renewCanaryReservation({
        ownerToken: a.ownerToken,
        fencingGeneration: a.fencingGeneration,
        actorAdminId: "admin-d21",
        reason: "d21-mongo-ahead",
        env,
        operationId: "op-d21-m-ahead",
      });
      cmp = await compareAuditCheckpointToLocalChain({
        envelope: signed.envelope,
        trustAnchors: anchors,
        trustPolicy: policy,
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env: pinEnv,
        expectedEnvironmentIdentity: "local_disposable",
      });
      assert.equal(cmp.status, M81_AUDIT_CHECKPOINT_COMPARE.VALID_LOCAL_AHEAD);

      // Simulate older backup: delete audits after seq 1 (truncation vs checkpoint)
      process.env.M81_AUDIT_ALLOW_DESTRUCTIVE_FOR_TESTS = "1";
      const rows = await M81CanaryReservationAudit.find({
        slotKey: M81_CANARY_SLOT_KEY,
      })
        .sort({ integritySequence: 1 })
        .lean();
      for (const row of rows) {
        if (Number(row.integritySequence) > 1) {
          await M81CanaryReservationAudit.deleteOne({ _id: row._id });
        }
      }
      delete process.env.M81_AUDIT_ALLOW_DESTRUCTIVE_FOR_TESTS;
      const tipColl = mongoose.connection.db.collection(
        "m81_canary_reservation_audit_chain_tips"
      );
      const kept = await M81CanaryReservationAudit.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
        integritySequence: 1,
      }).lean();
      await tipColl.updateOne(
        { slotKey: M81_CANARY_SLOT_KEY },
        {
          $set: {
            tipDigest: kept.recordDigest,
            tipSequence: 1,
            tipKeyId: kept.integrityKeyId,
          },
        },
        { upsert: true }
      );

      cmp = await compareAuditCheckpointToLocalChain({
        envelope: signed.envelope,
        trustAnchors: anchors,
        trustPolicy: policy,
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env: pinEnv,
        expectedEnvironmentIdentity: "local_disposable",
      });
      assert.equal(cmp.ok, false);
      assert.ok(
        cmp.status === M81_AUDIT_CHECKPOINT_COMPARE.ROLLBACK_OR_TRUNCATION ||
          cmp.status === M81_AUDIT_CHECKPOINT_COMPARE.CONTRADICTION,
        cmp.status
      );
      assert.equal(cmp.canaryExecutionAllowed, false);
      assert.equal(cmp.operationallyVerified, false);
    });
  }
}
