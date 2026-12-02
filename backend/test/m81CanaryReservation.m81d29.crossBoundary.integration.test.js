/**
 * M8.1-D29: Cross-boundary concurrency / contradiction stress on disposable RS.
 *
 * Opt-in via D17 runner or:
 *   M81_D29_RESERVATION_INTEGRATION=1 M81_D17_MONGODB_URI=... M81_D17_MULTI_NODE=1 \
 *     node --test test/m81CanaryReservation.m81d29.crossBoundary.integration.test.js
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import mongoose from "mongoose";
import M81CanaryReservation from "../src/models/M81CanaryReservation.js";
import M81CanaryReservationOperation from "../src/models/M81CanaryReservationOperation.js";
import M81CanaryReservationAudit from "../src/models/M81CanaryReservationAudit.js";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  releaseCanaryReservation,
  buildReservationBinding,
  verifyReservationAuditIntegrity,
  finalizeReservationOutcome,
  M81_RESERVATION_OUTCOME_CLASS,
} from "../src/services/m81CanaryReservationService.js";
import { mintTestHarnessMutationAuthority } from "../src/services/m81CanaryReservationMutationAuthority.testMint.js";
import { ensureAuditChainTipIndexes } from "../src/services/m81CanaryReservationAuditIntegrity.js";
import { clearReservationTransactionSupportCache } from "../src/services/m81CanaryReservationAtomicity.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const URI = String(
  process.env.M81_D29_MONGODB_URI ||
    process.env.M81_D17_MONGODB_URI ||
    process.env.M81_D281_MONGODB_URI ||
    ""
).trim();
const ENABLED =
  (String(process.env.M81_D29_RESERVATION_INTEGRATION || "") === "1" ||
    String(process.env.M81_D17_RESERVATION_INTEGRATION || "") === "1") &&
  Boolean(URI) &&
  String(process.env.M81_D29_ENABLED || "1") === "1";
const MULTI_NODE = String(process.env.M81_D17_MULTI_NODE || "") === "1";
const WORKERS = Math.max(8, Number(process.env.M81_D29_WORKER_COUNT || 8) || 8);
const ITERATIONS = Math.max(
  20,
  Number(process.env.M81_D29_STRESS_ITERS || 20) || 20
);

const INTEGRITY_KEY =
  process.env.M81_RESERVATION_AUDIT_INTEGRITY_KEY ||
  "d29-disposable-integrity-key-32c!";

const ENV = {
  NODE_ENV: "test",
  M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: INTEGRITY_KEY,
  M81_RESERVATION_TEST_SUPPORT: "1",
  M81_RESERVATION_DISPOSABLE_TEST: "1",
  M81_CANARY_RESERVATION_LEASE_MS: String(120 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(30 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d29",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d29",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-d29",
    e164: "+15551110299",
    providerPhoneNumberId: "pn-d29",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d29",
    ownerUserId: "owner-d29",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d29",
    credentialStatus: "ready",
    credentialConnectionId: "cred-conn-1",
    inboundConnectionId: "cc-1",
    credentialConnectionEnvId: "cred-conn-1",
    deliveryEnabled: true,
    sharedInboundBindAllowed: false,
    ...overrides,
  });
}

function assertLocalDisposableUri(uri) {
  const id = describeMongoUriIdentity(uri);
  assert.ok(
    /127\.0\.0\.1|localhost/i.test(String(id.hostRedacted || uri)),
    "D29 requires disposable local Mongo URI"
  );
  assert.notEqual(id.scheme, "mongodb+srv");
}

async function wipeSlot() {
  await M81CanaryReservation.deleteMany({});
  await M81CanaryReservationOperation.deleteMany({});
  await M81CanaryReservationAudit.deleteMany({});
}

async function mint(actor, reason) {
  const m = mintTestHarnessMutationAuthority({
    env: ENV,
    actorAdminId: actor,
    reason,
  });
  assert.equal(m.ok, true, m.reason);
  return m.authority;
}

function runStressWorker(workerId, payload) {
  return new Promise((resolve, reject) => {
    const workerPath = join(__dirname, "helpers", "m81d29StressWorker.mjs");
    const child = fork(workerPath, [JSON.stringify({ ...payload, workerId })], {
      env: {
        ...process.env,
        NODE_ENV: "test",
        M81_RESERVATION_TEST_SUPPORT: "1",
        M81_RESERVATION_DISPOSABLE_TEST: "1",
        M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
        M81_RESERVATION_AUDIT_INTEGRITY_KEY: INTEGRITY_KEY,
      },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    let settled = false;
    child.on("message", (msg) => {
      if (settled) return;
      settled = true;
      resolve(msg);
    });
    child.on("exit", (code) => {
      if (settled) return;
      settled = true;
      if (code !== 0) reject(new Error(`worker_exit_${code}`));
      else reject(new Error("worker_exited_without_message"));
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

test(
  "D29 integration: gates + multi-worker renew/release/reclaim contention",
  { skip: !ENABLED },
  async (t) => {
    assertLocalDisposableUri(URI);
    clearReservationTransactionSupportCache();
    await mongoose.connect(URI, {
      dbName: process.env.M81_D17_DATABASE || undefined,
    });
    await ensureAuditChainTipIndexes(mongoose.connection.db);

    t.after(async () => {
      await mongoose.disconnect().catch(() => {});
    });

    await wipeSlot();

    const authority = await mint("admin-d29-seed", "d29_seed");
    const seed = await acquireCanaryReservation({
      env: ENV,
      actorAdminId: "admin-d29-seed",
      reason: "d29_seed",
      mutationAuthority: authority,
      binding: binding(),
      ReservationModel: M81CanaryReservation,
      AuditModel: M81CanaryReservationAudit,
      OperationModel: M81CanaryReservationOperation,
    });
    assert.equal(seed.ok, true, seed.reason);
    assert.equal(
      seed.outcomeClass,
      M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED
    );

    const opId = `op-d29-conflict-${Date.now()}`;
    const authA = await mint("admin-d29-a", "d29_same_op");
    const authB = await mint("admin-d29-b", "d29_same_op");
    await wipeSlot();
    const first = await acquireCanaryReservation({
      env: ENV,
      actorAdminId: "admin-d29-a",
      reason: "d29_same_op",
      mutationAuthority: authA,
      binding: binding(),
      operationId: opId,
      ReservationModel: M81CanaryReservation,
      AuditModel: M81CanaryReservationAudit,
      OperationModel: M81CanaryReservationOperation,
    });
    assert.equal(first.ok, true, first.reason);
    const conflict = await acquireCanaryReservation({
      env: ENV,
      actorAdminId: "admin-d29-b",
      reason: "d29_same_op",
      mutationAuthority: authB,
      binding: binding(),
      operationId: opId,
      ReservationModel: M81CanaryReservation,
      AuditModel: M81CanaryReservationAudit,
      OperationModel: M81CanaryReservationOperation,
    });
    assert.equal(conflict.ok, false);
    assert.match(
      String(conflict.reason || ""),
      /operation|conflict|idempoten|fingerprint|actor/i
    );
    const finalizedConflict = finalizeReservationOutcome(conflict);
    assert.notEqual(
      finalizedConflict.outcomeClass,
      M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED
    );

    await wipeSlot();
    const holderAuth = await mint("admin-d29-holder", "d29_hold");
    const held = await acquireCanaryReservation({
      env: ENV,
      actorAdminId: "admin-d29-holder",
      reason: "d29_hold",
      mutationAuthority: holderAuth,
      binding: binding(),
      ReservationModel: M81CanaryReservation,
      AuditModel: M81CanaryReservationAudit,
      OperationModel: M81CanaryReservationOperation,
    });
    assert.equal(held.ok, true, held.reason);

    const metrics = {
      renewOk: 0,
      renewFail: 0,
      releaseOk: 0,
      releaseFail: 0,
      reconcileOk: 0,
      invalidateFail: 0,
      conflictsObserved: 0,
    };

    const results = await Promise.all(
      Array.from({ length: WORKERS }, (_, i) =>
        runStressWorker(i, {
          uri: URI,
          dbName: process.env.M81_D17_DATABASE || undefined,
          multiNode: MULTI_NODE,
          iterations: ITERATIONS,
          ownerToken: held.ownerToken,
          fencingGeneration: held.fencingGeneration,
          env: ENV,
        })
      )
    );
    for (const r of results) {
      metrics.renewOk += r.renewOk || 0;
      metrics.renewFail += r.renewFail || 0;
      metrics.releaseOk += r.releaseOk || 0;
      metrics.releaseFail += r.releaseFail || 0;
      metrics.reconcileOk += r.reconcileOk || 0;
      metrics.invalidateFail += r.invalidateFail || 0;
      metrics.conflictsObserved += r.conflictsObserved || 0;
    }

    console.log(
      JSON.stringify({
        d29StressMetrics: metrics,
        workers: WORKERS,
        iterations: ITERATIONS,
        multiNode: MULTI_NODE,
      })
    );
    assert.ok(
      metrics.conflictsObserved > 0 ||
        metrics.releaseOk + metrics.renewFail > 0,
      "D29 must exercise contention"
    );
    assert.ok(metrics.reconcileOk > 0, "reconcile path must run under contention");

    const integrity = await verifyReservationAuditIntegrity({
      env: ENV,
      AuditModel: M81CanaryReservationAudit,
    });
    assert.equal(integrity.ok, true, JSON.stringify(integrity));

    await wipeSlot();
    const a1 = await mint("stale-a", "stale");
    const a2 = await mint("stale-b", "stale");
    const firstHold = await acquireCanaryReservation({
      env: ENV,
      actorAdminId: "stale-a",
      reason: "stale",
      mutationAuthority: a1,
      binding: binding(),
      ReservationModel: M81CanaryReservation,
      AuditModel: M81CanaryReservationAudit,
      OperationModel: M81CanaryReservationOperation,
    });
    assert.equal(firstHold.ok, true, firstHold.reason);
    const released = await releaseCanaryReservation({
      env: ENV,
      actorAdminId: "stale-a",
      reason: "stale_release",
      mutationAuthority: a1,
      ownerToken: firstHold.ownerToken,
      fencingGeneration: firstHold.fencingGeneration,
      ReservationModel: M81CanaryReservation,
      AuditModel: M81CanaryReservationAudit,
      OperationModel: M81CanaryReservationOperation,
    });
    assert.equal(released.ok, true, released.reason);
    const reclaim = await acquireCanaryReservation({
      env: ENV,
      actorAdminId: "stale-b",
      reason: "stale",
      mutationAuthority: a2,
      binding: binding(),
      ReservationModel: M81CanaryReservation,
      AuditModel: M81CanaryReservationAudit,
      OperationModel: M81CanaryReservationOperation,
    });
    assert.equal(reclaim.ok, true, reclaim.reason);
    assert.ok(reclaim.fencingGeneration > firstHold.fencingGeneration);
    const staleRenew = await renewCanaryReservation({
      env: ENV,
      actorAdminId: "stale-a",
      reason: "stale_renew",
      mutationAuthority: a1,
      ownerToken: firstHold.ownerToken,
      fencingGeneration: firstHold.fencingGeneration,
      ReservationModel: M81CanaryReservation,
      AuditModel: M81CanaryReservationAudit,
      OperationModel: M81CanaryReservationOperation,
    });
    assert.equal(staleRenew.ok, false);
  }
);
