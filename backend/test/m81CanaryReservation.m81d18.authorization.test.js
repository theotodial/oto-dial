/**
 * M8.1-D18: Reservation mutation authorization (updated for D18.1 channel isolation).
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
  reconcileCanaryReservationSlot,
  buildReservationBinding,
  authorizeReservationMutation,
  resolveReservationMutationAuthority,
  isReservationMutationAuthority,
  detectForgedActorFields,
  M81_CANARY_RESERVATION_ADMIN_ROLE,
  M81_RESERVATION_AUTHORITY_SOURCES,
  publicReservationView,
  getM81CanaryReservationTestSupport,
} from "../src/services/m81CanaryReservationService.js";
import { mintHttpAdminMutationAuthority } from "../src/services/m81CanaryReservationMutationAuthority.httpMint.js";
import { mintTrustedLocalCliMutationAuthority } from "../src/services/m81CanaryReservationMutationAuthority.cliMint.js";
import {
  mintInternalServiceMutationAuthority,
  enableInternalReservationAuthorityIssuer,
  isInternalReservationAuthorityIssuerEnabled,
} from "../src/services/m81CanaryReservationMutationAuthority.internalMint.js";
import { mintTestHarnessMutationAuthority } from "../src/services/m81CanaryReservationMutationAuthority.testMint.js";
import {
  executeAuthorizedHttpReservationMutation,
  listForbiddenMintImportsForHttpRoutes,
} from "../src/services/m81CanaryReservationHttpControl.js";
import { attachAuthoritativeAdminPrincipalForTests } from "../src/services/m81AdminRequestPrincipal.js";
import {
  createFakeReservationModel,
  createFakeAuditModel,
  createFakeOperationModel,
} from "./helpers/m81CanaryReservationFakeStore.js";
import { getRequiredAdminRolesForPath } from "../src/constants/adminAccess.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const NOW = new Date();
const ENV = {
  NODE_ENV: "test",
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d18",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
  TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND: "false",
  M81_RESERVATION_TEST_SUPPORT: "1",
  M81_RESERVATION_DISPOSABLE_TEST: "1",
};

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d18",
    providerInventoryFetchedAt: new Date(NOW.getTime() - 30 * 60 * 1000).toISOString(),
    providerAccountScope: "acct-d18",
    e164: "+15551110018",
    providerPhoneNumberId: "pn-d18",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d18",
    ownerUserId: "owner-d18",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d18",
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

function adminReq({
  userId = "admin-user-1",
  role = "admin",
  status = "active",
  adminRoles = [M81_CANARY_RESERVATION_ADMIN_ROLE],
  body = {},
  query = {},
  headers = {},
  attachPrincipal = true,
} = {}) {
  const req = {
    userId,
    user: { _id: userId, role, status, adminRoles },
    body,
    query,
    headers,
  };
  if (attachPrincipal) {
    const attached = attachAuthoritativeAdminPrincipalForTests(req, req.user, ENV);
    assert.equal(attached.ok, true, attached.reason);
  }
  return req;
}

let prevSupport;
let prevDisposable;
let prevNodeEnv;
before(() => {
  prevSupport = process.env.M81_RESERVATION_TEST_SUPPORT;
  prevDisposable = process.env.M81_RESERVATION_DISPOSABLE_TEST;
  prevNodeEnv = process.env.NODE_ENV;
  process.env.M81_RESERVATION_TEST_SUPPORT = "1";
  process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
  process.env.NODE_ENV = "test";
});
after(() => {
  if (prevSupport == null) delete process.env.M81_RESERVATION_TEST_SUPPORT;
  else process.env.M81_RESERVATION_TEST_SUPPORT = prevSupport;
  if (prevDisposable == null) delete process.env.M81_RESERVATION_DISPOSABLE_TEST;
  else process.env.M81_RESERVATION_DISPOSABLE_TEST = prevDisposable;
  if (prevNodeEnv == null) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = prevNodeEnv;
});

test("M8.1-D18 missing mutation authority rejected outside disposable runtime", () => {
  const savedS = process.env.M81_RESERVATION_TEST_SUPPORT;
  const savedD = process.env.M81_RESERVATION_DISPOSABLE_TEST;
  const savedN = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  delete process.env.M81_RESERVATION_TEST_SUPPORT;
  delete process.env.M81_RESERVATION_DISPOSABLE_TEST;
  const authz = authorizeReservationMutation({
    actorAdminId: "forged-admin",
    reason: "no-authority",
    env: { NODE_ENV: "production" },
  });
  if (savedS == null) delete process.env.M81_RESERVATION_TEST_SUPPORT;
  else process.env.M81_RESERVATION_TEST_SUPPORT = savedS;
  if (savedD == null) delete process.env.M81_RESERVATION_DISPOSABLE_TEST;
  else process.env.M81_RESERVATION_DISPOSABLE_TEST = savedD;
  if (savedN == null) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = savedN;
  process.env.M81_RESERVATION_TEST_SUPPORT = "1";
  process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
  process.env.NODE_ENV = "test";
  assert.equal(authz.ok, false);
  assert.equal(authz.reason, "mutation_authority_required");
});

test("M8.1-D18 fabricated HTTP req without principal rejected", () => {
  const minted = mintHttpAdminMutationAuthority({
    req: {
      userId: "admin-user-1",
      user: {
        _id: "admin-user-1",
        role: "admin",
        status: "active",
        adminRoles: [M81_CANARY_RESERVATION_ADMIN_ROLE],
      },
      body: {},
      query: {},
      headers: {},
    },
    reason: "attempt",
  });
  assert.equal(minted.ok, false);
  assert.equal(minted.reason, "admin_authz_principal_required");
});

test("M8.1-D18 non-admin principal / insufficient permission rejected", () => {
  const req = {
    userId: "u1",
    user: { _id: "u1", role: "admin", status: "active", adminRoles: ["users"] },
    body: {},
    query: {},
    headers: {},
  };
  attachAuthoritativeAdminPrincipalForTests(req, req.user, ENV);
  const minted = mintHttpAdminMutationAuthority({ req, reason: "attempt" });
  assert.equal(minted.ok, false);
  assert.equal(minted.reason, "insufficient_admin_permission");
});

test("M8.1-D18 correct authorized admin mints and mutates", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const minted = mintHttpAdminMutationAuthority({
    req: adminReq({ userId: "admin-auth-ok" }),
    reason: "authorized-acquire",
    action: "acquire",
  });
  assert.equal(minted.ok, true);
  assert.equal(minted.authorizationSource, M81_RESERVATION_AUTHORITY_SOURCES.HTTP_ADMIN);
  assert.ok(isReservationMutationAuthority(minted.authority));

  const acq = await acquireCanaryReservation({
    mutationAuthority: minted.authority,
    reason: minted.reason,
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(acq.ok, true);
  const okAudit = (AuditModel.rows || []).find((a) => a.outcome === "ok");
  assert.ok(okAudit);
  assert.equal(okAudit.meta?.authorizationSource, M81_RESERVATION_AUTHORITY_SOURCES.HTTP_ADMIN);
});

test("M8.1-D18 forged actor fields on principal request rejected", () => {
  const minted = mintHttpAdminMutationAuthority({
    req: adminReq({
      userId: "real-admin",
      body: { actorAdminId: "forged-other" },
    }),
    reason: "x",
  });
  assert.equal(minted.ok, false);
  assert.equal(minted.reason, "forged_actor_identity_rejected");
});

test("M8.1-D18 forged actor on sealed authority rejected at mutation", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const minted = mintTestHarnessMutationAuthority({
    env: ENV,
    actorAdminId: "admin-a",
    reason: "legit",
  });
  const r = await acquireCanaryReservation({
    mutationAuthority: minted.authority,
    actorAdminId: "admin-b-forged",
    reason: "legit",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "actor_identity_forged");
});

test("M8.1-D18 forged/plain mutationAuthority rejected", () => {
  const plain = {
    kind: "m81-d18-reservation-mutation-authority",
    actorAdminId: "smuggled",
  };
  assert.equal(resolveReservationMutationAuthority(plain), null);
  const authz = authorizeReservationMutation({
    mutationAuthority: plain,
    reason: "x",
    env: { NODE_ENV: "production" },
  });
  assert.equal(authz.ok, false);
  assert.equal(authz.reason, "forged_or_plain_mutation_authority");
});

test("M8.1-D18 CLI --admin-id alone is not authentication; gate required", () => {
  const prevCli = process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI;
  delete process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI;
  try {
    const denied = mintTrustedLocalCliMutationAuthority({
      env: {},
      operatorAttestedAdminId: "anyone",
      reason: "cli-attempt",
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.reason, "trusted_local_cli_gate_required");

    // D30: caller-only CLI gate is insufficient without process env.
    const callerOnly = mintTrustedLocalCliMutationAuthority({
      env: { M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI: "1" },
      operatorAttestedAdminId: "ops-attested",
      reason: "local-ops",
    });
    assert.equal(callerOnly.ok, false);
    assert.equal(callerOnly.reason, "trusted_local_cli_gate_required");

    process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI = "1";
    const ok = mintTrustedLocalCliMutationAuthority({
      env: { M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI: "1" },
      operatorAttestedAdminId: "ops-attested",
      reason: "local-ops",
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.securityClassification, "trusted_local_administrative_tool");
  } finally {
    if (prevCli == null) delete process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI;
    else process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI = prevCli;
  }
});

test("M8.1-D18 unauthorized renew/release without authority", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const acq = await acquireCanaryReservation({
    actorAdminId: "owner-admin",
    reason: "seed",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(acq.ok, true);

  const renew = await renewCanaryReservation({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    actorAdminId: "thief",
    reason: "steal-renew",
    now: NOW,
    env: { NODE_ENV: "production" },
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(renew.ok, false);
  assert.equal(renew.reason, "mutation_authority_required");

  const release = await releaseCanaryReservation({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    actorAdminId: "thief",
    reason: "steal-release",
    env: { NODE_ENV: "production" },
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(release.ok, false);
  assert.equal(release.reason, "mutation_authority_required");
});

test("M8.1-D18 same-operation replay with different actor rejected", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const opId = "op-d18-replay-actor";
  const a = mintTestHarnessMutationAuthority({
    env: ENV,
    actorAdminId: "admin-a",
    reason: "same-reason",
  });
  const first = await acquireCanaryReservation({
    mutationAuthority: a.authority,
    reason: "same-reason",
    binding: binding(),
    now: NOW,
    env: ENV,
    operationId: opId,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(first.ok, true);

  const b = mintTestHarnessMutationAuthority({
    env: ENV,
    actorAdminId: "admin-b",
    reason: "same-reason",
  });
  const replay = await acquireCanaryReservation({
    mutationAuthority: b.authority,
    reason: "same-reason",
    binding: binding(),
    now: NOW,
    env: ENV,
    operationId: opId,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(replay.ok, false);
  assert.match(String(replay.reason), /conflict|fingerprint|operation/i);
});

test("M8.1-D18/D18.2 internal mint module is refuse-only (no public bootstrap)", () => {
  const enable = enableInternalReservationAuthorityIssuer();
  assert.equal(enable.ok, false);
  assert.equal(enable.reason, "internal_issuer_bootstrap_removed");
  assert.equal(isInternalReservationAuthorityIssuerEnabled(), false);
  const mint = mintInternalServiceMutationAuthority({
    serviceIdentity: "m81-jit-revalidate",
    reason: "jit_evidence_fingerprint_changed",
  });
  assert.equal(mint.ok, false);
  assert.equal(mint.reason, "internal_authority_mint_not_public");
  assert.equal(mint.authority, null);
});

test("M8.1-D18 JSON-cloned authority cannot bypass", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const minted = mintHttpAdminMutationAuthority({
    req: adminReq({ userId: "http-admin" }),
    reason: "http-path",
    action: "acquire",
  });
  const clone = JSON.parse(JSON.stringify(minted.authority));
  assert.equal(isReservationMutationAuthority(clone), false);
  const acq = await acquireCanaryReservation({
    mutationAuthority: minted.authority,
    reason: minted.reason,
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(acq.ok, true);
});

test("M8.1-D18 read-only reconcile remains mutation-free", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const acq = await acquireCanaryReservation({
    actorAdminId: "admin-rec",
    reason: "seed",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(acq.ok, true);
  const before = await ReservationModel.findOne({}).lean();
  await reconcileCanaryReservationSlot({
    expectedOwnerToken: acq.ownerToken,
    expectedFencingGeneration: acq.fencingGeneration,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  const after = await ReservationModel.findOne({}).lean();
  assert.equal(String(before.leaseExpiresAt), String(after.leaseExpiresAt));
  assert.equal(before.ownerToken, after.ownerToken);
});

test("M8.1-D18 no token leakage in public views", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const acq = await acquireCanaryReservation({
    actorAdminId: "admin-leak",
    reason: "leak-check",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(acq.ok, true);
  const pub = publicReservationView(acq.reservation);
  assert.ok(!pub?.ownerToken);
});

test("M8.1-D18 admin path requires m81_canary_reservation role", () => {
  assert.deepEqual(
    getRequiredAdminRolesForPath("/api/admin/m81-canary-reservation/acquire"),
    ["m81_canary_reservation"]
  );
});

test("M8.1-D18 HTTP control must not import CLI/test/internal mint modules", () => {
  const forbidden = listForbiddenMintImportsForHttpRoutes();
  const httpControlSrc = readFileSync(
    join(__dirname, "../src/services/m81CanaryReservationHttpControl.js"),
    "utf8"
  );
  for (const name of [
    "m81CanaryReservationMutationAuthority.cliMint",
    "m81CanaryReservationMutationAuthority.testMint",
    "m81CanaryReservationMutationAuthority.internalMint",
  ]) {
    assert.equal(
      new RegExp(`from\\s+[\"'].*${name}`).test(httpControlSrc),
      false,
      `must not import ${name}`
    );
  }
  assert.ok(forbidden.length >= 3);
  const adminActions = readFileSync(
    join(__dirname, "../src/routes/admin/adminActions.js"),
    "utf8"
  );
  assert.equal(adminActions.includes("acquireCanaryReservation"), false);
});

test("M8.1-D18 insufficient permission / unauthenticated HTTP helper", async () => {
  const insuf = await executeAuthorizedHttpReservationMutation({
    req: adminReq({ adminRoles: ["dashboard"] }),
    action: "acquire",
    reason: "nope",
    params: { binding: binding() },
    env: ENV,
  });
  assert.equal(insuf.ok, false);
  assert.equal(insuf.reason, "insufficient_admin_permission");

  const unauth = await executeAuthorizedHttpReservationMutation({
    req: { body: { actorAdminId: "spoof" } },
    action: "acquire",
    reason: "spoof",
    params: { binding: binding() },
    env: ENV,
  });
  assert.equal(unauth.ok, false);
  assert.equal(unauth.reason, "admin_authz_principal_required");
});

test("M8.1-D18 canary execution never enabled; service does not export mint APIs", () => {
  assert.equal(reservationService.isCanaryExecutionEnabled(ENV), false);
  assert.equal(typeof reservationService.mintHttpAdminMutationAuthority, "undefined");
  assert.equal(typeof reservationService.mintTrustedLocalCliMutationAuthority, "undefined");
  assert.equal(typeof reservationService.mintInternalServiceMutationAuthority, "undefined");
  assert.equal(typeof reservationService.mintTestHarnessMutationAuthority, "undefined");
  const support = getM81CanaryReservationTestSupport();
  assert.ok(support);
  // D29: mint is not exposed via test-support bag — import testMint.js directly.
  assert.equal(typeof support.mintTestHarnessMutationAuthority, "undefined");
});
