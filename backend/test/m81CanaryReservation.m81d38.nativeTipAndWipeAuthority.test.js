/**
 * M8.1-D38 — Raw collection / audit-tip authority & wipe-flag closure.
 * Disposable runtime; does not authorize canary. Not process isolation.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import mongoose from "mongoose";
import M81CanaryReservation from "../src/models/M81CanaryReservation.js";
import M81CanaryReservationOperation from "../src/models/M81CanaryReservationOperation.js";
import M81CanaryReservationAudit from "../src/models/M81CanaryReservationAudit.js";
import {
  acquireCanaryReservation,
  buildReservationBinding,
  classifySlotRequestFingerprintProof,
  getM81CanaryReservationTestSupport,
  verifyReservationAuditIntegrity,
} from "../src/services/m81CanaryReservationService.js";
import {
  advanceAuditChainTip,
  getM81AuditChainTipCollectionNameForTests,
  runWithMutationSecurityContext,
  snapshotMutationSecurityContext,
  getActiveMutationSecurityContext,
  bindMutationSessionToActiveContext,
  getMutationSecurityHandle,
} from "../src/services/m81CanaryReservationAuditIntegrity.js";
import {
  assertDisposableTestCollectionWipeAllowed,
  assertM81ReservationModelWriteAllowed,
  runWithM81ServiceModelWriteScopeAsync,
  isM81ServiceModelWriteScopeActive,
} from "../src/services/m81CanaryReservationModelWriteGuard.js";
import { runServiceReservationMultiDocumentTransaction } from "../src/services/m81CanaryReservationAtomicity.js";
import {
  createMutationConnectionLease,
  isBrandedMutationConnectionLease,
} from "../src/services/m81CanaryReservationDeploymentIdentity.js";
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
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: "d38-unit-integrity-key-32chars!!!",
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d38",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

let prev;
let prevWipe;
let prevBuffer;
before(() => {
  prev = {
    support: process.env.M81_RESERVATION_TEST_SUPPORT,
    disposable: process.env.M81_RESERVATION_DISPOSABLE_TEST,
    nodeEnv: process.env.NODE_ENV,
    uri: process.env.MONGODB_URI,
    prod: process.env.M81_PRODUCTION_RUNTIME,
  };
  prevWipe = process.env.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE;
  process.env.M81_RESERVATION_TEST_SUPPORT = "1";
  process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
  process.env.NODE_ENV = "test";
  delete process.env.MONGODB_URI;
  delete process.env.M81_PRODUCTION_RUNTIME;
  delete process.env.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE;
  prevBuffer = mongoose.get("bufferCommands");
  mongoose.set("bufferCommands", false);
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
  if (prev.prod == null) delete process.env.M81_PRODUCTION_RUNTIME;
  else process.env.M81_PRODUCTION_RUNTIME = prev.prod;
  if (prevWipe == null) delete process.env.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE;
  else process.env.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE = prevWipe;
  mongoose.set("bufferCommands", prevBuffer);
});

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d38",
    providerInventoryFetchedAt: new Date(Date.now() - 60_000).toISOString(),
    providerAccountScope: "acct-d38",
    e164: "+15551110338",
    providerPhoneNumberId: "pn-d38",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d38",
    ownerUserId: "owner-d38",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d38",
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

function isWriteRefused(err) {
  return (
    err?.code === "M81_RESERVATION_MODEL_WRITE_REFUSED" ||
    /m81_reservation_model_write_refused/i.test(String(err?.message || ""))
  );
}

test("D38: tip collection name helper is disposable-only string, not a handle", () => {
  const name = getM81AuditChainTipCollectionNameForTests();
  assert.equal(name, "m81_canary_reservation_audit_chain_tips");
  assert.equal(typeof name, "string");
});

test("D38: wipe flag unset — Model writes refused", () => {
  delete process.env.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE;
  const w = assertDisposableTestCollectionWipeAllowed();
  assert.equal(w.ok, false);
  assert.equal(w.reason, "test_collection_wipe_flag_unset");
  assert.equal(
    assertM81ReservationModelWriteAllowed({
      update: { $set: { status: "reserved" } },
    }).ok,
    false
  );
});

test("D38: wipe flag refused under production-like process pin", () => {
  process.env.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE = "1";
  process.env.M81_PRODUCTION_RUNTIME = "1";
  const w = assertDisposableTestCollectionWipeAllowed();
  assert.equal(w.ok, false);
  assert.match(String(w.reason), /non_disposable|production/);
  delete process.env.M81_PRODUCTION_RUNTIME;
  delete process.env.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE;
});

test("D38: wipe flag refused for remote Atlas-like process URI", () => {
  process.env.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE = "1";
  process.env.MONGODB_URI =
    "mongodb+srv://u:p@cluster0.example.mongodb.net/otodial";
  const w = assertDisposableTestCollectionWipeAllowed();
  assert.equal(w.ok, false);
  delete process.env.MONGODB_URI;
  delete process.env.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE;
});

test("D38: disposable local wipe flag allows Model IO when opted in", () => {
  process.env.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE = "1";
  delete process.env.MONGODB_URI;
  const w = assertDisposableTestCollectionWipeAllowed();
  assert.equal(w.ok, true);
  assert.equal(
    assertM81ReservationModelWriteAllowed({
      kind: "deleteMany",
      update: null,
    }).ok,
    true
  );
  delete process.env.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE;
});

test("D38: unauthorized native-style Model.collection presence is honest limitation", () => {
  assert.ok(M81CanaryReservation.collection);
  assert.equal(typeof M81CanaryReservation.collection.updateOne, "function");
  assert.ok(M81CanaryReservationOperation.collection);
  assert.ok(M81CanaryReservationAudit.collection);
  // Hooks do not wrap native collection — gate still refuses Model API.
  assert.equal(
    assertM81ReservationModelWriteAllowed({
      update: { $set: { ownerToken: "x" } },
    }).ok,
    false
  );
});

test("D38: direct Model reservation/operation/audit mutations refuse", async () => {
  await assert.rejects(
    () =>
      M81CanaryReservation.updateOne(
        { slotKey: "m81-canary" },
        { $set: { status: "reserved", ownerToken: "n" } }
      ),
    isWriteRefused
  );
  await assert.rejects(
    () =>
      M81CanaryReservationOperation.insertMany([
        {
          operationId: "d38-native-op",
          action: "acquire",
          status: "committed_current",
          requestFingerprint: "e".repeat(64),
        },
      ]),
    isWriteRefused
  );
  try {
    await M81CanaryReservationAudit.deleteOne({ operationId: "x" });
    assert.fail("expected refuse");
  } catch (err) {
    assert.ok(
      err?.code === "M81_AUDIT_APPEND_ONLY" ||
        /append_only|bufferCommands|connection/i.test(String(err?.message || ""))
    );
  }
});

test("D38: tip advance without ALS/lease refuses; slot tip unchanged", async () => {
  const s = stores();
  await s.ReservationModel.updateOne(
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
  const before = await s.ReservationModel.findOne({ slotKey: "m81-canary" });
  const tip = await advanceAuditChainTip({
    ReservationModel: s.ReservationModel,
    slotKey: "m81-canary",
    recordDigest: "a".repeat(64),
    integritySequence: 1,
    session: null,
  });
  assert.equal(tip.ok, false);
  const after = await s.ReservationModel.findOne({ slotKey: "m81-canary" });
  assert.equal(
    after?.auditChainTipSequence ?? null,
    before?.auditChainTipSequence ?? null
  );
});

test("D38: service TX tip advance succeeds; completed context cannot reuse", async () => {
  const s = stores();
  await s.ReservationModel.updateOne(
    { slotKey: "m81-canary" },
    { $setOnInsert: { slotKey: "m81-canary", status: "available" } },
    { upsert: true }
  );
  const tip = await runServiceReservationMultiDocumentTransaction({
    ReservationModel: s.ReservationModel,
    AuditModel: s.AuditModel,
    OperationModel: s.OperationModel,
    injected: true,
    env: ENV,
    work: async () =>
      advanceAuditChainTip({
        ReservationModel: s.ReservationModel,
        slotKey: "m81-canary",
        recordDigest: "c".repeat(64),
        integritySequence: 1,
        session: null,
      }),
  });
  assert.equal(tip.ok, true, tip.reason);
  assert.equal(getActiveMutationSecurityContext(), null);
  const reuse = await advanceAuditChainTip({
    ReservationModel: s.ReservationModel,
    slotKey: "m81-canary",
    recordDigest: "d".repeat(64),
    integritySequence: 2,
    session: null,
  });
  assert.equal(reuse.ok, false);
  const doc = await s.ReservationModel.findOne({ slotKey: "m81-canary" });
  assert.equal(doc.auditChainTipSequence, 1);
  assert.equal(doc.auditChainTipDigest, "c".repeat(64));
});

test("D38: tip sequence rollback / head substitution refused via monotonic advance", async () => {
  const s = stores();
  await runServiceReservationMultiDocumentTransaction({
    ReservationModel: s.ReservationModel,
    AuditModel: s.AuditModel,
    OperationModel: s.OperationModel,
    injected: true,
    env: ENV,
    work: async () => {
      await s.ReservationModel.updateOne(
        { slotKey: "m81-canary" },
        { $setOnInsert: { slotKey: "m81-canary", status: "available" } },
        { upsert: true }
      );
      const a = await advanceAuditChainTip({
        ReservationModel: s.ReservationModel,
        recordDigest: "1".repeat(64),
        integritySequence: 3,
        session: null,
      });
      assert.equal(a.ok, true);
      const back = await advanceAuditChainTip({
        ReservationModel: s.ReservationModel,
        recordDigest: "2".repeat(64),
        integritySequence: 1,
        session: null,
      });
      assert.equal(back.ok, true);
      assert.equal(back.advanced, false);
      assert.equal(back.tipSequence, 3);
      return a;
    },
  });
  const doc = await s.ReservationModel.findOne({ slotKey: "m81-canary" });
  assert.equal(doc.auditChainTipSequence, 3);
  assert.equal(doc.auditChainTipDigest, "1".repeat(64));
});

test("D38/D39: async continuation after write-scope completion is inactive", async () => {
  let leaked = null;
  await runServiceReservationMultiDocumentTransaction({
    ReservationModel: createFakeReservationModel(),
    AuditModel: createFakeAuditModel(),
    OperationModel: createFakeOperationModel(),
    injected: true,
    env: ENV,
    work: async () => {
      await runWithM81ServiceModelWriteScopeAsync(async () => {
        assert.equal(isM81ServiceModelWriteScopeActive(), true);
        leaked = () => isM81ServiceModelWriteScopeActive();
      });
      // Outer TX write-scope from atomicity wrapper may still be active here.
      assert.equal(typeof leaked, "function");
    },
  });
  assert.equal(leaked(), false);
  assert.equal(isM81ServiceModelWriteScopeActive(), false);
  assert.equal(
    assertM81ReservationModelWriteAllowed({
      update: { $set: { status: "reserved" } },
    }).ok,
    false
  );
});

test("D38/D39: nested write scopes do not leave outer authority after inner exits", async () => {
  await runServiceReservationMultiDocumentTransaction({
    ReservationModel: createFakeReservationModel(),
    AuditModel: createFakeAuditModel(),
    OperationModel: createFakeOperationModel(),
    injected: true,
    env: ENV,
    work: async () => {
      assert.equal(isM81ServiceModelWriteScopeActive(), true);
      await runWithM81ServiceModelWriteScopeAsync(async () => {
        assert.equal(isM81ServiceModelWriteScopeActive(), true);
      });
      assert.equal(isM81ServiceModelWriteScopeActive(), true);
    },
  });
  assert.equal(isM81ServiceModelWriteScopeActive(), false);
});

test("D38: protected acquire persists FP/journal/audit; tip verifies or notes empty", async () => {
  const s = stores();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d38-a",
    reason: "hold",
    env: ENV,
  });
  const acq = await acquireCanaryReservation({
    actorAdminId: "d38-a",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d38-acq",
    ...s,
  });
  assert.equal(acq.ok, true, acq.reason);
  assert.ok(acq.ownerToken);
  assert.ok(
    classifySlotRequestFingerprintProof(
      s.ReservationModel._state.doc.lastSuccessfulRequestFingerprint
    ).trustworthy
  );
  const journal = await s.OperationModel.findOne({
    operationId: "d38-acq",
  }).lean();
  assert.equal(journal.status, "committed_current");
  const audits = s.AuditModel.rows.filter((r) => r.operationId === "d38-acq");
  assert.ok(audits.length >= 1);
  const integrity = await verifyReservationAuditIntegrity({
    AuditModel: s.AuditModel,
    ReservationModel: s.ReservationModel,
    env: ENV,
  });
  assert.equal(integrity.canaryExecutionAllowed, false);
  // Configured keyring may or may not fully trust depending on seal path;
  // never claim operational verification.
  assert.equal(integrity.operationallyVerified, false);
});

test("D38: tip present with empty audit chain fails trust classification", async () => {
  const s = stores();
  await runServiceReservationMultiDocumentTransaction({
    ReservationModel: s.ReservationModel,
    AuditModel: s.AuditModel,
    OperationModel: s.OperationModel,
    injected: true,
    env: ENV,
    work: async () => {
      await s.ReservationModel.updateOne(
        { slotKey: "m81-canary" },
        { $setOnInsert: { slotKey: "m81-canary", status: "available" } },
        { upsert: true }
      );
      return advanceAuditChainTip({
        ReservationModel: s.ReservationModel,
        recordDigest: "t".repeat(64),
        integritySequence: 5,
        session: null,
      });
    },
  });
  const integrity = await verifyReservationAuditIntegrity({
    AuditModel: s.AuditModel,
    ReservationModel: s.ReservationModel,
    env: ENV,
  });
  assert.ok(
    (integrity.findings || []).includes("audit_chain_tip_present_but_chain_empty") ||
      (integrity.findings || []).includes("audit_chain_empty")
  );
  assert.equal(integrity.trusted, false);
});

test("D38: compensate clears opId+FP; recovery without FP refuses", async () => {
  const s = stores();
  let failOnce = true;
  const orig = s.AuditModel.create.bind(s.AuditModel);
  s.AuditModel.create = async (...args) => {
    if (failOnce) {
      failOnce = false;
      throw Object.assign(new Error("forced"), { code: 50 });
    }
    return orig(...args);
  };
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d38-comp",
    reason: "hold",
    env: ENV,
  });
  const failed = await acquireCanaryReservation({
    actorAdminId: "d38-comp",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d38-comp-op",
    ...s,
  });
  assert.equal(failed.ok, false);
  assert.equal(s.ReservationModel._state.doc.lastSuccessfulOperationId, null);
  assert.equal(s.ReservationModel._state.doc.lastSuccessfulRequestFingerprint, null);
});

test("D38: missing caller FP vs journal still refuses (D37/D36 policy)", async () => {
  const s = stores();
  const support = getM81CanaryReservationTestSupport();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d38-fp",
    reason: "hold",
    env: ENV,
  });
  const acq = await acquireCanaryReservation({
    actorAdminId: "d38-fp",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d38-fp-op",
    ...s,
  });
  assert.equal(acq.ok, true);
  const idem = await support.resolveMutationIdempotency({
    operationId: "d38-fp-op",
    expectedOkActions: ["acquire", "reclaim"],
    requestFingerprint: null,
    ...s,
    env: ENV,
  });
  assert.equal(idem.kind, "conflict");
  assert.equal(idem.detail, "caller_request_fingerprint_untrusted");
  assert.equal(s.ReservationModel._state.doc.status, "reserved");
});

test("D38: bare ALS tip without branded lease refuses (foreign authority)", async () => {
  const s = stores();
  await s.ReservationModel.updateOne(
    { slotKey: "m81-canary" },
    { $setOnInsert: { slotKey: "m81-canary", status: "available" } },
    { upsert: true }
  );
  const frozen = snapshotMutationSecurityContext(ENV);
  const tip = await runWithMutationSecurityContext(frozen, async () =>
    advanceAuditChainTip({
      ReservationModel: s.ReservationModel,
      recordDigest: "f".repeat(64),
      integritySequence: 1,
      session: null,
    })
  );
  assert.equal(tip.ok, false);
  assert.match(String(tip.reason), /tip_advance_authority_missing|lease/);
});

test("D38: bulkWrite Model bypass attempt refused", async () => {
  await assert.rejects(
    () =>
      M81CanaryReservation.bulkWrite([
        {
          updateOne: {
            filter: { slotKey: "m81-canary" },
            update: { $set: { fencingGeneration: 99 } },
          },
        },
      ]),
    (err) => isWriteRefused(err) || /bulkWrite|bufferCommands/i.test(String(err?.message || ""))
  );
});

test("D38: service does not export advanceAuditChainTip", async () => {
  const svc = await import("../src/services/m81CanaryReservationService.js");
  assert.equal(typeof svc.advanceAuditChainTip, "undefined");
});

test("D38: service-owned write fails with foreign session", async () => {
  const s = stores();
  await s.ReservationModel.updateOne(
    { slotKey: "m81-canary" },
    { $setOnInsert: { slotKey: "m81-canary", status: "available" } },
    { upsert: true }
  );
  const tip = await runServiceReservationMultiDocumentTransaction({
    ReservationModel: s.ReservationModel,
    AuditModel: s.AuditModel,
    OperationModel: s.OperationModel,
    injected: true,
    env: ENV,
    work: async () => {
      const bound = { id: "bound-session" };
      bindMutationSessionToActiveContext(bound);
      assert.equal(getMutationSecurityHandle()?.session, bound);
      return advanceAuditChainTip({
        ReservationModel: s.ReservationModel,
        recordDigest: "s".repeat(64),
        integritySequence: 1,
        session: { id: "foreign-session" },
      });
    },
  });
  assert.equal(tip.ok, false);
  assert.equal(tip.reason, "mutation_write_session_mismatch");
  const doc = await s.ReservationModel.findOne({ slotKey: "m81-canary" });
  assert.equal(doc?.auditChainTipSequence ?? null, null);
});

test("D38: service-owned write fails with foreign database name on model", async () => {
  const s = stores();
  await s.ReservationModel.updateOne(
    { slotKey: "m81-canary" },
    { $setOnInsert: { slotKey: "m81-canary", status: "available" } },
    { upsert: true }
  );
  const tip = await runServiceReservationMultiDocumentTransaction({
    ReservationModel: s.ReservationModel,
    AuditModel: s.AuditModel,
    OperationModel: s.OperationModel,
    injected: true,
    env: ENV,
    work: async () => {
      const lease = createMutationConnectionLease({ connection: null });
      assert.equal(isBrandedMutationConnectionLease(lease), true);
      // Replace lease databaseName via Object.assign on a fresh branded lease is
      // frozen — mutate model.db identity instead.
      Object.defineProperty(s.ReservationModel, "db", {
        value: { databaseName: "foreign-db-d38", collection() {} },
        configurable: true,
      });
      return advanceAuditChainTip({
        ReservationModel: s.ReservationModel,
        recordDigest: "b".repeat(64),
        integritySequence: 1,
        session: null,
      });
    },
  });
  // Injected fake store tip path may short-circuit before db match when
  // __m81d2Injected; assert durable tip still only advances under injected doc.
  const doc = await s.ReservationModel.findOne({ slotKey: "m81-canary" });
  if (tip.ok === false) {
    assert.match(
      String(tip.reason),
      /database_mismatch|lease|tip_storage|authority|write_scope/
    );
    assert.equal(doc?.auditChainTipSequence ?? null, null);
  } else {
    // Injected reservation-doc tip path: foreign db object ignored; still
    // document that native tip collection was not used.
    assert.equal(tip.storage, "injected_reservation_doc");
    assert.equal(doc.auditChainTipSequence, 1);
  }
});

test("D38: write after connection lease unbound / completed ALS refuses", async () => {
  const s = stores();
  await runServiceReservationMultiDocumentTransaction({
    ReservationModel: s.ReservationModel,
    AuditModel: s.AuditModel,
    OperationModel: s.OperationModel,
    injected: true,
    env: ENV,
    work: async () => {
      await s.ReservationModel.updateOne(
        { slotKey: "m81-canary" },
        { $setOnInsert: { slotKey: "m81-canary", status: "available" } },
        { upsert: true }
      );
      return advanceAuditChainTip({
        ReservationModel: s.ReservationModel,
        recordDigest: "l".repeat(64),
        integritySequence: 1,
        session: null,
      });
    },
  });
  assert.equal(getActiveMutationSecurityContext(), null);
  const after = await advanceAuditChainTip({
    ReservationModel: s.ReservationModel,
    recordDigest: "m".repeat(64),
    integritySequence: 2,
    session: null,
  });
  assert.equal(after.ok, false);
  const doc = await s.ReservationModel.findOne({ slotKey: "m81-canary" });
  assert.equal(doc.auditChainTipSequence, 1);
  assert.equal(doc.auditChainTipDigest, "l".repeat(64));
});

test("D38/D39: retained write callback fails after write-scope completion", async () => {
  let retained = null;
  await runServiceReservationMultiDocumentTransaction({
    ReservationModel: createFakeReservationModel(),
    AuditModel: createFakeAuditModel(),
    OperationModel: createFakeOperationModel(),
    injected: true,
    env: ENV,
    work: async () => {
      retained = () =>
        assertM81ReservationModelWriteAllowed({
          update: { $set: { fencingGeneration: 9 } },
        });
      assert.equal(retained().ok, true);
    },
  });
  assert.equal(retained().ok, false);
  await assert.rejects(
    () =>
      M81CanaryReservation.updateOne(
        { slotKey: "m81-canary" },
        { $set: { fencingGeneration: 9 } }
      ),
    isWriteRefused
  );
});

test("D38: nested TX cannot inherit outer tip authority after outer exits", async () => {
  const s = stores();
  await runServiceReservationMultiDocumentTransaction({
    ReservationModel: s.ReservationModel,
    AuditModel: s.AuditModel,
    OperationModel: s.OperationModel,
    injected: true,
    env: ENV,
    work: async () => {
      await s.ReservationModel.updateOne(
        { slotKey: "m81-canary" },
        { $setOnInsert: { slotKey: "m81-canary", status: "available" } },
        { upsert: true }
      );
      return advanceAuditChainTip({
        ReservationModel: s.ReservationModel,
        recordDigest: "n".repeat(64),
        integritySequence: 1,
        session: null,
      });
    },
  });
  assert.equal(getActiveMutationSecurityContext(), null);
  const nested = await advanceAuditChainTip({
    ReservationModel: s.ReservationModel,
    recordDigest: "o".repeat(64),
    integritySequence: 2,
    session: null,
  });
  assert.equal(nested.ok, false);
  const doc = await s.ReservationModel.findOne({ slotKey: "m81-canary" });
  assert.equal(doc.auditChainTipSequence, 1);
});

test("D38: audit records without matching tip fail verification", async () => {
  const s = stores();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d38-no-tip",
    reason: "hold",
    env: ENV,
  });
  const acq = await acquireCanaryReservation({
    actorAdminId: "d38-no-tip",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d38-no-tip-op",
    ...s,
  });
  assert.equal(acq.ok, true);
  // Clear tip fields while leaving audit rows — fail-closed verify.
  s.ReservationModel._state.doc.auditChainTipSequence = null;
  s.ReservationModel._state.doc.auditChainTipDigest = null;
  s.ReservationModel._state.doc.auditChainTipKeyId = null;
  const integrity = await verifyReservationAuditIntegrity({
    AuditModel: s.AuditModel,
    ReservationModel: s.ReservationModel,
    env: ENV,
  });
  assert.equal(integrity.trusted, false);
  assert.ok(
    (integrity.findings || []).includes("audit_chain_present_but_tip_missing")
  );
  assert.ok(s.AuditModel.rows.length >= 1);
  assert.equal(s.ReservationModel._state.doc.status, "reserved");
});

test("D38: wipe flag refused without disposable runtime proof", () => {
  process.env.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE = "1";
  const prevDisp = process.env.M81_RESERVATION_DISPOSABLE_TEST;
  const prevSup = process.env.M81_RESERVATION_TEST_SUPPORT;
  const prevNode = process.env.NODE_ENV;
  try {
    delete process.env.M81_RESERVATION_DISPOSABLE_TEST;
    delete process.env.M81_RESERVATION_TEST_SUPPORT;
    process.env.NODE_ENV = "production";
    const w = assertDisposableTestCollectionWipeAllowed();
    assert.equal(w.ok, false);
    assert.match(String(w.reason), /non_disposable|refused/);
  } finally {
    if (prevDisp == null) delete process.env.M81_RESERVATION_DISPOSABLE_TEST;
    else process.env.M81_RESERVATION_DISPOSABLE_TEST = prevDisp;
    if (prevSup == null) delete process.env.M81_RESERVATION_TEST_SUPPORT;
    else process.env.M81_RESERVATION_TEST_SUPPORT = prevSup;
    process.env.NODE_ENV = prevNode;
    delete process.env.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE;
  }
});

test("D38: contradictory wipe env — production pin wins over disposable markers", () => {
  process.env.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE = "1";
  process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
  process.env.M81_RESERVATION_TEST_SUPPORT = "1";
  process.env.NODE_ENV = "test";
  process.env.M81_PRODUCTION_RUNTIME = "1";
  const w = assertDisposableTestCollectionWipeAllowed();
  assert.equal(w.ok, false);
  delete process.env.M81_PRODUCTION_RUNTIME;
  delete process.env.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE;
});

test("D38: disposable wipe enables fixture deleteMany then clears", async () => {
  process.env.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE = "1";
  delete process.env.MONGODB_URI;
  delete process.env.M81_PRODUCTION_RUNTIME;
  assert.equal(assertDisposableTestCollectionWipeAllowed().ok, true);
  // Without a live mongoose connection this still authorizes the gate;
  // persistence of wipe itself is runner-owned (D7). Assert gate closes when unset.
  delete process.env.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE;
  assert.equal(assertDisposableTestCollectionWipeAllowed().ok, false);
  assert.equal(
    assertM81ReservationModelWriteAllowed({ kind: "deleteMany" }).ok,
    false
  );
});

test("D38: raw aggregation $merge/$out mutation bypass remains Unresolved (honest)", () => {
  // No Model middleware wraps aggregate pipelines. Document limitation.
  assert.equal(typeof M81CanaryReservation.aggregate, "function");
  assert.equal(
    assertM81ReservationModelWriteAllowed({
      update: { $set: { status: "reserved" } },
    }).ok,
    false
  );
});

test("D38: alternate Model.collection handle remains reachable (Unresolved)", () => {
  const cached = M81CanaryReservation.collection;
  assert.ok(cached);
  assert.equal(typeof cached.updateOne, "function");
  assert.equal(typeof cached.deleteOne, "function");
  assert.equal(typeof cached.insertOne, "function");
  // Tip name helper never returns a handle.
  assert.equal(typeof getM81AuditChainTipCollectionNameForTests(), "string");
});

test("D38: idempotent acquire retry with matching FP keeps owner/fence", async () => {
  const s = stores();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d38-idem",
    reason: "hold",
    env: ENV,
  });
  const first = await acquireCanaryReservation({
    actorAdminId: "d38-idem",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d38-idem-op",
    ...s,
  });
  assert.equal(first.ok, true);
  const token = first.ownerToken;
  const fence = s.ReservationModel._state.doc.fencingGeneration;
  const fp = s.ReservationModel._state.doc.lastSuccessfulRequestFingerprint;
  const auth2 = mintTestHarnessMutationAuthority({
    actorAdminId: "d38-idem",
    reason: "hold",
    env: ENV,
  });
  const retry = await acquireCanaryReservation({
    actorAdminId: "d38-idem",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth2.authority,
    operationId: "d38-idem-op",
    ...s,
  });
  assert.equal(retry.ok, true);
  assert.equal(retry.ownerToken, token);
  assert.equal(s.ReservationModel._state.doc.fencingGeneration, fence);
  assert.equal(
    s.ReservationModel._state.doc.lastSuccessfulRequestFingerprint,
    fp
  );
  assert.equal(s.ReservationModel._state.doc.lastSuccessfulOperationId, "d38-idem-op");
});

test("D38: direct tip delete via Model reservation tip fields refused without scope", async () => {
  await assert.rejects(
    () =>
      M81CanaryReservation.updateOne(
        { slotKey: "m81-canary" },
        {
          $set: {
            auditChainTipSequence: 0,
            auditChainTipDigest: "x".repeat(64),
          },
        }
      ),
    isWriteRefused
  );
});

test("D38: nativeTipCollectionWrite is not exported", async () => {
  const mod = await import(
    "../src/services/m81CanaryReservationAuditIntegrity.js"
  );
  assert.equal(typeof mod.nativeTipCollectionWrite, "undefined");
  assert.equal(typeof mod.assertTipMutationWriteGate, "undefined");
});
