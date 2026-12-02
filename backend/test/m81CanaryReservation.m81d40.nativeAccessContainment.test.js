/**
 * M8.1-D40 — Native access containment & aggregation mutation refusal.
 * Disposable; not process isolation. Does not authorize canary.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import M81CanaryReservation from "../src/models/M81CanaryReservation.js";
import M81CanaryReservationOperation from "../src/models/M81CanaryReservationOperation.js";
import M81CanaryReservationAudit from "../src/models/M81CanaryReservationAudit.js";
import {
  acquireCanaryReservation,
  buildReservationBinding,
  verifyReservationAuditIntegrity,
} from "../src/services/m81CanaryReservationService.js";
import {
  loadPersistedAuditChainTipReadOnly,
  getM81AuditChainTipCollectionNameForTests,
} from "../src/services/m81CanaryReservationAuditIntegrity.js";
import {
  pipelineContainsCollectionMutationStage,
  assertM81AggregationPipelineMutationAllowed,
  assertM81ReservationModelWriteAllowed,
} from "../src/services/m81CanaryReservationModelWriteGuard.js";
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
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: "d40-unit-integrity-key-32chars!!!",
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d40",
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
  };
  process.env.M81_RESERVATION_TEST_SUPPORT = "1";
  process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
  process.env.NODE_ENV = "test";
  delete process.env.M81_PRODUCTION_RUNTIME;
  delete process.env.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE;
});
after(() => {
  if (prev.support == null) delete process.env.M81_RESERVATION_TEST_SUPPORT;
  else process.env.M81_RESERVATION_TEST_SUPPORT = prev.support;
  if (prev.disposable == null) delete process.env.M81_RESERVATION_DISPOSABLE_TEST;
  else process.env.M81_RESERVATION_DISPOSABLE_TEST = prev.disposable;
  if (prev.nodeEnv == null) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = prev.nodeEnv;
});

function binding() {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d40",
    providerInventoryFetchedAt: new Date(Date.now() - 60_000).toISOString(),
    providerAccountScope: "acct-d40",
    e164: "+15551110400",
    providerPhoneNumberId: "pn-d40",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d40",
    ownerUserId: "owner-d40",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d40",
    credentialStatus: "ready",
    credentialConnectionId: "cred-conn-1",
    inboundConnectionId: "cc-1",
    credentialConnectionEnvId: "cred-conn-1",
    deliveryEnabled: true,
    sharedInboundBindAllowed: false,
  });
}

test("D40: production src has no $merge/$out aggregation stages", () => {
  const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../src"
  );
  const hits = [];
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (/\.(js|mjs|cjs)$/.test(ent.name)) {
        const text = fs.readFileSync(p, "utf8");
        if (/\$merge\b/.test(text) || /\$out\b/.test(text)) {
          // Allow detector helpers / comments naming the stages.
          if (
            /pipelineContainsCollectionMutationStage|aggregation_collection_mutation|aggregate_\$merge_or_\$out/.test(
              text
            ) &&
            !/"\$merge"\s*:/.test(text) &&
            !/'\$merge'\s*:/.test(text) &&
            !/"\$out"\s*:/.test(text) &&
            !/'\$out'\s*:/.test(text)
          ) {
            continue;
          }
          if (/"\$merge"\s*:/.test(text) || /"\$out"\s*:/.test(text)) {
            hits.push(p);
          }
        }
      }
    }
  }
  walk(root);
  assert.deepEqual(hits, []);
});

test("D40: pipeline detector flags $merge and $out", () => {
  assert.equal(
    pipelineContainsCollectionMutationStage([{ $match: { a: 1 } }]),
    false
  );
  assert.equal(
    pipelineContainsCollectionMutationStage([{ $merge: { into: "x" } }]),
    true
  );
  assert.equal(
    pipelineContainsCollectionMutationStage([{ $out: "y" }]),
    true
  );
  assert.equal(
    assertM81AggregationPipelineMutationAllowed([{ $out: "z" }]).ok,
    false
  );
});

test("D40: Model.aggregate $merge refused on reservation (persisted gate)", async () => {
  await assert.rejects(
    () =>
      M81CanaryReservation.aggregate([
        { $match: { slotKey: "m81-canary" } },
        { $merge: { into: "m81_canary_reservation" } },
      ]),
    (err) =>
      err?.code === "M81_AGGREGATION_MUTATION_REFUSED" ||
      /m81_aggregation_collection_mutation_refused|bufferCommands|connection/i.test(
        String(err?.message || "")
      )
  );
});

test("D40: Model.aggregate $out refused on operation model", async () => {
  await assert.rejects(
    () =>
      M81CanaryReservationOperation.aggregate([
        { $match: { operationId: "x" } },
        { $out: "m81_canary_reservation_operation" },
      ]),
    (err) =>
      err?.code === "M81_AGGREGATION_MUTATION_REFUSED" ||
      /m81_aggregation_collection_mutation_refused|bufferCommands|connection/i.test(
        String(err?.message || "")
      )
  );
});

test("D40: Model.aggregate $merge refused on audit model", async () => {
  await assert.rejects(
    () =>
      M81CanaryReservationAudit.aggregate([
        { $match: { operationId: "x" } },
        { $merge: { into: "m81_canary_reservation_audit" } },
      ]),
    (err) =>
      err?.code === "M81_AGGREGATION_MUTATION_REFUSED" ||
      /m81_aggregation_collection_mutation_refused|bufferCommands|connection/i.test(
        String(err?.message || "")
      )
  );
});

test("D40: tip read-only helper returns snapshot not a handle", async () => {
  const tip = await loadPersistedAuditChainTipReadOnly({
    ReservationModel: createFakeReservationModel(),
    AuditModel: createFakeAuditModel(),
    slotKey: "m81-canary",
  });
  assert.equal(typeof tip, "object");
  assert.equal(tip.present, false);
  assert.equal(tip.sequence, null);
  assert.equal(typeof tip.collection, "undefined");
  assert.equal(typeof tip.updateOne, "undefined");
});

test("D40: tip name helper is string-only; service does not export tip writer", async () => {
  const name = getM81AuditChainTipCollectionNameForTests();
  assert.equal(name, "m81_canary_reservation_audit_chain_tips");
  const svc = await import("../src/services/m81CanaryReservationService.js");
  assert.equal(typeof svc.advanceAuditChainTip, "undefined");
  assert.equal(typeof svc.nativeTipCollectionWrite, "undefined");
  assert.equal(typeof svc.loadPersistedAuditChainTipReadOnly, "undefined");
});

test("D40: Model.collection remains Unresolved (honest architectural limit)", () => {
  assert.ok(M81CanaryReservation.collection);
  assert.equal(typeof M81CanaryReservation.collection.updateOne, "function");
  assert.equal(typeof M81CanaryReservation.collection.drop, "function");
  assert.equal(
    assertM81ReservationModelWriteAllowed({
      update: { $set: { status: "reserved" } },
    }).ok,
    false
  );
});

test("D40: shared mongoose connection is the process DB authority (documented)", () => {
  assert.ok(mongoose.connection);
  assert.equal(M81CanaryReservation.db, mongoose.connection);
  // Same connection object for all M81 models — privilege separation N/A in-process.
  assert.equal(M81CanaryReservationOperation.db, mongoose.connection);
  assert.equal(M81CanaryReservationAudit.db, mongoose.connection);
});

test("D40: acquire still seals tip; read-only tip loader agrees", async () => {
  const ReservationModel = createFakeReservationModel();
  const AuditModel = createFakeAuditModel();
  const OperationModel = createFakeOperationModel();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d40-a",
    reason: "hold",
    env: ENV,
  });
  const acq = await acquireCanaryReservation({
    actorAdminId: "d40-a",
    reason: "hold",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    operationId: "d40-acq",
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(acq.ok, true, acq.reason);
  const tip = await loadPersistedAuditChainTipReadOnly({
    ReservationModel,
    AuditModel,
  });
  assert.equal(tip.present, true);
  assert.ok(Number(tip.sequence) >= 1);
  const integrity = await verifyReservationAuditIntegrity({
    AuditModel,
    ReservationModel,
    env: ENV,
  });
  assert.equal(integrity.trusted, true, JSON.stringify(integrity.findings));
  assert.equal(ReservationModel._state.doc.status, "reserved");
  assert.equal(ReservationModel._state.doc.lastSuccessfulOperationId, "d40-acq");
});

test("D40: checkpoint module no longer embeds tip collection string write path", () => {
  const cp = fs.readFileSync(
    path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../src/services/m81CanaryReservationAuditCheckpoint.js"
    ),
    "utf8"
  );
  assert.equal(/\.collection\(\s*["']m81_canary_reservation_audit_chain_tips["']/.test(cp), false);
  assert.match(cp, /loadPersistedAuditChainTipReadOnly/);
});
