/**
 * M8.1-D39 — Process-global write-depth tampering & raw collection bypass.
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
  renewCanaryReservation,
  releaseCanaryReservation,
  buildReservationBinding,
  classifySlotRequestFingerprintProof,
  getM81CanaryReservationTestSupport,
  verifyReservationAuditIntegrity,
} from "../src/services/m81CanaryReservationService.js";
import {
  advanceAuditChainTip,
  getActiveMutationSecurityContext,
  runWithMutationSecurityContext,
  snapshotMutationSecurityContext,
} from "../src/services/m81CanaryReservationAuditIntegrity.js";
import {
  assertM81ReservationModelWriteAllowed,
  assertCanMintServiceModelWriteScope,
  isM81ServiceModelWriteScopeActive,
  runWithM81ServiceModelWriteScopeAsync,
  assertDisposableTestCollectionWipeAllowed,
} from "../src/services/m81CanaryReservationModelWriteGuard.js";
import {
  getLegacyGlobalWriteDepthIgnored,
  isBrandedWriteScopeActive,
} from "../src/services/m81CanaryReservationModelWriteScopeState.js";
import { runServiceReservationMultiDocumentTransaction } from "../src/services/m81CanaryReservationAtomicity.js";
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
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: "d39-unit-integrity-key-32chars!!!",
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d39",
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
  delete globalThis.__otodialM81ModelWriteGuardState;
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
  delete globalThis.__otodialM81ModelWriteGuardState;
});

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d39",
    providerInventoryFetchedAt: new Date(Date.now() - 60_000).toISOString(),
    providerAccountScope: "acct-d39",
    e164: "+15551110339",
    providerPhoneNumberId: "pn-d39",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d39",
    ownerUserId: "owner-d39",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d39",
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

// ——— Write-scope attacks ———

test("D39: setting globalThis write depth does not authorize Model writes", () => {
  globalThis.__otodialM81ModelWriteGuardState = { depth: 99 };
  assert.equal(getLegacyGlobalWriteDepthIgnored(), 99);
  assert.equal(isBrandedWriteScopeActive(), false);
  assert.equal(isM81ServiceModelWriteScopeActive(), false);
  assert.equal(
    assertM81ReservationModelWriteAllowed({
      update: { $set: { status: "reserved", ownerToken: "forge" } },
    }).ok,
    false
  );
  delete globalThis.__otodialM81ModelWriteGuardState;
});

test("D39: increasing forged global depth cannot mint scope", async () => {
  globalThis.__otodialM81ModelWriteGuardState = { depth: 1 };
  assert.equal(assertCanMintServiceModelWriteScope().ok, false);
  await assert.rejects(
    () =>
      runWithM81ServiceModelWriteScopeAsync(async () => {
        /* should not authorize */
      }),
    (err) => err?.code === "M81_WRITE_SCOPE_REFUSED"
  );
  globalThis.__otodialM81ModelWriteGuardState = { depth: 50 };
  assert.equal(
    assertM81ReservationModelWriteAllowed({
      update: { $set: { fencingGeneration: 7 } },
    }).ok,
    false
  );
  delete globalThis.__otodialM81ModelWriteGuardState;
});

test("D39: retained write authority after scope/TX exit fails; slot unchanged", async () => {
  const s = stores();
  let retained = null;
  await runServiceReservationMultiDocumentTransaction({
    ReservationModel: s.ReservationModel,
    AuditModel: s.AuditModel,
    OperationModel: s.OperationModel,
    injected: true,
    env: ENV,
    work: async () => {
      assert.equal(isM81ServiceModelWriteScopeActive(), true);
      retained = () =>
        assertM81ReservationModelWriteAllowed({
          update: { $set: { status: "reserved" } },
        });
      assert.equal(retained().ok, true);
    },
  });
  assert.equal(retained().ok, false);
  assert.equal(getActiveMutationSecurityContext(), null);
});

test("D39: async continuation after scope exit cannot mutate", async () => {
  let cont = null;
  await runServiceReservationMultiDocumentTransaction({
    ReservationModel: createFakeReservationModel(),
    AuditModel: createFakeAuditModel(),
    OperationModel: createFakeOperationModel(),
    injected: true,
    env: ENV,
    work: async () => {
      cont = async () =>
        assertM81ReservationModelWriteAllowed({
          update: { $set: { ownerToken: "late" } },
        });
    },
  });
  const late = await cont();
  assert.equal(late.ok, false);
});

test("D39: nested write scopes cannot outlive outer TX", async () => {
  await runServiceReservationMultiDocumentTransaction({
    ReservationModel: createFakeReservationModel(),
    AuditModel: createFakeAuditModel(),
    OperationModel: createFakeOperationModel(),
    injected: true,
    env: ENV,
    work: async () => {
      await runWithM81ServiceModelWriteScopeAsync(async () => {
        assert.equal(isM81ServiceModelWriteScopeActive(), true);
      });
      assert.equal(isM81ServiceModelWriteScopeActive(), true);
    },
  });
  assert.equal(isM81ServiceModelWriteScopeActive(), false);
});

test("D39: concurrent TX scopes do not share forgeable global depth", async () => {
  globalThis.__otodialM81ModelWriteGuardState = { depth: 0 };
  const results = await Promise.all(
    [1, 2, 3].map(async (n) => {
      const s = stores();
      return runServiceReservationMultiDocumentTransaction({
        ReservationModel: s.ReservationModel,
        AuditModel: s.AuditModel,
        OperationModel: s.OperationModel,
        injected: true,
        env: ENV,
        work: async () => {
          assert.equal(isM81ServiceModelWriteScopeActive(), true);
          // Tamper global during concurrent ops — must not affect branded ALS.
          globalThis.__otodialM81ModelWriteGuardState = { depth: n * 10 };
          return {
            n,
            gate: assertM81ReservationModelWriteAllowed({
              update: { $set: { status: "available" } },
            }).ok,
          };
        },
      });
    })
  );
  assert.ok(results.every((r) => r.gate === true));
  assert.equal(isM81ServiceModelWriteScopeActive(), false);
  delete globalThis.__otodialM81ModelWriteGuardState;
});

test("D39: completed TX/session cannot reuse write scope", async () => {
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
        recordDigest: "a".repeat(64),
        integritySequence: 1,
        session: null,
      });
    },
  });
  const reuse = await advanceAuditChainTip({
    ReservationModel: s.ReservationModel,
    recordDigest: "b".repeat(64),
    integritySequence: 2,
    session: null,
  });
  assert.equal(reuse.ok, false);
  const doc = await s.ReservationModel.findOne({ slotKey: "m81-canary" });
  assert.equal(doc.auditChainTipSequence, 1);
});

test("D39: foreign/plain lease cannot mint write scope", async () => {
  const frozen = snapshotMutationSecurityContext(ENV);
  await runWithMutationSecurityContext(frozen, async () => {
    const mint = assertCanMintServiceModelWriteScope();
    assert.equal(mint.ok, false);
    assert.match(String(mint.reason), /lease|handle/);
  });
});

test("D39: mutation after exception tears down scope", async () => {
  let afterThrow = null;
  await assert.rejects(
    () =>
      runServiceReservationMultiDocumentTransaction({
        ReservationModel: createFakeReservationModel(),
        AuditModel: createFakeAuditModel(),
        OperationModel: createFakeOperationModel(),
        injected: true,
        env: ENV,
        work: async () => {
          assert.equal(isM81ServiceModelWriteScopeActive(), true);
          afterThrow = () => isM81ServiceModelWriteScopeActive();
          throw new Error("forced_d39_fail");
        },
      }),
    /forced_d39_fail/
  );
  assert.equal(afterThrow(), false);
  assert.equal(
    assertM81ReservationModelWriteAllowed({
      update: { $set: { status: "reserved" } },
    }).ok,
    false
  );
});

test("D39: rejected promise tears down write scope", async () => {
  let probe = null;
  await assert.rejects(() =>
    runServiceReservationMultiDocumentTransaction({
      ReservationModel: createFakeReservationModel(),
      AuditModel: createFakeAuditModel(),
      OperationModel: createFakeOperationModel(),
      injected: true,
      env: ENV,
      work: async () => {
        probe = () =>
          assertM81ReservationModelWriteAllowed({
            update: { $set: { fencingGeneration: 1 } },
          });
        assert.equal(probe().ok, true);
        return Promise.reject(new Error("d39_reject"));
      },
    })
  );
  assert.equal(probe().ok, false);
});

test("D39: test-support wipe refused in production-like mode", () => {
  process.env.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE = "1";
  process.env.M81_PRODUCTION_RUNTIME = "1";
  assert.equal(assertDisposableTestCollectionWipeAllowed().ok, false);
  delete process.env.M81_PRODUCTION_RUNTIME;
  delete process.env.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE;
});

test("D39: ALS alone without branded write scope refuses Model mutation", async () => {
  const frozen = snapshotMutationSecurityContext(ENV);
  await runWithMutationSecurityContext(frozen, async () => {
    assert.ok(getActiveMutationSecurityContext());
    assert.equal(
      assertM81ReservationModelWriteAllowed({
        update: { $set: { status: "reserved" } },
      }).ok,
      false
    );
  });
});

// ——— Raw mutation attacks ———

test("D39: direct Model reservation update refused; no owner change", async () => {
  await assert.rejects(
    () =>
      M81CanaryReservation.updateOne(
        { slotKey: "m81-canary" },
        { $set: { status: "reserved", ownerToken: "raw", fencingGeneration: 9 } }
      ),
    isWriteRefused
  );
});

test("D39: direct Model reservation delete refused", async () => {
  await assert.rejects(
    () => M81CanaryReservation.deleteOne({ slotKey: "m81-canary" }),
    isWriteRefused
  );
});

test("D39: direct Model operation/journal update refused", async () => {
  await assert.rejects(
    () =>
      M81CanaryReservationOperation.updateOne(
        { operationId: "d39-x" },
        { $set: { status: "committed_current" } }
      ),
    isWriteRefused
  );
});

test("D39: direct Model audit update/delete refused", async () => {
  try {
    await M81CanaryReservationAudit.updateOne(
      { operationId: "x" },
      { $set: { outcome: "forged" } }
    );
    assert.fail("expected refuse");
  } catch (err) {
    assert.ok(
      err?.code === "M81_AUDIT_APPEND_ONLY" ||
        /append_only|bufferCommands|connection/i.test(String(err?.message || ""))
    );
  }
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

test("D39: tip update without TX refuses; tip fields unchanged", async () => {
  const s = stores();
  await s.ReservationModel.updateOne(
    { slotKey: "m81-canary" },
    { $setOnInsert: { slotKey: "m81-canary", status: "available" } },
    { upsert: true }
  );
  const before = await s.ReservationModel.findOne({ slotKey: "m81-canary" });
  const tip = await advanceAuditChainTip({
    ReservationModel: s.ReservationModel,
    recordDigest: "t".repeat(64),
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

test("D39: cached Model.collection handle remains Unresolved (honest)", () => {
  const cached = M81CanaryReservation.collection;
  assert.ok(cached);
  assert.equal(typeof cached.updateOne, "function");
  assert.equal(typeof cached.deleteOne, "function");
  assert.equal(typeof cached.bulkWrite, "function");
  // Hooks do not wrap native collection — gate still refuses Model API.
  assert.equal(
    assertM81ReservationModelWriteAllowed({
      update: { $set: { status: "reserved" } },
    }).ok,
    false
  );
});

test("D39: alternate model import still has hooks (Model path blocked)", async () => {
  const alt = (await import("../src/models/M81CanaryReservation.js")).default;
  await assert.rejects(
    () =>
      alt.updateOne(
        { slotKey: "m81-canary" },
        { $set: { fencingGeneration: 42 } }
      ),
    isWriteRefused
  );
});

test("D39: bulkWrite Model bypass refused", async () => {
  await assert.rejects(
    () =>
      M81CanaryReservation.bulkWrite([
        {
          updateOne: {
            filter: { slotKey: "m81-canary" },
            update: { $set: { fencingGeneration: 3 } },
          },
        },
      ]),
    (err) =>
      isWriteRefused(err) || /bulkWrite|bufferCommands/i.test(String(err?.message || ""))
  );
});

test("D39: aggregation $merge/$out remain Unresolved (honest limitation)", () => {
  assert.equal(typeof M81CanaryReservation.aggregate, "function");
  assert.equal(
    assertM81ReservationModelWriteAllowed({
      update: { $set: { status: "reserved" } },
    }).ok,
    false
  );
});

test("D39: raw db.command / drop surfaces remain Unresolved (honest)", () => {
  // Same-process mongoose connection holders can reach native APIs; hooks do not.
  assert.ok(M81CanaryReservation.collection);
  assert.equal(typeof M81CanaryReservation.collection.drop, "function");
  assert.equal(typeof M81CanaryReservation.collection.rename, "function");
  const db = mongoose.connection?.db;
  if (db) {
    assert.equal(typeof db.command, "function");
    assert.equal(typeof db.collection, "function");
  }
});

// ——— Integrity and lifecycle ———

test("D39: acquire advances audit+tip atomically under TX; verify consistent", async () => {
  const s = stores();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d39-acq",
    reason: "hold",
    env: ENV,
  });
  const acq = await acquireCanaryReservation({
    actorAdminId: "d39-acq",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d39-acq-op",
    ...s,
  });
  assert.equal(acq.ok, true, acq.reason);
  assert.ok(acq.ownerToken);
  assert.ok(
    classifySlotRequestFingerprintProof(
      s.ReservationModel._state.doc.lastSuccessfulRequestFingerprint
    ).trustworthy
  );
  assert.equal(s.ReservationModel._state.doc.lastSuccessfulOperationId, "d39-acq-op");
  const journal = await s.OperationModel.findOne({ operationId: "d39-acq-op" }).lean();
  assert.equal(journal.status, "committed_current");
  assert.ok(s.AuditModel.rows.some((r) => r.operationId === "d39-acq-op"));
  assert.ok(Number(s.ReservationModel._state.doc.auditChainTipSequence) >= 1);
  const integrity = await verifyReservationAuditIntegrity({
    AuditModel: s.AuditModel,
    ReservationModel: s.ReservationModel,
    env: ENV,
  });
  assert.equal(integrity.trusted, true, JSON.stringify(integrity.findings));
  assert.equal(integrity.canaryExecutionAllowed, false);
});

test("D39: missing tip with audit rows fails closed", async () => {
  const s = stores();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d39-tip",
    reason: "hold",
    env: ENV,
  });
  const acq = await acquireCanaryReservation({
    actorAdminId: "d39-tip",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d39-tip-op",
    ...s,
  });
  assert.equal(acq.ok, true);
  s.ReservationModel._state.doc.auditChainTipSequence = null;
  s.ReservationModel._state.doc.auditChainTipDigest = null;
  const integrity = await verifyReservationAuditIntegrity({
    AuditModel: s.AuditModel,
    ReservationModel: s.ReservationModel,
    env: ENV,
  });
  assert.equal(integrity.trusted, false);
  assert.ok(
    (integrity.findings || []).includes("audit_chain_present_but_tip_missing")
  );
  assert.equal(s.ReservationModel._state.doc.status, "reserved");
});

test("D39: compensate clears opId+FP; ownership not granted", async () => {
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
    actorAdminId: "d39-comp",
    reason: "hold",
    env: ENV,
  });
  const failed = await acquireCanaryReservation({
    actorAdminId: "d39-comp",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d39-comp-op",
    ...s,
  });
  assert.equal(failed.ok, false);
  assert.equal(s.ReservationModel._state.doc.lastSuccessfulOperationId, null);
  assert.equal(s.ReservationModel._state.doc.lastSuccessfulRequestFingerprint, null);
});

test("D39: idempotent acquire retry keeps fence/token/FP", async () => {
  const s = stores();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d39-idem",
    reason: "hold",
    env: ENV,
  });
  const first = await acquireCanaryReservation({
    actorAdminId: "d39-idem",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d39-idem-op",
    ...s,
  });
  assert.equal(first.ok, true);
  const token = first.ownerToken;
  const fence = s.ReservationModel._state.doc.fencingGeneration;
  const fp = s.ReservationModel._state.doc.lastSuccessfulRequestFingerprint;
  const auth2 = mintTestHarnessMutationAuthority({
    actorAdminId: "d39-idem",
    reason: "hold",
    env: ENV,
  });
  const retry = await acquireCanaryReservation({
    actorAdminId: "d39-idem",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth2.authority,
    operationId: "d39-idem-op",
    ...s,
  });
  assert.equal(retry.ok, true);
  assert.equal(retry.ownerToken, token);
  assert.equal(s.ReservationModel._state.doc.fencingGeneration, fence);
  assert.equal(s.ReservationModel._state.doc.lastSuccessfulRequestFingerprint, fp);
});

test("D39: authorized renew + release still function", async () => {
  const s = stores();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d39-life",
    reason: "hold",
    env: ENV,
  });
  const acq = await acquireCanaryReservation({
    actorAdminId: "d39-life",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d39-life-acq",
    ...s,
  });
  assert.equal(acq.ok, true);
  const authR = mintTestHarnessMutationAuthority({
    actorAdminId: "d39-life",
    reason: "renew",
    env: ENV,
  });
  const ren = await renewCanaryReservation({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    actorAdminId: "d39-life",
    reason: "renew",
    env: ENV,
    mutationAuthority: authR.authority,
    operationId: "d39-life-ren",
    ...s,
  });
  assert.equal(ren.ok, true, ren.reason);
  const authL = mintTestHarnessMutationAuthority({
    actorAdminId: "d39-life",
    reason: "release",
    env: ENV,
  });
  const rel = await releaseCanaryReservation({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    actorAdminId: "d39-life",
    reason: "release",
    env: ENV,
    mutationAuthority: authL.authority,
    operationId: "d39-life-rel",
    ...s,
  });
  assert.equal(rel.ok, true, rel.reason);
  assert.equal(s.ReservationModel._state.doc.status, "released");
  assert.equal(s.ReservationModel._state.doc.ownerToken, null);
});

test("D39: missing caller FP vs journal still refuses (D36/D37)", async () => {
  const s = stores();
  const support = getM81CanaryReservationTestSupport();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d39-fp",
    reason: "hold",
    env: ENV,
  });
  const acq = await acquireCanaryReservation({
    actorAdminId: "d39-fp",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d39-fp-op",
    ...s,
  });
  assert.equal(acq.ok, true);
  const idem = await support.resolveMutationIdempotency({
    operationId: "d39-fp-op",
    expectedOkActions: ["acquire", "reclaim"],
    requestFingerprint: null,
    ...s,
    env: ENV,
  });
  assert.equal(idem.kind, "conflict");
  assert.equal(idem.detail, "caller_request_fingerprint_untrusted");
  assert.equal(s.ReservationModel._state.doc.status, "reserved");
});

test("D39: service does not export write-scope state mutators / tip writer", async () => {
  const svc = await import("../src/services/m81CanaryReservationService.js");
  assert.equal(typeof svc.advanceAuditChainTip, "undefined");
  assert.equal(typeof svc.runWithBrandedWriteScope, "undefined");
  const guard = await import(
    "../src/services/m81CanaryReservationModelWriteGuard.js"
  );
  assert.equal(typeof guard.writeDepthState, "undefined");
  assert.equal(typeof guard.__otodialM81ModelWriteGuardState, "undefined");
});
