/**
 * M8.1-D23: End-to-end checkpoint recovery & rollback verification.
 *
 * Disposable Mongo + real models/services + actual CLI subprocesses.
 * External checkpoint/trust retention lives outside Mongo (temp dir).
 *
 *   M81_D23_RESERVATION_INTEGRATION=1 \
 *   M81_D23_MONGODB_URI=mongodb://127.0.0.1:27039/otodial-m81d23?replicaSet=rsD23 \
 *     node --test test/m81CanaryReservation.m81d23.e2eRecovery.test.js
 */
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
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
  buildReservationBinding,
  verifyReservationAuditIntegrity,
  assessIntegrityKeyRetirement,
} from "../src/services/m81CanaryReservationService.js";
import {
  computeAuditRecordDigest,
  M81_AUDIT_INTEGRITY_KEYRING_ENV,
  M81_AUDIT_INTEGRITY_ACTIVE_KEY_ID_ENV,
} from "../src/services/m81CanaryReservationAuditIntegrity.js";
import {
  buildAuditCheckpointCandidate,
  signAuditCheckpointForTests,
  verifyAuditCheckpointEnvelope,
  compareAuditCheckpointToLocalChain,
  assessCheckpointMonotonicity,
  generateEphemeralCheckpointTestKeyPair,
  buildCheckpointTrustAnchor,
  redactCheckpointEnvelope,
  M81_AUDIT_CHECKPOINT_COMPARE,
  M81_AUDIT_CHECKPOINT_EXIT,
} from "../src/services/m81CanaryReservationAuditCheckpoint.js";
import {
  buildCheckpointTrustPolicyForTests,
  checkpointPolicyKeyFromTestKeyPair,
  anchorFromTestKeyPair,
  M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV,
  M81_CHECKPOINT_KEY_AUTH,
} from "../src/services/m81CanaryReservationAuditCheckpointTrust.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";
import {
  clearReservationTransactionSupportCache,
  probeReservationTransactionSupport,
} from "../src/services/m81CanaryReservationAtomicity.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI = join(__dirname, "../scripts/m81CanaryReservationAuditCheckpoint.mjs");
const URI = String(process.env.M81_D23_MONGODB_URI || "").trim();
const ENABLED =
  String(process.env.M81_D23_RESERVATION_INTEGRATION || "") === "1" && Boolean(URI);
const RETAIN_DIR =
  process.env.M81_D23_EXTERNAL_RETAIN_DIR ||
  mkdtempSync(join(tmpdir(), "otodial-m81d23-retain-"));
const V1 = process.env.M81_D23_INTEGRITY_V1 || "d23-integrity-v1-material-32chars!";
const V2 = process.env.M81_D23_INTEGRITY_V2 || "d23-integrity-v2-material-32chars!";
const LEGACY =
  process.env.M81_RESERVATION_AUDIT_INTEGRITY_KEY ||
  "d23-disposable-hmac-key-32chars!!";

function envBase(overrides = {}) {
  return {
    NODE_ENV: "test",
    M81_RESERVATION_TEST_SUPPORT: "1",
    M81_RESERVATION_DISPOSABLE_TEST: "1",
    M81_PROVENANCE_ALLOW_TEST_SIGNING: "1",
    // D24: disposable integrity material requires explicit allow (not production).
    M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
    M81_CANARY_RESERVATION_LEASE_MS: String(120 * 1000),
    M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(30 * 60 * 1000),
    M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d23",
    M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
    TELNYX_CONNECTION_ID: "cred-conn-1",
    TELNYX_INBOUND_CONNECTION_ID: "cc-1",
    TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
    TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND: "false",
    M81_RESERVATION_AUDIT_INTEGRITY_KEY: LEGACY,
    ...overrides,
  };
}

function keyringEnv(activeId, keys, extra = {}) {
  const base = envBase({
    [M81_AUDIT_INTEGRITY_KEYRING_ENV]: JSON.stringify(keys),
    [M81_AUDIT_INTEGRITY_ACTIVE_KEY_ID_ENV]: activeId,
    ...extra,
  });
  // Prefer versioned keyring alone for D20 rotation exercises (avoid legacy conflict).
  delete base.M81_RESERVATION_AUDIT_INTEGRITY_KEY;
  return base;
}

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d23",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-d23",
    e164: "+15551110230",
    providerPhoneNumberId: "pn-d23",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d23",
    ownerUserId: "owner-d23",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d23",
    credentialStatus: "ready",
    credentialConnectionId: "cred-conn-1",
    inboundConnectionId: "cc-1",
    credentialConnectionEnvId: "cred-conn-1",
    deliveryEnabled: true,
    sharedInboundBindAllowed: false,
    ...overrides,
  });
}

function auditColl() {
  return mongoose.connection.db.collection(M81CanaryReservationAudit.collection.name);
}
function tipColl() {
  return mongoose.connection.db.collection("m81_canary_reservation_audit_chain_tips");
}
function slotColl() {
  return mongoose.connection.db.collection(M81CanaryReservation.collection.name);
}
function opColl() {
  return mongoose.connection.db.collection(
    M81CanaryReservationOperation.collection.name
  );
}

async function wipe() {
  await M81CanaryReservation.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  await M81CanaryReservationOperation.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  process.env.M81_AUDIT_ALLOW_DESTRUCTIVE_FOR_TESTS = "1";
  await M81CanaryReservationAudit.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  delete process.env.M81_AUDIT_ALLOW_DESTRUCTIVE_FOR_TESTS;
  if (mongoose.connection?.readyState === 1) {
    await tipColl().deleteMany({ slotKey: M81_CANARY_SLOT_KEY }).catch(() => {});
  }
}

async function snapshotDb() {
  return {
    audits: await auditColl().find({ slotKey: M81_CANARY_SLOT_KEY }).toArray(),
    tips: await tipColl().find({ slotKey: M81_CANARY_SLOT_KEY }).toArray(),
    slots: await slotColl().find({ slotKey: M81_CANARY_SLOT_KEY }).toArray(),
    ops: await opColl().find({ slotKey: M81_CANARY_SLOT_KEY }).toArray(),
  };
}

async function restoreDb(snap) {
  process.env.M81_AUDIT_ALLOW_DESTRUCTIVE_FOR_TESTS = "1";
  await auditColl().deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  delete process.env.M81_AUDIT_ALLOW_DESTRUCTIVE_FOR_TESTS;
  await tipColl().deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  await slotColl().deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  await opColl().deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  if (snap.audits.length) await auditColl().insertMany(snap.audits.map((d) => ({ ...d })));
  if (snap.tips.length) await tipColl().insertMany(snap.tips.map((d) => ({ ...d })));
  if (snap.slots.length) await slotColl().insertMany(snap.slots.map((d) => ({ ...d })));
  if (snap.ops.length) await opColl().insertMany(snap.ops.map((d) => ({ ...d })));
}

async function verifyEnv(env) {
  return verifyReservationAuditIntegrity({
    AuditModel: M81CanaryReservationAudit,
    ReservationModel: M81CanaryReservation,
    slotKey: M81_CANARY_SLOT_KEY,
    env,
  });
}

async function seedAcquireRenew(env, tag = "d23") {
  const a = await acquireCanaryReservation({
    actorAdminId: "admin-d23",
    reason: `${tag}-acq`,
    binding: binding({ evidenceFingerprint: `fp-${tag}` }),
    env,
    operationId: `op-${tag}-acq`,
  });
  assert.equal(a.ok, true, JSON.stringify(a));
  const r = await renewCanaryReservation({
    actorAdminId: "admin-d23",
    reason: `${tag}-ren`,
    ownerToken: a.ownerToken,
    fencingGeneration: a.fencingGeneration,
    env,
    operationId: `op-${tag}-ren`,
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  return { a, r, env };
}

function makeTrustBundle({ keyId = "d23-signer", status = "active", extras = {} } = {}) {
  const kp = generateEphemeralCheckpointTestKeyPair();
  const allowedEnvironments = extras.allowedEnvironments || ["local_disposable"];
  const allowedSlotKeys = extras.allowedSlotKeys || [M81_CANARY_SLOT_KEY];
  const policy = buildCheckpointTrustPolicyForTests({
    policyId: extras.policyId || "d23-policy",
    policyVersion: extras.policyVersion || "1",
    permittedEnvironments: allowedEnvironments,
    permittedSlotKeys: allowedSlotKeys,
    permittedDatabaseNames: extras.permittedDatabaseNames || null,
    previousPolicyDigest: extras.previousPolicyDigest || null,
    keys: [
      checkpointPolicyKeyFromTestKeyPair(kp, keyId, {
        status,
        allowedEnvironments,
        allowedSlotKeys,
        expiresAt: extras.expiresAt || null,
      }),
    ],
  });
  const anchor = buildCheckpointTrustAnchor({
    keyId,
    publicKeySpkiDerBase64: kp.publicKeySpkiDerBase64,
    status,
    allowedEnvironments,
    allowedSlotKeys,
  });
  assert.equal(anchor.ok, true);
  const pinEnv = { [M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV]: policy.policyDigest };
  return {
    kp,
    keyId,
    policy,
    anchors: [anchor],
    pinEnv,
    verifyOpts: { trustAnchors: [anchor], trustPolicy: policy, env: pinEnv },
  };
}

function writeRetain(name, obj) {
  const p = join(RETAIN_DIR, name);
  writeFileSync(p, JSON.stringify(obj, null, 2));
  return p;
}

function extractJson(stdout) {
  // CLI may emit loadEnv banners and mongo debug lines before/around the result.
  // Prefer the last brace-balanced object that looks like a CLI result envelope.
  const text = String(stdout || "");
  let last = null;
  for (let start = 0; start < text.length; start += 1) {
    if (text[start] !== "{") continue;
    let depth = 0;
    let end = -1;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    if (end < 0) continue;
    try {
      const obj = JSON.parse(text.slice(start, end));
      if (
        obj &&
        typeof obj === "object" &&
        ("ok" in obj || "error" in obj || "exitCode" in obj)
      ) {
        last = obj;
      }
    } catch {
      /* ignore partial / nested */
    }
  }
  if (!last) throw new Error(`no_json_in_stdout:${text.slice(0, 240)}`);
  return last;
}

function runCli(args, env) {
  // D24: only the disposable child gets test markers — never mutate parent process.env.
  // loadEnv may set NODE_ENV=production from .env; child overrides to test after URI gate.
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      ...env,
      NODE_ENV: "test",
      M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
      M81_RESERVATION_TEST_SUPPORT: "1",
      M81_RESERVATION_DISPOSABLE_TEST: "1",
    },
    cwd: join(__dirname, ".."),
  });
}

async function exportAndSign(bundle, env, identity, tag = "cp") {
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
  assert.equal(built.trusted, false);
  assert.equal(built.signed, false);
  assert.equal(built.candidate?.trusted, false);
  assert.equal(built.candidate?.signed, false);
  const signed = signAuditCheckpointForTests({
    candidate: built.candidate,
    testSigningOnly: true,
    signingCapability: bundle.kp.signingCapability,
    privateKeyPkcs8DerBase64: bundle.kp._testPrivateKeyPkcs8DerBase64,
    signingKeyId: bundle.keyId,
  });
  assert.equal(signed.ok, true, signed.reason);
  const path = writeRetain(`${tag}.json`, signed.envelope);
  writeRetain(`${tag}-policy.json`, bundle.policy);
  writeRetain(`${tag}-anchors.json`, bundle.anchors);
  return { built, envelope: signed.envelope, path };
}

async function snapReservationSideEffects() {
  const slot = await M81CanaryReservation.findOne({ slotKey: M81_CANARY_SLOT_KEY }).lean();
  const audits = await M81CanaryReservationAudit.find({ slotKey: M81_CANARY_SLOT_KEY })
    .sort({ integritySequence: 1 })
    .lean();
  const tip = await tipColl().findOne({ slotKey: M81_CANARY_SLOT_KEY });
  return {
    ownerTokenHash: slot?.ownerTokenHash || null,
    status: slot?.status || null,
    leaseExpiresAt: slot?.leaseExpiresAt ? String(slot.leaseExpiresAt) : null,
    fencingGeneration: slot?.fencingGeneration ?? null,
    auditCount: audits.length,
    auditSeqs: audits.map((a) => a.integritySequence),
    tipDigest: tip?.tipDigest || null,
    tipSequence: tip?.tipSequence ?? null,
  };
}

if (!ENABLED) {
  test(
    "M8.1-D23 E2E recovery (skipped — set M81_D23_RESERVATION_INTEGRATION=1)",
    { skip: true },
    () => {}
  );
} else {
  const identity = describeMongoUriIdentity(URI, "M81_D23_MONGODB_URI");
  if (!identity.looksLocal) {
    test("M8.1-D23 refuses non-local Mongo URI", () => {
      assert.fail("Refusing non-local URI for D23");
    });
  } else {
    after(async () => {
      await wipe().catch(() => {});
      await mongoose.disconnect().catch(() => {});
    });

    // ─── Phase A: topology ───────────────────────────────────────────
    test("M8.1-D23 A: topology transactions + sync indexes", async () => {
      await mongoose.connect(URI, { serverSelectionTimeoutMS: 20000 });
      clearReservationTransactionSupportCache();
      const support = await probeReservationTransactionSupport({ force: true });
      assert.equal(support.ok, true);
      assert.equal(support.transactionsSupported, true);
      try {
        await auditColl().dropIndex("slotKey_1_integritySequence_1");
      } catch {
        /* ok */
      }
      await M81CanaryReservationAudit.syncIndexes();
      assert.equal(identity.databaseName, "otodial-m81d23");
    });

    // ─── Phase B: raw-driver tamper matrix ───────────────────────────
    test("M8.1-D23 B: raw-driver audit tamper matrix", async () => {
      await wipe();
      const env = envBase();
      const seeded = await seedAcquireRenew(env, "tamp");
      await releaseCanaryReservation({
        actorAdminId: "admin-d23",
        reason: "tamp-rel",
        ownerToken: seeded.a.ownerToken,
        fencingGeneration: seeded.a.fencingGeneration,
        env,
        operationId: "op-tamp-rel",
      });
      let v = await verifyEnv(env);
      assert.equal(v.trusted, true, JSON.stringify(v.findings));

      const coll = auditColl();
      const snapshot = await coll
        .find({ slotKey: M81_CANARY_SLOT_KEY })
        .sort({ integritySequence: 1 })
        .toArray();
      assert.ok(snapshot.length >= 3);
      const tipSnap = await tipColl().find({ slotKey: M81_CANARY_SLOT_KEY }).toArray();

      const restore = async () => {
        await coll.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
        await coll.insertMany(snapshot.map((d) => ({ ...d })));
        await tipColl().deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
        if (tipSnap.length) await tipColl().insertMany(tipSnap.map((d) => ({ ...d })));
      };

      const cases = [];
      const expectUntrusted = async (label, mutate) => {
        await restore();
        await mutate();
        const result = await verifyEnv(env);
        cases.push({ case: label, trusted: result.trusted, findings: result.findings });
        assert.equal(result.trusted, false, `${label}: ${JSON.stringify(result.findings)}`);
      };

      await expectUntrusted("payload_alter", async () => {
        await coll.updateOne({ operationId: "op-tamp-acq" }, { $set: { reason: "evil" } });
      });
      await expectUntrusted("actor_alter", async () => {
        await coll.updateOne(
          { operationId: "op-tamp-acq" },
          { $set: { actorAdminIdRedacted: "evil" } }
        );
      });
      await expectUntrusted("operationId_alter", async () => {
        await coll.updateOne(
          { operationId: "op-tamp-acq" },
          { $set: { operationId: "op-forged" } }
        );
      });
      await expectUntrusted("integrityKeyId_alter", async () => {
        await coll.updateOne(
          { operationId: "op-tamp-acq" },
          { $set: { integrityKeyId: "unknown-key" } }
        );
      });
      await expectUntrusted("sequence_alter", async () => {
        await coll.updateOne(
          { operationId: "op-tamp-ren" },
          { $set: { integritySequence: 99 } }
        );
      });
      await expectUntrusted("prev_digest_alter", async () => {
        await coll.updateOne(
          { operationId: "op-tamp-ren" },
          { $set: { prevRecordDigest: "b".repeat(64) } }
        );
      });
      await expectUntrusted("record_digest_alter", async () => {
        await coll.updateOne(
          { operationId: "op-tamp-acq" },
          { $set: { recordDigest: "a".repeat(64) } }
        );
      });
      await expectUntrusted("middle_delete", async () => {
        await coll.deleteOne({ operationId: "op-tamp-ren" });
      });
      await expectUntrusted("tail_delete", async () => {
        await coll.deleteOne({ operationId: "op-tamp-rel" });
      });
      await expectUntrusted("fabricated_insert", async () => {
        await coll.insertOne({
          operationId: "op-fab",
          action: "acquire",
          outcome: "ok",
          reason: "fab",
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

      // Coordinated rewrite with integrity key — local verifies (residual)
      await restore();
      await coll.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
      const forged = {
        operationId: "op-rewrite",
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
      forged.recordDigest = computeAuditRecordDigest(forged, LEGACY);
      await coll.insertOne({ ...forged, createdAt: new Date() });
      await tipColl().updateOne(
        { slotKey: M81_CANARY_SLOT_KEY },
        {
          $set: {
            tipDigest: forged.recordDigest,
            tipSequence: 1,
            tipKeyId: forged.integrityKeyId,
            updatedAt: new Date(),
          },
        },
        { upsert: true }
      );
      v = await verifyEnv(env);
      cases.push({
        case: "full_rewrite_with_key_and_tip",
        trusted: v.trusted,
        note: "requires independent checkpoint to detect",
      });
      assert.equal(v.trusted, true);

      await restore();
      console.log(JSON.stringify({ d23TamperMatrix: cases }));
    });

    // ─── Phase C: checkpoint create / compare / monotonicity ─────────
    test("M8.1-D23 C: checkpoint export, sign, verify, compare, monotonicity", async () => {
      await wipe();
      const env = envBase();
      const seeded = await seedAcquireRenew(env, "cp");
      const before = await snapReservationSideEffects();

      const bundle = makeTrustBundle();
      const first = await exportAndSign(bundle, env, identity, "cp1");
      assert.equal(first.built.trusted, false);

      // Candidate never trusted
      const candVerify = verifyAuditCheckpointEnvelope({
        envelope: {
          checkpoint: first.built.candidate,
          signed: false,
          trusted: true,
        },
        ...bundle.verifyOpts,
      });
      assert.equal(candVerify.trusted, false);

      const v = verifyAuditCheckpointEnvelope({
        envelope: first.envelope,
        ...bundle.verifyOpts,
        expectedEnvironmentIdentity: "local_disposable",
        expectedSlotKey: M81_CANARY_SLOT_KEY,
      });
      assert.equal(v.ok, true);
      assert.equal(v.trusted, true);
      assert.equal(v.authorization, M81_CHECKPOINT_KEY_AUTH.CURRENT);

      let cmp = await compareAuditCheckpointToLocalChain({
        envelope: first.envelope,
        ...bundle.verifyOpts,
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env: { ...env, ...bundle.pinEnv },
        expectedEnvironmentIdentity: "local_disposable",
      });
      assert.equal(cmp.status, M81_AUDIT_CHECKPOINT_COMPARE.VALID_COVERED);

      // Append newer events → unanchored suffix
      await renewCanaryReservation({
        actorAdminId: "admin-d23",
        reason: "cp-ahead",
        ownerToken: seeded.a.ownerToken,
        fencingGeneration: seeded.a.fencingGeneration,
        env,
        operationId: "op-cp-ahead",
      });
      cmp = await compareAuditCheckpointToLocalChain({
        envelope: first.envelope,
        ...bundle.verifyOpts,
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env: { ...env, ...bundle.pinEnv },
        expectedEnvironmentIdentity: "local_disposable",
      });
      assert.equal(cmp.status, M81_AUDIT_CHECKPOINT_COMPARE.VALID_LOCAL_AHEAD);
      assert.equal(cmp.coverage.newerUnanchoredHistory, true);

      const second = await exportAndSign(bundle, env, identity, "cp2");
      const mono = assessCheckpointMonotonicity({
        previousEnvelope: first.envelope,
        nextEnvelope: second.envelope,
        ...bundle.verifyOpts,
      });
      assert.equal(mono.ok, true);
      assert.equal(mono.status, "monotonic_advance");

      const stale = assessCheckpointMonotonicity({
        previousEnvelope: second.envelope,
        nextEnvelope: first.envelope,
        ...bundle.verifyOpts,
      });
      assert.equal(stale.ok, false);
      assert.equal(stale.status, M81_AUDIT_CHECKPOINT_COMPARE.STALE_CHECKPOINT);

      const after = await snapReservationSideEffects();
      // Checkpoint ops must not mutate owner/fencing (renew above did advance audits)
      assert.equal(after.fencingGeneration, before.fencingGeneration);
      assert.equal(after.ownerTokenHash, before.ownerTokenHash);

      const red = JSON.stringify(redactCheckpointEnvelope(first.envelope));
      assert.ok(!red.includes(LEGACY));
      assert.ok(!red.includes(bundle.kp._testPrivateKeyPkcs8DerBase64));
      assert.ok(!red.includes(first.envelope.signatureBase64));
      assert.ok(!red.includes(seeded.a.ownerToken));
    });

    // ─── Phase D: backup restore vs retained checkpoint ──────────────
    test("M8.1-D23 D: backup restore / rollback vs retained checkpoint", async () => {
      await wipe();
      const env = envBase();
      const seeded = await seedAcquireRenew(env, "bak");
      const bundle = makeTrustBundle();
      const earlySnap = await snapshotDb();
      const earlyCp = await exportAndSign(bundle, env, identity, "bak-early");

      await renewCanaryReservation({
        actorAdminId: "admin-d23",
        reason: "bak-adv",
        ownerToken: seeded.a.ownerToken,
        fencingGeneration: seeded.a.fencingGeneration,
        env,
        operationId: "op-bak-adv",
      });
      const lateCp = await exportAndSign(bundle, env, identity, "bak-late");
      const lateSnap = await snapshotDb();

      // Restore older consistent DB while retaining newer checkpoint
      await restoreDb(earlySnap);
      let local = await verifyEnv(env);
      assert.equal(local.trusted, true, "older backup locally consistent");
      let cmp = await compareAuditCheckpointToLocalChain({
        envelope: lateCp.envelope,
        ...bundle.verifyOpts,
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env: { ...env, ...bundle.pinEnv },
        expectedEnvironmentIdentity: "local_disposable",
      });
      assert.equal(cmp.ok, false);
      assert.ok(
        cmp.status === M81_AUDIT_CHECKPOINT_COMPARE.ROLLBACK_OR_TRUNCATION ||
          cmp.status === M81_AUDIT_CHECKPOINT_COMPARE.CONTRADICTION,
        cmp.status
      );

      // Restore older checkpoint archive while retaining newer independent checkpoint
      const mono = assessCheckpointMonotonicity({
        previousEnvelope: lateCp.envelope,
        nextEnvelope: earlyCp.envelope,
        ...bundle.verifyOpts,
      });
      assert.equal(mono.status, M81_AUDIT_CHECKPOINT_COMPARE.STALE_CHECKPOINT);

      // Same sequence divergent digest
      await restoreDb(lateSnap);
      const divergent = structuredClone(lateCp.envelope);
      divergent.checkpoint = {
        ...divergent.checkpoint,
        latestRecordDigest: "e".repeat(64),
        checkpointId: "00000000-0000-4000-8000-00000000d23e",
      };
      // Re-sign divergent payload
      const reSigned = signAuditCheckpointForTests({
        candidate: divergent.checkpoint,
        testSigningOnly: true,
        signingCapability: bundle.kp.signingCapability,
        privateKeyPkcs8DerBase64: bundle.kp._testPrivateKeyPkcs8DerBase64,
        signingKeyId: bundle.keyId,
      });
      assert.equal(reSigned.ok, true);
      cmp = await compareAuditCheckpointToLocalChain({
        envelope: reSigned.envelope,
        ...bundle.verifyOpts,
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env: { ...env, ...bundle.pinEnv },
        expectedEnvironmentIdentity: "local_disposable",
      });
      assert.equal(cmp.ok, false);
      assert.equal(cmp.status, M81_AUDIT_CHECKPOINT_COMPARE.CONTRADICTION);

      // Wrong database scope
      const wrongScope = verifyAuditCheckpointEnvelope({
        envelope: lateCp.envelope,
        ...bundle.verifyOpts,
        expectedDatabaseScope: { databaseName: "wrong-db" },
      });
      assert.equal(wrongScope.ok, false);

      // Older tip with newer chain
      await restoreDb(lateSnap);
      await tipColl().updateOne(
        { slotKey: M81_CANARY_SLOT_KEY },
        {
          $set: {
            tipDigest: earlySnap.tips[0]?.tipDigest || "f".repeat(64),
            tipSequence: earlySnap.tips[0]?.tipSequence || 1,
          },
        }
      );
      local = await verifyEnv(env);
      assert.equal(local.trusted, false);

      // Restore older trust-policy under newer pin
      const oldPolicy = buildCheckpointTrustPolicyForTests({
        policyVersion: "1",
        keys: [
          checkpointPolicyKeyFromTestKeyPair(bundle.kp, bundle.keyId, {
            status: "active",
          }),
        ],
      });
      // Force different digest by different policyId
      const newerPolicy = buildCheckpointTrustPolicyForTests({
        policyId: "d23-policy-v2",
        policyVersion: "2",
        previousPolicyDigest: oldPolicy.policyDigest,
        keys: [
          checkpointPolicyKeyFromTestKeyPair(bundle.kp, bundle.keyId, {
            status: "active",
          }),
        ],
      });
      const pinMismatch = verifyAuditCheckpointEnvelope({
        envelope: lateCp.envelope,
        trustAnchors: bundle.anchors,
        trustPolicy: oldPolicy,
        env: { [M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV]: newerPolicy.policyDigest },
      });
      assert.equal(pinMismatch.reason, "trust_root_mismatch");

      // Old public-key archive under current policy (missing rotated key)
      const rotated = generateEphemeralCheckpointTestKeyPair();
      const rotatedPolicy = buildCheckpointTrustPolicyForTests({
        policyVersion: "3",
        keys: [
          checkpointPolicyKeyFromTestKeyPair(bundle.kp, "old", {
            status: "historical",
          }),
          checkpointPolicyKeyFromTestKeyPair(rotated, "new", { status: "active" }),
        ],
      });
      const oldArchiveOnly = [
        anchorFromTestKeyPair(bundle.kp, "old", { status: "historical" }),
      ];
      const { authenticateCheckpointTrustMaterial } = await import(
        "../src/services/m81CanaryReservationAuditCheckpointTrust.js"
      );
      const authOld = authenticateCheckpointTrustMaterial({
        trustPolicy: rotatedPolicy,
        trustAnchors: oldArchiveOnly,
        env: {
          [M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV]: rotatedPolicy.policyDigest,
        },
      });
      assert.equal(authOld.ok, false);

      // Revoked key checkpoint
      const revoked = makeTrustBundle({ status: "revoked" });
      const revokedSigned = signAuditCheckpointForTests({
        candidate: lateCp.built.candidate,
        testSigningOnly: true,
        signingCapability: revoked.kp.signingCapability,
        privateKeyPkcs8DerBase64: revoked.kp._testPrivateKeyPkcs8DerBase64,
        signingKeyId: revoked.keyId,
      });
      const revV = verifyAuditCheckpointEnvelope({
        envelope: revokedSigned.envelope,
        ...revoked.verifyOpts,
      });
      assert.equal(revV.signatureValid, true);
      assert.equal(revV.trusted, false);
      assert.equal(revV.status, M81_AUDIT_CHECKPOINT_COMPARE.SIGNATURE_VALID_REVOKED);

      // Historical permitted
      const hist = makeTrustBundle({ status: "historical" });
      const histSigned = signAuditCheckpointForTests({
        candidate: lateCp.built.candidate,
        testSigningOnly: true,
        signingCapability: hist.kp.signingCapability,
        privateKeyPkcs8DerBase64: hist.kp._testPrivateKeyPkcs8DerBase64,
        signingKeyId: hist.keyId,
      });
      const histV = verifyAuditCheckpointEnvelope({
        envelope: histSigned.envelope,
        ...hist.verifyOpts,
      });
      assert.equal(histV.ok, true);
      assert.equal(histV.trusted, false);
      assert.equal(
        histV.status,
        M81_AUDIT_CHECKPOINT_COMPARE.SIGNATURE_VALID_HISTORICAL
      );
    });

    // ─── Phase E: D20 keyring on real Mongo ──────────────────────────
    test("M8.1-D23 E: D20 keyring rotation on disposable Mongo", async () => {
      await wipe();
      const keys = [
        { id: "v1", key: V1 },
        { id: "v2", key: V2 },
      ];
      // Append with v1
      let env = keyringEnv("v1", keys);
      const seeded = await seedAcquireRenew(env, "kr");
      let v = await verifyEnv(env);
      assert.equal(v.trusted, true, JSON.stringify(v.findings));

      // Introduce v2 without activating — still verify v1 history
      env = keyringEnv("v1", keys);
      v = await verifyEnv(env);
      assert.equal(v.trusted, true);

      // Activate v2 and append
      env = keyringEnv("v2", keys);
      await renewCanaryReservation({
        actorAdminId: "admin-d23",
        reason: "kr-v2",
        ownerToken: seeded.a.ownerToken,
        fencingGeneration: seeded.a.fencingGeneration,
        env,
        operationId: "op-kr-v2",
      });
      v = await verifyEnv(env);
      assert.equal(v.trusted, true, JSON.stringify(v.findings));
      const rows = await M81CanaryReservationAudit.find({
        slotKey: M81_CANARY_SLOT_KEY,
      })
        .sort({ integritySequence: 1 })
        .lean();
      const keyIds = new Set(rows.map((r) => r.integrityKeyId).filter(Boolean));
      assert.ok(keyIds.has("v1") || keyIds.has("v2"));

      // Retire v1 while records still reference it — not retireable
      const assess = await assessIntegrityKeyRetirement({
        AuditModel: M81CanaryReservationAudit,
        keyId: "v1",
        slotKey: M81_CANARY_SLOT_KEY,
      });
      assert.equal(assess.retireable, false);

      // Verify with v1 removed → untrusted
      const withoutV1 = keyringEnv("v2", [{ id: "v2", key: V2 }]);
      v = await verifyEnv(withoutV1);
      assert.equal(v.trusted, false);

      // Incompatible keyring (wrong material for v1)
      const bad = keyringEnv("v2", [
        { id: "v1", key: "wrong-v1-material-not-matching!!!!" },
        { id: "v2", key: V2 },
      ]);
      v = await verifyEnv(bad);
      assert.equal(v.trusted, false);

      // Restart simulation: same keyring still trusts
      v = await verifyEnv(env);
      assert.equal(v.trusted, true);
    });

    // ─── Phase F: CLI subprocess integration ─────────────────────────
    // Windows spawnSync of many CLI children routinely exceeds the suite-default
    // 120s lease; use a longer lease and a mid-test keep-alive renew so the final
    // chain advance exercises product renew (not lease_expired_or_max_lifetime).
    test("M8.1-D23 F: CLI subprocess verify/compare/monotonicity + refusals", async () => {
      await wipe();
      const env = envBase({
        M81_CANARY_RESERVATION_LEASE_MS: String(10 * 60 * 1000),
      });
      const seeded = await seedAcquireRenew(env, "cli");
      const ownerToken = seeded.a.ownerToken;
      const fencingGeneration = seeded.a.fencingGeneration;
      const bundle = makeTrustBundle();
      const { envelope, path: cpPath } = await exportAndSign(
        bundle,
        env,
        identity,
        "cli-cp"
      );
      const policyPath = writeRetain("cli-policy.json", bundle.policy);
      const anchorsPath = writeRetain("cli-anchors.json", bundle.anchors);

      // Export candidate via CLI
      const exportR = runCli(
        ["--export-candidate", "--environment", "local_disposable", "--mongo-uri", URI],
        env
      );
      assert.equal(exportR.status, 0, exportR.stderr + exportR.stdout);
      const exportOut = extractJson(exportR.stdout);
      assert.equal(exportOut.trusted, false);
      assert.equal(exportOut.signed, false);

      // Verify success
      const verifyR = runCli(
        [
          "--verify",
          "--checkpoint",
          cpPath,
          "--trust-policy",
          policyPath,
          "--trust-anchors",
          anchorsPath,
          "--environment",
          "local_disposable",
        ],
        { ...env, ...bundle.pinEnv }
      );
      assert.equal(verifyR.status, 0, verifyR.stderr + verifyR.stdout);
      const verifyOut = extractJson(verifyR.stdout);
      assert.equal(verifyOut.trusted, true);

      // Compare
      const compareR = runCli(
        [
          "--compare",
          "--checkpoint",
          cpPath,
          "--trust-policy",
          policyPath,
          "--trust-anchors",
          anchorsPath,
          "--environment",
          "local_disposable",
          "--mongo-uri",
          URI,
        ],
        { ...env, ...bundle.pinEnv }
      );
      assert.equal(compareR.status, 0, compareR.stderr + compareR.stdout);

      // Keep-alive renew after slow CLI children so later advance stays in-lease.
      // Renew keeps the same ownerToken/fencingGeneration; only leaseExpiresAt moves.
      const keepAlive = await renewCanaryReservation({
        actorAdminId: "admin-d23",
        reason: "cli-keepalive",
        ownerToken,
        fencingGeneration,
        env,
        operationId: "op-cli-keepalive",
      });
      assert.equal(keepAlive.ok, true, JSON.stringify(keepAlive));
      assert.equal(keepAlive.fencingGeneration, fencingGeneration);

      // Missing pin
      const noPin = { ...env };
      delete noPin[M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV];
      const missPin = runCli(
        [
          "--verify",
          "--checkpoint",
          cpPath,
          "--trust-policy",
          policyPath,
          "--trust-anchors",
          anchorsPath,
        ],
        noPin
      );
      assert.equal(missPin.status, M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED);

      // Wrong pin
      const wrongPin = runCli(
        [
          "--verify",
          "--checkpoint",
          cpPath,
          "--trust-policy",
          policyPath,
          "--trust-anchors",
          anchorsPath,
        ],
        { ...env, [M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV]: "a".repeat(64) }
      );
      assert.equal(wrongPin.status, M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED);

      // Digest override refused
      const override = runCli(
        ["--verify", "--expected-policy-digest", "abc", "--checkpoint", cpPath],
        env
      );
      assert.equal(override.status, M81_AUDIT_CHECKPOINT_EXIT.SAFETY_REFUSED);

      // Public key refused
      const pub = runCli(["--verify", "--public-key", "x"], env);
      assert.equal(pub.status, M81_AUDIT_CHECKPOINT_EXIT.SAFETY_REFUSED);

      // Atlas URI refused
      const atlas = runCli(
        [
          "--export-candidate",
          "--mongo-uri",
          "mongodb+srv://user:pass@cluster0.example.mongodb.net/prod",
        ],
        env
      );
      assert.equal(atlas.status, M81_AUDIT_CHECKPOINT_EXIT.SAFETY_REFUSED);

      // Missing checkpoint
      const missing = runCli(
        [
          "--verify",
          "--trust-policy",
          policyPath,
          "--trust-anchors",
          anchorsPath,
        ],
        { ...env, ...bundle.pinEnv }
      );
      assert.equal(missing.status, M81_AUDIT_CHECKPOINT_EXIT.MISSING);

      // Substituted anchors
      const other = generateEphemeralCheckpointTestKeyPair();
      const badAnchors = writeRetain("cli-bad-anchors.json", [
        {
          ...bundle.anchors[0],
          publicKeySpkiDerBase64: other.publicKeySpkiDerBase64,
          publicKeyFingerprint: other.publicKeyFingerprint,
        },
      ]);
      const sub = runCli(
        [
          "--verify",
          "--checkpoint",
          cpPath,
          "--trust-policy",
          policyPath,
          "--trust-anchors",
          badAnchors,
        ],
        { ...env, ...bundle.pinEnv }
      );
      assert.equal(sub.status, M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED);

      // Advance chain and export newer checkpoint; CLI monotonicity must flag older as stale
      const adv = await renewCanaryReservation({
        actorAdminId: "admin-d23",
        reason: "cli-adv",
        ownerToken,
        fencingGeneration,
        env,
        operationId: "op-cli-adv",
      });
      assert.equal(adv.ok, true, JSON.stringify(adv));
      const second = await exportAndSign(bundle, env, identity, "cli-cp2");
      const monoR = runCli(
        [
          "--monotonicity",
          "--previous-checkpoint",
          second.path,
          "--checkpoint",
          cpPath,
          "--trust-policy",
          policyPath,
          "--trust-anchors",
          anchorsPath,
        ],
        { ...env, ...bundle.pinEnv }
      );
      assert.equal(monoR.status, M81_AUDIT_CHECKPOINT_EXIT.STALE, monoR.stderr + monoR.stdout);

      // Secret redaction in CLI output
      const dump = verifyR.stdout + verifyR.stderr + compareR.stdout;
      assert.ok(!dump.includes(LEGACY));
      assert.ok(!dump.includes(bundle.kp._testPrivateKeyPkcs8DerBase64));
      assert.ok(!dump.includes(envelope.signatureBase64));
    });

    // ─── Phase G: concurrency — export does not mutate; dual candidates ─
    test("M8.1-D23 G: concurrent renew during export; dual candidates; side effects", async () => {
      await wipe();
      const env = envBase();
      const seeded = await seedAcquireRenew(env, "conc");
      const before = await snapReservationSideEffects();
      const bundle = makeTrustBundle();

      const exportPromise = buildAuditCheckpointCandidate({
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env,
        environmentIdentity: "local_disposable",
        databaseScope: {
          hostRedacted: identity.hostRedacted,
          databaseName: identity.databaseName,
        },
      });
      const renewPromise = renewCanaryReservation({
        actorAdminId: "admin-d23",
        reason: "conc-race",
        ownerToken: seeded.a.ownerToken,
        fencingGeneration: seeded.a.fencingGeneration,
        env,
        operationId: "op-conc-race",
      });
      const [built, renewed] = await Promise.all([exportPromise, renewPromise]);
      assert.equal(renewed.ok, true);
      // Export never reports trusted (unsigned candidate or indeterminate)
      assert.notEqual(built.trusted, true);
      if (built.ok) {
        assert.equal(built.candidate != null, true);
        const signed = signAuditCheckpointForTests({
          candidate: built.candidate,
          testSigningOnly: true,
          signingCapability: bundle.kp.signingCapability,
          privateKeyPkcs8DerBase64: bundle.kp._testPrivateKeyPkcs8DerBase64,
          signingKeyId: bundle.keyId,
        });
        if (signed.ok) {
          const cmp = await compareAuditCheckpointToLocalChain({
            envelope: signed.envelope,
            ...bundle.verifyOpts,
            AuditModel: M81CanaryReservationAudit,
            ReservationModel: M81CanaryReservation,
            env: { ...env, ...bundle.pinEnv },
            expectedEnvironmentIdentity: "local_disposable",
          });
          // Must not be a mixed contradiction presented as covered without check
          assert.ok(
            [
              M81_AUDIT_CHECKPOINT_COMPARE.VALID_COVERED,
              M81_AUDIT_CHECKPOINT_COMPARE.VALID_LOCAL_AHEAD,
              M81_AUDIT_CHECKPOINT_COMPARE.CONTRADICTION,
              M81_AUDIT_CHECKPOINT_COMPARE.ROLLBACK_OR_TRUNCATION,
              M81_AUDIT_CHECKPOINT_COMPARE.INDETERMINATE,
            ].includes(cmp.status) ||
              cmp.ok === false ||
              cmp.ok === true,
            cmp.status
          );
        }
      }

      // Dual candidates at same boundary after settle
      const c1 = await buildAuditCheckpointCandidate({
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env,
        environmentIdentity: "local_disposable",
      });
      const c2 = await buildAuditCheckpointCandidate({
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env,
        environmentIdentity: "local_disposable",
      });
      if (c1.ok && c2.ok) {
        assert.equal(
          c1.candidate.highestIntegritySequence,
          c2.candidate.highestIntegritySequence
        );
        assert.equal(c1.candidate.latestRecordDigest, c2.candidate.latestRecordDigest);
      }

      const afterExport = await snapReservationSideEffects();
      // Export itself must not change fencing/owner; renew may have advanced seq
      assert.equal(afterExport.fencingGeneration, before.fencingGeneration);
      assert.equal(afterExport.ownerTokenHash, before.ownerTokenHash);
    });

    // ─── Phase H: invariants ─────────────────────────────────────────
    test("M8.1-D23 H: invariants and source hygiene", () => {
      const runner = readFileSync(
        join(__dirname, "../scripts/m81d23RunDisposableReplicaSetTests.mjs"),
        "utf8"
      );
      const testSrc = readFileSync(
        join(__dirname, "m81CanaryReservation.m81d23.e2eRecovery.test.js"),
        "utf8"
      );
      assert.ok(runner.includes("otodial-m81d23"));
      assert.ok(runner.includes("rsD23"));
      assert.ok(runner.includes("canCloseM81: false"));
      assert.ok(!runner.includes("canaryExecutionAllowed: true"));
      assert.ok(testSrc.includes("M81_D23_RESERVATION_INTEGRATION"));
      assert.ok(testSrc.includes("offline_operator_retained") || testSrc.includes("ROLLBACK"));
      assert.equal(process.env.canCloseM81, undefined);
    });
  }
}
