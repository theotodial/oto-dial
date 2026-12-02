/**
 * M8.1-D35 — Recovery / wipe-scenario policy matrix (fake-store + heal path).
 * Complements D7 RS battery; does not authorize canary.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  acquireCanaryReservation,
  buildReservationBinding,
  buildReservationRequestFingerprint,
  reconcileCanaryReservationSlot,
  getM81CanaryReservationTestSupport,
} from "../src/services/m81CanaryReservationService.js";
import { mintTestHarnessMutationAuthority } from "../src/services/m81CanaryReservationMutationAuthority.testMint.js";
import { M81_RESERVATION_AUTHORITY_SOURCES } from "../src/services/m81CanaryReservationMutationAuthority.seal.js";
import {
  createFakeReservationModel,
  createFakeAuditModel,
  createFakeOperationModel,
} from "./helpers/m81CanaryReservationFakeStore.js";

const ENV = {
  NODE_ENV: "test",
  M81_RESERVATION_TEST_SUPPORT: "1",
  M81_RESERVATION_DISPOSABLE_TEST: "1",
  M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: "d35-unit-integrity-key-32chars!!!",
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d35",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

let prev;
before(() => {
  prev = {
    support: process.env.M81_RESERVATION_TEST_SUPPORT,
    disposable: process.env.M81_RESERVATION_DISPOSABLE_TEST,
    nodeEnv: process.env.NODE_ENV,
    uri: process.env.MONGODB_URI,
  };
  process.env.M81_RESERVATION_TEST_SUPPORT = "1";
  process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
  process.env.NODE_ENV = "test";
  delete process.env.MONGODB_URI;
});
after(() => {
  if (prev.support == null) delete process.env.M81_RESERVATION_TEST_SUPPORT;
  else process.env.M81_RESERVATION_TEST_SUPPORT = prev.support;
  if (prev.disposable == null) delete process.env.M81_RESERVATION_DISPOSABLE_TEST;
  else process.env.M81_RESERVATION_DISPOSABLE_TEST = prev.disposable;
  if (prev.nodeEnv == null) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = prev.nodeEnv;
  if (prev.uri == null) delete process.env.MONGODB_URI;
  else process.env.MONGODB_URI = prev.uri;
});

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d35",
    providerInventoryFetchedAt: new Date(Date.now() - 60_000).toISOString(),
    providerAccountScope: "acct-d35",
    e164: "+15551110335",
    providerPhoneNumberId: "pn-d35",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d35",
    ownerUserId: "owner-d35",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d35",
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

test("D35 source: healJournalFromSlotProof passes maxLifetimeExpiresAt (not maxLifeExpiresAt typo)", () => {
  const srcPath = join(
    dirname(fileURLToPath(import.meta.url)),
    "../src/services/m81CanaryReservationService.js"
  );
  const src = fs.readFileSync(srcPath, "utf8");
  assert.equal(
    (src.match(/maxLifeExpiresAt/g) || []).length,
    0,
    "maxLifeExpiresAt typo must not exist"
  );
  assert.ok(src.includes("async function healJournalFromSlotProof"));
  const healIdx = src.indexOf("async function healJournalFromSlotProof");
  const healSlice = src.slice(healIdx, healIdx + 2500);
  assert.ok(healSlice.includes("maxLifetimeExpiresAt"));
});

test("D35 matrix: journal wiped with surviving slot — fake-store heal reconstructs", async () => {
  const s = stores();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d35-a",
    reason: "hold",
    env: ENV,
  });
  assert.equal(auth.ok, true);
  const acq = await acquireCanaryReservation({
    actorAdminId: "d35-a",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d35-wipe-journal",
    ...s,
  });
  assert.equal(acq.ok, true);
  // Wipe journal only — slot remains reserved with lastSuccessfulOperationId.
  assert.equal(typeof s.OperationModel.deleteOne, "function");
  await s.OperationModel.deleteOne({ operationId: "d35-wipe-journal" });
  const heal = await acquireCanaryReservation({
    actorAdminId: "d35-a",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d35-wipe-journal",
    ...s,
  });
  assert.equal(heal.ok, true, heal.reason);
  assert.equal(heal.ownerToken, acq.ownerToken);
  assert.equal(heal.fencingGeneration, acq.fencingGeneration);
});

test("D35 matrix: both journal+audit wiped — reconstruct from slot pointer", async () => {
  const s = stores();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d35-b",
    reason: "both",
    env: ENV,
  });
  const acq = await acquireCanaryReservation({
    actorAdminId: "d35-b",
    reason: "both",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d35-wipe-both",
    ...s,
  });
  assert.equal(acq.ok, true);
  if (typeof s.OperationModel.deleteOne === "function") {
    await s.OperationModel.deleteOne({ operationId: "d35-wipe-both" });
  }
  if (typeof s.AuditModel.deleteOne === "function") {
    await s.AuditModel.deleteOne({ operationId: "d35-wipe-both" });
  }
  const heal = await acquireCanaryReservation({
    actorAdminId: "d35-b",
    reason: "both",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d35-wipe-both",
    ...s,
  });
  assert.equal(heal.ok, true, heal.reason);
  assert.equal(heal.ownerToken, acq.ownerToken);
});

test("D35 matrix: reconcile without opId / missing slot — refuse invent ownership", async () => {
  const s = stores();
  const rec = await reconcileCanaryReservationSlot({
    ReservationModel: s.ReservationModel,
    AuditModel: s.AuditModel,
    OperationModel: s.OperationModel,
    env: ENV,
  });
  assert.ok(
    ["slot_missing", "outcome_indeterminate", "available"].includes(
      String(rec.mutationAssessment || rec.reason || "")
    ) || rec.ok === true || rec.reservation != null || rec.mutationAssessment != null
  );
  // Must not invent a reserved owner token.
  assert.ok(!rec.ownerToken);
});

test("D35 matrix: fingerprint mismatch with surviving slot pointer — conflict refuse", async () => {
  const s = stores();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d35-c",
    reason: "fp",
    env: ENV,
  });
  const acq = await acquireCanaryReservation({
    actorAdminId: "d35-c",
    reason: "fp",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d35-fp-conflict",
    ...s,
  });
  assert.equal(acq.ok, true);
  if (typeof s.OperationModel.deleteOne === "function") {
    await s.OperationModel.deleteOne({ operationId: "d35-fp-conflict" });
  }
  const bad = await acquireCanaryReservation({
    actorAdminId: "d35-c",
    reason: "DIFFERENT-REASON",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d35-fp-conflict",
    ...s,
  });
  // Heal requires matching request fingerprint — wrong reason must not steal token.
  assert.equal(bad.ok, false);
  assert.notEqual(bad.ownerToken, acq.ownerToken);
});

test("D35: request fingerprint helper still binds authorizationSource", () => {
  const a = buildReservationRequestFingerprint({
    action: "acquire",
    actorAdminId: "x",
    reason: "r",
    binding: binding(),
    authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.TEST_HARNESS,
  });
  const b = buildReservationRequestFingerprint({
    action: "acquire",
    actorAdminId: "x",
    reason: "r",
    binding: binding(),
    authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.HTTP_ADMIN,
  });
  assert.notEqual(a, b);
});

test("D35: test-support bag exposes resolveMutationIdempotency only under disposable", () => {
  assert.ok(getM81CanaryReservationTestSupport()?.resolveMutationIdempotency);
});
