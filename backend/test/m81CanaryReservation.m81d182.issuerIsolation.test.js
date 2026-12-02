/**
 * M8.1-D18.2: Internal reservation authority issuer isolation.
 * Proves public bootstrap cannot mint JIT authority; legitimate JIT still can.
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
  releaseCanaryReservation,
  invalidateCanaryReservation,
  reconcileCanaryReservationSlot,
  revalidateCanaryReservationJustInTime,
  buildReservationBinding,
  authorizeReservationMutation,
  M81_RESERVATION_AUTHORITY_SOURCES,
} from "../src/services/m81CanaryReservationService.js";
import {
  enableInternalReservationAuthorityIssuer,
  isInternalReservationAuthorityIssuerEnabled,
  mintInternalServiceMutationAuthority,
} from "../src/services/m81CanaryReservationMutationAuthority.internalMint.js";
import {
  createFakeReservationModel,
  createFakeAuditModel,
  createFakeOperationModel,
} from "./helpers/m81CanaryReservationFakeStore.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const NOW = new Date();
const ENV = {
  M81_RESERVATION_TEST_SUPPORT: "1",
  M81_RESERVATION_DISPOSABLE_TEST: "1",
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d182",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
  TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND: "false",
};

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d182-original",
    providerInventoryFetchedAt: new Date(NOW.getTime() - 60_000).toISOString(),
    providerAccountScope: "acct-d182",
    e164: "+15551110182",
    providerPhoneNumberId: "pn-d182",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d182",
    ownerUserId: "owner-d182",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d182",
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
  prev = {
    s: process.env.M81_RESERVATION_TEST_SUPPORT,
    d: process.env.M81_RESERVATION_DISPOSABLE_TEST,
  };
  process.env.M81_RESERVATION_TEST_SUPPORT = "1";
  process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
});
after(() => {
  if (prev.s == null) delete process.env.M81_RESERVATION_TEST_SUPPORT;
  else process.env.M81_RESERVATION_TEST_SUPPORT = prev.s;
  if (prev.d == null) delete process.env.M81_RESERVATION_DISPOSABLE_TEST;
  else process.env.M81_RESERVATION_DISPOSABLE_TEST = prev.d;
});

test("M8.1-D18.2 unrelated module cannot bootstrap issuer", () => {
  for (let i = 0; i < 3; i += 1) {
    const r = enableInternalReservationAuthorityIssuer();
    assert.equal(r.ok, false);
    assert.equal(r.reason, "internal_issuer_bootstrap_removed");
  }
  assert.equal(isInternalReservationAuthorityIssuerEnabled(), false);
});

test("M8.1-D18.2 direct import of internalMint cannot create authority", () => {
  const minted = mintInternalServiceMutationAuthority({
    serviceIdentity: "m81-jit-revalidate",
    reason: "jit_evidence_fingerprint_changed",
    allowedActions: ["invalidate", "acquire"],
  });
  assert.equal(minted.ok, false);
  assert.equal(minted.authority, null);
  assert.equal(minted.reason, "internal_authority_mint_not_public");
});

test("M8.1-D18.2 reservation service does not export enable/mint internal APIs", () => {
  assert.equal(typeof reservationService.enableInternalReservationAuthorityIssuer, "undefined");
  assert.equal(typeof reservationService.mintInternalServiceMutationAuthority, "undefined");
  assert.equal(typeof reservationService.mintJitInvalidateAuthorityForWorkflow, "undefined");
});

test("M8.1-D18.2 service source has no enableInternal call / no public mintInternal import usage for bootstrap", () => {
  const src = readFileSync(
    join(__dirname, "../src/services/m81CanaryReservationService.js"),
    "utf8"
  );
  assert.equal(src.includes("enableInternalReservationAuthorityIssuer"), false);
  assert.equal(src.includes("from \"./m81CanaryReservationMutationAuthority.internalMint.js\""), false);
  assert.ok(src.includes("mintJitInvalidateAuthorityForWorkflow"));
  assert.ok(src.includes('allowedActions: ["invalidate"]'));
  assert.ok(src.includes("m81-jit-revalidate"));
});

test("M8.1-D18.2 internalMint module source is refuse-only", () => {
  const src = readFileSync(
    join(__dirname, "../src/services/m81CanaryReservationMutationAuthority.internalMint.js"),
    "utf8"
  );
  assert.ok(src.includes("internal_issuer_bootstrap_removed"));
  assert.ok(src.includes("internal_authority_mint_not_public"));
  assert.equal(src.includes("sealReservationMutationAuthority"), false);
  assert.equal(src.includes("issuerEnabled = true"), false);
});

test("M8.1-D18.2 HTTP control does not import internal mint for issuance", () => {
  const src = readFileSync(
    join(__dirname, "../src/services/m81CanaryReservationHttpControl.js"),
    "utf8"
  );
  assert.equal(
    /from\s+[\"'].*internalMint/.test(src),
    false
  );
});

test("M8.1-D18.2 reconcile / read-only path does not mint internal authority", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const acq = await acquireCanaryReservation({
    actorAdminId: "admin-d182",
    reason: "seed",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(acq.ok, true);
  const auditsBefore = (AuditModel.rows || []).length;
  const rec = await reconcileCanaryReservationSlot({
    ReservationModel,
    AuditModel,
    OperationModel,
    expectedOwnerToken: acq.ownerToken,
    expectedFencingGeneration: acq.fencingGeneration,
  });
  assert.equal(rec.ok, true);
  assert.equal((AuditModel.rows || []).length, auditsBefore);
  const slot = await ReservationModel.findOne({}).lean();
  assert.equal(slot.status, "reserved");
  assert.equal(slot.ownerToken, acq.ownerToken);
});

test("M8.1-D18.2 forged job/HTTP-shaped args cannot activate internal mint", () => {
  const payloads = [
    { body: { enableInternalReservationAuthorityIssuer: true } },
    { job: { serviceIdentity: "m81-jit-revalidate" } },
    { actorAdminId: "m81-jit-revalidate", reason: "jit_evidence_fingerprint_changed" },
  ];
  for (const p of payloads) {
    const minted = mintInternalServiceMutationAuthority(p);
    assert.equal(minted.ok, false);
    assert.equal(minted.authority, null);
  }
  const authz = authorizeReservationMutation({
    actorAdminId: "m81-jit-revalidate",
    reason: "jit_evidence_fingerprint_changed",
    env: { NODE_ENV: "production" },
    action: "invalidate",
  });
  assert.equal(authz.ok, false);
});

test("M8.1-D18.2 legitimate JIT fingerprint change invalidates via private workflow", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const acq = await acquireCanaryReservation({
    actorAdminId: "admin-d182",
    reason: "seed-jit",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(acq.ok, true);
  assert.equal(acq.fencingGeneration, 1);

  // Tamper stored fingerprint so JIT rebuild diverges → evidence_fingerprint_changed.
  assert.ok(ReservationModel._state?.doc?.binding);
  ReservationModel._state.doc = {
    ...ReservationModel._state.doc,
    binding: {
      ...ReservationModel._state.doc.binding,
      evidenceFingerprint: "fp-d182-TAMPERED",
    },
  };

  const jit = await revalidateCanaryReservationJustInTime({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    providerFetch: {
      ok: true,
      rows: [],
      fetchedAt: new Date(NOW.getTime() - 30_000).toISOString(),
      complete: true,
      accountScope: "acct-d182",
    },
    candidate: {
      applicationPhoneNumberId: "app-d182",
      applicationOwnerId: "owner-d182",
      e164: "+15551110182",
      providerPhoneNumberId: "pn-d182",
      providerClassification: "call_control",
      telephonyCredentialStatus: "ready",
      telephonyCredentialConnectionId: "cred-conn-1",
      providerInventoryMissing: true,
    },
    env: ENV,
    now: NOW.toISOString(),
    ReservationModel,
    AuditModel,
  });

  assert.equal(jit.canaryExecutionAllowed, false);
  assert.ok(
    Array.isArray(jit.blockers) &&
      jit.blockers.includes("evidence_fingerprint_changed"),
    `blockers=${JSON.stringify(jit.blockers)}`
  );

  const slot = await ReservationModel.findOne({}).lean();
  assert.equal(slot.status, "invalidated");
  assert.equal(slot.ownerToken, null);

  const invAudit = (AuditModel.rows || []).find(
    (a) => a.action === "invalidate" && a.outcome === "ok"
  );
  assert.ok(invAudit, "JIT must write invalidate audit");
  assert.equal(
    invAudit.meta?.authorizationSource,
    M81_RESERVATION_AUTHORITY_SOURCES.INTERNAL_SERVICE
  );
});

test("M8.1-D18.2 public mintInternal cannot be used for acquire/renew/release", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const minted = mintInternalServiceMutationAuthority({
    serviceIdentity: "m81-jit-revalidate",
    reason: "jit_evidence_fingerprint_changed",
  });
  assert.equal(minted.authority, null);

  const acq = await acquireCanaryReservation({
    mutationAuthority: minted.authority,
    actorAdminId: "m81-jit-revalidate",
    reason: "jit_evidence_fingerprint_changed",
    binding: binding(),
    now: NOW,
    env: { NODE_ENV: "production" },
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(acq.ok, false);
});

test("M8.1-D18.2 production/test separation for bare JIT actor string", () => {
  const authz = authorizeReservationMutation({
    actorAdminId: "m81-jit-revalidate",
    reason: "jit_evidence_fingerprint_changed",
    env: {
      NODE_ENV: "production",
      M81_RESERVATION_TEST_SUPPORT: "1",
      M81_RESERVATION_DISPOSABLE_TEST: "1",
    },
    action: "invalidate",
  });
  assert.equal(authz.ok, false);
});

test("M8.1-D18.2 duplicate enable calls never unlock mint", () => {
  enableInternalReservationAuthorityIssuer();
  enableInternalReservationAuthorityIssuer();
  assert.equal(isInternalReservationAuthorityIssuerEnabled(), false);
  assert.equal(
    mintInternalServiceMutationAuthority({
      serviceIdentity: "m81-jit-revalidate",
      reason: "jit_evidence_fingerprint_changed",
    }).ok,
    false
  );
});
