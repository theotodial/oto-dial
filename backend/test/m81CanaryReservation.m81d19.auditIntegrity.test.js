/**
 * M8.1-D19: Reservation audit tamper resistance & integrity verification.
 * Fake store / unit only unless INTEGRITY_KEY set for local disposable runs.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import * as reservationService from "../src/services/m81CanaryReservationService.js";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  reconcileCanaryReservationSlot,
  buildReservationBinding,
  verifyReservationAuditIntegrity,
  getM81CanaryReservationTestSupport,
  M81_AUDIT_INTEGRITY_MODE,
} from "../src/services/m81CanaryReservationService.js";
import {
  computeAuditRecordDigest,
  sealAuditRecordForInsert,
  verifyAuditRecordDigest,
  classifyAuditIntegrityForReconcile,
  timingSafeEqualHex,
} from "../src/services/m81CanaryReservationAuditIntegrity.js";
import {
  createFakeReservationModel,
  createFakeAuditModel,
  createFakeOperationModel,
} from "./helpers/m81CanaryReservationFakeStore.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const NOW = new Date();
const INTEGRITY_KEY = "d19-test-integrity-key-32chars-min!!";

const ENV = {
  NODE_ENV: "test",
  M81_RESERVATION_TEST_SUPPORT: "1",
  M81_RESERVATION_DISPOSABLE_TEST: "1",
  // D24: disposable/test-looking keys require explicit allow outside production.
  M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: INTEGRITY_KEY,
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d19",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
  TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND: "false",
};

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d19",
    providerInventoryFetchedAt: new Date(NOW.getTime() - 60_000).toISOString(),
    providerAccountScope: "acct-d19",
    e164: "+15551110190",
    providerPhoneNumberId: "pn-d19",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d19",
    ownerUserId: "owner-d19",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d19",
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

let prev;
before(() => {
  prev = { ...process.env };
  Object.assign(process.env, {
    NODE_ENV: "test",
    M81_RESERVATION_TEST_SUPPORT: "1",
    M81_RESERVATION_DISPOSABLE_TEST: "1",
    M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
    M81_RESERVATION_AUDIT_INTEGRITY_KEY: INTEGRITY_KEY,
  });
});
after(() => {
  for (const k of [
    "NODE_ENV",
    "M81_RESERVATION_TEST_SUPPORT",
    "M81_RESERVATION_DISPOSABLE_TEST",
    "M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS",
    "M81_RESERVATION_AUDIT_INTEGRITY_KEY",
  ]) {
    if (prev[k] == null) delete process.env[k];
    else process.env[k] = prev[k];
  }
});

test("M8.1-D19 successful mutations seal chained digests", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const a = await acquireCanaryReservation({
    actorAdminId: "admin-d19",
    reason: "seed",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(a.ok, true);
  const renew = await renewCanaryReservation({
    ownerToken: a.ownerToken,
    fencingGeneration: a.fencingGeneration,
    actorAdminId: "admin-d19",
    reason: "renew",
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(renew.ok, true);

  assert.equal(AuditModel.rows.length >= 2, true);
  const sorted = [...AuditModel.rows].sort(
    (x, y) => Number(x.integritySequence) - Number(y.integritySequence)
  );
  assert.equal(sorted[0].integritySequence, 1);
  assert.equal(sorted[0].prevRecordDigest, null);
  assert.ok(sorted[0].recordDigest);
  assert.equal(sorted[0].integrityMode, M81_AUDIT_INTEGRITY_MODE.CONFIGURED);
  assert.equal(sorted[1].integritySequence, 2);
  assert.equal(sorted[1].prevRecordDigest, sorted[0].recordDigest);

  const v = await verifyReservationAuditIntegrity({
    AuditModel,
    ReservationModel,
    env: ENV,
  });
  assert.equal(v.trusted, true);
  assert.equal(v.ok, true);
  assert.equal(v.findings.length, 0);
  assert.ok(ReservationModel._state?.doc?.auditChainTipSequence >= 2);
});

test("M8.1-D19 tampered payload / actor / generation detected", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const a = await acquireCanaryReservation({
    actorAdminId: "admin-d19",
    reason: "seed",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(a.ok, true);
  const row = AuditModel.rows[0];
  row.actorAdminIdRedacted = "forged-actor";
  let v = await verifyReservationAuditIntegrity({ AuditModel, env: ENV });
  assert.equal(v.trusted, false);
  assert.ok(v.findings.some((f) => f.startsWith("audit_record_digest_mismatch")));

  row.actorAdminIdRedacted = "admin…19"; // still wrong digest
  row.fencingGeneration = 999;
  v = await verifyReservationAuditIntegrity({ AuditModel, env: ENV });
  assert.equal(v.trusted, false);

  row.action = "release";
  v = await verifyReservationAuditIntegrity({ AuditModel, env: ENV });
  assert.equal(v.trusted, false);
});

test("M8.1-D19 broken predecessor hash / reorder / duplicate detected", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const a = await acquireCanaryReservation({
    actorAdminId: "admin-d19",
    reason: "seed",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  await renewCanaryReservation({
    ownerToken: a.ownerToken,
    fencingGeneration: a.fencingGeneration,
    actorAdminId: "admin-d19",
    reason: "renew",
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  const sorted = [...AuditModel.rows].sort(
    (x, y) => Number(x.integritySequence) - Number(y.integritySequence)
  );
  sorted[1].prevRecordDigest = "deadbeef";
  let v = await verifyReservationAuditIntegrity({ AuditModel, env: ENV });
  assert.ok(v.findings.some((f) => f.startsWith("broken_prev_record_digest")));

  sorted[1].prevRecordDigest = sorted[0].recordDigest;
  sorted[1].integritySequence = 1;
  v = await verifyReservationAuditIntegrity({ AuditModel, env: ENV });
  assert.ok(
    v.findings.some(
      (f) =>
        f.includes("integrity_sequence_gap_or_reorder") ||
        f.includes("duplicate") ||
        f.startsWith("audit_record_digest_mismatch")
    )
  );
});

test("M8.1-D19 missing audit + fabricated entry detected via reconcile/verify", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const a = await acquireCanaryReservation({
    actorAdminId: "admin-d19",
    reason: "seed",
    binding: binding(),
    now: NOW,
    env: ENV,
    operationId: "op-d19-missing",
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(a.ok, true);
  // Remove audit row (simulate privileged delete) — disposable fake store.
  AuditModel.rows.splice(0, AuditModel.rows.length);
  for (const j of OperationModel.rows) {
    if (j.operationId === "op-d19-missing") j.auditWritten = false;
  }
  const rec = await reconcileCanaryReservationSlot({
    operationId: "op-d19-missing",
    ReservationModel,
    AuditModel,
    OperationModel,
    env: ENV,
  });
  assert.equal(rec.mutationAssessment, "committed_audit_missing");

  // Fabricate unsigned row
  AuditModel.rows.push({
    operationId: "op-fabricated",
    action: "acquire",
    outcome: "ok",
    slotKey: "m81-canary",
    integritySequence: 1,
    prevRecordDigest: null,
    recordDigest: "00".repeat(32),
    integrityMode: M81_AUDIT_INTEGRITY_MODE.CONFIGURED,
    integrityAlg: "hmac-sha256-v1",
    createdAt: new Date(),
  });
  const v = await verifyReservationAuditIntegrity({ AuditModel, env: ENV });
  assert.equal(v.trusted, false);
  assert.ok(v.findings.some((f) => f.includes("digest_mismatch") || f.includes("broken_prev")));
});

test("M8.1-D19 unconfigured key never reports trusted", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const savedKey = process.env.M81_RESERVATION_AUDIT_INTEGRITY_KEY;
  delete process.env.M81_RESERVATION_AUDIT_INTEGRITY_KEY;
  try {
    const envNoKey = { ...ENV };
    delete envNoKey.M81_RESERVATION_AUDIT_INTEGRITY_KEY;
    const a = await acquireCanaryReservation({
      actorAdminId: "admin-d19",
      reason: "seed",
      binding: binding(),
      now: NOW,
      env: envNoKey,
      ReservationModel,
      AuditModel,
      OperationModel,
    });
    assert.equal(a.ok, true);
    assert.equal(AuditModel.rows[0].integrityMode, M81_AUDIT_INTEGRITY_MODE.UNCONFIGURED);
    assert.equal(AuditModel.rows[0].recordDigest, null);
    const v = await verifyReservationAuditIntegrity({
      AuditModel,
      env: envNoKey,
    });
    assert.equal(v.trusted, false);
    assert.equal(v.integrityConfigured, false);
    const cls = classifyAuditIntegrityForReconcile(v);
    assert.equal(cls.auditIntegrityTrusted, false);
    assert.equal(cls.auditIntegrityStatus, "unconfigured");
  } finally {
    if (savedKey == null) delete process.env.M81_RESERVATION_AUDIT_INTEGRITY_KEY;
    else process.env.M81_RESERVATION_AUDIT_INTEGRITY_KEY = savedKey;
  }
});

test("M8.1-D19 caller-supplied digests are ignored on seal", async () => {
  const AuditModel = createFakeAuditModel();
  const sealed = await sealAuditRecordForInsert(
    {
      operationId: "op-ignore",
      action: "acquire",
      outcome: "ok",
      slotKey: "m81-canary",
      recordDigest: "forged",
      prevRecordDigest: "forged-prev",
      integritySequence: 99,
    },
    { AuditModel, env: ENV }
  );
  assert.notEqual(sealed.doc.recordDigest, "forged");
  assert.equal(sealed.doc.integritySequence, 1);
  assert.equal(sealed.doc.prevRecordDigest, null);
  assert.equal(verifyAuditRecordDigest(sealed.doc, ENV).ok, true);
});

test("M8.1-D19 reconcile surfaces integrity failure fail-closed", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const a = await acquireCanaryReservation({
    actorAdminId: "admin-d19",
    reason: "seed",
    binding: binding(),
    now: NOW,
    env: ENV,
    operationId: "op-d19-int",
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(a.ok, true);
  AuditModel.rows[0].reason = "tampered-reason";
  const rec = await reconcileCanaryReservationSlot({
    operationId: "op-d19-int",
    ReservationModel,
    AuditModel,
    OperationModel,
    env: ENV,
  });
  assert.equal(rec.auditIntegrityTrusted, false);
  assert.equal(rec.auditIntegrityStatus, "failed");
  assert.equal(rec.journalAuditDivergence, "audit_integrity_verification_failed");
  assert.equal(rec.leaseNotExtendedByReconcile, true);
  assert.equal(rec.canaryExecutionAllowed, false);
});

test("M8.1-D19 test support has no audit update/delete; service has no destructive exports", () => {
  assert.equal(typeof reservationService.writeAudit, "undefined");
  const support = getM81CanaryReservationTestSupport();
  assert.ok(support);
  assert.equal(typeof support.writeAudit, "function");
  assert.equal(typeof support.verifyReservationAuditIntegrity, "function");
  assert.equal(typeof support.deleteAudit, "undefined");
  assert.equal(typeof support.updateAudit, "undefined");
  const src = readFileSync(
    join(__dirname, "../src/services/m81CanaryReservationService.js"),
    "utf8"
  );
  assert.equal(/AuditModel\.(updateOne|deleteMany|findOneAndUpdate)/.test(src), false);
});

test("M8.1-D19 no token leakage in sealed canonical payload", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const a = await acquireCanaryReservation({
    actorAdminId: "admin-d19",
    reason: "seed",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(a.ok, true);
  const dump = JSON.stringify(AuditModel.rows);
  assert.ok(!dump.includes(a.ownerToken));
  const digest = computeAuditRecordDigest(AuditModel.rows[0], INTEGRITY_KEY);
  assert.equal(digest, AuditModel.rows[0].recordDigest);
});

test("M8.1-D19 changed operation id breaks unique chain semantics", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  await acquireCanaryReservation({
    actorAdminId: "admin-d19",
    reason: "seed",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  AuditModel.rows[0].operationId = "op-rewritten-id";
  const v = await verifyReservationAuditIntegrity({ AuditModel, env: ENV });
  assert.equal(v.trusted, false);
  assert.ok(v.findings.some((f) => f.includes("digest_mismatch")));
});

test("M8.1-D19 model source enforces append-only hooks", () => {
  const src = readFileSync(
    join(__dirname, "../src/models/M81CanaryReservationAudit.js"),
    "utf8"
  );
  assert.ok(src.includes("m81_audit_append_only_violation"));
  assert.ok(src.includes("deleteMany"));
  assert.ok(src.includes("recordDigest"));
  assert.ok(!/expireAfterSeconds|TTL/.test(src));
});

test("M8.1-D19 empty chain never trusted; timing-safe compare; first seq must be 1", async () => {
  const { AuditModel } = stores();
  const empty = await verifyReservationAuditIntegrity({
    AuditModel,
    env: ENV,
  });
  assert.equal(empty.trusted, false);
  assert.ok(empty.findings.includes("audit_chain_empty"));

  const hex = "ab".repeat(32);
  assert.equal(timingSafeEqualHex(hex, hex), true);
  assert.equal(timingSafeEqualHex(hex, "cd".repeat(32)), false);

  AuditModel.rows.push({
    operationId: "op-gap-start",
    action: "acquire",
    outcome: "ok",
    reason: "gap",
    slotKey: "m81-canary",
    integritySequence: 5,
    prevRecordDigest: null,
    recordDigest: computeAuditRecordDigest(
      {
        operationId: "op-gap-start",
        action: "acquire",
        outcome: "ok",
        reason: "gap",
        slotKey: "m81-canary",
        integritySequence: 5,
        prevRecordDigest: null,
        integrityAlg: "hmac-sha256-v1",
        integrityMode: M81_AUDIT_INTEGRITY_MODE.CONFIGURED,
        meta: {},
      },
      INTEGRITY_KEY
    ),
    integrityAlg: "hmac-sha256-v1",
    integrityMode: M81_AUDIT_INTEGRITY_MODE.CONFIGURED,
  });
  const gapped = await verifyReservationAuditIntegrity({
    AuditModel,
    env: ENV,
  });
  assert.equal(gapped.trusted, false);
  assert.ok(
    gapped.findings.some((f) => /expected_1_got_5/.test(f)),
    JSON.stringify(gapped.findings)
  );
});
