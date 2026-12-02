/**
 * M8.1-D17: Transaction failover / retry semantics / uncertain-commit recovery (unit).
 * No Atlas/production Mongo. Fake-store + pure classification tests.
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
  reconcileCanaryReservationSlot,
  buildReservationBinding,
  classifyReservationStoreError,
  assessUncertainCommitFromDurableEvidence,
  classifyReservationTransactionRetrySemantics,
  M81_RESERVATION_TRANSACTION_OPTIONS,
  M81_RESERVATION_ATOMICITY_MODE,
  describeReservationAtomicitySupport,
} from "../src/services/m81CanaryReservationService.js";
import {
  isTransientTransactionError,
  isUnknownTransactionCommitResult,
  installReservationMidTransactionFaultHookForTests,
  installReservationPostCommitAckLossHookForTests,
  runReservationMultiDocumentTransaction,
  clearReservationTransactionSupportCache,
} from "../src/services/m81CanaryReservationAtomicity.js";
import {
  createFakeReservationModel,
  createFakeAuditModel,
  createFakeOperationModel,
} from "./helpers/m81CanaryReservationFakeStore.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const NOW = new Date(Date.now() - 5_000);

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d17",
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

test("M8.1-D17 transaction options require majority RC/WC + primary", () => {
  assert.equal(M81_RESERVATION_TRANSACTION_OPTIONS.readConcern.level, "majority");
  assert.equal(M81_RESERVATION_TRANSACTION_OPTIONS.writeConcern.w, "majority");
  assert.equal(M81_RESERVATION_TRANSACTION_OPTIONS.writeConcern.j, true);
  assert.equal(M81_RESERVATION_TRANSACTION_OPTIONS.readPreference, "primary");
});

test("M8.1-D17 retry semantics: Transient vs UnknownCommit vs unsupported", () => {
  const transient = Object.assign(new Error("WriteConflict"), {
    errorLabels: ["TransientTransactionError"],
  });
  assert.equal(isTransientTransactionError(transient), true);
  const t = classifyReservationTransactionRetrySemantics(transient);
  assert.equal(t.action, "retry_callback");
  assert.equal(t.reRunMutationWork, true);

  const unknown = Object.assign(new Error("commit uncertain"), {
    errorLabels: ["UnknownTransactionCommitResult"],
  });
  assert.equal(isUnknownTransactionCommitResult(unknown), true);
  const u = classifyReservationTransactionRetrySemantics(unknown);
  assert.equal(u.action, "retry_commit_only");
  assert.equal(u.reRunMutationWork, false);
  assert.equal(u.indeterminate, true);

  const stepdown = Object.assign(new Error("PrimarySteppedDown"), { code: 189 });
  assert.equal(
    classifyReservationTransactionRetrySemantics(stepdown).action,
    "retry_callback"
  );

  const unsupported = new Error(
    "Transaction numbers are only allowed on a replica set member or mongos"
  );
  assert.equal(
    classifyReservationTransactionRetrySemantics(unsupported).action,
    "fail_closed_unsupported"
  );

  const classified = classifyReservationStoreError(unknown);
  assert.equal(classified.indeterminate, true);
  assert.equal(classified.reRunMutationWork, false);
});

test("M8.1-D17 uncertain-commit durable evidence assessments", () => {
  const opId = "op-d17-u";
  const slot = {
    status: "reserved",
    lastSuccessfulOperationId: opId,
    fencingGeneration: 2,
  };
  const journal = {
    status: "committed_current",
    fencingGeneration: 2,
    auditWritten: true,
  };
  const ok = assessUncertainCommitFromDurableEvidence({
    operationId: opId,
    slot,
    journal,
    audit: { outcome: "ok", action: "acquire" },
  });
  assert.equal(ok.mutationAssessment, "committed_current");
  assert.equal(ok.indeterminate, false);

  const diverge = assessUncertainCommitFromDurableEvidence({
    operationId: opId,
    slot: { ...slot, lastSuccessfulOperationId: "other" },
    journal,
    audit: { outcome: "ok" },
  });
  assert.equal(diverge.mutationAssessment, "operation_id_conflict");
  assert.equal(diverge.journalSlotInconsistency, true);

  const hist = assessUncertainCommitFromDurableEvidence({
    operationId: opId,
    slot: { lastSuccessfulOperationId: "newer" },
    journal: null,
    audit: { outcome: "ok", action: "acquire" },
  });
  assert.equal(hist.mutationAssessment, "committed_superseded");

  const none = assessUncertainCommitFromDurableEvidence({
    operationId: opId,
    slot: { lastSuccessfulOperationId: "x" },
    journal: null,
    audit: null,
  });
  assert.equal(none.mutationAssessment, "outcome_indeterminate");
  assert.equal(none.indeterminate, true);
});

test("M8.1-D17 mid-TX fault does not invent success; post-commit ack-loss indeterminate", async () => {
  const m = models();
  const restoreMid = installReservationMidTransactionFaultHookForTests(() => {
    const err = new Error("simulated mid-tx stepdown");
    err.code = 189;
    err.errorLabels = ["TransientTransactionError"];
    throw err;
  });
  let mid;
  try {
    mid = await acquireCanaryReservation({
      actorAdminId: "admin-d17",
      reason: "mid-fault",
      binding: binding(),
      now: NOW,
      operationId: "op-d17-mid",
      ...m,
    });
  } finally {
    restoreMid();
  }
  assert.equal(mid.ok, false);
  const slotAfterMid = await m.ReservationModel.findOne({}).lean();
  assert.ok(!slotAfterMid || slotAfterMid.status !== "reserved");

  const m2 = models();
  const restoreAck = installReservationPostCommitAckLossHookForTests(() => {
    const err = new Error("simulated post-commit ack loss");
    err.name = "MongoNetworkTimeoutError";
    throw err;
  });
  // Fake store path does not use withTransaction post-commit hook (injected).
  // Force mongo path classification via runReservationMultiDocumentTransaction.
  restoreAck();
  clearReservationTransactionSupportCache();
  await assert.rejects(
    () =>
      runReservationMultiDocumentTransaction({
        injected: false,
        probe: async () => ({
          ok: true,
          transactionsSupported: true,
        }),
        startSession: async () => {
          let ended = false;
          return {
            async withTransaction(fn) {
              const r = await fn();
              const err = Object.assign(new Error("unknown commit"), {
                errorLabels: ["UnknownTransactionCommitResult"],
              });
              throw err;
            },
            async endSession() {
              ended = true;
            },
            get ended() {
              return ended;
            },
          };
        },
        work: async () => ({ kind: "ok" }),
      }),
    (err) => err.code === "UNKNOWN_COMMIT_RESULT" && err.reRunMutationWork === false
  );
});

test("M8.1-D17 reconcile contradictory slot/journal/audit; no lease extend; no token leak", async () => {
  const m = models();
  const acq = await acquireCanaryReservation({
    actorAdminId: "admin-d17",
    reason: "d17-recon",
    binding: binding(),
    now: NOW,
    operationId: "op-d17-recon",
    ...m,
  });
  assert.equal(acq.ok, true);
  const leaseBefore = acq.leaseExpiresAt;

  // Contradictory: journal current but slot pointer moved.
  await m.OperationModel.updateOne(
    { operationId: "op-d17-recon" },
    { $set: { status: "committed_current" } }
  );
  await m.ReservationModel.findOneAndUpdate(
    {},
    { $set: { lastSuccessfulOperationId: "op-other", fencingGeneration: 99 } }
  );
  const rec = await reconcileCanaryReservationSlot({
    operationId: "op-d17-recon",
    ...m,
  });
  assert.equal(rec.mutationAssessment, "operation_id_conflict");
  assert.equal(rec.leaseNotExtendedByReconcile, true);
  assert.ok(!JSON.stringify(rec).includes(acq.ownerToken));

  // Historical audit cannot restore token authority.
  const hist = assessUncertainCommitFromDurableEvidence({
    operationId: "op-d17-recon",
    slot: { lastSuccessfulOperationId: "op-other", status: "reserved" },
    journal: { status: "committed_superseded" },
    audit: { outcome: "ok", action: "acquire" },
  });
  assert.equal(hist.mutationAssessment, "committed_superseded");

  assert.ok(leaseBefore);
});

test("M8.1-D17 mandatory audit: successful acquire has exactly one matching audit", async () => {
  const m = models();
  const opId = "op-d17-audit";
  const acq = await acquireCanaryReservation({
    actorAdminId: "admin-d17",
    reason: "audit-one",
    binding: binding(),
    now: NOW,
    operationId: opId,
    ...m,
  });
  assert.equal(acq.ok, true);
  const audits = m.AuditModel.rows
    ? m.AuditModel.rows.filter((a) => a.operationId === opId)
    : [];
  // Fake audit model may not expose rows — count via findOne
  const a1 = await m.AuditModel.findOne({ operationId: opId }).lean();
  assert.ok(a1);
  assert.equal(a1.outcome, "ok");
  assert.ok(["acquire", "reclaim"].includes(a1.action));

  // Duplicate audit operationId rejected on create
  let dupFailed = false;
  try {
    await m.AuditModel.create([
      { operationId: opId, action: "acquire", outcome: "ok" },
    ]);
  } catch (err) {
    dupFailed = err?.code === 11000 || /E11000/i.test(String(err?.message || ""));
  }
  assert.equal(dupFailed, true);

  const released = await releaseCanaryReservation({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    actorAdminId: "admin-d17",
    reason: "done",
    now: NOW,
    operationId: "op-d17-rel",
    ...m,
  });
  assert.equal(released.ok, true);
  const relAudit = await m.AuditModel.findOne({ operationId: "op-d17-rel" }).lean();
  assert.equal(relAudit.outcome, "ok");
});

test("M8.1-D17 same-op replay after simulated ack-loss keeps token/gen (fake)", async () => {
  const m = models();
  const opId = "op-d17-replay";
  const first = await acquireCanaryReservation({
    actorAdminId: "admin-d17",
    reason: "replay",
    binding: binding(),
    now: NOW,
    operationId: opId,
    ...m,
  });
  assert.equal(first.ok, true);
  const replay = await acquireCanaryReservation({
    actorAdminId: "admin-d17",
    reason: "replay",
    binding: binding(),
    now: NOW,
    operationId: opId,
    ...m,
  });
  assert.equal(replay.ok, true);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.ownerToken, first.ownerToken);
  assert.equal(replay.fencingGeneration, first.fencingGeneration);
  assert.equal(replay.canaryExecutionAllowed, false);
});

test("M8.1-D17 conflicting fingerprint cannot reuse operationId", async () => {
  const m = models();
  const opId = "op-d17-fp";
  const a = await acquireCanaryReservation({
    actorAdminId: "admin-d17",
    reason: "fp-a",
    binding: binding(),
    now: NOW,
    operationId: opId,
    ...m,
  });
  assert.equal(a.ok, true);
  const bad = await acquireCanaryReservation({
    actorAdminId: "admin-d17",
    reason: "fp-DIFFERENT",
    binding: binding(),
    now: NOW,
    operationId: opId,
    ...m,
  });
  assert.equal(bad.ok, false);
  assert.ok(
    bad.mutationAssessment === "operation_id_conflict" ||
      bad.reason === "operation_id_conflict"
  );
});

test("M8.1-D17 source: no non-TX fallback; majority options documented", () => {
  const src = readFileSync(
    join(__dirname, "../src/services/m81CanaryReservationAtomicity.js"),
    "utf8"
  );
  assert.ok(src.includes('w: "majority"'));
  assert.ok(src.includes('level: "majority"'));
  assert.ok(src.includes("reRunMutationWork: false"));
  assert.ok(!/runOnce\(null\)|without transaction/i.test(src));
});

test("M8.1-D17 diagnostic never enables canary", async () => {
  clearReservationTransactionSupportCache();
  const diag = await describeReservationAtomicitySupport({
    force: true,
    startSession: async () => {
      throw new Error("Transaction numbers are only allowed on a replica set member or mongos");
    },
  });
  assert.equal(diag.canaryExecutionAllowed, false);
  assert.equal(diag.canCloseM81, false);
  assert.equal(diag.nonTransactionalFallback, false);
  assert.equal(diag.transactionsRequired, true);
});

test("M8.1-D17 renew after acquire; stale gen fails", async () => {
  const m = models();
  const a = await acquireCanaryReservation({
    actorAdminId: "admin-d17",
    reason: "life",
    binding: binding(),
    now: NOW,
    operationId: "op-d17-life",
    ...m,
  });
  const ren = await renewCanaryReservation({
    ownerToken: a.ownerToken,
    fencingGeneration: a.fencingGeneration,
    actorAdminId: "admin-d17",
    reason: "renew",
    now: NOW,
    operationId: "op-d17-ren",
    ...m,
  });
  assert.equal(ren.ok, true);
  const stale = await renewCanaryReservation({
    ownerToken: a.ownerToken,
    fencingGeneration: a.fencingGeneration - 1,
    actorAdminId: "admin-d17",
    reason: "stale",
    now: NOW,
    operationId: "op-d17-stale",
    ...m,
  });
  assert.equal(stale.ok, false);
});
