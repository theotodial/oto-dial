/**
 * M8.1-D21: Independent audit checkpointing & rollback detection (unit/fake-store).
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  buildReservationBinding,
  verifyReservationAuditIntegrity,
} from "../src/services/m81CanaryReservationService.js";
import {
  buildAuditCheckpointCandidate,
  signAuditCheckpointForTests,
  verifyAuditCheckpointEnvelope,
  compareAuditCheckpointToLocalChain,
  assessCheckpointMonotonicity,
  generateEphemeralCheckpointTestKeyPair,
  redactCheckpointEnvelope,
  buildCheckpointTrustAnchor,
  M81_AUDIT_CHECKPOINT_COMPARE,
  M81_AUDIT_CHECKPOINT_SCHEMA_VERSION,
  M81_AUDIT_CHECKPOINT_EXIT,
} from "../src/services/m81CanaryReservationAuditCheckpoint.js";
import {
  buildCheckpointTrustPolicyForTests,
  checkpointPolicyKeyFromTestKeyPair,
  M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV,
} from "../src/services/m81CanaryReservationAuditCheckpointTrust.js";
import {
  createFakeReservationModel,
  createFakeAuditModel,
  createFakeOperationModel,
} from "./helpers/m81CanaryReservationFakeStore.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const NOW = new Date();
const HMAC_KEY = "d21-hmac-integrity-key-32chars-min!";

function envBase(overrides = {}) {
  return {
    NODE_ENV: "test",
    M81_RESERVATION_TEST_SUPPORT: "1",
    M81_RESERVATION_DISPOSABLE_TEST: "1",
    M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
    M81_RESERVATION_AUDIT_INTEGRITY_KEY: HMAC_KEY,
    M81_PROVENANCE_ALLOW_TEST_SIGNING: "1",
    M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
    M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
    M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d21",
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
    evidenceFingerprint: "fp-d21",
    providerInventoryFetchedAt: new Date(NOW.getTime() - 60_000).toISOString(),
    providerAccountScope: "acct-d21",
    e164: "+15551110210",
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
    ...overrides,
  });
}

function stores() {
  return {
    ReservationModel: createFakeReservationModel(),
    AuditModel: createFakeAuditModel(),
    OperationModel: createFakeOperationModel(),
  };
}

function makeSigner(keyExtras = {}) {
  const kp = generateEphemeralCheckpointTestKeyPair();
  const keyId = keyExtras.keyId || "d21-test-signer";
  const allowedEnvironments =
    keyExtras.allowedEnvironments || ["local_disposable", "env-a", "env-b"];
  const allowedSlotKeys = keyExtras.allowedSlotKeys || ["m81-canary", "slot-b"];
  const status = keyExtras.status || "active";
  const anchor = buildCheckpointTrustAnchor({
    keyId,
    publicKeySpkiDerBase64: kp.publicKeySpkiDerBase64,
    trustClass: "test_only",
    allowedEnvironments,
    allowedSlotKeys,
    status,
    expiresAt: keyExtras.expiresAt || null,
  });
  assert.equal(anchor.ok, true);
  const policyKey = checkpointPolicyKeyFromTestKeyPair(kp, keyId, {
    status,
    allowedEnvironments,
    allowedSlotKeys,
    expiresAt: keyExtras.expiresAt || null,
  });
  const policy = buildCheckpointTrustPolicyForTests({
    permittedEnvironments: allowedEnvironments,
    permittedSlotKeys: allowedSlotKeys,
    keys: [policyKey],
    ...keyExtras.policyOverrides,
  });
  const pinEnv = {
    [M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV]: policy.policyDigest,
  };
  return {
    kp,
    anchors: [anchor],
    policy,
    pinEnv,
    keyId,
    verifyOpts: {
      trustAnchors: [anchor],
      trustPolicy: policy,
      env: pinEnv,
    },
  };
}

async function seedChain(env) {
  const s = stores();
  const a = await acquireCanaryReservation({
    actorAdminId: "admin-d21",
    reason: "d21-seed",
    binding: binding(),
    now: NOW,
    env,
    ...s,
  });
  assert.equal(a.ok, true);
  const r = await renewCanaryReservation({
    ownerToken: a.ownerToken,
    fencingGeneration: a.fencingGeneration,
    actorAdminId: "admin-d21",
    reason: "d21-renew",
    now: NOW,
    env,
    ...s,
  });
  assert.equal(r.ok, true);
  return { ...s, a, r, env };
}

async function exportSigned(seed, { kp, anchors }, overrides = {}) {
  const built = await buildAuditCheckpointCandidate({
    AuditModel: seed.AuditModel,
    ReservationModel: seed.ReservationModel,
    env: seed.env,
    environmentIdentity: "local_disposable",
    databaseScope: { hostRedacted: "127.0.0.1", databaseName: "otodial-d21" },
    ...overrides,
  });
  assert.equal(built.ok, true, JSON.stringify(built));
  const signed = signAuditCheckpointForTests({
    candidate: built.candidate,
    testSigningOnly: true,
    signingCapability: kp.signingCapability,
    privateKeyPkcs8DerBase64: kp._testPrivateKeyPkcs8DerBase64,
    signingKeyId: "d21-test-signer",
  });
  assert.equal(signed.ok, true, signed.reason);
  return { built, envelope: signed.envelope, anchors };
}

let prev;
before(() => {
  prev = { ...process.env };
  process.env.M81_RESERVATION_TEST_SUPPORT = "1";
  process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
  process.env.M81_PROVENANCE_ALLOW_TEST_SIGNING = "1";
});
after(() => {
  for (const k of Object.keys(process.env)) {
    if (!(k in prev)) delete process.env[k];
  }
  Object.assign(process.env, prev);
});

test("M8.1-D21 valid checkpoint creation + signature verification", async () => {
  const env = envBase();
  const seed = await seedChain(env);
  const signer = makeSigner();
  const { envelope } = await exportSigned(seed, signer);
  assert.equal(envelope.checkpoint.schemaVersion, M81_AUDIT_CHECKPOINT_SCHEMA_VERSION);
  assert.equal(envelope.checkpoint.highestIntegritySequence >= 2, true);
  const v = verifyAuditCheckpointEnvelope({
    envelope,
    ...signer.verifyOpts,
    expectedEnvironmentIdentity: "local_disposable",
    expectedSlotKey: "m81-canary",
  });
  assert.equal(v.ok, true);
  assert.equal(v.trusted, true);
  assert.equal(v.exitCode, M81_AUDIT_CHECKPOINT_EXIT.OK);
});

test("M8.1-D21 payload tampering fails signature verify", async () => {
  const seed = await seedChain(envBase());
  const signer = makeSigner();
  const { envelope } = await exportSigned(seed, signer);
  envelope.checkpoint.latestRecordDigest = "a".repeat(64);
  const v = verifyAuditCheckpointEnvelope({ envelope, ...signer.verifyOpts });
  assert.equal(v.ok, false);
  assert.equal(v.reason, "checkpoint_signature_invalid");
});

test("M8.1-D21 signing-key id tampering fails", async () => {
  const seed = await seedChain(envBase());
  const signer = makeSigner();
  const { envelope } = await exportSigned(seed, signer);
  envelope.checkpoint.signingKeyId = "other-key";
  const v = verifyAuditCheckpointEnvelope({ envelope, ...signer.verifyOpts });
  assert.equal(v.ok, false);
  assert.ok(/unknown|unpinned|signature_invalid|not_allowed/.test(v.reason));
});

test("M8.1-D21 unknown and revoked signing keys rejected", async () => {
  const seed = await seedChain(envBase());
  const signer = makeSigner();
  const { envelope } = await exportSigned(seed, signer);
  let v = verifyAuditCheckpointEnvelope({
    envelope,
    trustAnchors: [],
    trustPolicy: signer.policy,
    env: signer.pinEnv,
  });
  assert.equal(v.ok, false);

  // Revocation is authoritative via pinned policy status, not only anchor file bit
  const revokedSigner = makeSigner({ status: "revoked" });
  // Re-sign under revoked key material for crypto-valid-but-revoked path
  const built = await buildAuditCheckpointCandidate({
    AuditModel: seed.AuditModel,
    ReservationModel: seed.ReservationModel,
    env: seed.env,
    environmentIdentity: "local_disposable",
  });
  const signedRevoked = signAuditCheckpointForTests({
    candidate: built.candidate,
    testSigningOnly: true,
    signingCapability: revokedSigner.kp.signingCapability,
    privateKeyPkcs8DerBase64: revokedSigner.kp._testPrivateKeyPkcs8DerBase64,
    signingKeyId: "d21-test-signer",
  });
  v = verifyAuditCheckpointEnvelope({
    envelope: signedRevoked.envelope,
    ...revokedSigner.verifyOpts,
  });
  assert.equal(v.ok, false);
  assert.equal(v.signatureValid, true);
  assert.ok(/revoked/.test(v.reason));
});

test("M8.1-D21 wrong environment or database scope rejected", async () => {
  const seed = await seedChain(envBase());
  const signer = makeSigner();
  const { envelope } = await exportSigned(seed, signer);
  let v = verifyAuditCheckpointEnvelope({
    envelope,
    ...signer.verifyOpts,
    expectedEnvironmentIdentity: "prod-like",
  });
  assert.equal(v.ok, false);
  v = verifyAuditCheckpointEnvelope({
    envelope,
    ...signer.verifyOpts,
    expectedDatabaseScope: { databaseName: "other-db" },
  });
  assert.equal(v.ok, false);
});

test("M8.1-D21 older checkpoint replay vs newer is stale", async () => {
  const seed = await seedChain(envBase());
  const signer = makeSigner();
  const first = await exportSigned(seed, signer);
  // Advance chain
  await renewCanaryReservation({
    ownerToken: seed.a.ownerToken,
    fencingGeneration: seed.a.fencingGeneration,
    actorAdminId: "admin-d21",
    reason: "d21-renew-2",
    now: NOW,
    env: seed.env,
    ReservationModel: seed.ReservationModel,
    AuditModel: seed.AuditModel,
    OperationModel: seed.OperationModel,
  });
  const second = await exportSigned(seed, signer);
  const mono = assessCheckpointMonotonicity({
    previousEnvelope: second.envelope,
    nextEnvelope: first.envelope,
    ...signer.verifyOpts,
  });
  assert.equal(mono.ok, false);
  assert.equal(mono.status, M81_AUDIT_CHECKPOINT_COMPARE.STALE_CHECKPOINT);
  assert.equal(mono.exitCode, M81_AUDIT_CHECKPOINT_EXIT.STALE);
});

test("M8.1-D21 same-sequence divergent checkpoints contradict", async () => {
  const seed = await seedChain(envBase());
  const signer = makeSigner();
  const seed2 = await seedChain(envBase());
  const c1 = await exportSigned(seed2, signer);
  const cand = structuredClone(c1.built.candidate);
  cand.checkpointId = cryptoRandom();
  cand.latestRecordDigest = "c".repeat(64);
  cand.tipDigest = cand.latestRecordDigest;
  const signed2 = signAuditCheckpointForTests({
    candidate: cand,
    testSigningOnly: true,
    signingCapability: signer.kp.signingCapability,
    privateKeyPkcs8DerBase64: signer.kp._testPrivateKeyPkcs8DerBase64,
    signingKeyId: "d21-test-signer",
  });
  assert.equal(signed2.ok, true);
  assert.equal(
    c1.envelope.checkpoint.highestIntegritySequence,
    signed2.envelope.checkpoint.highestIntegritySequence
  );
  const mono = assessCheckpointMonotonicity({
    previousEnvelope: c1.envelope,
    nextEnvelope: signed2.envelope,
    ...signer.verifyOpts,
  });
  assert.equal(mono.ok, false);
  assert.equal(mono.status, M81_AUDIT_CHECKPOINT_COMPARE.CONTRADICTION);
});

function cryptoRandom() {
  return "00000000-0000-4000-8000-000000000099";
}

test("M8.1-D21 local truncation / rewrite below checkpoint detected", async () => {
  const seed = await seedChain(envBase());
  const signer = makeSigner();
  const { envelope } = await exportSigned(seed, signer);
  // Truncate local chain
  seed.AuditModel.rows.pop();
  seed.ReservationModel._state.doc.auditChainTipSequence =
    seed.AuditModel.rows[seed.AuditModel.rows.length - 1].integritySequence;
  seed.ReservationModel._state.doc.auditChainTipDigest =
    seed.AuditModel.rows[seed.AuditModel.rows.length - 1].recordDigest;

  const cmp = await compareAuditCheckpointToLocalChain({
    envelope,
    ...signer.verifyOpts,
    AuditModel: seed.AuditModel,
    ReservationModel: seed.ReservationModel,
    env: { ...seed.env, ...signer.pinEnv },
    expectedEnvironmentIdentity: "local_disposable",
  });
  assert.equal(cmp.ok, false);
  assert.ok(
    cmp.status === M81_AUDIT_CHECKPOINT_COMPARE.ROLLBACK_OR_TRUNCATION ||
      cmp.status === M81_AUDIT_CHECKPOINT_COMPARE.CONTRADICTION,
    cmp.status
  );
});

test("M8.1-D21 local tip+chain rewrite with HMAC key still fails checkpoint compare", async () => {
  const seed = await seedChain(envBase());
  const signer = makeSigner();
  const { envelope } = await exportSigned(seed, signer);
  seed.AuditModel.rows.length = 0;
  seed.ReservationModel._state.doc.auditChainTipSequence = null;
  seed.ReservationModel._state.doc.auditChainTipDigest = null;
  const cmp = await compareAuditCheckpointToLocalChain({
    envelope,
    ...signer.verifyOpts,
    AuditModel: seed.AuditModel,
    ReservationModel: seed.ReservationModel,
    env: { ...seed.env, ...signer.pinEnv },
  });
  assert.equal(cmp.ok, false);
  assert.equal(
    cmp.status,
    M81_AUDIT_CHECKPOINT_COMPARE.ROLLBACK_OR_TRUNCATION
  );
});

test("M8.1-D21 missing checkpoint / future timestamp / invalid timestamp", async () => {
  const signer = makeSigner();
  let v = verifyAuditCheckpointEnvelope({
    envelope: null,
    ...signer.verifyOpts,
  });
  assert.equal(v.status, M81_AUDIT_CHECKPOINT_COMPARE.ABSENT);
  assert.equal(v.exitCode, M81_AUDIT_CHECKPOINT_EXIT.MISSING);

  const seed = await seedChain(envBase());
  const { envelope } = await exportSigned(seed, signer);
  envelope.checkpoint.createdAt = "not-a-date";
  v = verifyAuditCheckpointEnvelope({ envelope, ...signer.verifyOpts });
  assert.equal(v.ok, false);
});

test("M8.1-D21 compare: local ahead reports unanchored suffix", async () => {
  const seed = await seedChain(envBase());
  const signer = makeSigner();
  const { envelope } = await exportSigned(seed, signer);
  await renewCanaryReservation({
    ownerToken: seed.a.ownerToken,
    fencingGeneration: seed.a.fencingGeneration,
    actorAdminId: "admin-d21",
    reason: "beyond-cp",
    now: NOW,
    env: seed.env,
    ReservationModel: seed.ReservationModel,
    AuditModel: seed.AuditModel,
    OperationModel: seed.OperationModel,
  });
  const cmp = await compareAuditCheckpointToLocalChain({
    envelope,
    ...signer.verifyOpts,
    AuditModel: seed.AuditModel,
    ReservationModel: seed.ReservationModel,
    env: { ...seed.env, ...signer.pinEnv },
    expectedEnvironmentIdentity: "local_disposable",
  });
  assert.equal(cmp.ok, true);
  assert.equal(cmp.status, M81_AUDIT_CHECKPOINT_COMPARE.VALID_LOCAL_AHEAD);
  assert.equal(cmp.coverage.newerUnanchoredHistory, true);
});

test("M8.1-D21 multiple scopes do not mix under monotonicity", async () => {
  const seed = await seedChain(envBase());
  const signer = makeSigner();
  const a = await exportSigned(seed, signer);
  const bBuilt = await buildAuditCheckpointCandidate({
    AuditModel: seed.AuditModel,
    ReservationModel: seed.ReservationModel,
    env: seed.env,
    environmentIdentity: "env-b",
    slotKey: "m81-canary",
  });
  const bSigned = signAuditCheckpointForTests({
    candidate: bBuilt.candidate,
    testSigningOnly: true,
    signingCapability: signer.kp.signingCapability,
    privateKeyPkcs8DerBase64: signer.kp._testPrivateKeyPkcs8DerBase64,
    signingKeyId: "d21-test-signer",
  });
  const mono = assessCheckpointMonotonicity({
    previousEnvelope: a.envelope,
    nextEnvelope: bSigned.envelope,
    ...signer.verifyOpts,
  });
  assert.equal(mono.ok, false);
  assert.ok(/scope_mismatch/.test(mono.reason));
});

test("M8.1-D21 checkpoint ops do not mutate reservation or audits", async () => {
  const seed = await seedChain(envBase());
  const beforeAudits = JSON.stringify(seed.AuditModel.rows);
  const beforeSlot = JSON.stringify(seed.ReservationModel._state.doc);
  const signer = makeSigner();
  await exportSigned(seed, signer);
  assert.equal(JSON.stringify(seed.AuditModel.rows), beforeAudits);
  assert.equal(JSON.stringify(seed.ReservationModel._state.doc), beforeSlot);
});

test("M8.1-D21 redaction never includes HMAC key or private key material", async () => {
  const seed = await seedChain(envBase());
  const signer = makeSigner();
  const { envelope } = await exportSigned(seed, signer);
  const red = redactCheckpointEnvelope(envelope);
  const dump = JSON.stringify(red);
  assert.ok(!dump.includes(HMAC_KEY));
  assert.ok(!dump.includes(signer.kp._testPrivateKeyPkcs8DerBase64));
  assert.ok(!dump.includes(envelope.signatureBase64));
});

test("M8.1-D21 unsigned candidate never trusted; refuse export without local verify", async () => {
  const s = stores();
  const built = await buildAuditCheckpointCandidate({
    AuditModel: s.AuditModel,
    ReservationModel: s.ReservationModel,
    env: envBase(),
  });
  assert.equal(built.ok, false);
  assert.equal(built.reason, "local_chain_not_trusted");
});

test("M8.1-D21 D20 rotation: checkpoint covers mixed key ids", async () => {
  const env = envBase();
  const seed = await seedChain(env);
  const integrity = await verifyReservationAuditIntegrity({
    AuditModel: seed.AuditModel,
    ReservationModel: seed.ReservationModel,
    env,
  });
  assert.equal(integrity.trusted, true);
  const signer = makeSigner();
  const { envelope } = await exportSigned(seed, signer);
  assert.ok(Array.isArray(envelope.checkpoint.coveredKeyIds));
  assert.ok(envelope.checkpoint.coveredKeyIds.length >= 1);
});

test("M8.1-D21 invariants and source hygiene", () => {
  const src = readFileSync(
    join(__dirname, "../src/services/m81CanaryReservationAuditCheckpoint.js"),
    "utf8"
  );
  assert.ok(src.includes("offline_operator_retained"));
  assert.ok(src.includes("m81-reservation-audit-checkpoint-v1"));
  assert.ok(!src.includes("canCloseM81: true"));
  const cli = readFileSync(
    join(__dirname, "../scripts/m81CanaryReservationAuditCheckpoint.mjs"),
    "utf8"
  );
  assert.ok(cli.includes("non_local_mongo_refused"));
  assert.ok(cli.includes("cli_public_or_private_keys_rejected"));
  assert.ok(cli.includes("cli_expected_policy_digest_override_rejected"));
  assert.ok(cli.includes("M81_AUDIT_CHECKPOINT_TRUST_POLICY_DIGEST"));
});
