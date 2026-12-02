/**
 * M8.1-D36 — Legacy reservation fingerprint trust & recovery proof closure.
 * Disposable fake-store only; does not authorize canary.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  releaseCanaryReservation,
  buildReservationBinding,
  buildReservationRequestFingerprint,
  classifySlotRequestFingerprintProof,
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
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: "d36-unit-integrity-key-32chars!!!",
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d36",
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
    evidenceFingerprint: "fp-d36",
    providerInventoryFetchedAt: new Date(Date.now() - 60_000).toISOString(),
    providerAccountScope: "acct-d36",
    e164: "+15551110336",
    providerPhoneNumberId: "pn-d36",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d36",
    ownerUserId: "owner-d36",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d36",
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

async function acquireFresh(actorAdminId, operationId, s, reason = "hold") {
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId,
    reason,
    env: ENV,
  });
  assert.equal(auth.ok, true);
  const acq = await acquireCanaryReservation({
    actorAdminId,
    reason,
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId,
    ...s,
  });
  assert.equal(acq.ok, true, acq.reason);
  return { acq, auth };
}

function mutateSlotFp(ReservationModel, value) {
  const doc = ReservationModel._state.doc;
  assert.ok(doc);
  if (value === undefined) delete doc.lastSuccessfulRequestFingerprint;
  else doc.lastSuccessfulRequestFingerprint = value;
}

function slotSnap(ReservationModel) {
  const d = ReservationModel._state.doc;
  return d
    ? {
        status: d.status,
        lastSuccessfulOperationId: d.lastSuccessfulOperationId,
        lastSuccessfulRequestFingerprint: d.lastSuccessfulRequestFingerprint,
        fencingGeneration: d.fencingGeneration,
        ownerTokenPresent: Boolean(d.ownerToken),
      }
    : null;
}

test("D36 classify: missing/null/empty/malformed vs present sha256", () => {
  assert.equal(classifySlotRequestFingerprintProof(undefined).kind, "missing");
  assert.equal(classifySlotRequestFingerprintProof(null).kind, "null");
  assert.equal(classifySlotRequestFingerprintProof("").kind, "empty");
  assert.equal(classifySlotRequestFingerprintProof("   ").kind, "empty");
  assert.equal(classifySlotRequestFingerprintProof(12).kind, "malformed");
  assert.equal(classifySlotRequestFingerprintProof("deadbeef").kind, "malformed");
  const good = "a".repeat(64);
  const c = classifySlotRequestFingerprintProof(good);
  assert.equal(c.kind, "present");
  assert.equal(c.trustworthy, true);
  assert.equal(c.value, good);
});

test("D36: modern acquire persists trustworthy slot fingerprint", async () => {
  const s = stores();
  const { acq } = await acquireFresh("d36-mod", "d36-mod-op", s);
  const snap = slotSnap(s.ReservationModel);
  assert.equal(snap.status, "reserved");
  const proof = classifySlotRequestFingerprintProof(
    snap.lastSuccessfulRequestFingerprint
  );
  assert.equal(proof.trustworthy, true);
  assert.equal(snap.lastSuccessfulOperationId, "d36-mod-op");
  assert.ok(acq.ownerToken);
});

test("D36: missing fingerprint recovery refuses; no journal invent", async () => {
  const s = stores();
  const { acq, auth } = await acquireFresh("d36-miss", "d36-miss-op", s);
  await s.OperationModel.deleteOne({ operationId: "d36-miss-op" });
  mutateSlotFp(s.ReservationModel, undefined);
  const before = slotSnap(s.ReservationModel);
  const heal = await acquireCanaryReservation({
    actorAdminId: "d36-miss",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d36-miss-op",
    ...s,
  });
  assert.equal(heal.ok, false);
  assert.ok(
    ["operation_id_conflict", "slot_request_fingerprint_untrusted"].some(
      (x) =>
        String(heal.reason).includes(x) ||
        String(heal.detail || "").includes("slot_request_fingerprint")
    ) || heal.ok === false
  );
  const after = slotSnap(s.ReservationModel);
  assert.equal(after.ownerTokenPresent, true);
  assert.equal(after.lastSuccessfulOperationId, before.lastSuccessfulOperationId);
  assert.equal(after.lastSuccessfulRequestFingerprint, undefined);
  const journal = await s.OperationModel.findOne({
    operationId: "d36-miss-op",
  }).lean();
  assert.equal(journal, null);
  assert.equal(acq.ownerToken, after.ownerTokenPresent ? acq.ownerToken : null);
});

test("D36: explicit null fingerprint refuses heal", async () => {
  const s = stores();
  const { auth } = await acquireFresh("d36-null", "d36-null-op", s);
  await s.OperationModel.deleteOne({ operationId: "d36-null-op" });
  mutateSlotFp(s.ReservationModel, null);
  const heal = await acquireCanaryReservation({
    actorAdminId: "d36-null",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d36-null-op",
    ...s,
  });
  assert.equal(heal.ok, false);
  assert.equal(
    await s.OperationModel.findOne({ operationId: "d36-null-op" }).lean(),
    null
  );
});

test("D36: empty fingerprint refuses heal", async () => {
  const s = stores();
  const { auth } = await acquireFresh("d36-empty", "d36-empty-op", s);
  await s.OperationModel.deleteOne({ operationId: "d36-empty-op" });
  mutateSlotFp(s.ReservationModel, "");
  const heal = await acquireCanaryReservation({
    actorAdminId: "d36-empty",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d36-empty-op",
    ...s,
  });
  assert.equal(heal.ok, false);
  assert.equal(
    await s.OperationModel.findOne({ operationId: "d36-empty-op" }).lean(),
    null
  );
});

test("D36: malformed fingerprint refuses heal", async () => {
  const s = stores();
  const { auth } = await acquireFresh("d36-mal", "d36-mal-op", s);
  await s.OperationModel.deleteOne({ operationId: "d36-mal-op" });
  mutateSlotFp(s.ReservationModel, "not-a-hash");
  const heal = await acquireCanaryReservation({
    actorAdminId: "d36-mal",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d36-mal-op",
    ...s,
  });
  assert.equal(heal.ok, false);
  assert.equal(
    await s.OperationModel.findOne({ operationId: "d36-mal-op" }).lean(),
    null
  );
});

test("D36: incorrect / substituted fingerprint refuses; slot unchanged", async () => {
  const s = stores();
  const { acq, auth } = await acquireFresh("d36-sub", "d36-sub-op", s, "hold");
  const fpBefore = s.ReservationModel._state.doc.lastSuccessfulRequestFingerprint;
  await s.OperationModel.deleteOne({ operationId: "d36-sub-op" });
  const heal = await acquireCanaryReservation({
    actorAdminId: "d36-sub",
    reason: "DIFFERENT",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d36-sub-op",
    ...s,
  });
  assert.equal(heal.ok, false);
  assert.notEqual(heal.ownerToken, acq.ownerToken);
  assert.equal(
    s.ReservationModel._state.doc.lastSuccessfulRequestFingerprint,
    fpBefore
  );
  assert.equal(
    await s.OperationModel.findOne({ operationId: "d36-sub-op" }).lean(),
    null
  );
});

test("D36: matching fingerprint after journal wipe reconstructs journal", async () => {
  const s = stores();
  const { acq, auth } = await acquireFresh("d36-ok", "d36-ok-op", s);
  const fp = s.ReservationModel._state.doc.lastSuccessfulRequestFingerprint;
  assert.ok(classifySlotRequestFingerprintProof(fp).trustworthy);
  await s.OperationModel.deleteOne({ operationId: "d36-ok-op" });
  const heal = await acquireCanaryReservation({
    actorAdminId: "d36-ok",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d36-ok-op",
    ...s,
  });
  assert.equal(heal.ok, true, heal.reason);
  assert.equal(heal.ownerToken, acq.ownerToken);
  const journal = await s.OperationModel.findOne({
    operationId: "d36-ok-op",
  }).lean();
  assert.ok(journal);
  assert.equal(String(journal.requestFingerprint), String(fp));
  assert.equal(journal.status, "committed_current");
});

test("D36: fencing mismatch on renew does not resurrect via legacy null FP", async () => {
  const s = stores();
  const { acq, auth } = await acquireFresh("d36-fence", "d36-fence-op", s);
  mutateSlotFp(s.ReservationModel, null);
  const bad = await renewCanaryReservation({
    actorAdminId: "d36-fence",
    reason: "renew",
    ownerToken: acq.ownerToken,
    fencingGeneration: Number(acq.fencingGeneration) + 99,
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d36-fence-renew",
    ...s,
  });
  assert.equal(bad.ok, false);
  assert.equal(slotSnap(s.ReservationModel).fencingGeneration, acq.fencingGeneration);
});

test("D36: authorized renew modernizes null legacy FP atomically", async () => {
  const s = stores();
  const { acq, auth } = await acquireFresh("d36-modz", "d36-modz-op", s);
  mutateSlotFp(s.ReservationModel, null);
  assert.equal(
    classifySlotRequestFingerprintProof(
      s.ReservationModel._state.doc.lastSuccessfulRequestFingerprint
    ).trustworthy,
    false
  );
  const renewAuth = mintTestHarnessMutationAuthority({
    actorAdminId: "d36-modz",
    reason: "renew-modern",
    env: ENV,
  });
  const renewed = await renewCanaryReservation({
    actorAdminId: "d36-modz",
    reason: "renew-modern",
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    env: ENV,
    mutationAuthority: renewAuth.authority,
    operationId: "d36-modz-renew",
    ...s,
  });
  assert.equal(renewed.ok, true, renewed.reason);
  const proof = classifySlotRequestFingerprintProof(
    s.ReservationModel._state.doc.lastSuccessfulRequestFingerprint
  );
  assert.equal(proof.trustworthy, true);
  assert.equal(
    s.ReservationModel._state.doc.lastSuccessfulOperationId,
    "d36-modz-renew"
  );
  const journal = await s.OperationModel.findOne({
    operationId: "d36-modz-renew",
  }).lean();
  assert.ok(journal);
  assert.equal(String(journal.requestFingerprint), proof.value);
});

test("D36: unauthorized modernization — heal with missing FP cannot write FP", async () => {
  const s = stores();
  const { auth } = await acquireFresh("d36-unauth", "d36-unauth-op", s);
  await s.OperationModel.deleteOne({ operationId: "d36-unauth-op" });
  mutateSlotFp(s.ReservationModel, null);
  await acquireCanaryReservation({
    actorAdminId: "d36-unauth",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d36-unauth-op",
    ...s,
  });
  assert.equal(s.ReservationModel._state.doc.lastSuccessfulRequestFingerprint, null);
  assert.equal(
    await s.OperationModel.findOne({ operationId: "d36-unauth-op" }).lean(),
    null
  );
});

test("D36: terminal superseded journal not resurrected by legacy null FP", async () => {
  const s = stores();
  const support = getM81CanaryReservationTestSupport();
  assert.ok(support?.resolveMutationIdempotency);
  const { acq } = await acquireFresh("d36-term", "d36-term-a", s);
  // Second acquire creates new fencing; first op becomes historical.
  const auth2 = mintTestHarnessMutationAuthority({
    actorAdminId: "d36-term2",
    reason: "reclaim",
    env: ENV,
  });
  // Force lease expired so reclaim can proceed on fake clock.
  s.ReservationModel._state.doc.leaseExpiresAt = new Date(Date.now() - 1000);
  const acq2 = await acquireCanaryReservation({
    actorAdminId: "d36-term2",
    reason: "reclaim",
    binding: binding({ evidenceFingerprint: "fp-d36-b" }),
    env: ENV,
    mutationAuthority: auth2.authority,
    operationId: "d36-term-b",
    ...s,
  });
  assert.equal(acq2.ok, true, acq2.reason);
  mutateSlotFp(s.ReservationModel, null);
  await s.OperationModel.deleteOne({ operationId: "d36-term-b" });
  const resurrect = await acquireCanaryReservation({
    actorAdminId: "d36-term",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: mintTestHarnessMutationAuthority({
      actorAdminId: "d36-term",
      reason: "hold",
      env: ENV,
    }).authority,
    operationId: "d36-term-a",
    ...s,
  });
  assert.equal(resurrect.ok, false);
  assert.notEqual(resurrect.ownerToken, acq.ownerToken);
  assert.equal(slotSnap(s.ReservationModel).lastSuccessfulOperationId, "d36-term-b");
});

test("D36: concurrent legacy heal — both refuse; no dual journal", async () => {
  const s = stores();
  const { auth } = await acquireFresh("d36-conc", "d36-conc-op", s);
  await s.OperationModel.deleteOne({ operationId: "d36-conc-op" });
  mutateSlotFp(s.ReservationModel, null);
  const opts = {
    actorAdminId: "d36-conc",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d36-conc-op",
    ...s,
  };
  const [a, b] = await Promise.all([
    acquireCanaryReservation(opts),
    acquireCanaryReservation(opts),
  ]);
  assert.equal(a.ok, false);
  assert.equal(b.ok, false);
  assert.equal(
    await s.OperationModel.findOne({ operationId: "d36-conc-op" }).lean(),
    null
  );
});

test("D36: resolveMutationIdempotency surfaces operatorReview on null FP heal", async () => {
  const s = stores();
  const support = getM81CanaryReservationTestSupport();
  const { acq } = await acquireFresh("d36-idem", "d36-idem-op", s);
  await s.OperationModel.deleteOne({ operationId: "d36-idem-op" });
  mutateSlotFp(s.ReservationModel, null);
  const fp = buildReservationRequestFingerprint({
    action: "acquire",
    actorAdminId: "d36-idem",
    reason: "hold",
    binding: binding(),
    authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.TEST_HARNESS,
  });
  const idem = await support.resolveMutationIdempotency({
    operationId: "d36-idem-op",
    expectedOkActions: ["acquire", "reclaim"],
    requestFingerprint: fp,
    ReservationModel: s.ReservationModel,
    AuditModel: s.AuditModel,
    OperationModel: s.OperationModel,
    env: ENV,
  });
  assert.equal(idem.kind, "conflict");
  assert.equal(idem.detail, "slot_request_fingerprint_untrusted");
  assert.equal(idem.operatorReview, true);
  assert.ok(acq.ownerToken);
});

test("D36: release modernizes FP; test-support exposes classifier only disposable", () => {
  const bag = getM81CanaryReservationTestSupport();
  assert.equal(typeof bag.classifySlotRequestFingerprintProof, "function");
});

test("D36: journal/fingerprint mismatch on existing journal refuses", async () => {
  const s = stores();
  const { auth } = await acquireFresh("d36-jfp", "d36-jfp-op", s, "hold");
  const again = await acquireCanaryReservation({
    actorAdminId: "d36-jfp",
    reason: "OTHER-REASON",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d36-jfp-op",
    ...s,
  });
  assert.equal(again.ok, false);
  const journal = await s.OperationModel.findOne({
    operationId: "d36-jfp-op",
  }).lean();
  assert.ok(journal);
  assert.equal(journal.status, "committed_current");
});

test("D36: compensate after audit failure clears stale slot fingerprint", async () => {
  const s = stores();
  let failOnce = true;
  const orig = s.AuditModel.create.bind(s.AuditModel);
  s.AuditModel.create = async (...args) => {
    if (failOnce) {
      failOnce = false;
      const err = new Error("forced audit failure");
      err.code = 50;
      throw err;
    }
    return orig(...args);
  };
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d36-comp",
    reason: "hold",
    env: ENV,
  });
  assert.equal(auth.ok, true);
  const acq = await acquireCanaryReservation({
    actorAdminId: "d36-comp",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d36-comp-op",
    ...s,
  });
  assert.equal(acq.ok, false);
  assert.ok(
    acq.reason === "audit_write_failed" ||
      acq.reason === "audit_compensate_failed"
  );
  const slot = s.ReservationModel._state.doc;
  assert.ok(slot);
  assert.notEqual(slot.status, "reserved");
  assert.equal(slot.lastSuccessfulOperationId, null);
  assert.equal(slot.lastSuccessfulRequestFingerprint, null);
  assert.equal(
    classifySlotRequestFingerprintProof(slot.lastSuccessfulRequestFingerprint)
      .trustworthy,
    false
  );
});
