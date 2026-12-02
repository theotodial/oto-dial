/**
 * M8.1-D20: Audit integrity key lifecycle, versioning & rotation.
 * Fake-store / unit only. No Atlas. No key material leakage assertions.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  reconcileCanaryReservationSlot,
  buildReservationBinding,
  verifyReservationAuditIntegrity,
  describeAuditIntegrityKeyringRedacted,
  assessIntegrityKeyRetirement,
  resolveAuditIntegrityKeyring,
  M81_AUDIT_LEGACY_KEY_ID,
  M81_AUDIT_INTEGRITY_MODE,
} from "../src/services/m81CanaryReservationService.js";
import {
  computeAuditRecordDigest,
  sealAuditRecordForInsert,
  verifyAuditRecordDigest,
  resolveVerificationKeyForRecord,
  usesLegacyCanonicalization,
} from "../src/services/m81CanaryReservationAuditIntegrity.js";
import {
  createFakeReservationModel,
  createFakeAuditModel,
  createFakeOperationModel,
} from "./helpers/m81CanaryReservationFakeStore.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const NOW = new Date();
const LEGACY_KEY = "d20-legacy-integrity-key-32chars!!";
const V2_KEY = "d20-v2-integrity-key-material-32ch!";
const V3_KEY = "d20-v3-integrity-key-material-32ch!";

function baseEnv(overrides = {}) {
  return {
    M81_RESERVATION_TEST_SUPPORT: "1",
    M81_RESERVATION_DISPOSABLE_TEST: "1",
    M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
    M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
    M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d20",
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
    evidenceFingerprint: "fp-d20",
    providerInventoryFetchedAt: new Date(NOW.getTime() - 60_000).toISOString(),
    providerAccountScope: "acct-d20",
    e164: "+15551110200",
    providerPhoneNumberId: "pn-d20",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d20",
    ownerUserId: "owner-d20",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d20",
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

function keyringEnv(activeId, keys) {
  return baseEnv({
    M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: JSON.stringify(keys),
    M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: activeId,
  });
}

let prev;
before(() => {
  prev = { ...process.env };
  Object.assign(process.env, {
    M81_RESERVATION_TEST_SUPPORT: "1",
    M81_RESERVATION_DISPOSABLE_TEST: "1",
  });
});
after(() => {
  for (const k of Object.keys(process.env)) {
    if (!(k in prev)) delete process.env[k];
  }
  Object.assign(process.env, prev);
});

test("M8.1-D20 legacy single-key seals and verifies with legacy key id", async () => {
  const env = baseEnv({
    M81_RESERVATION_AUDIT_INTEGRITY_KEY: LEGACY_KEY,
  });
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const a = await acquireCanaryReservation({
    actorAdminId: "admin-d20",
    reason: "legacy-seal",
    binding: binding(),
    now: NOW,
    env,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(a.ok, true);
  assert.equal(AuditModel.rows[0].integrityKeyId, M81_AUDIT_LEGACY_KEY_ID);
  assert.equal(usesLegacyCanonicalization(AuditModel.rows[0].integrityKeyId), true);
  const v = await verifyReservationAuditIntegrity({
    AuditModel,
    ReservationModel,
    env,
  });
  assert.equal(v.trusted, true, JSON.stringify(v.findings));
  assert.deepEqual(v.keyIdsSeen, [M81_AUDIT_LEGACY_KEY_ID]);
});

test("M8.1-D20 versioned active key binds integrityKeyId into digest", async () => {
  const env = keyringEnv("v2", [
    { id: "v2", key: V2_KEY },
  ]);
  const sealed = await sealAuditRecordForInsert(
    {
      operationId: "op-v2",
      action: "acquire",
      outcome: "ok",
      reason: "v2",
      slotKey: "m81-canary",
    },
    { AuditModel: createFakeAuditModel(), env }
  );
  assert.equal(sealed.doc.integrityKeyId, "v2");
  assert.equal(usesLegacyCanonicalization("v2"), false);
  const ok = verifyAuditRecordDigest(sealed.doc, env);
  assert.equal(ok.ok, true);
  // Tamper key id → digest mismatch (key id is bound).
  sealed.doc.integrityKeyId = "v3";
  const bad = verifyAuditRecordDigest(sealed.doc, env);
  assert.equal(bad.ok, false);
});

test("M8.1-D20 mixed-key historical chain verifies", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const envLegacy = baseEnv({
    M81_RESERVATION_AUDIT_INTEGRITY_KEY: LEGACY_KEY,
  });
  const a = await acquireCanaryReservation({
    actorAdminId: "admin-d20",
    reason: "phase1",
    binding: binding(),
    now: NOW,
    env: envLegacy,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(a.ok, true);

  // Rotation: keep legacy for verify, activate v2 for new writes.
  const envRotated = keyringEnv("v2", [
    { id: M81_AUDIT_LEGACY_KEY_ID, key: LEGACY_KEY },
    { id: "v2", key: V2_KEY },
  ]);
  const r = await renewCanaryReservation({
    ownerToken: a.ownerToken,
    fencingGeneration: a.fencingGeneration,
    actorAdminId: "admin-d20",
    reason: "phase2",
    now: NOW,
    env: envRotated,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(r.ok, true);
  assert.equal(AuditModel.rows[0].integrityKeyId, M81_AUDIT_LEGACY_KEY_ID);
  assert.equal(AuditModel.rows[1].integrityKeyId, "v2");

  const v = await verifyReservationAuditIntegrity({
    AuditModel,
    ReservationModel,
    env: envRotated,
  });
  assert.equal(v.trusted, true, JSON.stringify(v.findings));
  assert.ok(v.keyIdsSeen.includes(M81_AUDIT_LEGACY_KEY_ID));
  assert.ok(v.keyIdsSeen.includes("v2"));
});

test("M8.1-D20 concurrent writers with shared keyring stay consistent", async () => {
  const env = keyringEnv("v2", [
    { id: M81_AUDIT_LEGACY_KEY_ID, key: LEGACY_KEY },
    { id: "v2", key: V2_KEY },
  ]);
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const results = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      acquireCanaryReservation({
        actorAdminId: `admin-${i}`,
        reason: `race-${i}`,
        binding: binding({ evidenceFingerprint: `fp-${i}` }),
        now: NOW,
        env,
        ReservationModel,
        AuditModel,
        OperationModel,
        operationId: `op-d20-race-${i}`,
      })
    )
  );
  assert.equal(results.filter((x) => x.ok).length, 1);
  const v = await verifyReservationAuditIntegrity({
    AuditModel,
    ReservationModel,
    env,
  });
  assert.equal(v.trusted, true, JSON.stringify(v.findings));
});

test("M8.1-D20 duplicate key ids fail closed", () => {
  const env = keyringEnv("v2", [
    { id: "v2", key: V2_KEY },
    { id: "v2", key: V3_KEY },
  ]);
  const ring = resolveAuditIntegrityKeyring(env);
  assert.equal(ring.ok, false);
  assert.ok(ring.findings.some((f) => /duplicate_key_id/.test(f)));
  const diag = describeAuditIntegrityKeyringRedacted(env);
  assert.equal(diag.ok, false);
  assert.ok(!JSON.stringify(diag).includes(V2_KEY));
});

test("M8.1-D20 missing active key id with multi-key ring fails closed", () => {
  const env = baseEnv({
    M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: JSON.stringify([
      { id: "v1", key: LEGACY_KEY },
      { id: "v2", key: V2_KEY },
    ]),
  });
  const ring = resolveAuditIntegrityKeyring(env);
  assert.equal(ring.ok, false);
  assert.equal(ring.reason, "audit_integrity_active_key_id_missing");
});

test("M8.1-D20 missing historical key fails verification", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const env1 = keyringEnv("v2", [{ id: "v2", key: V2_KEY }]);
  const a = await acquireCanaryReservation({
    actorAdminId: "admin-d20",
    reason: "need-v2",
    binding: binding(),
    now: NOW,
    env: env1,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(a.ok, true);
  // Deploy rollback: only legacy key present — v2 historical key missing.
  const envRollback = baseEnv({
    M81_RESERVATION_AUDIT_INTEGRITY_KEY: LEGACY_KEY,
  });
  const v = await verifyReservationAuditIntegrity({
    AuditModel,
    ReservationModel,
    env: envRollback,
  });
  assert.equal(v.trusted, false);
  assert.ok(
    v.findings.some((f) => /historical_key_missing:v2/.test(f)),
    JSON.stringify(v.findings)
  );
});

test("M8.1-D20 unknown record key id fails closed", () => {
  const env = keyringEnv("v2", [{ id: "v2", key: V2_KEY }]);
  const doc = {
    operationId: "op-x",
    action: "acquire",
    outcome: "ok",
    reason: "x",
    slotKey: "m81-canary",
    integritySequence: 1,
    prevRecordDigest: null,
    integrityAlg: "hmac-sha256-v1",
    integrityMode: M81_AUDIT_INTEGRITY_MODE.CONFIGURED,
    integrityKeyId: "unknown-key",
    recordDigest: "ab".repeat(32),
  };
  const r = resolveVerificationKeyForRecord(doc, env);
  assert.equal(r.ok, false);
  assert.ok(/historical_key_missing:unknown-key/.test(r.reason));
});

test("M8.1-D20 wrong key material fails digest verify", async () => {
  const envGood = keyringEnv("v2", [{ id: "v2", key: V2_KEY }]);
  const sealed = await sealAuditRecordForInsert(
    {
      operationId: "op-wrong",
      action: "acquire",
      outcome: "ok",
      reason: "x",
      slotKey: "m81-canary",
    },
    { AuditModel: createFakeAuditModel(), env: envGood }
  );
  const envBad = keyringEnv("v2", [
    { id: "v2", key: "d20-WRONG-integrity-key-material!!" },
  ]);
  const v = verifyAuditRecordDigest(sealed.doc, envBad);
  assert.equal(v.ok, false);
  assert.equal(v.reason, "audit_record_digest_mismatch");
});

test("M8.1-D20 invalid key length rejected", () => {
  const env = keyringEnv("v2", [{ id: "v2", key: "too-short" }]);
  const ring = resolveAuditIntegrityKeyring(env);
  assert.equal(ring.ok, false);
  assert.ok(ring.findings.some((f) => /too_short/.test(f)));
});

test("M8.1-D20 test keys rejected in production mode", () => {
  const env = keyringEnv("test-v1", [
    { id: "test-v1", key: V2_KEY, testOnly: true },
  ]);
  env.NODE_ENV = "production";
  const ring = resolveAuditIntegrityKeyring(env);
  assert.equal(ring.ok, false);
  assert.ok(ring.findings.some((f) => /test_key_in_production/.test(f)));
});

test("M8.1-D20 restart between key introduction and activation stays safe", () => {
  // Key introduced for verify but active still legacy — new seals use legacy.
  const env = keyringEnv(M81_AUDIT_LEGACY_KEY_ID, [
    { id: M81_AUDIT_LEGACY_KEY_ID, key: LEGACY_KEY },
    { id: "v2", key: V2_KEY },
  ]);
  const ring = resolveAuditIntegrityKeyring(env);
  assert.equal(ring.ok, true);
  assert.equal(ring.activeKeyId, M81_AUDIT_LEGACY_KEY_ID);
});

test("M8.1-D20 deployment rollback after activation needs prior keys", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const envV2 = keyringEnv("v2", [
    { id: M81_AUDIT_LEGACY_KEY_ID, key: LEGACY_KEY },
    { id: "v2", key: V2_KEY },
  ]);
  await acquireCanaryReservation({
    actorAdminId: "admin-d20",
    reason: "on-v2",
    binding: binding(),
    now: NOW,
    env: envV2,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  // Rollback active to legacy but keep v2 in ring → still verifies.
  const envKeep = keyringEnv(M81_AUDIT_LEGACY_KEY_ID, [
    { id: M81_AUDIT_LEGACY_KEY_ID, key: LEGACY_KEY },
    { id: "v2", key: V2_KEY },
  ]);
  let v = await verifyReservationAuditIntegrity({
    AuditModel,
    ReservationModel,
    env: envKeep,
  });
  assert.equal(v.trusted, true);
  // Drop v2 from ring → untrusted.
  const envDrop = keyringEnv(M81_AUDIT_LEGACY_KEY_ID, [
    { id: M81_AUDIT_LEGACY_KEY_ID, key: LEGACY_KEY },
  ]);
  v = await verifyReservationAuditIntegrity({
    AuditModel,
    ReservationModel,
    env: envDrop,
  });
  assert.equal(v.trusted, false);
});

test("M8.1-D20 old-key retirement blocked while records depend on it", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const env = keyringEnv("v2", [
    { id: M81_AUDIT_LEGACY_KEY_ID, key: LEGACY_KEY },
    { id: "v2", key: V2_KEY },
  ]);
  // Seal with legacy by temporarily activating it.
  const envLeg = keyringEnv(M81_AUDIT_LEGACY_KEY_ID, [
    { id: M81_AUDIT_LEGACY_KEY_ID, key: LEGACY_KEY },
    { id: "v2", key: V2_KEY },
  ]);
  await acquireCanaryReservation({
    actorAdminId: "admin-d20",
    reason: "legacy-row",
    binding: binding(),
    now: NOW,
    env: envLeg,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  const blocked = await assessIntegrityKeyRetirement({
    keyId: M81_AUDIT_LEGACY_KEY_ID,
    AuditModel,
  });
  assert.equal(blocked.retireable, false);
  assert.ok(blocked.count >= 1);

  const free = await assessIntegrityKeyRetirement({
    keyId: "v3-never-used",
    AuditModel,
  });
  assert.equal(free.retireable, true);
});

test("M8.1-D20 tip key metadata tamper detected", async () => {
  const env = keyringEnv("v2", [{ id: "v2", key: V2_KEY }]);
  const { ReservationModel, AuditModel, OperationModel } = stores();
  await acquireCanaryReservation({
    actorAdminId: "admin-d20",
    reason: "tip",
    binding: binding(),
    now: NOW,
    env,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  ReservationModel._state.doc.auditChainTipKeyId = "forged-key";
  const v = await verifyReservationAuditIntegrity({
    AuditModel,
    ReservationModel,
    env,
  });
  assert.equal(v.trusted, false);
  assert.ok(v.findings.some((f) => /tip_key_id_mismatch/.test(f)));
});

test("M8.1-D20 wrong active key does not rewrite historical digests", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const env1 = keyringEnv("v2", [{ id: "v2", key: V2_KEY }]);
  await acquireCanaryReservation({
    actorAdminId: "admin-d20",
    reason: "hist",
    binding: binding(),
    now: NOW,
    env: env1,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  const originalDigest = AuditModel.rows[0].recordDigest;
  // Flip active to v3 but keep v2 for verify — historical digest unchanged.
  const env2 = keyringEnv("v3", [
    { id: "v2", key: V2_KEY },
    { id: "v3", key: V3_KEY },
  ]);
  const v = await verifyReservationAuditIntegrity({
    AuditModel,
    ReservationModel,
    env: env2,
  });
  assert.equal(v.trusted, true);
  assert.equal(AuditModel.rows[0].recordDigest, originalDigest);
  assert.equal(AuditModel.rows[0].integrityKeyId, "v2");
});

test("M8.1-D20 reconcile remains read-only; no key leakage", async () => {
  const env = keyringEnv("v2", [{ id: "v2", key: V2_KEY }]);
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const a = await acquireCanaryReservation({
    actorAdminId: "admin-d20",
    reason: "recon",
    binding: binding(),
    now: NOW,
    env,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  const before = AuditModel.rows.length;
  const rec = await reconcileCanaryReservationSlot({
    expectedOwnerToken: a.ownerToken,
    env,
    ReservationModel,
    AuditModel,
    OperationModel,
    verifyAuditIntegrity: true,
  });
  assert.equal(rec.ok, true);
  assert.equal(rec.leaseNotExtendedByReconcile, true);
  assert.equal(AuditModel.rows.length, before);
  const dump = JSON.stringify(rec);
  assert.ok(!dump.includes(V2_KEY));
  assert.ok(!dump.includes(a.ownerToken));
  const diag = describeAuditIntegrityKeyringRedacted(env);
  assert.ok(!JSON.stringify(diag).includes(V2_KEY));
  assert.equal(diag.canaryExecutionAllowed, false);
});

test("M8.1-D20 malformed keyring JSON fails closed", () => {
  const env = baseEnv({
    M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: "{not-json",
    M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: "v2",
  });
  const ring = resolveAuditIntegrityKeyring(env);
  assert.equal(ring.ok, false);
  assert.equal(ring.reason, "audit_integrity_keyring_malformed_json");
});

test("M8.1-D20 invariants and source hygiene", () => {
  const src = readFileSync(
    join(__dirname, "../src/services/m81CanaryReservationAuditIntegrity.js"),
    "utf8"
  );
  assert.ok(src.includes("M81_AUDIT_LEGACY_KEY_ID"));
  assert.ok(src.includes("historical_key_missing"));
  assert.ok(src.includes("database_local_tamper_evidence"));
  assert.ok(!/expireAfterSeconds|TTL/.test(src));
  const diag = describeAuditIntegrityKeyringRedacted(baseEnv());
  assert.equal(diag.canaryExecutionAllowed, false);
  assert.equal(diag.operationallyVerified, false);
  assert.equal(diag.m81Status, "CRITICAL_OPEN");
});
