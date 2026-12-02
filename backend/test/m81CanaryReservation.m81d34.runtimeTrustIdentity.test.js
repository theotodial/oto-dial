/**
 * M8.1-D34 — Runtime trust, identity provenance & privilege-boundary regressions.
 * Disposable / fake-store only.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import * as reservationService from "../src/services/m81CanaryReservationService.js";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  releaseCanaryReservation,
  buildReservationBinding,
  buildReservationRequestFingerprint,
  authorizeReservationMutation,
  getM81CanaryReservationTestSupport,
} from "../src/services/m81CanaryReservationService.js";
import { mintTestHarnessMutationAuthority } from "../src/services/m81CanaryReservationMutationAuthority.testMint.js";
import { mintTrustedLocalCliMutationAuthority } from "../src/services/m81CanaryReservationMutationAuthority.cliMint.js";
import {
  isReservedReservationServiceActor,
  M81_RESERVATION_AUTHORITY_SOURCES,
  sealReservationMutationAuthority,
} from "../src/services/m81CanaryReservationMutationAuthority.seal.js";
import {
  freezeMutationOperationIdentity,
  bindMutationOperationIdentityToActiveContext,
  assertMutationOperationIdentityBound,
  runWithMutationSecurityContext,
  snapshotMutationSecurityContext,
  getActiveMutationSecurityContext,
} from "../src/services/m81CanaryReservationAuditIntegrity.js";
import {
  runReservationMultiDocumentTransaction,
  sessionOpts,
} from "../src/services/m81CanaryReservationAtomicity.js";
import { createMutationConnectionLease } from "../src/services/m81CanaryReservationDeploymentIdentity.js";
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
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: "d34-unit-integrity-key-32chars!!!",
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d34",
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

function binding() {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d34",
    providerInventoryFetchedAt: new Date(Date.now() - 60_000).toISOString(),
    providerAccountScope: "acct-d34",
    e164: "+15551110334",
    providerPhoneNumberId: "pn-d34",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d34",
    ownerUserId: "owner-d34",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d34",
    credentialStatus: "ready",
    credentialConnectionId: "cred-conn-1",
    inboundConnectionId: "cc-1",
    credentialConnectionEnvId: "cred-conn-1",
    deliveryEnabled: true,
    sharedInboundBindAllowed: false,
  });
}

function stores() {
  return {
    ReservationModel: createFakeReservationModel(),
    AuditModel: createFakeAuditModel(),
    OperationModel: createFakeOperationModel(),
  };
}

test("D34 export graph: privileged surfaces not re-exported from service", () => {
  assert.equal(typeof reservationService.runServiceReservationMultiDocumentTransaction, "undefined");
  assert.equal(typeof reservationService.advanceAuditChainTip, "undefined");
  assert.equal(typeof reservationService.createMutationConnectionLease, "undefined");
  assert.equal(typeof reservationService.mintTestHarnessMutationAuthority, "undefined");
  assert.equal(typeof reservationService.mintHttpAdminMutationAuthority, "undefined");
  assert.equal(typeof reservationService.freezeMutationOperationIdentity, "undefined");
  assert.equal(isReservedReservationServiceActor("m81-jit-revalidate"), true);
});

test("D34: test/CLI mint cannot spoof reserved JIT actor", () => {
  const testMint = mintTestHarnessMutationAuthority({
    env: ENV,
    actorAdminId: "m81-jit-revalidate",
    reason: "spoof",
  });
  assert.equal(testMint.ok, false);
  assert.match(String(testMint.reason), /reserved_service_actor/);

  const prevCli = process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI;
  try {
    process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI = "1";
    const cliEnv = { ...ENV, M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI: "1" };
    const cli = mintTrustedLocalCliMutationAuthority({
      operatorAttestedAdminId: "m81-jit-revalidate",
      reason: "spoof",
      env: cliEnv,
    });
    assert.equal(cli.ok, false);
    assert.match(String(cli.reason), /reserved_service_actor/);
  } finally {
    if (prevCli == null) delete process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI;
    else process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI = prevCli;
  }
});

test("D34: authorizing reserved actor with non-internal source refuses", () => {
  assert.throws(
    () =>
      sealReservationMutationAuthority({
        actorAdminId: "m81-jit-revalidate",
        authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.TEST_HARNESS,
        permission: "test_harness",
        allowedActions: ["invalidate"],
        deploymentBinding: { fingerprint: "x", unbound: true, schemaVersion: 2 },
      }),
    (err) =>
      err?.reason === "reserved_service_actor_impersonation" ||
      /reserved_service_actor_impersonation/.test(String(err?.message || err))
  );

  // INTERNAL_SERVICE seal is allowed; authorize still binds deployment identity.
  const internal = sealReservationMutationAuthority({
    actorAdminId: "m81-jit-revalidate",
    authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.INTERNAL_SERVICE,
    permission: "internal_service",
    allowedActions: ["invalidate"],
    deploymentBinding: { fingerprint: "x", unbound: true, schemaVersion: 2 },
  });
  const auth = authorizeReservationMutation({
    mutationAuthority: internal,
    reason: "jit",
    env: ENV,
    action: "invalidate",
  });
  // May pass or fail on deployment binding validity — never as a non-internal actor.
  if (!auth.ok) {
    assert.notEqual(auth.reason, "reserved_service_actor_impersonation");
  } else {
    assert.equal(auth.adminId, "m81-jit-revalidate");
    assert.equal(
      auth.authorizationSource,
      M81_RESERVATION_AUTHORITY_SOURCES.INTERNAL_SERVICE
    );
  }
});

test("D34: INTERNAL_SERVICE seal refuses non-allowlisted actor and non-invalidate actions", () => {
  assert.throws(
    () =>
      sealReservationMutationAuthority({
        actorAdminId: "forged-internal-admin",
        authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.INTERNAL_SERVICE,
        permission: "internal_service",
        allowedActions: ["invalidate"],
        deploymentBinding: { fingerprint: "x", unbound: true, schemaVersion: 2 },
      }),
    (err) => err?.reason === "internal_service_actor_not_allowlisted"
  );
  assert.throws(
    () =>
      sealReservationMutationAuthority({
        actorAdminId: "m81-jit-revalidate",
        authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.INTERNAL_SERVICE,
        permission: "internal_service",
        allowedActions: ["acquire", "invalidate"],
        deploymentBinding: { fingerprint: "x", unbound: true, schemaVersion: 2 },
      }),
    (err) => err?.reason === "internal_service_actions_invalidate_only"
  );
});

test("D34: actor identity substitution after seal refuses; no slot mutation", async () => {
  const s = stores();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d34-alice",
    reason: "d34-acq",
    env: ENV,
  });
  assert.equal(auth.ok, true);
  const acq = await acquireCanaryReservation({
    actorAdminId: "d34-bob",
    reason: "d34-acq",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    ...s,
  });
  assert.equal(acq.ok, false);
  assert.equal(acq.reason, "actor_identity_forged");
  assert.equal(s.ReservationModel._state.doc?.status ?? "available", "available");
});

test("D34: cross-actor idempotency fingerprint differs; collision refuses second actor", async () => {
  const s = stores();
  const opId = "d34-cross-actor-op";
  const a = mintTestHarnessMutationAuthority({
    actorAdminId: "d34-a1",
    reason: "same-reason",
    env: ENV,
  });
  const first = await acquireCanaryReservation({
    actorAdminId: "d34-a1",
    reason: "same-reason",
    binding: binding(),
    env: ENV,
    mutationAuthority: a.authority,
    operationId: opId,
    ...s,
  });
  assert.equal(first.ok, true);
  const auditsBefore = (s.AuditModel.rows || []).length;

  const b = mintTestHarnessMutationAuthority({
    actorAdminId: "d34-a2",
    reason: "same-reason",
    env: ENV,
  });
  const second = await acquireCanaryReservation({
    actorAdminId: "d34-a2",
    reason: "same-reason",
    binding: binding(),
    env: ENV,
    mutationAuthority: b.authority,
    operationId: opId,
    ...s,
  });
  assert.equal(second.ok, false);
  assert.match(String(second.reason), /operation_id_conflict|fingerprint/);
  assert.equal(s.ReservationModel._state.doc.fencingGeneration, first.fencingGeneration);
  assert.equal((s.AuditModel.rows || []).filter((r) => r.outcome === "ok" && r.action === "acquire").length, 1);
  void auditsBefore;
});

test("D34: request fingerprint includes authorizationSource", () => {
  const fp1 = buildReservationRequestFingerprint({
    action: "acquire",
    actorAdminId: "x",
    reason: "r",
    binding: binding(),
    authorizationSource: "test_harness",
  });
  const fp2 = buildReservationRequestFingerprint({
    action: "acquire",
    actorAdminId: "x",
    reason: "r",
    binding: binding(),
    authorizationSource: "http_admin_authenticated",
  });
  assert.notEqual(fp1, fp2);
});

test("D34: operation identity bind drift is refused; original identity remains", async () => {
  const frozen = snapshotMutationSecurityContext(ENV);
  const idA = freezeMutationOperationIdentity({
    actorAdminId: "d34-op-a",
    authorizationSource: "test_harness",
    deploymentFingerprint: "fp-a",
    operationId: "op-a",
    action: "acquire",
  });
  const idB = freezeMutationOperationIdentity({
    actorAdminId: "d34-op-b",
    authorizationSource: "test_harness",
    deploymentFingerprint: "fp-a",
    operationId: "op-a",
    action: "acquire",
  });
  await runWithMutationSecurityContext(frozen, async () => {
    const lease = createMutationConnectionLease({ connection: null });
    const {
      bindMutationConnectionLeaseToActiveContext,
      bindMutationEnvToActiveContext,
      getMutationSecurityHandle,
    } = await import("../src/services/m81CanaryReservationAuditIntegrity.js");
    bindMutationConnectionLeaseToActiveContext(lease);
    bindMutationEnvToActiveContext(ENV);
    assert.equal(bindMutationOperationIdentityToActiveContext(idA).ok, true);
    assert.equal(bindMutationOperationIdentityToActiveContext(idB).ok, false);
    assert.equal(assertMutationOperationIdentityBound().ok, true);
    assert.equal(
      getMutationSecurityHandle().operationIdentity.actorAdminId,
      "d34-op-a"
    );
    // Write boundary still accepts the originally bound identity.
    assert.deepEqual(sessionOpts(null), {});
  });
  assert.equal(getActiveMutationSecurityContext(), null);
});

test("D34: operation identity missing vs bound — tip TX without identity still disposable-ok", async () => {
  const ReservationModel = createFakeReservationModel();
  await ReservationModel.updateOne(
    { slotKey: "m81-canary" },
    { $setOnInsert: { slotKey: "m81-canary", status: "available" } },
    { upsert: true }
  );
  // Disposable tip probe without actor identity remains allowed (D33 path).
  const out = await runReservationMultiDocumentTransaction({
    ReservationModel,
    injected: true,
    env: ENV,
    work: async () => ({ ok: true }),
  });
  assert.deepEqual(out, { ok: true });
});

test("D34: denied acquire does not leave reserved slot; audit actor redacted matches sealer", async () => {
  const s = stores();
  const holderAuth = mintTestHarnessMutationAuthority({
    actorAdminId: "d34-holder",
    reason: "hold",
    env: ENV,
  });
  const held = await acquireCanaryReservation({
    actorAdminId: "d34-holder",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: holderAuth.authority,
    ...s,
  });
  assert.equal(held.ok, true);

  const challenger = mintTestHarnessMutationAuthority({
    actorAdminId: "d34-challenger",
    reason: "challenge",
    env: ENV,
  });
  const denied = await acquireCanaryReservation({
    actorAdminId: "d34-challenger",
    reason: "challenge",
    binding: binding(),
    env: ENV,
    mutationAuthority: challenger.authority,
    ...s,
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, "slot_held");
  assert.equal(s.ReservationModel._state.doc.status, "reserved");
  assert.equal(s.ReservationModel._state.doc.ownerToken, held.ownerToken);
  const denyRows = (s.AuditModel.rows || []).filter(
    (r) => r.action === "acquire_denied" && r.outcome === "denied"
  );
  assert.ok(denyRows.length >= 1);
  assert.ok(denyRows[0].actorAdminIdRedacted);
  assert.notEqual(denyRows[0].actorAdminIdRedacted, "d34-challenger");
});

test("D34: acquire→renew→release journal actor redaction consistent under sealed authority", async () => {
  const s = stores();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d34-flow",
    reason: "flow-acq",
    env: ENV,
  });
  const acq = await acquireCanaryReservation({
    actorAdminId: "d34-flow",
    reason: "flow-acq",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    ...s,
  });
  assert.equal(acq.ok, true);
  const authR = mintTestHarnessMutationAuthority({
    actorAdminId: "d34-flow",
    reason: "flow-ren",
    env: ENV,
  });
  const ren = await renewCanaryReservation({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    actorAdminId: "d34-flow",
    reason: "flow-ren",
    mutationAuthority: authR.authority,
    env: ENV,
    now: new Date(),
    ...s,
  });
  assert.equal(ren.ok, true);
  const authL = mintTestHarnessMutationAuthority({
    actorAdminId: "d34-flow",
    reason: "flow-rel",
    env: ENV,
  });
  const rel = await releaseCanaryReservation({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    actorAdminId: "d34-flow",
    reason: "flow-rel",
    mutationAuthority: authL.authority,
    env: ENV,
    ...s,
  });
  assert.equal(rel.ok, true);
  const okAudits = (s.AuditModel.rows || []).filter((r) => r.outcome === "ok");
  assert.ok(okAudits.length >= 3);
  for (const row of okAudits) {
    assert.ok(row.actorAdminIdRedacted);
    assert.notEqual(row.actorAdminIdRedacted, "d34-flow");
  }
  assert.equal(s.ReservationModel._state.doc.status, "released");
});

test("D34: test-support null outside disposable", () => {
  const pEnv = process.env.NODE_ENV;
  const pD = process.env.M81_RESERVATION_DISPOSABLE_TEST;
  const pS = process.env.M81_RESERVATION_TEST_SUPPORT;
  try {
    process.env.NODE_ENV = "production";
    delete process.env.M81_RESERVATION_DISPOSABLE_TEST;
    delete process.env.M81_RESERVATION_TEST_SUPPORT;
    assert.equal(getM81CanaryReservationTestSupport(), null);
  } finally {
    process.env.NODE_ENV = pEnv;
    if (pD == null) delete process.env.M81_RESERVATION_DISPOSABLE_TEST;
    else process.env.M81_RESERVATION_DISPOSABLE_TEST = pD;
    if (pS == null) delete process.env.M81_RESERVATION_TEST_SUPPORT;
    else process.env.M81_RESERVATION_TEST_SUPPORT = pS;
  }
});

test("D34: nested ALS identity cannot overwrite outer operation identity", async () => {
  const frozenOuter = snapshotMutationSecurityContext(ENV);
  const frozenInner = snapshotMutationSecurityContext(ENV);
  const outerId = freezeMutationOperationIdentity({
    actorAdminId: "d34-outer",
    authorizationSource: "test_harness",
    deploymentFingerprint: "fp-outer",
    operationId: "op-outer",
    action: "acquire",
  });
  const innerId = freezeMutationOperationIdentity({
    actorAdminId: "d34-inner",
    authorizationSource: "test_harness",
    deploymentFingerprint: "fp-inner",
    operationId: "op-inner",
    action: "acquire",
  });
  await runWithMutationSecurityContext(frozenOuter, async () => {
    const {
      bindMutationConnectionLeaseToActiveContext,
      bindMutationEnvToActiveContext,
      getMutationSecurityHandle,
    } = await import("../src/services/m81CanaryReservationAuditIntegrity.js");
    bindMutationConnectionLeaseToActiveContext(
      createMutationConnectionLease({ connection: null })
    );
    bindMutationEnvToActiveContext(ENV);
    assert.equal(bindMutationOperationIdentityToActiveContext(outerId).ok, true);
    await runWithMutationSecurityContext(frozenInner, async () => {
      bindMutationConnectionLeaseToActiveContext(
        createMutationConnectionLease({ connection: null })
      );
      bindMutationEnvToActiveContext(ENV);
      assert.equal(bindMutationOperationIdentityToActiveContext(innerId).ok, true);
      assert.equal(
        getMutationSecurityHandle().operationIdentity.actorAdminId,
        "d34-inner"
      );
    });
    assert.equal(
      getMutationSecurityHandle().operationIdentity.actorAdminId,
      "d34-outer"
    );
  });
});

test("D34: deployment fingerprint drift on bound identity fails assert", async () => {
  const frozen = snapshotMutationSecurityContext(ENV);
  const id = freezeMutationOperationIdentity({
    actorAdminId: "d34-deploy",
    authorizationSource: "test_harness",
    deploymentFingerprint: "fp-expected",
    operationId: "op-deploy",
    action: "acquire",
  });
  await runWithMutationSecurityContext(frozen, async () => {
    const {
      bindMutationConnectionLeaseToActiveContext,
      bindMutationEnvToActiveContext,
      getMutationSecurityHandle,
    } = await import("../src/services/m81CanaryReservationAuditIntegrity.js");
    const lease = createMutationConnectionLease({ connection: null });
    bindMutationConnectionLeaseToActiveContext(lease);
    bindMutationEnvToActiveContext(ENV);
    assert.equal(bindMutationOperationIdentityToActiveContext(id).ok, true);
    // Simulate post-bind lease/deployment substitution on the handle.
    const handle = getMutationSecurityHandle();
    handle.connectionLease = Object.freeze({
      ...lease,
      fingerprint: "fp-other",
    });
    const check = assertMutationOperationIdentityBound();
    assert.equal(check.ok, false);
    assert.match(String(check.reason), /deployment_fingerprint_drift/);
  });
});

test("D34: concurrent revoke-style authority reuse after actor forge still denied", async () => {
  const s = stores();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d34-holder2",
    reason: "hold2",
    env: ENV,
  });
  const held = await acquireCanaryReservation({
    actorAdminId: "d34-holder2",
    reason: "hold2",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    ...s,
  });
  assert.equal(held.ok, true);
  const forgedCaller = await acquireCanaryReservation({
    actorAdminId: "d34-attacker",
    reason: "hold2",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    ...s,
  });
  assert.equal(forgedCaller.ok, false);
  assert.equal(forgedCaller.reason, "actor_identity_forged");
  assert.equal(s.ReservationModel._state.doc.ownerToken, held.ownerToken);
});
