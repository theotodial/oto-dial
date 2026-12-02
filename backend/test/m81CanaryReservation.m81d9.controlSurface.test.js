/**
 * M8.1-D9: Control-surface isolation — unit / fake-store adversarial tests.
 * No live Telnyx, Atlas, Redis, or canary executor.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import * as reservationService from "../src/services/m81CanaryReservationService.js";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  releaseCanaryReservation,
  invalidateCanaryReservation,
  assertCanaryReservationOwnership,
  revalidateCanaryReservationJustInTime,
  reconcileCanaryReservationSlot,
  buildReservationBinding,
  validateMutationActorReason,
  isCanaryExecutionEnabled,
  publicReservationView,
  M81_CANARY_REASON_MAX_LEN,
  M81_CANARY_ACTOR_MAX_LEN,
  getM81CanaryReservationTestSupport,
} from "../src/services/m81CanaryReservationService.js";
import { isInboundCallControlDeliveryEnabled } from "../src/services/inboundCallControlDeliveryService.js";
import {
  createFakeReservationModel,
  createFakeAuditModel,
  createFakeOperationModel,
} from "./helpers/m81CanaryReservationFakeStore.js";

const NOW = new Date("2026-11-29T02:00:00.000Z");
const ENV = {
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d9",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-app-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
  TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND: "false",
};

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d9",
    providerInventoryFetchedAt: "2026-11-29T01:30:00.000Z",
    providerAccountScope: "acct-d9",
    e164: "+15551110001",
    providerPhoneNumberId: "pn-1",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d9-1",
    ownerUserId: "owner-d9-1",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-doc-1",
    credentialStatus: "ready",
    credentialConnectionId: "cred-conn-1",
    inboundConnectionId: "cc-app-1",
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

const FORBIDDEN_PUBLIC_EXPORTS = [
  "writeAudit",
  "recoverTokenFromSlotProof",
  "beginPendingOperation",
  "recordCommittedOperation",
  "supersedePriorOperations",
  "markOperationCompensated",
  "markOperationAuditWritten",
  "resolveMutationIdempotency",
  "ensureCanaryReservationSlot",
  "generateCanaryOwnerToken",
];

test("M8.1-D9 internal mutation helpers are not public exports", () => {
  for (const name of FORBIDDEN_PUBLIC_EXPORTS) {
    assert.equal(
      typeof reservationService[name],
      "undefined",
      `${name} must not be a public export`
    );
  }
  const prev = process.env.M81_RESERVATION_TEST_SUPPORT;
  delete process.env.M81_RESERVATION_TEST_SUPPORT;
  assert.equal(getM81CanaryReservationTestSupport(), null);
  process.env.M81_RESERVATION_TEST_SUPPORT = "1";
  const support = getM81CanaryReservationTestSupport();
  assert.ok(support);
  assert.equal(typeof support.writeAudit, "function");
  assert.equal(typeof support.resolveMutationIdempotency, "function");
  if (prev == null) delete process.env.M81_RESERVATION_TEST_SUPPORT;
  else process.env.M81_RESERVATION_TEST_SUPPORT = prev;
});

test("M8.1-D9 actor/reason validation bounds", () => {
  assert.equal(validateMutationActorReason(null, "x").reason, "actor_admin_required");
  assert.equal(validateMutationActorReason("", "x").reason, "actor_admin_required");
  assert.equal(validateMutationActorReason("a", "").reason, "reason_required");
  assert.equal(validateMutationActorReason("a", "   ").reason, "reason_required");
  assert.equal(
    validateMutationActorReason("a".repeat(M81_CANARY_ACTOR_MAX_LEN + 1), "ok").reason,
    "actor_admin_invalid"
  );
  assert.equal(
    validateMutationActorReason("admin", "r".repeat(M81_CANARY_REASON_MAX_LEN + 1)).reason,
    "reason_too_long"
  );
  const ok = validateMutationActorReason("admin-1", "canary prep");
  assert.equal(ok.ok, true);
  assert.equal(ok.adminId, "admin-1");
});

test("M8.1-D9 canary execution never enabled by flags or delivery", () => {
  assert.equal(isCanaryExecutionEnabled({}), false);
  assert.equal(isCanaryExecutionEnabled({ M81_CANARY_EXECUTION: "1" }), false);
  assert.equal(isCanaryExecutionEnabled({ TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true" }), false);
  assert.equal(isCanaryExecutionEnabled({ CANARY_ENABLED: "true" }), false);
  // D11: inbound delivery fail-closed; still orthogonal to canary execution.
  assert.equal(isInboundCallControlDeliveryEnabled({}), false);
  assert.equal(isInboundCallControlDeliveryEnabled({ TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "false" }), false);
  assert.equal(isInboundCallControlDeliveryEnabled({ TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "off" }), false);
  assert.equal(isInboundCallControlDeliveryEnabled({ TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true" }), true);
});

test("M8.1-D9 mutations reject missing/oversized actor/reason", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const common = { now: NOW, env: ENV, ReservationModel, AuditModel, OperationModel };

  const noActor = await acquireCanaryReservation({
    ...common,
    reason: "prep",
    binding: binding(),
  });
  assert.equal(noActor.ok, false);
  assert.equal(noActor.reason, "actor_admin_required");

  const emptyReason = await acquireCanaryReservation({
    ...common,
    actorAdminId: "admin-a",
    reason: "",
    binding: binding(),
  });
  assert.equal(emptyReason.ok, false);
  assert.equal(emptyReason.reason, "reason_required");

  const bigReason = await acquireCanaryReservation({
    ...common,
    actorAdminId: "admin-a",
    reason: "x".repeat(M81_CANARY_REASON_MAX_LEN + 1),
    binding: binding(),
  });
  assert.equal(bigReason.ok, false);
  assert.equal(bigReason.reason, "reason_too_long");

  const acq = await acquireCanaryReservation({
    ...common,
    actorAdminId: "admin-a",
    reason: "seed",
    binding: binding(),
  });
  assert.equal(acq.ok, true);

  const renewNoActor = await renewCanaryReservation({
    ...common,
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    reason: "renew",
  });
  assert.equal(renewNoActor.ok, false);
  assert.equal(renewNoActor.reason, "actor_admin_required");

  const invEmpty = await invalidateCanaryReservation({
    ...common,
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    actorAdminId: "admin-a",
    reason: "",
  });
  assert.equal(invEmpty.ok, false);
  assert.equal(invEmpty.reason, "reason_required");

  const relNoActor = await releaseCanaryReservation({
    ...common,
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    reason: "done",
  });
  assert.equal(relNoActor.ok, false);
  assert.equal(relNoActor.reason, "actor_admin_required");
});

test("M8.1-D9 actor/reason fingerprint conflict on acquire replay", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const common = { now: NOW, env: ENV, ReservationModel, AuditModel, OperationModel };
  const opId = "d9-fp-conflict-1";
  const first = await acquireCanaryReservation({
    ...common,
    actorAdminId: "admin-a",
    reason: "original",
    binding: binding(),
    operationId: opId,
  });
  assert.equal(first.ok, true);

  const badActor = await acquireCanaryReservation({
    ...common,
    actorAdminId: "admin-OTHER",
    reason: "original",
    binding: binding(),
    operationId: opId,
  });
  assert.equal(badActor.ok, false);
  assert.ok(
    /conflict|fingerprint|operation_id/i.test(
      String(badActor.reason || badActor.mutationAssessment || "")
    ) || badActor.mutationAssessment === "operation_id_conflict",
    JSON.stringify(badActor)
  );

  const badReason = await acquireCanaryReservation({
    ...common,
    actorAdminId: "admin-a",
    reason: "DIFFERENT",
    binding: binding(),
    operationId: opId,
  });
  assert.equal(badReason.ok, false);
});

test("M8.1-D9 read-only reconcile cannot mutate; JIT is not an execution permit", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const common = { now: NOW, env: ENV, ReservationModel, AuditModel, OperationModel };
  const acq = await acquireCanaryReservation({
    ...common,
    actorAdminId: "admin-a",
    reason: "seed",
    binding: binding(),
  });
  assert.equal(acq.ok, true);
  const beforeGen = acq.fencingGeneration;
  const beforeTok = acq.ownerToken;

  const rec = await reconcileCanaryReservationSlot({
    ReservationModel,
    AuditModel,
    OperationModel,
    operationId: acq.operationId,
  });
  assert.equal(rec.ok, true);
  assert.equal(rec.readOnly !== false || rec.canaryExecutionAllowed === false, true);
  assert.equal(rec.canaryExecutionAllowed, false);
  assert.ok(!("ownerToken" in (rec.reservation || {})) || !rec.reservation?.ownerToken);
  const pub = publicReservationView(rec.reservation);
  assert.ok(!pub || !pub.ownerToken);

  const own = await assertCanaryReservationOwnership({
    ownerToken: beforeTok,
    fencingGeneration: beforeGen,
    now: NOW,
    ReservationModel,
    AuditModel,
  });
  assert.equal(own.ok, true);
  assert.equal(own.fencingGeneration, beforeGen);

  const jit = await revalidateCanaryReservationJustInTime({
    ownerToken: beforeTok,
    fencingGeneration: beforeGen,
    providerFetch: {
      ok: true,
      rows: [],
      fetchedAt: "2026-11-29T01:30:00.000Z",
      complete: true,
      accountScope: "acct-d9",
    },
    candidate: { providerInventoryMissing: true },
    env: ENV,
    now: NOW.toISOString(),
    ReservationModel,
    AuditModel,
  });
  assert.equal(jit.canaryExecutionAllowed, false);
  assert.equal(jit.reusableAuthorization, false);
  assert.equal(jit.authorizationPermit, null);
  assert.equal(jit.notACapability, true);
  assert.equal(isCanaryExecutionEnabled(ENV), false);

  // Serialize/reuse attempt: JIT object must not authorize mutations by itself.
  const fakePermit = JSON.parse(JSON.stringify(jit));
  assert.equal(fakePermit.canaryExecutionAllowed, false);
  assert.equal(Boolean(fakePermit.authorizationPermit), false);

  // Delivery flag on + readiness blockers still never yields execution.
  assert.equal(isInboundCallControlDeliveryEnabled(ENV), true);
});

test("M8.1-D9 feature-flag matrix: delivery × reservation never enables canary", async () => {
  const combos = [
    { TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true" },
    { TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "false" },
    { TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "" },
    { TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "garbage" },
    {},
  ];
  for (const flags of combos) {
    const env = { ...ENV, ...flags };
    assert.equal(isCanaryExecutionEnabled(env), false, JSON.stringify(flags));
    // D11: only canonical true enables delivery; canary still never enabled.
    const deliveryOn = isInboundCallControlDeliveryEnabled(env);
    const expectedDelivery =
      String(env.TELNYX_INBOUND_CALL_CONTROL_DELIVERY || "")
        .trim()
        .toLowerCase() === "true";
    assert.equal(deliveryOn, expectedDelivery, JSON.stringify(env));
  }

  const { ReservationModel, AuditModel, OperationModel } = stores();
  const acq = await acquireCanaryReservation({
    actorAdminId: "admin-a",
    reason: "flag-matrix",
    binding: binding(),
    now: NOW,
    env: { ...ENV, TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true" },
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(acq.ok, true);
  assert.equal(acq.canaryExecutionAllowed, false);

  const deliveryOff = await acquireCanaryReservation({
    actorAdminId: "admin-b",
    reason: "flag-off",
    binding: binding({
      evidenceFingerprint: "fp-d9-b",
      deliveryEnabled: false,
      applicationPhoneNumberId: "app-d9-2",
      ownerUserId: "owner-d9-2",
    }),
    now: NOW,
    env: { ...ENV, TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "false" },
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  // May fail reclaim if lease active — either way execution stays false.
  assert.equal(deliveryOff.canaryExecutionAllowed ?? false, false);
});
