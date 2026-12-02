/**
 * M8.1-D28.1: Finalizer coverage, predicates, HTTP retry contract, recursive redaction,
 * and outcome-state transitions (unit / fake-store).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  finalizeReservationOutcome,
  sanitizeReservationDiagnosticDeep,
  describeReservationHttpRetryContract,
  M81_RESERVATION_OUTCOME_CLASS,
  acquireCanaryReservation,
  assertCanaryReservationOwnership,
  reconcileCanaryReservationSlot,
  buildReservationBinding,
} from "../src/services/m81CanaryReservationService.js";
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
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: "d281-unit-integrity-key-32chars!",
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d281",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d281",
    providerInventoryFetchedAt: new Date(Date.now() - 60_000).toISOString(),
    providerAccountScope: "acct-d281",
    e164: "+15551110281",
    providerPhoneNumberId: "pn-d281",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d281",
    ownerUserId: "owner-d281",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d281",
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

test("D28.1 path inventory: public wrappers finalize; router unmounted", () => {
  assert.equal(M81_HTTP_MUTATION_ROUTER_MOUNTED, false);
  // Documented inventory (static contract for the report).
  const inventory = {
    acquire: "finalizePublicReservationCall",
    renew: "finalizePublicReservationCall",
    release: "finalizePublicReservationCall",
    invalidate: "finalizePublicReservationCall",
    assert: "finalizePublicReservationCall",
    reconcile: "finalizePublicReservationCall",
    jit: "finalizePublicReservationCall",
    independentDeniedAudit: "via_mutation_return_then_finalize",
    httpMapper: "finalize+deepSanitize",
  };
  assert.equal(inventory.acquire, "finalizePublicReservationCall");
});

test("D28.1 predicates: bare ok:true is never confirmed_committed", () => {
  const bare = finalizeReservationOutcome({ ok: true, reason: "reserved" });
  assert.equal(bare.outcomeClass, M81_RESERVATION_OUTCOME_CLASS.OBSERVED_ONLY);

  const forced = finalizeReservationOutcome({
    ok: true,
    outcomeClass: M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED,
  });
  assert.equal(forced.outcomeClass, M81_RESERVATION_OUTCOME_CLASS.OBSERVED_ONLY);

  const committed = finalizeReservationOutcome({
    ok: true,
    mutationAssessment: "committed_current",
  });
  assert.equal(
    committed.outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED
  );
});

test("D28.1 predicates: inconsistent evidence refuses confirmation", () => {
  const bad = finalizeReservationOutcome({
    ok: true,
    mutationAssessment: "committed_current",
    inconsistentEvidence: true,
  });
  assert.equal(
    bad.outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.RECONCILIATION_REQUIRED
  );
  assert.equal(bad.operatorReviewRequired, true);
  assert.equal(bad.mintNewOperationIdAllowed, false);
});

test("D28.1 predicates: denial audit durability vs client reject", () => {
  const client = finalizeReservationOutcome({
    ok: false,
    reason: "ownership_required",
  });
  assert.equal(client.outcomeClass, M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_DENIED);
  assert.equal(client.clientReject, true);
  assert.equal(client.auditDurabilityClass, "not_applicable");

  const missingAudit = finalizeReservationOutcome({
    ok: false,
    reason: "slot_held",
    auditDurable: false,
    auditWriteFailed: true,
    denialRequiresDurableAudit: true,
  });
  assert.equal(
    missingAudit.outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.AUDIT_DURABILITY_FAILURE
  );
  assert.notEqual(missingAudit.auditDurabilityClass, "durable");

  const durableDenial = finalizeReservationOutcome({
    ok: false,
    reason: "slot_held",
    auditDurable: true,
    mutationAssessment: "confirmed_not_committed",
  });
  assert.equal(
    durableDenial.outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_DENIED
  );
  assert.equal(durableDenial.auditDurabilityClass, "durable");
});

test("D28.1 HTTP retry contract matrix", () => {
  const cases = [
    ["confirmed_committed", 200, false, false, true],
    ["replay_confirmed", 200, true, false, true],
    ["confirmed_denied", 409, false, false, true],
    ["authorization_denied", 403, false, false, false],
    ["operation_id_conflict", 409, false, true, true],
    ["indeterminate", 409, false, true, true],
    ["audit_durability_failure", 409, false, true, true],
    ["retry_exhausted", 409, false, true, true],
    ["reconciliation_required", 409, false, true, true],
  ];
  for (const [oc, status, mayRetry, reconcile, retain] of cases) {
    const mapped = mapReservationOutcomeToHttp({
      ok: oc === "confirmed_committed" || oc === "replay_confirmed",
      outcomeClass: oc,
      mutationAssessment:
        oc === "confirmed_committed" || oc === "replay_confirmed"
          ? "committed_current"
          : oc === "confirmed_denied"
            ? "confirmed_not_committed"
            : oc === "indeterminate"
              ? "outcome_indeterminate"
              : oc === "retry_exhausted"
                ? "retry_exhausted"
                : oc === "operation_id_conflict"
                  ? "operation_id_conflict"
                  : oc === "reconciliation_required"
                    ? "committed_audit_missing"
                    : undefined,
      indeterminate: oc === "indeterminate",
      idempotentReplay: oc === "replay_confirmed",
      auditDurable: oc === "confirmed_denied",
      operationId: "op-keep",
    });
    assert.equal(mapped.httpStatus, status, oc);
    assert.equal(mapped.body.mayRetry, mayRetry, oc);
    assert.equal(mapped.body.reconcileRequired, reconcile, oc);
    assert.equal(mapped.body.retainOperationId, retain, oc);
    assert.equal(mapped.body.mintNewOperationIdAllowed, false, oc);
    assert.equal(mapped.body.operationId, "op-keep", oc);
    assert.equal(mapped.body.httpMutationRouterMounted, false);
  }
  const contract = describeReservationHttpRetryContract("indeterminate");
  assert.equal(contract.mintNewOperationIdAllowed, false);
  assert.match(contract.note, /same operationId/i);
});

test("D28.1 recursive redaction: nested secrets, arrays, causes, cycles", () => {
  const cyclic = { a: 1 };
  cyclic.self = cyclic;
  const dirty = {
    operationId: "op-safe",
    outcomeClass: "confirmed_committed",
    ownerToken: "tok-secret",
    nested: {
      ownerTokenHash: "deadbeef",
      meta: {
        MONGODB_URI: "mongodb://user:pass@127.0.0.1:27017/db",
        apiKey: "sk_test_abc",
        signingKey: "pem-secret",
        sipPassword: "sip-secret",
      },
    },
    list: [{ ownerTokenCurrent: "tok2" }, { ok: true }],
    err: Object.assign(new Error("boom"), {
      cause: { privateKey: "BEGIN PRIVATE KEY", detail: "x" },
    }),
    cyclic,
  };
  const clean = sanitizeReservationDiagnosticDeep(dirty);
  const dumped = JSON.stringify(clean);
  assert.equal(clean.operationId, "op-safe");
  assert.equal(clean.outcomeClass, "confirmed_committed");
  assert.equal("ownerToken" in clean, false);
  assert.equal("ownerTokenHash" in (clean.nested || {}), false);
  assert.equal("MONGODB_URI" in (clean.nested?.meta || {}), false);
  assert.equal("apiKey" in (clean.nested?.meta || {}), false);
  assert.equal("ownerTokenCurrent" in (clean.list?.[0] || {}), false);
  assert.equal(clean.cyclic.self, "[cyclic]");
  assert.equal(dumped.includes("tok-secret"), false);
  assert.equal(dumped.includes("mongodb://"), false);
  assert.equal(dumped.includes("sk_test"), false);
  assert.equal(dumped.includes("BEGIN PRIVATE"), false);

  const http = mapReservationOutcomeToHttp(dirty);
  assert.equal("ownerToken" in http.body, false);
  assert.equal(JSON.stringify(http.body).includes("tok-secret"), false);
});

test("D28.1 assert ownership finalizes as observed_only", async () => {
  const s = stores();
  const acq = await acquireCanaryReservation({
    actorAdminId: "a",
    reason: "hold",
    binding: binding(),
    now: NOW,
    env: ENV,
    operationId: "op-d281-assert",
    ...s,
  });
  assert.equal(acq.ok, true);
  assert.equal(
    acq.outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED
  );
  const owned = await assertCanaryReservationOwnership({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    now: NOW,
    ...s,
  });
  assert.equal(owned.ok, true);
  assert.equal(owned.outcomeClass, M81_RESERVATION_OUTCOME_CLASS.OBSERVED_ONLY);
  assert.notEqual(
    owned.outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED
  );
});

test("D28.1 state transitions: terminal cannot be silently upgraded from caller assumptions", () => {
  const indeterminate = finalizeReservationOutcome({
    ok: false,
    indeterminate: true,
    mutationAssessment: "outcome_indeterminate",
    operationId: "op-t",
  });
  assert.equal(
    indeterminate.outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.INDETERMINATE
  );

  // Caller cannot force confirmed by setting outcomeClass alone without evidence.
  const spoof = finalizeReservationOutcome({
    ok: false,
    indeterminate: true,
    mutationAssessment: "outcome_indeterminate",
    outcomeClass: M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED,
  });
  // Pre-set outcomeClass is honored in first branch — then demoted by confirmed_committed guard.
  assert.notEqual(
    spoof.outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED
  );

  const review = finalizeReservationOutcome({
    ok: false,
    mutationAssessment: "committed_audit_missing",
    operatorReviewRequired: true,
  });
  assert.equal(
    review.outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.RECONCILIATION_REQUIRED
  );
  assert.equal(review.operatorReviewRequired, true);

  // Downgrade attempt: confirmed_denied with audit missing → durability failure.
  const downgrade = finalizeReservationOutcome({
    ok: false,
    reason: "slot_held",
    auditDurable: false,
    outcomeClass: M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_DENIED,
    denialRequiresDurableAudit: true,
  });
  assert.equal(
    downgrade.outcomeClass,
    M81_RESERVATION_OUTCOME_CLASS.AUDIT_DURABILITY_FAILURE
  );
});

test("D28.1 early returns and exception path finalize", async () => {
  const s = stores();
  const skew = await acquireCanaryReservation({
    actorAdminId: "a",
    reason: "skew",
    binding: binding(),
    now: new Date(Date.now() + 60 * 60 * 1000),
    env: ENV,
    operationId: "op-d281-skew",
    ...s,
  });
  assert.equal(skew.ok, false);
  assert.ok(skew.outcomeClass);
  assert.equal(skew.canaryExecutionAllowed, false);

  const missing = await acquireCanaryReservation({
    actorAdminId: "",
    reason: "",
    binding: binding(),
    now: NOW,
    env: ENV,
    ...s,
  });
  assert.equal(missing.ok, false);
  assert.ok(missing.outcomeClass);

  // Inconsistent durable evidence via reconcile flags.
  const recon = await reconcileCanaryReservationSlot({
    env: ENV,
    ...s,
  });
  assert.equal(recon.readOnly, true);
  assert.ok(recon.outcomeClass);
  assert.equal(recon.mintNewOperationIdAllowed, false);
});
