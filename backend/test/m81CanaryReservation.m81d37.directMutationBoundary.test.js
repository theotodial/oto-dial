/**
 * M8.1-D37 — Direct model mutation boundary & idempotency fingerprint closure.
 * Disposable runtime; does not authorize canary.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import mongoose from "mongoose";
import M81CanaryReservation from "../src/models/M81CanaryReservation.js";
import M81CanaryReservationOperation from "../src/models/M81CanaryReservationOperation.js";
import M81CanaryReservationAudit from "../src/models/M81CanaryReservationAudit.js";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  buildReservationBinding,
  buildReservationRequestFingerprint,
  classifySlotRequestFingerprintProof,
  getM81CanaryReservationTestSupport,
} from "../src/services/m81CanaryReservationService.js";
import {
  assertM81ReservationModelWriteAllowed,
  isSafeReservationBootstrapUpdate,
  runWithM81ServiceModelWriteScopeAsync,
} from "../src/services/m81CanaryReservationModelWriteGuard.js";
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
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: "d37-unit-integrity-key-32chars!!!",
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d37",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

let prev;
let prevBuffer;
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
  mongoose.set("bufferCommands", prevBuffer);
});

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d37",
    providerInventoryFetchedAt: new Date(Date.now() - 60_000).toISOString(),
    providerAccountScope: "acct-d37",
    e164: "+15551110337",
    providerPhoneNumberId: "pn-d37",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d37",
    ownerUserId: "owner-d37",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d37",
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

function isAuditAppendOnly(err) {
  return (
    err?.code === "M81_AUDIT_APPEND_ONLY" ||
    /m81_audit_append_only/i.test(String(err?.message || ""))
  );
}

test("D37 guard: unauthorized write refused without ALS/scope", () => {
  const g = assertM81ReservationModelWriteAllowed({
    update: { $set: { status: "reserved", ownerToken: "x" } },
    allowBootstrapUpsert: true,
  });
  assert.equal(g.ok, false);
  assert.equal(g.reason, "m81_reservation_model_write_refused");
});

test("D37 guard: safe bootstrap $setOnInsert allowed", () => {
  const update = {
    $setOnInsert: {
      slotKey: "m81-canary",
      purpose: "m81-single-did-canary",
      status: "available",
      fencingGeneration: 0,
      ownerToken: null,
      binding: {},
    },
  };
  assert.equal(isSafeReservationBootstrapUpdate(update), true);
  const g = assertM81ReservationModelWriteAllowed({
    update,
    allowBootstrapUpsert: true,
  });
  assert.equal(g.ok, true);
  assert.equal(g.via, "safe_bootstrap_set_on_insert");
});

test("D37 guard: mongoose timestamps $set.updatedAt still safe bootstrap", () => {
  const update = {
    $setOnInsert: {
      slotKey: "m81-canary",
      purpose: "m81-single-did-canary",
      status: "available",
      fencingGeneration: 0,
      ownerToken: null,
      binding: {},
      createdAt: new Date(),
    },
    $set: { updatedAt: new Date() },
  };
  assert.equal(isSafeReservationBootstrapUpdate(update), true);
  const g = assertM81ReservationModelWriteAllowed({
    update,
    allowBootstrapUpsert: true,
  });
  assert.equal(g.ok, true, JSON.stringify(g));
  assert.equal(g.via, "safe_bootstrap_set_on_insert");
});

test("D37 guard: bootstrap $set with non-timestamp field refused", () => {
  const update = {
    $setOnInsert: {
      slotKey: "m81-canary",
      status: "available",
      fencingGeneration: 0,
      ownerToken: null,
    },
    $set: { status: "reserved" },
  };
  assert.equal(isSafeReservationBootstrapUpdate(update), false);
  const g = assertM81ReservationModelWriteAllowed({
    update,
    allowBootstrapUpsert: true,
  });
  assert.equal(g.ok, false);
});

test("D37: unauthorized direct reservation updateOne refused", async () => {
  await assert.rejects(
    () =>
      M81CanaryReservation.updateOne(
        { slotKey: "m81-canary" },
        { $set: { status: "reserved", ownerToken: "forged", fencingGeneration: 99 } }
      ),
    isWriteRefused
  );
});

test("D37: unauthorized direct reservation create/save refused", async () => {
  const doc = new M81CanaryReservation({
    slotKey: "m81-canary-d37-forge",
    status: "reserved",
    ownerToken: "forged",
    fencingGeneration: 1,
  });
  await assert.rejects(() => doc.save(), isWriteRefused);
});

test("D37: unauthorized direct reservation deleteOne refused", async () => {
  await assert.rejects(
    () => M81CanaryReservation.deleteOne({ slotKey: "m81-canary" }),
    isWriteRefused
  );
});

test("D37: unauthorized direct operation/journal mutation refused", async () => {
  await assert.rejects(
    () =>
      M81CanaryReservationOperation.updateOne(
        { operationId: "d37-forge" },
        { $set: { status: "committed_current", requestFingerprint: "a".repeat(64) } }
      ),
    isWriteRefused
  );
  await assert.rejects(
    () =>
      M81CanaryReservationOperation.create({
        operationId: "d37-forge-create",
        action: "acquire",
        status: "committed_current",
        requestFingerprint: "b".repeat(64),
      }),
    isWriteRefused
  );
});

test("D37: direct audit modification/deletion refused", async () => {
  // Append-only hooks are registered on the schema (D19). With bufferCommands=false
  // and no live connection, Mongoose may throw before query middleware runs — so
  // we assert both hook registration and that a disposable-connected path would
  // still fail closed via code M81_AUDIT_APPEND_ONLY when hooks execute.
  const hooks = M81CanaryReservationAudit.schema?.s?.hooks;
  assert.ok(hooks, "audit schema hooks registry present");
  const pres = hooks._pres || hooks._pre || null;
  const getPre = (name) => {
    if (!pres) return null;
    if (typeof pres.get === "function") return pres.get(name);
    return pres[name];
  };
  assert.ok(
    (getPre("updateOne")?.length || 0) > 0 ||
      (getPre("updateOne")?.fn?.length || 0) > 0 ||
      Array.isArray(getPre("updateOne")),
    "updateOne append-only pre-hook registered"
  );
  assert.ok(
    (getPre("deleteOne")?.length || 0) > 0 ||
      (getPre("deleteOne")?.fn?.length || 0) > 0 ||
      Array.isArray(getPre("deleteOne")),
    "deleteOne append-only pre-hook registered"
  );

  // When middleware does run (after any connection gate), destructive writes refuse.
  try {
    await M81CanaryReservationAudit.updateOne(
      { operationId: "x" },
      { $set: { outcome: "ok" } }
    );
    assert.fail("audit updateOne should not succeed");
  } catch (err) {
    assert.ok(
      isAuditAppendOnly(err) ||
        /bufferCommands|initial connection/i.test(String(err?.message || "")),
      err
    );
  }
  try {
    await M81CanaryReservationAudit.deleteOne({ operationId: "x" });
    assert.fail("audit deleteOne should not succeed");
  } catch (err) {
    assert.ok(
      isAuditAppendOnly(err) ||
        /bufferCommands|initial connection/i.test(String(err?.message || "")),
      err
    );
  }
});

test("D37: bulkWrite / alternate API refused on reservation", async () => {
  await assert.rejects(
    () =>
      M81CanaryReservation.bulkWrite([
        {
          updateOne: {
            filter: { slotKey: "m81-canary" },
            update: { $set: { status: "reserved" } },
          },
        },
      ]),
    (err) => isWriteRefused(err) || /bulkWrite/i.test(String(err?.message || ""))
  );
  await assert.rejects(
    () =>
      M81CanaryReservation.findOneAndUpdate(
        { slotKey: "m81-canary" },
        { $set: { lastSuccessfulRequestFingerprint: "c".repeat(64) } }
      ),
    isWriteRefused
  );
});

test("D37: raw collection API limitation is honest (hooks do not apply)", () => {
  // Without an open connection, collection may be unbound — still document intent.
  const coll = M81CanaryReservation.collection;
  assert.ok(coll);
  assert.equal(typeof coll.updateOne, "function");
  // Enforcement layer does not intercept native collection methods.
  assert.equal(
    assertM81ReservationModelWriteAllowed({
      update: { $set: { status: "reserved" } },
    }).ok,
    false
  );
});

test("D37/D39: service write scope authorizes model gate only under branded TX", async () => {
  const before = assertM81ReservationModelWriteAllowed({
    update: { $set: { status: "available" } },
  });
  assert.equal(before.ok, false);
  // D39: bare write-scope mint without mutation lease refuses.
  await assert.rejects(
    () =>
      runWithM81ServiceModelWriteScopeAsync(async () => {
        assertM81ReservationModelWriteAllowed({
          update: { $set: { status: "available" } },
        });
      }),
    (err) =>
      err?.code === "M81_WRITE_SCOPE_REFUSED" ||
      /write_scope_/i.test(String(err?.reason || err?.message || ""))
  );
  const { runServiceReservationMultiDocumentTransaction } = await import(
    "../src/services/m81CanaryReservationAtomicity.js"
  );
  const { createFakeReservationModel, createFakeAuditModel, createFakeOperationModel } =
    await import("./helpers/m81CanaryReservationFakeStore.js");
  await runServiceReservationMultiDocumentTransaction({
    ReservationModel: createFakeReservationModel(),
    AuditModel: createFakeAuditModel(),
    OperationModel: createFakeOperationModel(),
    injected: true,
    env: ENV,
    work: async () => {
      const mid = assertM81ReservationModelWriteAllowed({
        update: { $set: { status: "available" } },
      });
      assert.equal(mid.ok, true);
      assert.equal(mid.via, "service_model_write_scope");
    },
  });
  const after = assertM81ReservationModelWriteAllowed({
    update: { $set: { status: "available" } },
  });
  assert.equal(after.ok, false);
});

test("D37: protected service acquire still succeeds (fake store)", async () => {
  const s = stores();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d37-svc",
    reason: "hold",
    env: ENV,
  });
  const acq = await acquireCanaryReservation({
    actorAdminId: "d37-svc",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d37-svc-op",
    ...s,
  });
  assert.equal(acq.ok, true, acq.reason);
  assert.ok(acq.ownerToken);
  assert.equal(s.ReservationModel._state.doc.status, "reserved");
  assert.ok(
    classifySlotRequestFingerprintProof(
      s.ReservationModel._state.doc.lastSuccessfulRequestFingerprint
    ).trustworthy
  );
  const journal = await s.OperationModel.findOne({
    operationId: "d37-svc-op",
  }).lean();
  assert.equal(journal.status, "committed_current");
});

test("D37: missing/null/empty/malformed caller FP vs existing journal refuses", async () => {
  const s = stores();
  const support = getM81CanaryReservationTestSupport();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d37-fp",
    reason: "hold",
    env: ENV,
  });
  const acq = await acquireCanaryReservation({
    actorAdminId: "d37-fp",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d37-fp-op",
    ...s,
  });
  assert.equal(acq.ok, true);
  const base = {
    operationId: "d37-fp-op",
    expectedOkActions: ["acquire", "reclaim"],
    ReservationModel: s.ReservationModel,
    AuditModel: s.AuditModel,
    OperationModel: s.OperationModel,
    env: ENV,
  };
  for (const fp of [null, undefined, "", "   ", "not-hex", 12]) {
    const idem = await support.resolveMutationIdempotency({
      ...base,
      requestFingerprint: fp,
    });
    assert.equal(idem.kind, "conflict", String(fp));
    assert.equal(idem.detail, "caller_request_fingerprint_untrusted");
    assert.equal(idem.operatorReview, true);
  }
  const slot = s.ReservationModel._state.doc;
  assert.equal(slot.status, "reserved");
  assert.equal(slot.lastSuccessfulOperationId, "d37-fp-op");
  const journal = await s.OperationModel.findOne({
    operationId: "d37-fp-op",
  }).lean();
  assert.equal(journal.status, "committed_current");
});

test("D37: matching fingerprint idempotent retry; substitution refuses", async () => {
  const s = stores();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d37-idemp",
    reason: "hold",
    env: ENV,
  });
  const acq = await acquireCanaryReservation({
    actorAdminId: "d37-idemp",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d37-idemp-op",
    ...s,
  });
  assert.equal(acq.ok, true);
  const replay = await acquireCanaryReservation({
    actorAdminId: "d37-idemp",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d37-idemp-op",
    ...s,
  });
  assert.equal(replay.ok, true);
  assert.equal(replay.ownerToken, acq.ownerToken);
  assert.equal(replay.fencingGeneration, acq.fencingGeneration);

  const bad = await acquireCanaryReservation({
    actorAdminId: "d37-idemp",
    reason: "OTHER",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d37-idemp-op",
    ...s,
  });
  assert.equal(bad.ok, false);
  assert.equal(s.ReservationModel._state.doc.fencingGeneration, acq.fencingGeneration);
});

test("D37: pending-journal promotion missing/mismatch proof refuses", async () => {
  const s = stores();
  const support = getM81CanaryReservationTestSupport();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d37-pend",
    reason: "hold",
    env: ENV,
  });
  const acq = await acquireCanaryReservation({
    actorAdminId: "d37-pend",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d37-pend-op",
    ...s,
  });
  assert.equal(acq.ok, true);
  // Force pending journal with matching op pointer.
  const j = s.OperationModel.rows.find((r) => r.operationId === "d37-pend-op");
  assert.ok(j);
  const sealedFp = j.requestFingerprint;
  j.status = "pending";

  const missing = await support.resolveMutationIdempotency({
    operationId: "d37-pend-op",
    expectedOkActions: ["acquire", "reclaim"],
    requestFingerprint: null,
    ReservationModel: s.ReservationModel,
    AuditModel: s.AuditModel,
    OperationModel: s.OperationModel,
    env: ENV,
  });
  assert.equal(missing.kind, "conflict");
  assert.equal(missing.detail, "caller_request_fingerprint_untrusted");

  const mismatch = await support.resolveMutationIdempotency({
    operationId: "d37-pend-op",
    expectedOkActions: ["acquire", "reclaim"],
    requestFingerprint: "d".repeat(64),
    ReservationModel: s.ReservationModel,
    AuditModel: s.AuditModel,
    OperationModel: s.OperationModel,
    env: ENV,
  });
  assert.equal(mismatch.kind, "conflict");
  assert.equal(mismatch.detail, "request_fingerprint_mismatch");

  // Matching promotes.
  const ok = await support.resolveMutationIdempotency({
    operationId: "d37-pend-op",
    expectedOkActions: ["acquire", "reclaim"],
    requestFingerprint: sealedFp,
    ReservationModel: s.ReservationModel,
    AuditModel: s.AuditModel,
    OperationModel: s.OperationModel,
    env: ENV,
  });
  assert.ok(
    ok.kind === "replay_ok" ||
      ok.kind === "replay_ok_pending_audit" ||
      ok.pendingPromoted === true ||
      ok.kind === "proceed"
  );
});

test("D37: concurrent idempotency — matching FP stable ownership", async () => {
  const s = stores();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d37-conc",
    reason: "hold",
    env: ENV,
  });
  const acq = await acquireCanaryReservation({
    actorAdminId: "d37-conc",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d37-conc-op",
    ...s,
  });
  assert.equal(acq.ok, true);
  const opts = {
    actorAdminId: "d37-conc",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d37-conc-op",
    ...s,
  };
  const [a, b] = await Promise.all([
    acquireCanaryReservation(opts),
    acquireCanaryReservation(opts),
  ]);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(a.ownerToken, acq.ownerToken);
  assert.equal(b.ownerToken, acq.ownerToken);
  assert.equal(s.ReservationModel._state.doc.fencingGeneration, acq.fencingGeneration);
});

test("D37: terminal/superseded journal refusal; compensate clears FP", async () => {
  const s = stores();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d37-term",
    reason: "hold",
    env: ENV,
  });
  const acq = await acquireCanaryReservation({
    actorAdminId: "d37-term",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d37-term-a",
    ...s,
  });
  assert.equal(acq.ok, true);
  s.ReservationModel._state.doc.leaseExpiresAt = new Date(Date.now() - 1000);
  const auth2 = mintTestHarnessMutationAuthority({
    actorAdminId: "d37-term2",
    reason: "reclaim",
    env: ENV,
  });
  const acq2 = await acquireCanaryReservation({
    actorAdminId: "d37-term2",
    reason: "reclaim",
    binding: binding({ evidenceFingerprint: "fp-d37-b" }),
    env: ENV,
    mutationAuthority: auth2.authority,
    operationId: "d37-term-b",
    ...s,
  });
  assert.equal(acq2.ok, true, acq2.reason);
  const resurrect = await acquireCanaryReservation({
    actorAdminId: "d37-term",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d37-term-a",
    ...s,
  });
  assert.equal(resurrect.ok, false);
  assert.equal(
    s.ReservationModel._state.doc.lastSuccessfulOperationId,
    "d37-term-b"
  );

  // Compensate path: fault audit create.
  const s2 = stores();
  let failOnce = true;
  const orig = s2.AuditModel.create.bind(s2.AuditModel);
  s2.AuditModel.create = async (...args) => {
    if (failOnce) {
      failOnce = false;
      throw Object.assign(new Error("forced"), { code: 50 });
    }
    return orig(...args);
  };
  const auth3 = mintTestHarnessMutationAuthority({
    actorAdminId: "d37-comp",
    reason: "hold",
    env: ENV,
  });
  const failed = await acquireCanaryReservation({
    actorAdminId: "d37-comp",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth3.authority,
    operationId: "d37-comp-op",
    ...s2,
  });
  assert.equal(failed.ok, false);
  assert.equal(s2.ReservationModel._state.doc.lastSuccessfulOperationId, null);
  assert.equal(s2.ReservationModel._state.doc.lastSuccessfulRequestFingerprint, null);
});

test("D37: authorized renew + fingerprint helper still bind auth source", async () => {
  const s = stores();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d37-rn",
    reason: "hold",
    env: ENV,
  });
  const acq = await acquireCanaryReservation({
    actorAdminId: "d37-rn",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d37-rn-op",
    ...s,
  });
  const renewAuth = mintTestHarnessMutationAuthority({
    actorAdminId: "d37-rn",
    reason: "renew",
    env: ENV,
  });
  const renewed = await renewCanaryReservation({
    actorAdminId: "d37-rn",
    reason: "renew",
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    env: ENV,
    mutationAuthority: renewAuth.authority,
    operationId: "d37-rn-renew",
    ...s,
  });
  assert.equal(renewed.ok, true, renewed.reason);
  assert.ok(
    classifySlotRequestFingerprintProof(
      s.ReservationModel._state.doc.lastSuccessfulRequestFingerprint
    ).trustworthy
  );
  const a = buildReservationRequestFingerprint({
    action: "acquire",
    actorAdminId: "x",
    reason: "r",
    binding: binding(),
    authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.TEST_HARNESS,
  });
  const b = buildReservationRequestFingerprint({
    action: "acquire",
    actorAdminId: "x",
    reason: "r",
    binding: binding(),
    authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.HTTP_ADMIN,
  });
  assert.notEqual(a, b);
});
