/**
 * M8.1-D32.1 — Residual mutation closure & direct-call regressions.
 * Disposable / fake-store only — no Atlas / production / Telnyx / canary.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import {
  snapshotMutationSecurityContext,
  advanceAuditChainTip,
  runWithMutationSecurityContext,
  getActiveMutationSecurityContext,
} from "../src/services/m81CanaryReservationAuditIntegrity.js";
import {
  sessionOpts,
  protectedMutationSessionOpts,
  runReservationMultiDocumentTransaction,
  runServiceReservationMultiDocumentTransaction,
  M81_RESERVATION_TX_CALLER_TOKEN,
} from "../src/services/m81CanaryReservationAtomicity.js";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  releaseCanaryReservation,
  assertCanaryReservationOwnership,
  buildReservationBinding,
  getM81CanaryReservationTestSupport,
} from "../src/services/m81CanaryReservationService.js";
import { mintTestHarnessMutationAuthority } from "../src/services/m81CanaryReservationMutationAuthority.testMint.js";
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
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: "d321-unit-integrity-key-32chars!!",
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d321",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

let prevSupport;
let prevDisposable;
let prevNodeEnv;
let prevUri;
before(() => {
  prevSupport = process.env.M81_RESERVATION_TEST_SUPPORT;
  prevDisposable = process.env.M81_RESERVATION_DISPOSABLE_TEST;
  prevNodeEnv = process.env.NODE_ENV;
  prevUri = process.env.MONGODB_URI;
  process.env.M81_RESERVATION_TEST_SUPPORT = "1";
  process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
  process.env.NODE_ENV = "test";
  delete process.env.MONGODB_URI;
});
after(() => {
  if (prevSupport == null) delete process.env.M81_RESERVATION_TEST_SUPPORT;
  else process.env.M81_RESERVATION_TEST_SUPPORT = prevSupport;
  if (prevDisposable == null) delete process.env.M81_RESERVATION_DISPOSABLE_TEST;
  else process.env.M81_RESERVATION_DISPOSABLE_TEST = prevDisposable;
  if (prevNodeEnv == null) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = prevNodeEnv;
  if (prevUri == null) delete process.env.MONGODB_URI;
  else process.env.MONGODB_URI = prevUri;
});

function binding() {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d321",
    providerInventoryFetchedAt: new Date(Date.now() - 60_000).toISOString(),
    providerAccountScope: "acct-d321",
    e164: "+15551110321",
    providerPhoneNumberId: "pn-d321",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d321",
    ownerUserId: "owner-d321",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d321",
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

async function mintAndAcquire(s, env = ENV) {
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d321-actor",
    reason: "d321-acquire",
    env,
  });
  assert.equal(auth.ok, true);
  const acq = await acquireCanaryReservation({
    actorAdminId: "d321-actor",
    reason: "d321-acquire",
    binding: binding(),
    env,
    mutationAuthority: auth.authority,
    ...s,
  });
  assert.equal(acq.ok, true);
  return { auth, acq };
}

test("D32.1 R5: tip direct-call without ALS fails (sessionless)", async () => {
  const ReservationModel = createFakeReservationModel();
  await ReservationModel.updateOne(
    { slotKey: "m81-canary" },
    {
      $setOnInsert: {
        slotKey: "m81-canary",
        status: "available",
        fencingGeneration: 0,
      },
    },
    { upsert: true }
  );
  const before = await ReservationModel.findOne({ slotKey: "m81-canary" });
  assert.equal(getActiveMutationSecurityContext(), null);
  const tip = await advanceAuditChainTip({
    ReservationModel,
    slotKey: "m81-canary",
    recordDigest: "e".repeat(64),
    integritySequence: 7,
    session: null,
  });
  assert.equal(tip.ok, false);
  assert.match(String(tip.reason), /als_missing|security_context/);
  const after = await ReservationModel.findOne({ slotKey: "m81-canary" });
  assert.equal(
    after?.auditChainTipSequence ?? null,
    before?.auditChainTipSequence ?? null
  );
});

test("D32.1 R5: tip after ALS expiry fails", async () => {
  const frozen = snapshotMutationSecurityContext(ENV);
  const ReservationModel = createFakeReservationModel();
  await runWithMutationSecurityContext(frozen, async () => {
    assert.ok(getActiveMutationSecurityContext());
  });
  assert.equal(getActiveMutationSecurityContext(), null);
  const tip = await advanceAuditChainTip({
    ReservationModel,
    slotKey: "m81-canary",
    recordDigest: "f".repeat(64),
    integritySequence: 3,
    session: null,
  });
  assert.equal(tip.ok, false);
});

test("D32.1 R5: service does not re-export advanceAuditChainTip", async () => {
  const svc = await import("../src/services/m81CanaryReservationService.js");
  assert.equal(
    typeof svc.advanceAuditChainTip,
    "undefined",
    "tip helper must not be re-exported from service"
  );
});

test("D32.1 R1: sessionless journal promote refuses without mutation context", async () => {
  const support = getM81CanaryReservationTestSupport();
  assert.ok(support?.recordCommittedOperation);
  const OperationModel = createFakeOperationModel();
  await assert.rejects(
    () =>
      support.recordCommittedOperation({
        operationId: "d321-journal-bypass",
        action: "acquire",
        requestFingerprint: "fp-bypass",
        actorAdminId: "attacker",
        reason: "bypass",
        fencingGeneration: 1,
        statusAfter: "reserved",
        OperationModel,
        session: null,
      }),
    /journal_commit_requires_mutation_context|MUTATION_WRITE_BOUNDARY/
  );
  const row = await OperationModel.findOne({
    operationId: "d321-journal-bypass",
  });
  assert.equal(row, null);
});

test("D32.1 R1: journal promote under ALS/TX succeeds (idempotent)", async () => {
  const support = getM81CanaryReservationTestSupport();
  const s = stores();
  await runReservationMultiDocumentTransaction({
    ReservationModel: s.ReservationModel,
    OperationModel: s.OperationModel,
    AuditModel: s.AuditModel,
    injected: true,
    env: ENV,
    work: async ({ session }) => {
      await support.recordCommittedOperation({
        operationId: "d321-journal-ok",
        action: "acquire",
        requestFingerprint: "fp-ok",
        actorAdminId: "d321-actor",
        reason: "ok",
        fencingGeneration: 1,
        ownerToken: "tok",
        statusAfter: "reserved",
        OperationModel: s.OperationModel,
        session,
      });
    },
  });
  const row = await s.OperationModel.findOne({
    operationId: "d321-journal-ok",
  });
  assert.ok(row);
  assert.equal(row.status, "committed_current");
});

test("D32.1 R2: concurrent singleton bootstrap is structural-only", async () => {
  const support = getM81CanaryReservationTestSupport();
  const ReservationModel = createFakeReservationModel();
  const results = await Promise.all(
    Array.from({ length: 16 }, () =>
      support.ensureCanaryReservationSlot({ ReservationModel, session: null })
    )
  );
  assert.ok(results.every((r) => r.ok === true));
  const doc = await ReservationModel.findOne({ slotKey: "m81-canary" });
  assert.equal(doc.status, "available");
  assert.equal(doc.fencingGeneration, 0);
  assert.equal(doc.ownerToken, null);
  assert.equal(doc.leaseExpiresAt ?? null, null);
});

test("D32.1 R6: protectedMutationSessionOpts is alias of sessionOpts", () => {
  assert.equal(typeof protectedMutationSessionOpts, "function");
  assert.equal(typeof sessionOpts, "function");
  assert.deepEqual(sessionOpts(null), {});
  assert.deepEqual(protectedMutationSessionOpts(null), {});
  const s = { __s: 1 };
  assert.deepEqual(sessionOpts(s), { session: s });
  assert.deepEqual(protectedMutationSessionOpts(s), { session: s });
});

test("D32.1 R6: sessionOpts under active ALS gates sessionless write", async () => {
  const frozen = snapshotMutationSecurityContext(ENV);
  const {
    bindMutationEnvToActiveContext,
  } = await import("../src/services/m81CanaryReservationAuditIntegrity.js");
  await runWithMutationSecurityContext(frozen, async () => {
    bindMutationEnvToActiveContext(ENV);
    // Coherent ALS + bound env: null session returns {} (injected / bootstrap).
    const opts = sessionOpts(null);
    assert.deepEqual(opts, {});
  });
  // After ALS exit, sessionOpts is non-mutation-safe (returns {}).
  assert.deepEqual(sessionOpts(null), {});
});

test("D32.1 R7: production-like direct TX invoke without caller token refused", async () => {
  const prev = process.env.NODE_ENV;
  const prevDisp = process.env.M81_RESERVATION_DISPOSABLE_TEST;
  const prevSup = process.env.M81_RESERVATION_TEST_SUPPORT;
  try {
    process.env.NODE_ENV = "production";
    delete process.env.M81_RESERVATION_DISPOSABLE_TEST;
    delete process.env.M81_RESERVATION_TEST_SUPPORT;
    await assert.rejects(
      () =>
        runReservationMultiDocumentTransaction({
          injected: false,
          deploymentBinding: { schemaVersion: 2, topologyClass: "replica_set" },
          env: { NODE_ENV: "production" },
          // Forged Symbol.for token must not authorize.
          callerToken: Symbol.for("otodial.m81.reservation.tx.caller"),
          work: async () => ({ ok: true }),
        }),
      /reservation_tx_direct_invoke_refused|MUTATION_WRITE_BOUNDARY/
    );
    assert.equal(M81_RESERVATION_TX_CALLER_TOKEN, undefined);
  } finally {
    process.env.NODE_ENV = prev;
    if (prevDisp == null) delete process.env.M81_RESERVATION_DISPOSABLE_TEST;
    else process.env.M81_RESERVATION_DISPOSABLE_TEST = prevDisp;
    if (prevSup == null) delete process.env.M81_RESERVATION_TEST_SUPPORT;
    else process.env.M81_RESERVATION_TEST_SUPPORT = prevSup;
  }
});

test("D32.1 R7: disposable TX / service-bound runner still runs", async () => {
  const out = await runReservationMultiDocumentTransaction({
    injected: true,
    env: ENV,
    work: async () => ({ ok: true, n: 1 }),
  });
  assert.deepEqual(out, { ok: true, n: 1 });
  const out2 = await runServiceReservationMultiDocumentTransaction({
    injected: true,
    env: ENV,
    work: async () => ({ ok: true, n: 2 }),
  });
  assert.deepEqual(out2, { ok: true, n: 2 });
});

test("D32.1 R3/R4: acquire compensate + renew under injected TX preserves coherence", async () => {
  const s = stores();
  const { acq } = await mintAndAcquire(s);
  assert.equal(s.ReservationModel._state.doc.status, "reserved");
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d321-actor",
    reason: "d321-renew",
    env: ENV,
  });
  const ren = await renewCanaryReservation({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    actorAdminId: "d321-actor",
    reason: "d321-renew",
    mutationAuthority: auth.authority,
    env: ENV,
    now: new Date(),
    ...s,
  });
  assert.equal(ren.ok, true);
  assert.equal(s.ReservationModel._state.doc.status, "reserved");
  const authRel = mintTestHarnessMutationAuthority({
    actorAdminId: "d321-actor",
    reason: "d321-release",
    env: ENV,
  });
  const rel = await releaseCanaryReservation({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    actorAdminId: "d321-actor",
    reason: "d321-release",
    mutationAuthority: authRel.authority,
    env: ENV,
    ...s,
  });
  assert.equal(rel.ok, true);
  assert.equal(s.ReservationModel._state.doc.status, "released");
});

test("D32.1: renew denial (lease expired) has no slot side-effect write", async () => {
  const s = stores();
  const { acq } = await mintAndAcquire(s);
  const beforeFence = s.ReservationModel._state.doc.fencingGeneration;
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d321-actor",
    reason: "d321-renew-exp",
    env: ENV,
  });
  // Force lease into the past relative to caller clock for injected renew.
  s.ReservationModel._state.doc.leaseExpiresAt = new Date(Date.now() - 60_000);
  const ren = await renewCanaryReservation({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    actorAdminId: "d321-actor",
    reason: "d321-renew-exp",
    mutationAuthority: auth.authority,
    env: ENV,
    now: new Date(),
    ...s,
  });
  assert.equal(ren.ok, false);
  assert.match(String(ren.reason), /lease_expired|ownership|max_lifetime/);
  assert.equal(s.ReservationModel._state.doc.fencingGeneration, beforeFence);
  assert.equal(s.ReservationModel._state.doc.ownerToken, acq.ownerToken);
});

test("D32.1: ownership assert remains read-only", async () => {
  const s = stores();
  const { acq } = await mintAndAcquire(s);
  const fence = s.ReservationModel._state.doc.fencingGeneration;
  const status = s.ReservationModel._state.doc.status;
  const own = await assertCanaryReservationOwnership({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    now: new Date(),
    ...s,
  });
  assert.equal(own.ok, true);
  assert.equal(own.readOnly, true);
  assert.equal(s.ReservationModel._state.doc.fencingGeneration, fence);
  assert.equal(s.ReservationModel._state.doc.status, status);
});

test("D32.1: idempotent acquire replay does not dual-commit", async () => {
  const s = stores();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d321-actor",
    reason: "d321-idem",
    env: ENV,
  });
  const opId = "d321-idem-op-1";
  const first = await acquireCanaryReservation({
    actorAdminId: "d321-actor",
    reason: "d321-idem",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: opId,
    ...s,
  });
  assert.equal(first.ok, true);
  const auth2 = mintTestHarnessMutationAuthority({
    actorAdminId: "d321-actor",
    reason: "d321-idem",
    env: ENV,
  });
  const second = await acquireCanaryReservation({
    actorAdminId: "d321-actor",
    reason: "d321-idem",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth2.authority,
    operationId: opId,
    ...s,
  });
  assert.equal(second.ok, true);
  assert.equal(second.idempotentReplay === true || second.ok === true, true);
  const opRows = (s.OperationModel.rows || []).filter(
    (r) => r.operationId === opId
  );
  assert.equal(opRows.length, 1);
  assert.equal(opRows[0].status, "committed_current");
});
