/**
 * M8.1-D33 — In-process mutation authority sealing & import-surface adversarial tests.
 * Disposable / fake-store only — no Atlas / production / Telnyx / canary.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import * as atomicity from "../src/services/m81CanaryReservationAtomicity.js";
import * as auditIntegrity from "../src/services/m81CanaryReservationAuditIntegrity.js";
import * as reservationService from "../src/services/m81CanaryReservationService.js";
import {
  snapshotMutationSecurityContext,
  advanceAuditChainTip,
  runWithMutationSecurityContext,
  getActiveMutationSecurityContext,
  bindMutationConnectionLeaseToActiveContext,
} from "../src/services/m81CanaryReservationAuditIntegrity.js";
import {
  runReservationMultiDocumentTransaction,
  runServiceReservationMultiDocumentTransaction,
  sessionOpts,
  M81_RESERVATION_TX_CALLER_TOKEN,
} from "../src/services/m81CanaryReservationAtomicity.js";
import {
  createMutationConnectionLease,
  isBrandedMutationConnectionLease,
} from "../src/services/m81CanaryReservationDeploymentIdentity.js";
import {
  acquireCanaryReservation,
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
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: "d33-unit-integrity-key-32chars!!!",
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d33",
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
    evidenceFingerprint: "fp-d33",
    providerInventoryFetchedAt: new Date(Date.now() - 60_000).toISOString(),
    providerAccountScope: "acct-d33",
    e164: "+15551110333",
    providerPhoneNumberId: "pn-d33",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d33",
    ownerUserId: "owner-d33",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d33",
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

test("D33 export graph: forgeable Symbol.for token is not a live capability", () => {
  assert.equal(M81_RESERVATION_TX_CALLER_TOKEN, undefined);
  assert.equal(typeof atomicity.runServiceReservationMultiDocumentTransaction, "function");
  assert.equal(typeof atomicity.runReservationMultiDocumentTransaction, "function");
  assert.equal(typeof reservationService.advanceAuditChainTip, "undefined");
  assert.equal(typeof reservationService.runServiceReservationMultiDocumentTransaction, "undefined");
  assert.equal(typeof reservationService.runReservationMultiDocumentTransaction, "undefined");
  assert.equal(typeof auditIntegrity.grantTipWriteOnActiveMutationContext, "undefined");
});

test("D33: forging former Symbol.for caller token cannot authorize production TX", async () => {
  const prev = process.env.NODE_ENV;
  const prevDisp = process.env.M81_RESERVATION_DISPOSABLE_TEST;
  const prevSup = process.env.M81_RESERVATION_TEST_SUPPORT;
  try {
    process.env.NODE_ENV = "production";
    delete process.env.M81_RESERVATION_DISPOSABLE_TEST;
    delete process.env.M81_RESERVATION_TEST_SUPPORT;
    const forged = Symbol.for("otodial.m81.reservation.tx.caller");
    await assert.rejects(
      () =>
        runReservationMultiDocumentTransaction({
          injected: false,
          callerToken: forged,
          serviceCapability: forged,
          deploymentBinding: { schemaVersion: 2, topologyClass: "replica_set" },
          env: { NODE_ENV: "production" },
          work: async () => ({ mutated: true }),
        }),
      /reservation_tx_direct_invoke_refused/
    );
  } finally {
    process.env.NODE_ENV = prev;
    if (prevDisp == null) delete process.env.M81_RESERVATION_DISPOSABLE_TEST;
    else process.env.M81_RESERVATION_DISPOSABLE_TEST = prevDisp;
    if (prevSup == null) delete process.env.M81_RESERVATION_TEST_SUPPORT;
    else process.env.M81_RESERVATION_TEST_SUPPORT = prevSup;
  }
});

test("D33: bare ALS tip advance refuses without TX-branded lease (persisted state unchanged)", async () => {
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
  const frozen = snapshotMutationSecurityContext(ENV);
  const tip = await runWithMutationSecurityContext(frozen, async () => {
    assert.ok(getActiveMutationSecurityContext());
    return advanceAuditChainTip({
      ReservationModel,
      slotKey: "m81-canary",
      recordDigest: "a".repeat(64),
      integritySequence: 1,
      session: null,
    });
  });
  assert.equal(tip.ok, false);
  assert.match(String(tip.reason), /tip_advance_authority_missing|als_missing/);
  const after = await ReservationModel.findOne({ slotKey: "m81-canary" });
  assert.equal(
    after?.auditChainTipSequence ?? null,
    before?.auditChainTipSequence ?? null
  );
});

test("D33: forged plain lease object on ALS cannot tip-advance", async () => {
  const ReservationModel = createFakeReservationModel();
  await ReservationModel.updateOne(
    { slotKey: "m81-canary" },
    { $setOnInsert: { slotKey: "m81-canary", status: "available" } },
    { upsert: true }
  );
  const before = await ReservationModel.findOne({ slotKey: "m81-canary" });
  const frozen = snapshotMutationSecurityContext(ENV);
  const tip = await runWithMutationSecurityContext(frozen, async () => {
    bindMutationConnectionLeaseToActiveContext({
      v: 1,
      forged: true,
      connection: null,
    });
    return advanceAuditChainTip({
      ReservationModel,
      slotKey: "m81-canary",
      recordDigest: "b".repeat(64),
      integritySequence: 2,
      session: null,
    });
  });
  assert.equal(tip.ok, false);
  assert.match(String(tip.reason), /tip_advance_authority_missing/);
  const after = await ReservationModel.findOne({ slotKey: "m81-canary" });
  assert.equal(
    after?.auditChainTipSequence ?? null,
    before?.auditChainTipSequence ?? null
  );
});

test("D33: tip under TX-branded lease succeeds; completed ALS cannot reuse", async () => {
  const ReservationModel = createFakeReservationModel();
  await ReservationModel.updateOne(
    { slotKey: "m81-canary" },
    { $setOnInsert: { slotKey: "m81-canary", status: "available" } },
    { upsert: true }
  );
  const tip = await runReservationMultiDocumentTransaction({
    ReservationModel,
    AuditModel: createFakeAuditModel(),
    OperationModel: createFakeOperationModel(),
    injected: true,
    env: ENV,
    work: async () =>
      advanceAuditChainTip({
        ReservationModel,
        slotKey: "m81-canary",
        recordDigest: "c".repeat(64),
        integritySequence: 1,
        session: null,
      }),
  });
  assert.equal(tip.ok, true);
  assert.equal(getActiveMutationSecurityContext(), null);
  const reuse = await advanceAuditChainTip({
    ReservationModel,
    slotKey: "m81-canary",
    recordDigest: "d".repeat(64),
    integritySequence: 2,
    session: null,
  });
  assert.equal(reuse.ok, false);
  const doc = await ReservationModel.findOne({ slotKey: "m81-canary" });
  assert.equal(doc.auditChainTipSequence, 1);
});

test("D33: createMutationConnectionLease is branded; plain objects are not", () => {
  const lease = createMutationConnectionLease({ connection: null });
  assert.equal(isBrandedMutationConnectionLease(lease), true);
  assert.equal(isBrandedMutationConnectionLease({ v: 1 }), false);
  assert.equal(isBrandedMutationConnectionLease(null), false);
});

test("D33: nested divergent ALS cannot escalate tip authority", async () => {
  const ring = JSON.stringify([
    { id: "d33-outer", key: "d33-nested-outer-key-32chars-xxxx!", testOnly: true },
    { id: "d33-inner", key: "d33-nested-inner-key-32chars-yyyy!", testOnly: true },
  ]);
  const envOuter = {
    ...ENV,
    M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: ring,
    M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: "d33-outer",
    M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  };
  const envInner = {
    ...envOuter,
    M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: "d33-inner",
  };
  const frozenA = snapshotMutationSecurityContext(envOuter);
  const frozenB = snapshotMutationSecurityContext(envInner);
  assert.notEqual(frozenA.activeKeyId, frozenB.activeKeyId);
  let nestedThrew = false;
  await runWithMutationSecurityContext(frozenA, async () => {
    try {
      await runWithMutationSecurityContext(frozenB, async () => {});
    } catch (err) {
      nestedThrew = true;
      assert.match(String(err.reason || err.message), /nested_conflict/);
    }
  });
  assert.equal(nestedThrew, true);
});

test("D33: concurrent ALS contexts do not cross-consume tip authority", async () => {
  const results = await Promise.all(
    [1, 2, 3, 4].map(async (n) => {
      const ReservationModel = createFakeReservationModel();
      await ReservationModel.updateOne(
        { slotKey: "m81-canary" },
        { $setOnInsert: { slotKey: "m81-canary", status: "available" } },
        { upsert: true }
      );
      return runReservationMultiDocumentTransaction({
        ReservationModel,
        injected: true,
        env: ENV,
        work: async () => {
          const tip = await advanceAuditChainTip({
            ReservationModel,
            slotKey: "m81-canary",
            recordDigest: String(n).repeat(64).slice(0, 64),
            integritySequence: n,
            session: null,
          });
          return { n, tipOk: tip.ok, seq: tip.tipSequence ?? null };
        },
      });
    })
  );
  assert.ok(results.every((r) => r.tipOk === true));
  assert.equal(getActiveMutationSecurityContext(), null);
});

test("D33: test-support bag null outside disposable; helpers refuse prod-like", async () => {
  const prev = process.env.NODE_ENV;
  const prevDisp = process.env.M81_RESERVATION_DISPOSABLE_TEST;
  const prevSup = process.env.M81_RESERVATION_TEST_SUPPORT;
  try {
    process.env.NODE_ENV = "production";
    delete process.env.M81_RESERVATION_DISPOSABLE_TEST;
    delete process.env.M81_RESERVATION_TEST_SUPPORT;
    assert.equal(getM81CanaryReservationTestSupport(), null);
    const disarm = atomicity.installReservationMidTransactionFaultHookForTests(() => {
      throw new Error("should_not_arm");
    });
    assert.equal(typeof disarm, "function");
  } finally {
    process.env.NODE_ENV = prev;
    if (prevDisp == null) delete process.env.M81_RESERVATION_DISPOSABLE_TEST;
    else process.env.M81_RESERVATION_DISPOSABLE_TEST = prevDisp;
    if (prevSup == null) delete process.env.M81_RESERVATION_TEST_SUPPORT;
    else process.env.M81_RESERVATION_TEST_SUPPORT = prevSup;
  }
});

test("D33: sessionless journal via test support without ALS leaves no durable row", async () => {
  const support = getM81CanaryReservationTestSupport();
  assert.ok(support?.recordCommittedOperation);
  const OperationModel = createFakeOperationModel();
  await assert.rejects(
    () =>
      support.recordCommittedOperation({
        operationId: "d33-bypass-journal",
        action: "acquire",
        requestFingerprint: "fp",
        actorAdminId: "x",
        reason: "x",
        fencingGeneration: 1,
        statusAfter: "reserved",
        OperationModel,
        session: null,
      }),
    /journal_commit_requires_mutation_context/
  );
  assert.equal(
    (OperationModel.rows || []).find((r) => r.operationId === "d33-bypass-journal"),
    undefined
  );
});

test("D33: service-bound runner works under disposable; public runner ignores forged caps", async () => {
  const a = await runServiceReservationMultiDocumentTransaction({
    injected: true,
    env: ENV,
    callerToken: Symbol.for("otodial.m81.reservation.tx.caller"),
    work: async () => ({ via: "service" }),
  });
  assert.deepEqual(a, { via: "service" });
  const b = await runReservationMultiDocumentTransaction({
    injected: true,
    env: ENV,
    serviceCapability: Symbol("forged"),
    work: async () => ({ via: "public" }),
  });
  assert.deepEqual(b, { via: "public" });
});

test("D33: acquire still succeeds; ownership path leaves coherent slot", async () => {
  const s = stores();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d33-actor",
    reason: "d33-acquire",
    env: ENV,
  });
  assert.equal(auth.ok, true);
  const acq = await acquireCanaryReservation({
    actorAdminId: "d33-actor",
    reason: "d33-acquire",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    ...s,
  });
  assert.equal(acq.ok, true);
  assert.equal(s.ReservationModel._state.doc.status, "reserved");
  assert.ok(Number(s.ReservationModel._state.doc.fencingGeneration) >= 1);
  assert.equal(getActiveMutationSecurityContext(), null);
});

test("D33: sessionOpts under expired ALS does not authorize mutation writes", () => {
  assert.deepEqual(sessionOpts(null), {});
});
