/**
 * M8.1-D29: Cross-boundary control-plane bypass regressions (unit / fake-store).
 * No live Mongo / Telnyx / canary / Atlas.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  releaseCanaryReservation,
  invalidateCanaryReservation,
  reconcileCanaryReservationSlot,
  authorizeReservationMutation,
  buildReservationBinding,
  finalizeReservationOutcome,
  getM81CanaryReservationTestSupport,
  installAuditAppendAfterSealHookForTests,
  installReservationMutationPhaseFaultHookForTests,
  isCanaryExecutionEnabled,
} from "../src/services/m81CanaryReservationService.js";
import { mintTestHarnessMutationAuthority } from "../src/services/m81CanaryReservationMutationAuthority.testMint.js";
import { isDisposableReservationTestRuntime } from "../src/services/m81CanaryReservationMutationAuthority.testRuntime.js";
import {
  attachAuthoritativeAdminPrincipalForTests,
  isDisposableAdminPrincipalTestRuntime,
} from "../src/services/m81AdminRequestPrincipal.js";
import {
  installReservationPostCommitAckLossHookForTests,
  installReservationMidTransactionFaultHookForTests,
  installReservationBeforeTransactionStartFaultHookForTests,
} from "../src/services/m81CanaryReservationAtomicity.js";
import {
  mapReservationOutcomeToHttp,
  M81_HTTP_MUTATION_ROUTER_MOUNTED,
} from "../src/services/m81CanaryReservationHttpControl.js";
import {
  createFakeReservationModel,
  createFakeAuditModel,
  createFakeOperationModel,
} from "./helpers/m81CanaryReservationFakeStore.js";

const NOW = new Date(Date.now() - 5_000);
const ENV = {
  NODE_ENV: "test",
  M81_RESERVATION_TEST_SUPPORT: "1",
  M81_RESERVATION_DISPOSABLE_TEST: "1",
  M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: "d29-unit-integrity-key-32chars!!",
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d29",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d29",
    providerInventoryFetchedAt: new Date(Date.now() - 60_000).toISOString(),
    providerAccountScope: "acct-d29",
    e164: "+15551110290",
    providerPhoneNumberId: "pn-d29",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d29",
    ownerUserId: "owner-d29",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d29",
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

function assertNoSecrets(obj) {
  const dumped = JSON.stringify(obj);
  assert.equal(dumped.includes("mongodb://"), false);
  assert.equal(dumped.includes("mongodb+srv://"), false);
  assert.equal(dumped.includes("mutationAuthority"), false);
  for (const k of [
    "signingKey",
    "apiKey",
    "sipPassword",
    "MONGODB_URI",
    "ownerTokenHash",
    "ownerTokenCurrent",
    "integrityKey",
    "keyring",
  ]) {
    assert.equal(k in (obj || {}), false, `leaked ${k}`);
  }
}

test("D29: HTTP mutation router remains unmounted; canary closed", () => {
  assert.equal(M81_HTTP_MUTATION_ROUTER_MOUNTED, false);
  assert.equal(isCanaryExecutionEnabled(ENV), false);
});

test("D29: staging NODE_ENV refuses disposable runtime / auto-mint / test support", () => {
  const staging = {
    NODE_ENV: "staging",
    M81_RESERVATION_TEST_SUPPORT: "1",
    M81_RESERVATION_DISPOSABLE_TEST: "1",
    MONGODB_URI: "mongodb://127.0.0.1:27017/oto",
  };
  assert.equal(isDisposableReservationTestRuntime(staging), false);
  assert.equal(isDisposableAdminPrincipalTestRuntime(staging), false);

  const minted = mintTestHarnessMutationAuthority({
    env: staging,
    actorAdminId: "attacker",
    reason: "bypass",
  });
  assert.equal(minted.ok, false);
  assert.equal(minted.reason, "test_harness_mint_refused_outside_disposable_runtime");

  const authz = authorizeReservationMutation({
    env: staging,
    actorAdminId: "attacker",
    reason: "bypass",
    action: "acquire",
  });
  assert.equal(authz.ok, false);
  assert.equal(authz.reason, "mutation_authority_required");
});

test("D29: Atlas/SRV URI refuses admin principal attach even with test flags", () => {
  const remote = {
    NODE_ENV: "test",
    M81_RESERVATION_TEST_SUPPORT: "1",
    M81_RESERVATION_DISPOSABLE_TEST: "1",
    MONGODB_URI: "mongodb+srv://user:pass@cluster0.abc.mongodb.net/prod",
  };
  assert.equal(isDisposableReservationTestRuntime(remote), false);
  assert.equal(isDisposableAdminPrincipalTestRuntime(remote), false);
  const attach = attachAuthoritativeAdminPrincipalForTests(
    {},
    { id: "admin-x", roles: ["m81_canary_reservation"] },
    remote
  );
  assert.equal(attach.ok, false);
});

test("D29: DISPOSABLE_TEST alone insufficient under non-test NODE_ENV", () => {
  assert.equal(
    isDisposableReservationTestRuntime({
      NODE_ENV: "qa",
      M81_RESERVATION_TEST_SUPPORT: "1",
      M81_RESERVATION_DISPOSABLE_TEST: "1",
    }),
    false
  );
});

test("D29: test-support bag does not expose mintTestHarnessMutationAuthority", () => {
  const prev = { ...process.env };
  process.env.NODE_ENV = "test";
  process.env.M81_RESERVATION_TEST_SUPPORT = "1";
  process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
  try {
    const support = getM81CanaryReservationTestSupport();
    assert.ok(support);
    assert.equal(typeof support.mintTestHarnessMutationAuthority, "undefined");
    assert.equal(typeof support.writeAudit, "function");
  } finally {
    for (const k of Object.keys(process.env)) {
      if (!(k in prev)) delete process.env[k];
    }
    Object.assign(process.env, prev);
  }
});

test("D29: mutation/TX fault hooks no-op outside disposable runtime", async () => {
  const prev = {
    NODE_ENV: process.env.NODE_ENV,
    M81_RESERVATION_TEST_SUPPORT: process.env.M81_RESERVATION_TEST_SUPPORT,
    M81_RESERVATION_DISPOSABLE_TEST: process.env.M81_RESERVATION_DISPOSABLE_TEST,
    M81_PRODUCTION_RUNTIME: process.env.M81_PRODUCTION_RUNTIME,
  };
  let phaseFired = false;
  let auditFired = false;
  let ackFired = false;
  let midFired = false;
  let beforeFired = false;

  process.env.NODE_ENV = "staging";
  process.env.M81_RESERVATION_TEST_SUPPORT = "1";
  process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
  delete process.env.M81_PRODUCTION_RUNTIME;

  const restorePhase = installReservationMutationPhaseFaultHookForTests(() => {
    phaseFired = true;
    throw new Error("should_not_arm");
  });
  const restoreAudit = installAuditAppendAfterSealHookForTests(async () => {
    auditFired = true;
    throw new Error("should_not_arm");
  });
  const restoreAck = installReservationPostCommitAckLossHookForTests(() => {
    ackFired = true;
  });
  const restoreMid = installReservationMidTransactionFaultHookForTests(() => {
    midFired = true;
  });
  const restoreBefore = installReservationBeforeTransactionStartFaultHookForTests(
    () => {
      beforeFired = true;
    }
  );

  // Re-enter disposable runtime; hooks must not have been registered.
  process.env.NODE_ENV = "test";

  const minted = mintTestHarnessMutationAuthority({
    env: ENV,
    actorAdminId: "admin-d29-hooks",
    reason: "d29_hook_gate",
  });
  assert.equal(minted.ok, true);

  const acq = await acquireCanaryReservation({
    env: ENV,
    now: NOW,
    actorAdminId: "admin-d29-hooks",
    reason: "d29_hook_gate",
    mutationAuthority: minted.authority,
    binding: binding(),
    ...stores(),
  });
  assert.equal(acq.ok, true, acq.reason);
  assert.equal(phaseFired, false);
  assert.equal(auditFired, false);
  assert.equal(ackFired, false);
  assert.equal(midFired, false);
  assert.equal(beforeFired, false);

  restorePhase();
  restoreAudit();
  restoreAck();
  restoreMid();
  restoreBefore();
  for (const [k, v] of Object.entries(prev)) {
    if (v == null) delete process.env[k];
    else process.env[k] = v;
  }
  process.env.NODE_ENV = "test";
  process.env.M81_RESERVATION_TEST_SUPPORT = "1";
  process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
});

test("D29: forged plain mutationAuthority fails closed; no slot mutation", async () => {
  const s = stores();
  const forged = {
    actorAdminId: "forged-admin",
    authorizationSource: "http_admin",
    permission: "m81_canary_reservation",
    allowedActions: ["acquire", "renew", "release", "invalidate"],
  };
  const denied = await acquireCanaryReservation({
    env: ENV,
    now: NOW,
    actorAdminId: "forged-admin",
    reason: "forged_authority",
    mutationAuthority: forged,
    binding: binding(),
    ...s,
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, "forged_or_plain_mutation_authority");
  const slot = await s.ReservationModel.findOne({});
  assert.equal(slot, null);
  assertNoSecrets(finalizeReservationOutcome(denied));
  assertNoSecrets(mapReservationOutcomeToHttp(finalizeReservationOutcome(denied)));
});

test("D29: wrong-action capability cannot renew/release/invalidate", async () => {
  const acquireOnly = mintTestHarnessMutationAuthority({
    env: ENV,
    actorAdminId: "admin-d29-action",
    reason: "acquire_only",
    allowedActions: ["acquire"],
  });
  assert.equal(acquireOnly.ok, true);
  const s = stores();
  const acq = await acquireCanaryReservation({
    env: ENV,
    now: NOW,
    actorAdminId: "admin-d29-action",
    reason: "acquire_only",
    mutationAuthority: acquireOnly.authority,
    binding: binding(),
    ...s,
  });
  assert.equal(acq.ok, true, acq.reason);

  const renewDenied = await renewCanaryReservation({
    env: ENV,
    now: new Date(NOW.getTime() + 1000),
    actorAdminId: "admin-d29-action",
    reason: "renew_wrong_action",
    mutationAuthority: acquireOnly.authority,
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    ...s,
  });
  assert.equal(renewDenied.ok, false);
  assert.equal(renewDenied.reason, "authority_action_not_permitted");

  const releaseDenied = await releaseCanaryReservation({
    env: ENV,
    now: new Date(NOW.getTime() + 1000),
    actorAdminId: "admin-d29-action",
    reason: "release_wrong_action",
    mutationAuthority: acquireOnly.authority,
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    ...s,
  });
  assert.equal(releaseDenied.ok, false);
  assert.equal(releaseDenied.reason, "authority_action_not_permitted");

  const invDenied = await invalidateCanaryReservation({
    env: ENV,
    now: new Date(NOW.getTime() + 1000),
    actorAdminId: "admin-d29-action",
    reason: "invalidate_wrong_action",
    mutationAuthority: acquireOnly.authority,
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    ...s,
  });
  assert.equal(invDenied.ok, false);
  assert.equal(invDenied.reason, "authority_action_not_permitted");
});

test("D29: actor identity forgery against sealed capability fails closed", async () => {
  const minted = mintTestHarnessMutationAuthority({
    env: ENV,
    actorAdminId: "admin-real",
    reason: "identity_bind",
  });
  assert.equal(minted.ok, true);
  const denied = await acquireCanaryReservation({
    env: ENV,
    now: NOW,
    actorAdminId: "admin-impostor",
    reason: "identity_bind",
    mutationAuthority: minted.authority,
    binding: binding(),
    ...stores(),
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, "actor_identity_forged");
});

test("D29: stale fencing generation cannot renew after release+reacquire", async () => {
  const mintA = mintTestHarnessMutationAuthority({
    env: ENV,
    actorAdminId: "admin-a",
    reason: "fence_a",
  });
  const mintB = mintTestHarnessMutationAuthority({
    env: ENV,
    actorAdminId: "admin-b",
    reason: "fence_b",
  });
  const s = stores();
  const first = await acquireCanaryReservation({
    env: ENV,
    now: NOW,
    actorAdminId: "admin-a",
    reason: "fence_a",
    mutationAuthority: mintA.authority,
    binding: binding(),
    ...s,
  });
  assert.equal(first.ok, true, first.reason);
  const staleGen = first.fencingGeneration;
  const staleTok = first.ownerToken;

  const released = await releaseCanaryReservation({
    env: ENV,
    now: new Date(NOW.getTime() + 1000),
    actorAdminId: "admin-a",
    reason: "fence_release",
    mutationAuthority: mintA.authority,
    ownerToken: staleTok,
    fencingGeneration: staleGen,
    ...s,
  });
  assert.equal(released.ok, true, released.reason);

  const reclaim = await acquireCanaryReservation({
    env: ENV,
    now: new Date(NOW.getTime() + 2000),
    actorAdminId: "admin-b",
    reason: "fence_b",
    mutationAuthority: mintB.authority,
    binding: binding(),
    ...s,
  });
  assert.equal(reclaim.ok, true, reclaim.reason);
  assert.ok(reclaim.fencingGeneration > staleGen);

  const staleRenew = await renewCanaryReservation({
    env: ENV,
    now: new Date(NOW.getTime() + 3000),
    actorAdminId: "admin-a",
    reason: "stale_fence",
    mutationAuthority: mintA.authority,
    ownerToken: staleTok,
    fencingGeneration: staleGen,
    ...s,
  });
  assert.equal(staleRenew.ok, false);
  assert.match(
    String(staleRenew.reason || ""),
    /fence|owner|generation|token|stale|mismatch|not_owner|held/i
  );
  assertNoSecrets(finalizeReservationOutcome(staleRenew));
});

test("D29: reconcile remains read-only (no ownership/lease mutation)", async () => {
  const minted = mintTestHarnessMutationAuthority({
    env: ENV,
    actorAdminId: "admin-recon",
    reason: "recon",
  });
  const s = stores();
  const acq = await acquireCanaryReservation({
    env: ENV,
    now: NOW,
    actorAdminId: "admin-recon",
    reason: "recon",
    mutationAuthority: minted.authority,
    binding: binding(),
    ...s,
  });
  assert.equal(acq.ok, true, acq.reason);
  const before = await s.ReservationModel.findOne({}).lean();
  const recon = await reconcileCanaryReservationSlot({
    env: ENV,
    now: new Date(NOW.getTime() + 30_000),
    ...s,
  });
  assert.equal(recon.ok !== false || recon.reason != null, true);
  const after = await s.ReservationModel.findOne({}).lean();
  assert.equal(String(after?.leaseExpiresAt), String(before?.leaseExpiresAt));
  assert.equal(after?.fencingGeneration, before?.fencingGeneration);
  assert.equal(after?.ownerTokenHash, before?.ownerTokenHash);
  assertNoSecrets(finalizeReservationOutcome(recon));
});

test("D29: auth failure outcome never claims confirmed_committed", () => {
  const out = finalizeReservationOutcome({
    ok: false,
    reason: "mutation_authority_required",
  });
  assert.notEqual(out.outcomeClass, "confirmed_committed");
  assert.equal(out.canaryExecutionAllowed, false);
  assert.equal(out.canCloseM81, undefined);
});
