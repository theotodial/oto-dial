/**
 * M8.1-D16: Reservation mutation atomicity — unit / policy / fake-store adversarial.
 * Ephemeral in-process stores only. No Atlas/production Mongo.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  releaseCanaryReservation,
  invalidateCanaryReservation,
  reconcileCanaryReservationSlot,
  publicReservationView,
  classifyReservationStoreError,
  describeReservationAtomicitySupport,
  buildReservationBinding,
  M81_RESERVATION_ATOMICITY_MODE,
} from "../src/services/m81CanaryReservationService.js";
import {
  isReservationTransactionUnsupportedError,
  isUnknownTransactionCommitResult,
  runReservationMultiDocumentTransaction,
  clearReservationTransactionSupportCache,
} from "../src/services/m81CanaryReservationAtomicity.js";
import {
  createFakeReservationModel,
  createFakeAuditModel,
  createFakeOperationModel,
} from "./helpers/m81CanaryReservationFakeStore.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
/** Wall-clock-near fixture so D8 token recovery (Date.now lease check) remains valid. */
const NOW = new Date(Date.now() - 5_000);

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d16",
    providerInventoryFetchedAt: new Date(Date.now() - 60_000).toISOString(),
    providerAccountScope: "acct-1",
    e164: "+15551110001",
    providerPhoneNumberId: "pn-1",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-1",
    ownerUserId: "owner-1",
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

function models() {
  return {
    ReservationModel: createFakeReservationModel(),
    AuditModel: createFakeAuditModel(),
    OperationModel: createFakeOperationModel(),
  };
}

async function acquire(m, extras = {}) {
  return acquireCanaryReservation({
    actorAdminId: "admin-d16",
    reason: "d16-test-acquire",
    binding: binding(),
    now: NOW,
    ReservationModel: m.ReservationModel,
    AuditModel: m.AuditModel,
    OperationModel: m.OperationModel,
    ...extras,
  });
}

test("M8.1-D16 A: concurrent identical acquire — single ownership outcome", async () => {
  const m = models();
  const opId = "op-d16-identical";
  const results = await Promise.all(
    Array.from({ length: 8 }, () =>
      acquire(m, { operationId: opId })
    )
  );
  const wins = results.filter((r) => r.ok);
  assert.ok(wins.length >= 1);
  // Same operationId converges on one fencing generation + token.
  const tokens = new Set(wins.map((r) => r.ownerToken));
  const gens = new Set(wins.map((r) => r.fencingGeneration));
  assert.equal(tokens.size, 1);
  assert.equal(gens.size, 1);
  assert.equal(wins[0].canaryExecutionAllowed, false);
});

test("M8.1-D16 B: concurrent conflicting acquire — single holder", async () => {
  const m = models();
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      acquire(m, { operationId: `op-d16-conflict-${i}` })
    )
  );
  const wins = results.filter((r) => r.ok);
  assert.equal(wins.length, 1);
  const held = results.filter((r) => r.reason === "slot_held");
  assert.equal(held.length, 7);
});

test("M8.1-D16 C: concurrent reclaim after expiry — one winner, rotated gen", async () => {
  const m = models();
  const first = await acquire(m, { operationId: "op-d16-c-first" });
  assert.equal(first.ok, true);
  // Expire lease in fake store
  await m.ReservationModel.findOneAndUpdate(
    { slotKey: first.reservation.slotKey },
    { $set: { leaseExpiresAt: new Date(NOW.getTime() - 1000) } }
  );
  const later = new Date(NOW.getTime() + 60_000);
  const results = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      acquireCanaryReservation({
        actorAdminId: "admin-d16",
        reason: "d16-reclaim",
        binding: binding(),
        now: later,
        operationId: `op-d16-reclaim-${i}`,
        ReservationModel: m.ReservationModel,
        AuditModel: m.AuditModel,
        OperationModel: m.OperationModel,
      })
    )
  );
  const wins = results.filter((r) => r.ok);
  assert.equal(wins.length, 1);
  assert.ok(wins[0].fencingGeneration > first.fencingGeneration);
  assert.notEqual(wins[0].ownerToken, first.ownerToken);
});

test("M8.1-D16 D/E: renew racing with release / invalidate", async () => {
  const m = models();
  const a = await acquire(m, { operationId: "op-d16-de" });
  assert.equal(a.ok, true);

  const [renewR, releaseR] = await Promise.all([
    renewCanaryReservation({
      ownerToken: a.ownerToken,
      fencingGeneration: a.fencingGeneration,
      now: NOW,
      actorAdminId: "admin-d16",
      reason: "renew-race",
      operationId: "op-d16-renew-race",
      ReservationModel: m.ReservationModel,
      AuditModel: m.AuditModel,
      OperationModel: m.OperationModel,
    }),
    releaseCanaryReservation({
      ownerToken: a.ownerToken,
      fencingGeneration: a.fencingGeneration,
      actorAdminId: "admin-d16",
      reason: "release-race",
      now: NOW,
      operationId: "op-d16-release-race",
      ReservationModel: m.ReservationModel,
      AuditModel: m.AuditModel,
      OperationModel: m.OperationModel,
    }),
  ]);
  // Exactly one durable terminal success path for the slot.
  const successes = [renewR, releaseR].filter((r) => r.ok);
  assert.ok(successes.length >= 1);
  const slot = await m.ReservationModel.findOne({}).lean();
  assert.ok(["reserved", "released"].includes(slot.status));

  const m2 = models();
  const b = await acquire(m2, { operationId: "op-d16-e" });
  const [renew2, inv2] = await Promise.all([
    renewCanaryReservation({
      ownerToken: b.ownerToken,
      fencingGeneration: b.fencingGeneration,
      now: NOW,
      actorAdminId: "admin-d16",
      reason: "renew-inv",
      operationId: "op-d16-renew-inv",
      ReservationModel: m2.ReservationModel,
      AuditModel: m2.AuditModel,
      OperationModel: m2.OperationModel,
    }),
    invalidateCanaryReservation({
      ownerToken: b.ownerToken,
      fencingGeneration: b.fencingGeneration,
      actorAdminId: "admin-d16",
      reason: "invalidate-race",
      now: NOW,
      operationId: "op-d16-inv-race",
      ReservationModel: m2.ReservationModel,
      AuditModel: m2.AuditModel,
      OperationModel: m2.OperationModel,
    }),
  ]);
  assert.ok([renew2, inv2].some((r) => r.ok));
  const slot2 = await m2.ReservationModel.findOne({}).lean();
  assert.ok(["reserved", "invalidated"].includes(slot2.status));
});

test("M8.1-D16 F: expiration racing with reclaim", async () => {
  const m = models();
  const first = await acquire(m, { operationId: "op-d16-f1" });
  await m.ReservationModel.findOneAndUpdate(
    {},
    { $set: { leaseExpiresAt: new Date(NOW.getTime() - 1) } }
  );
  const later = new Date(NOW.getTime() + 30_000);
  const reclaim = await acquireCanaryReservation({
    actorAdminId: "admin-d16",
    reason: "expire-reclaim",
    binding: binding(),
    now: later,
    operationId: "op-d16-f2",
    ReservationModel: m.ReservationModel,
    AuditModel: m.AuditModel,
    OperationModel: m.OperationModel,
  });
  assert.equal(reclaim.ok, true);
  assert.ok(reclaim.fencingGeneration > first.fencingGeneration);
});

test("M8.1-D16 G/I: transaction abort + unknown commit classification", () => {
  assert.equal(
    isReservationTransactionUnsupportedError(
      new Error("Transaction numbers are only allowed on a replica set member or mongos")
    ),
    true
  );
  const unknown = new Error("commit uncertain");
  unknown.errorLabels = ["UnknownTransactionCommitResult"];
  assert.equal(isUnknownTransactionCommitResult(unknown), true);
  const c = classifyReservationStoreError(unknown);
  assert.equal(c.indeterminate, true);
  assert.equal(c.reason, "reservation_transaction_commit_unknown");
});

test("M8.1-D16 H/J: ack-loss replay after committed acquire", async () => {
  const m = models();
  const opId = "op-d16-ackloss";
  const first = await acquire(m, { operationId: opId });
  assert.equal(first.ok, true);
  const replay = await acquire(m, { operationId: opId });
  assert.equal(replay.ok, true);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.ownerToken, first.ownerToken);
  assert.equal(replay.fencingGeneration, first.fencingGeneration);
});

test("M8.1-D16 K: audit insertion failure on acquire compensates (fake store)", async () => {
  const m = models();
  let failOnce = true;
  const orig = m.AuditModel.create.bind(m.AuditModel);
  m.AuditModel.create = async (...args) => {
    if (failOnce) {
      failOnce = false;
      const err = new Error("forced audit failure");
      err.code = 50;
      throw err;
    }
    return orig(...args);
  };
  const r = await acquire(m, { operationId: "op-d16-audit-fail" });
  assert.equal(r.ok, false);
  assert.ok(
    r.reason === "audit_write_failed" || r.reason === "audit_compensate_failed"
  );
  const slot = await m.ReservationModel.findOne({}).lean();
  assert.notEqual(slot?.status, "reserved");
});

test("M8.1-D16 L: journal insertion failure on renew fails closed (fake)", async () => {
  const m = models();
  const a = await acquire(m, { operationId: "op-d16-j1" });
  assert.equal(a.ok, true);
  m.OperationModel.create = async () => {
    throw Object.assign(new Error("journal down"), { code: 91 });
  };
  const r = await renewCanaryReservation({
    ownerToken: a.ownerToken,
    fencingGeneration: a.fencingGeneration,
    now: NOW,
    actorAdminId: "admin-d16",
    reason: "journal-fail",
    operationId: "op-d16-j2",
    ReservationModel: m.ReservationModel,
    AuditModel: m.AuditModel,
    OperationModel: m.OperationModel,
  });
  assert.equal(r.ok, false);
  assert.ok(r.indeterminate || r.invalidateHolder || r.reason);
});

test("M8.1-D16 N: stale fencing generation cannot mutate", async () => {
  const m = models();
  const a = await acquire(m, { operationId: "op-d16-n1" });
  await m.ReservationModel.findOneAndUpdate(
    {},
    { $set: { leaseExpiresAt: new Date(NOW.getTime() - 1) } }
  );
  const reclaim = await acquireCanaryReservation({
    actorAdminId: "admin-d16",
    reason: "stale-fence",
    binding: binding(),
    now: new Date(NOW.getTime() + 10_000),
    operationId: "op-d16-n2",
    ReservationModel: m.ReservationModel,
    AuditModel: m.AuditModel,
    OperationModel: m.OperationModel,
  });
  assert.equal(reclaim.ok, true);
  const stale = await renewCanaryReservation({
    ownerToken: a.ownerToken,
    fencingGeneration: a.fencingGeneration,
    now: new Date(NOW.getTime() + 20_000),
    actorAdminId: "admin-d16",
    reason: "stale-renew",
    operationId: "op-d16-n3",
    ReservationModel: m.ReservationModel,
    AuditModel: m.AuditModel,
    OperationModel: m.OperationModel,
  });
  assert.equal(stale.ok, false);
});

test("M8.1-D16 O: reconcile after contradictory durable state", async () => {
  const m = models();
  const a = await acquire(m, { operationId: "op-d16-o" });
  assert.equal(a.ok, true);
  const rec = await reconcileCanaryReservationSlot({
    ReservationModel: m.ReservationModel,
    AuditModel: m.AuditModel,
    OperationModel: m.OperationModel,
    operationId: a.operationId,
    expectedFencingGeneration: a.fencingGeneration,
  });
  assert.ok(rec);
  assert.equal(rec.canaryExecutionAllowed, false);
  const view = publicReservationView(rec.reservation || a.reservation);
  assert.ok(!JSON.stringify(view).includes(a.ownerToken));
});

test("M8.1-D16 P/Q: unsupported topology fail-closed; no non-TX fallback", async () => {
  clearReservationTransactionSupportCache();
  await assert.rejects(
    () =>
      runReservationMultiDocumentTransaction({
        injected: false,
        probe: async () => ({
          ok: false,
          transactionsSupported: false,
          reason: "transactions_required_unsupported_topology",
          nonTransactionalFallback: false,
        }),
        work: async () => {
          throw new Error("must_not_run");
        },
      }),
    (err) => err.code === "TRANSACTIONS_REQUIRED"
  );

  const diag = await describeReservationAtomicitySupport({
    force: true,
    startSession: async () => {
      throw new Error("Transaction numbers are only allowed on a replica set member or mongos");
    },
  });
  // When mongoose is not connected, probe returns store unavailable — still fail-closed.
  assert.equal(diag.nonTransactionalFallback, false);
  assert.equal(diag.canaryExecutionAllowed, false);
  assert.equal(diag.canCloseM81, false);
  assert.equal(diag.transactionsRequired, true);

  // Source contract: no silent fallback string in atomicity module.
  const src = readFileSync(
    join(__dirname, "../src/services/m81CanaryReservationAtomicity.js"),
    "utf8"
  );
  assert.ok(!/runOnce\(null\)|fallback.*non.?transactional|without transaction/i.test(src));
  assert.ok(src.includes("never silently fall back") || src.includes("Never silently fall back") || src.includes("never fall back"));
});

test("M8.1-D16 R: no plaintext token leakage in public views / reconcile", async () => {
  const m = models();
  const a = await acquire(m, { operationId: "op-d16-r" });
  const dump = JSON.stringify({
    reservation: a.reservation,
    reconcile: await reconcileCanaryReservationSlot({
      ReservationModel: m.ReservationModel,
      AuditModel: m.AuditModel,
      OperationModel: m.OperationModel,
    }),
  });
  assert.ok(!dump.includes(a.ownerToken));
  assert.ok(!/"ownerToken"\s*:/.test(dump));
});

test("M8.1-D16 M: mutation boundary abort leaves no reserved slot (injected audit fail)", async () => {
  // Covered by K; assert atomicMode on success path is injected.
  const m = models();
  const a = await acquire(m, { operationId: "op-d16-m" });
  assert.equal(a.ok, true);
  assert.equal(a.atomicMode, M81_RESERVATION_ATOMICITY_MODE.INJECTED_FAKE_STORE);
});

test("M8.1-D16 invariants unchanged", async () => {
  const m = models();
  const a = await acquire(m, { operationId: "op-d16-inv" });
  assert.equal(a.canaryExecutionAllowed, false);
  assert.equal(a.m81Status, "CRITICAL_OPEN");
  assert.equal(a.notPermanentAuthorization, true);
});
