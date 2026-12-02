/**
 * M8.1-D28: Outcome-contract / recovery classification unit tests.
 * No live Mongo / Telnyx / canary. Fake-store + pure finalize/HTTP mapping.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  finalizeReservationOutcome,
  M81_RESERVATION_OUTCOME_CLASS,
  acquireCanaryReservation,
  renewCanaryReservation,
  releaseCanaryReservation,
  reconcileCanaryReservationSlot,
  buildReservationBinding,
} from "../src/services/m81CanaryReservationService.js";
import { mapReservationOutcomeToHttp } from "../src/services/m81CanaryReservationHttpControl.js";
import {
  createFakeReservationModel,
  createFakeAuditModel,
  createFakeOperationModel,
} from "./helpers/m81CanaryReservationFakeStore.js";

/** Wall-clock-near fixture so D4/D8 clock skew checks remain valid. */
const NOW = new Date(Date.now() - 5_000);
const ENV = {
  NODE_ENV: "test",
  M81_RESERVATION_TEST_SUPPORT: "1",
  M81_RESERVATION_DISPOSABLE_TEST: "1",
  M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: "d28-unit-integrity-key-32chars!!",
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d28",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d28",
    providerInventoryFetchedAt: new Date(Date.now() - 60_000).toISOString(),
    providerAccountScope: "acct-d28",
    e164: "+15551110280",
    providerPhoneNumberId: "pn-d28",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d28",
    ownerUserId: "owner-d28",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d28",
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
  assert.equal(/ownerToken":"[^r]/.test(dumped) === false || !/"ownerToken":"tok-/.test(dumped), true);
  for (const k of [
    "signingKey",
    "apiKey",
    "sipPassword",
    "MONGODB_URI",
    "connectionString",
    "ownerTokenCurrent",
    "ownerTokenHash",
  ]) {
    assert.equal(k in (obj || {}), false, `leaked ${k}`);
  }
}

test("D28 finalize: confirmed committed requires ok + non-indeterminate", () => {
  const ok = finalizeReservationOutcome({
    ok: true,
    mutationAssessment: "committed_current",
    operationId: "op-1",
  });
  assert.equal(ok.outcomeClass, M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED);
  assert.equal(ok.auditDurabilityClass, "durable");
  assert.equal(ok.canaryExecutionAllowed, false);

  const bad = finalizeReservationOutcome({
    ok: true,
    indeterminate: true,
    mutationAssessment: "outcome_indeterminate",
  });
  assert.equal(bad.outcomeClass, M81_RESERVATION_OUTCOME_CLASS.INDETERMINATE);
  assert.equal(bad.operatorReviewRequired, true);
  assert.equal(bad.retryPolicy, "reconcile_first_same_operation_id_only");
});

test("D28 finalize: denial audit durability is not conflated with denial", () => {
  const durable = finalizeReservationOutcome({
    ok: false,
    reason: "slot_held",
    auditDurable: true,
    mutationAssessment: "confirmed_not_committed",
  });
  assert.equal(
    durable.outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_DENIED
  );
  assert.equal(durable.auditDurabilityClass, "durable");

  const failed = finalizeReservationOutcome({
    ok: false,
    reason: "slot_held",
    auditDurable: false,
    auditWriteFailed: true,
    mutationAssessment: "confirmed_not_committed",
  });
  assert.equal(
    failed.outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.AUDIT_DURABILITY_FAILURE
  );
  assert.equal(failed.auditDurabilityClass, "not_durable");
  assert.equal(failed.operatorReviewRequired, true);

  const indAudit = finalizeReservationOutcome({
    ok: false,
    reason: "ownership_mismatch_or_not_reserved",
    auditDurable: false,
    indeterminateAudit: true,
  });
  assert.equal(indAudit.outcomeClass, M81_RESERVATION_OUTCOME_CLASS.INDETERMINATE);
});

test("D28 finalize: replay / conflict / retry exhausted / unknown commit", () => {
  assert.equal(
    finalizeReservationOutcome({
      ok: true,
      idempotentReplay: true,
      mutationAssessment: "committed_current",
    }).outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.REPLAY_CONFIRMED
  );
  assert.equal(
    finalizeReservationOutcome({
      ok: false,
      reason: "operation_id_conflict",
      mutationAssessment: "operation_id_conflict",
    }).outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.OPERATION_ID_CONFLICT
  );
  assert.equal(
    finalizeReservationOutcome({
      ok: false,
      reason: "retry_exhausted",
      mutationAssessment: "retry_exhausted",
    }).outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.RETRY_EXHAUSTED
  );
  const unk = finalizeReservationOutcome({
    ok: false,
    indeterminate: true,
    mutationAssessment: "outcome_indeterminate",
    reason: "reservation_transaction_commit_unknown",
  });
  assert.equal(unk.outcomeClass, M81_RESERVATION_OUTCOME_CLASS.INDETERMINATE);
  assert.match(unk.retryPolicy, /reconcile_first/);
});

test("D28 finalize: strips token hashes; never upgrades canaryExecutionAllowed", () => {
  const out = finalizeReservationOutcome({
    ok: true,
    mutationAssessment: "committed_current",
    ownerToken: "tok-secret-abc",
    ownerTokenCurrent: "tok-secret-abc",
    ownerTokenHash: "deadbeef",
    reservation: { status: "reserved", ownerToken: "tok-secret-abc" },
    canaryExecutionAllowed: true,
  });
  assert.equal("ownerToken" in out, false); // public finalize omits token
  assert.equal("ownerTokenCurrent" in out, false);
  assert.equal("ownerTokenHash" in out, false);
  assert.equal("ownerToken" in (out.reservation || {}), false);
  assert.equal(out.canaryExecutionAllowed, false);

  const kept = finalizeReservationOutcome(
    {
      ok: true,
      mutationAssessment: "committed_current",
      ownerToken: "tok-secret-abc",
    },
    { includeOwnerToken: true }
  );
  assert.equal(kept.ownerToken, "tok-secret-abc");
});

test("D28 HTTP map: indeterminate is not 200 and not generic 500", () => {
  const mapped = mapReservationOutcomeToHttp({
    ok: false,
    indeterminate: true,
    mutationAssessment: "outcome_indeterminate",
    operationId: "op-ind",
    ownerToken: "tok-leak",
    signingKey: "sk_test",
    MONGODB_URI: "mongodb://secret",
  });
  assert.equal(mapped.httpStatus, 409);
  assert.equal(
    mapped.body.outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.INDETERMINATE
  );
  assert.equal(mapped.body.operatorReviewRequired, true);
  assert.equal("ownerToken" in mapped.body, false);
  assert.equal("signingKey" in mapped.body, false);
  assert.equal("MONGODB_URI" in mapped.body, false);
  assertNoSecrets(mapped.body);

  const denied = mapReservationOutcomeToHttp({
    ok: false,
    reason: "slot_held",
    auditDurable: true,
  });
  assert.equal(denied.httpStatus, 409);
  assert.equal(
    denied.body.outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_DENIED
  );

  const auth = mapReservationOutcomeToHttp({
    ok: false,
    reason: "unauthenticated",
    outcomeClass: M81_RESERVATION_OUTCOME_CLASS.AUTHORIZATION_DENIED,
  });
  assert.equal(auth.httpStatus, 403);

  const committed = mapReservationOutcomeToHttp({
    ok: true,
    mutationAssessment: "committed_current",
  });
  assert.equal(committed.httpStatus, 200);
  assert.equal(
    committed.body.outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED
  );
});

test("D28 CLI exit classification matrix (pure)", () => {
  function cliExit(result) {
    const sanitized = finalizeReservationOutcome(result);
    const oc = String(sanitized.outcomeClass || "");
    const needsReconcile =
      sanitized.indeterminate === true ||
      sanitized.indeterminateAudit === true ||
      oc === "indeterminate" ||
      oc === "reconciliation_required" ||
      oc === "audit_durability_failure" ||
      oc === "retry_exhausted" ||
      sanitized.mutationAssessment === "outcome_indeterminate" ||
      sanitized.mutationAssessment === "committed_audit_missing";
    if (needsReconcile) return 4;
    if (oc === "operation_id_conflict" || oc === "authorization_denied") return 1;
    return sanitized.ok === true ? 0 : 1;
  }

  assert.equal(
    cliExit({ ok: true, mutationAssessment: "committed_current" }),
    0
  );
  assert.equal(
    cliExit({
      ok: false,
      reason: "slot_held",
      auditDurable: true,
      mutationAssessment: "confirmed_not_committed",
    }),
    1
  );
  assert.equal(
    cliExit({
      ok: false,
      reason: "slot_held",
      auditDurable: false,
      auditWriteFailed: true,
    }),
    4
  );
  assert.equal(
    cliExit({ ok: false, indeterminate: true, mutationAssessment: "outcome_indeterminate" }),
    4
  );
  assert.equal(
    cliExit({ ok: false, reason: "retry_exhausted", mutationAssessment: "retry_exhausted" }),
    4
  );
  assert.equal(
    cliExit({
      ok: false,
      reason: "operation_id_conflict",
      mutationAssessment: "operation_id_conflict",
    }),
    1
  );
});

test("D28 fake-store acquire/replay/conflict propagate outcomeClass", async () => {
  const s = stores();
  const opId = "op-d28-unit-acq";
  const acq = await acquireCanaryReservation({
    actorAdminId: "admin-d28",
    reason: "unit-acquire",
    binding: binding(),
    now: NOW,
    env: ENV,
    operationId: opId,
    ...s,
  });
  assert.equal(acq.ok, true);
  assert.equal(acq.outcomeClass, M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED);
  assert.equal(acq.canaryExecutionAllowed, false);

  const replay = await acquireCanaryReservation({
    actorAdminId: "admin-d28",
    reason: "unit-acquire",
    binding: binding(),
    now: NOW,
    env: ENV,
    operationId: opId,
    ...s,
  });
  assert.equal(replay.ok, true);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(
    replay.outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.REPLAY_CONFIRMED
  );

  const conflict = await acquireCanaryReservation({
    actorAdminId: "admin-d28",
    reason: "different-reason-fingerprint",
    binding: binding({ evidenceFingerprint: "fp-other" }),
    now: NOW,
    env: ENV,
    operationId: opId,
    ...s,
  });
  assert.equal(conflict.ok, false);
  assert.equal(
    conflict.outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.OPERATION_ID_CONFLICT
  );

  const recon = await reconcileCanaryReservationSlot({
    operationId: opId,
    env: ENV,
    ...s,
  });
  assert.equal(recon.readOnly, true);
  assert.equal(recon.leaseNotExtendedByReconcile, true);
  assert.ok(recon.outcomeClass);
  assert.equal(recon.canaryExecutionAllowed, false);
});

test("D28 denied acquire returns confirmed_denied with durable audit flags", async () => {
  const s = stores();
  const first = await acquireCanaryReservation({
    actorAdminId: "holder",
    reason: "hold",
    binding: binding(),
    now: NOW,
    env: ENV,
    operationId: "op-d28-hold",
    ...s,
  });
  assert.equal(first.ok, true);

  const denied = await acquireCanaryReservation({
    actorAdminId: "other",
    reason: "compete",
    binding: binding(),
    now: NOW,
    env: ENV,
    operationId: "op-d28-deny",
    ...s,
  });
  assert.equal(denied.ok, false);
  assert.ok(
    denied.outcomeClass === M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_DENIED ||
      denied.outcomeClass ===
        M81_RESERVATION_OUTCOME_CLASS.AUDIT_DURABILITY_FAILURE,
    JSON.stringify(denied)
  );
  if (denied.auditDurable === true) {
    assert.equal(
      denied.outcomeClass,
      M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_DENIED
    );
  }
});

test("D28 renew/release wrappers finalize outcomes", async () => {
  const s = stores();
  const acq = await acquireCanaryReservation({
    actorAdminId: "holder",
    reason: "hold",
    binding: binding(),
    now: NOW,
    env: ENV,
    operationId: "op-d28-rr",
    ...s,
  });
  assert.equal(acq.ok, true);
  const renewed = await renewCanaryReservation({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    actorAdminId: "holder",
    reason: "renew",
    now: new Date(NOW.getTime() + 1000),
    env: ENV,
    operationId: "op-d28-renew",
    ...s,
  });
  assert.equal(renewed.ok, true);
  assert.equal(
    renewed.outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED
  );

  const released = await releaseCanaryReservation({
    ownerToken: acq.ownerToken,
    fencingGeneration: renewed.fencingGeneration ?? acq.fencingGeneration,
    actorAdminId: "holder",
    reason: "release",
    now: new Date(NOW.getTime() + 2000),
    env: ENV,
    operationId: "op-d28-rel",
    ...s,
  });
  assert.equal(released.ok, true);
  assert.equal(
    released.outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED
  );
});
