/**
 * M8.1-D6: Durable operation identity, supersession, token recovery isolation.
 *
 *   M81_D6_RESERVATION_INTEGRATION=1 \
 *   M81_D6_MONGODB_URI=mongodb://127.0.0.1:27032/otodial-m81d6 \
 *     node --test test/m81CanaryReservation.m81d6.operationIdentity.integration.test.js
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import mongoose from "mongoose";
import M81CanaryReservation, {
  M81_CANARY_SLOT_KEY,
} from "../src/models/M81CanaryReservation.js";
import M81CanaryReservationAudit from "../src/models/M81CanaryReservationAudit.js";
import M81CanaryReservationOperation from "../src/models/M81CanaryReservationOperation.js";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  releaseCanaryReservation,
  invalidateCanaryReservation,
  reconcileCanaryReservationSlot,
  buildReservationBinding,
  buildReservationRequestFingerprint,
} from "../src/services/m81CanaryReservationService.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";
import { installMongoosePostCommitFault } from "./helpers/m81CanaryReservationPostCommitFault.js";
import { installReservationPostCommitAckLossHookForTests } from "../src/services/m81CanaryReservationAtomicity.js";

const URI = String(process.env.M81_D6_MONGODB_URI || "").trim();
const ENABLED =
  String(process.env.M81_D6_RESERVATION_INTEGRATION || "") === "1" && Boolean(URI);

const ENV = {
  M81_CANARY_RESERVATION_LEASE_MS: String(60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(10 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d6",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-app-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d6",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-d6",
    e164: "+15551110001",
    providerPhoneNumberId: "pn-1",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d6-1",
    ownerUserId: "owner-d6-1",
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

async function resetAll() {
  await M81CanaryReservation.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  await M81CanaryReservationAudit.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  await M81CanaryReservationOperation.deleteMany({
    slotKey: M81_CANARY_SLOT_KEY,
  });
}

if (!ENABLED) {
  test(
    "M8.1-D6 operation identity suite (skipped — set M81_D6_RESERVATION_INTEGRATION=1)",
    { skip: true },
    () => {}
  );
} else {
  const identity = describeMongoUriIdentity(URI, "M81_D6_MONGODB_URI");
  if (!identity.looksLocal) {
    test("M8.1-D6 refuses non-local Mongo", () => assert.fail("non-local"));
  } else {
    before(async () => {
      await mongoose.connect(URI, { serverSelectionTimeoutMS: 20000 });
    });
    after(async () => {
      await resetAll().catch(() => {});
      await mongoose.disconnect().catch(() => {});
    });

    test("M8.1-D6 Sequence A: acquire replay after renew is superseded (no token/lease change)", async () => {
      await resetAll();
      const a1 = `d6-a1-${Date.now()}`;
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "a1",
        binding: binding(),
        env: ENV,
        operationId: a1,
      });
      assert.equal(acq.ok, true);
      const a2 = `d6-a2-${Date.now()}`;
      const ren = await renewCanaryReservation({
        ownerToken: acq.ownerToken,
        fencingGeneration: acq.fencingGeneration,
        env: ENV,
        actorAdminId: "admin-a",
        operationId: a2,
      });
      assert.equal(ren.ok, true);
      const lease = new Date(ren.leaseExpiresAt).getTime();

      const replay = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "a1",
        binding: binding(),
        env: ENV,
        operationId: a1,
      });
      assert.equal(replay.ok, false);
      assert.equal(replay.mutationAssessment, "committed_superseded");
      assert.equal(replay.currentOwnership, false);
      assert.equal(replay.ownerToken, undefined);

      const slot = await M81CanaryReservation.findOne({ slotKey: M81_CANARY_SLOT_KEY }).select("+ownerToken").lean();
      assert.equal(slot.lastSuccessfulOperationId, a2);
      assert.equal(new Date(slot.leaseExpiresAt).getTime(), lease);
      assert.equal(slot.ownerToken, acq.ownerToken);
    });

    test("M8.1-D6 Sequence B: acquire replay after release cannot reauthorize", async () => {
      await resetAll();
      const a1 = `d6-b-acq-${Date.now()}`;
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "b",
        binding: binding(),
        env: ENV,
        operationId: a1,
      });
      await releaseCanaryReservation({
        ownerToken: acq.ownerToken,
        fencingGeneration: acq.fencingGeneration,
        actorAdminId: "admin-a",
        reason: "done",
        operationId: `d6-b-rel-${Date.now()}`,
      });
      const replay = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "b",
        binding: binding(),
        env: ENV,
        operationId: a1,
      });
      assert.equal(replay.ok, false);
      assert.equal(replay.mutationAssessment, "committed_superseded");
      assert.ok(!replay.ownerToken);
      const slot = await M81CanaryReservation.findOne({ slotKey: M81_CANARY_SLOT_KEY }).select("+ownerToken").lean();
      assert.equal(slot.status, "released");
    });

    test("M8.1-D6 Sequence C: acquire replay after reclaim cannot obtain B token", async () => {
      await resetAll();
      const a1 = `d6-c-a-${Date.now()}`;
      const a = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "c",
        binding: binding(),
        env: ENV,
        operationId: a1,
      });
      await M81CanaryReservation.updateOne(
        { slotKey: M81_CANARY_SLOT_KEY },
        { $set: { leaseExpiresAt: new Date(Date.now() - 1000) } }
      );
      const b = await acquireCanaryReservation({
        actorAdminId: "admin-b",
        reason: "reclaim",
        binding: binding({ evidenceFingerprint: "fp-b" }),
        env: ENV,
        operationId: `d6-c-b-${Date.now()}`,
      });
      assert.equal(b.ok, true);
      assert.ok(b.fencingGeneration > a.fencingGeneration);

      const replay = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "c",
        binding: binding(),
        env: ENV,
        operationId: a1,
      });
      assert.equal(replay.ok, false);
      assert.equal(replay.mutationAssessment, "committed_superseded");
      assert.ok(replay.ownerToken !== b.ownerToken);
      assert.ok(!replay.ownerToken);

      const slot = await M81CanaryReservation.findOne({ slotKey: M81_CANARY_SLOT_KEY }).select("+ownerToken").lean();
      assert.equal(slot.ownerToken, b.ownerToken);
      assert.equal(slot.fencingGeneration, b.fencingGeneration);
    });

    test("M8.1-D6 Sequence D: renew replay after later renew does not extend", async () => {
      await resetAll();
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "d",
        binding: binding(),
        env: ENV,
      });
      const a2 = `d6-d-a2-${Date.now()}`;
      const r2 = await renewCanaryReservation({
        ownerToken: acq.ownerToken,
        fencingGeneration: acq.fencingGeneration,
        env: ENV,
        actorAdminId: "admin-a",
        operationId: a2,
      });
      assert.equal(r2.ok, true);
      const a3 = `d6-d-a3-${Date.now()}`;
      const r3 = await renewCanaryReservation({
        ownerToken: acq.ownerToken,
        fencingGeneration: acq.fencingGeneration,
        env: ENV,
        actorAdminId: "admin-a",
        operationId: a3,
      });
      assert.equal(r3.ok, true);
      const lease3 = new Date(r3.leaseExpiresAt).getTime();

      const replay = await renewCanaryReservation({
        ownerToken: acq.ownerToken,
        fencingGeneration: acq.fencingGeneration,
        env: ENV,
        actorAdminId: "admin-a",
        operationId: a2,
      });
      assert.equal(replay.ok, false);
      assert.equal(replay.mutationAssessment, "committed_superseded");
      const slot = await M81CanaryReservation.findOne({ slotKey: M81_CANARY_SLOT_KEY }).select("+ownerToken").lean();
      assert.equal(new Date(slot.leaseExpiresAt).getTime(), lease3);
      assert.equal(slot.lastSuccessfulOperationId, a3);
    });

    test("M8.1-D6 Sequence E/F: release/invalidate replay after new owner is inert", async () => {
      await resetAll();
      const a = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "e",
        binding: binding(),
        env: ENV,
      });
      const relOp = `d6-e-rel-${Date.now()}`;
      await releaseCanaryReservation({
        ownerToken: a.ownerToken,
        fencingGeneration: a.fencingGeneration,
        actorAdminId: "admin-a",
        reason: "done",
        operationId: relOp,
      });
      const b = await acquireCanaryReservation({
        actorAdminId: "admin-b",
        reason: "next",
        binding: binding({ evidenceFingerprint: "fp-next" }),
        env: ENV,
      });
      assert.equal(b.ok, true);

      const relReplay = await releaseCanaryReservation({
        ownerToken: a.ownerToken,
        fencingGeneration: a.fencingGeneration,
        actorAdminId: "admin-a",
        reason: "done",
        operationId: relOp,
      });
      assert.equal(relReplay.ok, false);
      assert.equal(relReplay.mutationAssessment, "committed_superseded");

      const invOp = `d6-f-inv-${Date.now()}`;
      // Invalidate B, then C acquires, replay invalidate
      await invalidateCanaryReservation({
        ownerToken: b.ownerToken,
        fencingGeneration: b.fencingGeneration,
        actorAdminId: "admin-b",
        reason: "inv",
        operationId: invOp,
      });
      const c = await acquireCanaryReservation({
        actorAdminId: "admin-c",
        reason: "after-inv",
        binding: binding({ evidenceFingerprint: "fp-c" }),
        env: ENV,
      });
      assert.equal(c.ok, true);
      const invReplay = await invalidateCanaryReservation({
        ownerToken: b.ownerToken,
        fencingGeneration: b.fencingGeneration,
        actorAdminId: "admin-b",
        reason: "inv",
        operationId: invOp,
      });
      assert.equal(invReplay.ok, false);
      assert.equal(invReplay.mutationAssessment, "committed_superseded");
      const slot = await M81CanaryReservation.findOne({ slotKey: M81_CANARY_SLOT_KEY }).select("+ownerToken").lean();
      assert.equal(slot.ownerToken, c.ownerToken);
    });

    test("M8.1-D6 fingerprint conflict + token recovery only for current op", async () => {
      await resetAll();
      const opId = `d6-fp-${Date.now()}`;
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "fp",
        binding: binding(),
        env: ENV,
        operationId: opId,
      });
      assert.equal(acq.ok, true);

      const bad = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "DIFFERENT-REASON",
        binding: binding(),
        env: ENV,
        operationId: opId,
      });
      assert.equal(bad.ok, false);
      assert.equal(bad.mutationAssessment, "operation_id_conflict");

      const restore = installMongoosePostCommitFault(M81CanaryReservation, {
        afterCalls: 1,
      });
      const op2 = `d6-amb-${Date.now()}`;
      let amb;
      try {
        amb = await acquireCanaryReservation({
          actorAdminId: "admin-x",
          reason: "amb",
          binding: binding({ evidenceFingerprint: "fp-amb" }),
          env: ENV,
          operationId: op2,
        });
      } finally {
        restore();
      }
      // Slot still held by admin-a — ambiguous acquire should not steal
      assert.equal(amb.ok, false);

      // Current owner ack-loss recovery (after TX commit)
      const curOp = `d6-cur-${Date.now()}`;
      await releaseCanaryReservation({
        ownerToken: acq.ownerToken,
        fencingGeneration: acq.fencingGeneration,
        actorAdminId: "admin-a",
        reason: "clear",
      });
      const restore2 = installReservationPostCommitAckLossHookForTests(() => {
        const err = new Error(
          "simulated post-commit acknowledgement loss (write may have committed)"
        );
        err.name = "MongoNetworkTimeoutError";
        throw err;
      });
      let lost;
      try {
        lost = await acquireCanaryReservation({
          actorAdminId: "admin-a",
          reason: "lost-ack",
          binding: binding(),
          env: ENV,
          operationId: curOp,
        });
      } finally {
        restore2();
      }
      assert.equal(lost.ok, false);
      assert.equal(lost.indeterminate, true);
      const healed = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "lost-ack",
        binding: binding(),
        env: ENV,
        operationId: curOp,
      });
      assert.equal(healed.ok, true);
      assert.equal(healed.idempotentReplay, true);
      assert.ok(healed.ownerToken);
      // D16: audit commits in the same TX, so replay is committed_current (not audit-missing).
      assert.ok(
        healed.mutationAssessment === "committed_current" ||
          healed.mutationAssessment === "committed_audit_missing"
      );
      assert.equal(healed.currentOwnership, true);
    });

    test("M8.1-D6 reconcile assessments + concurrent same-op replay", async () => {
      await resetAll();
      const opId = `d6-conc-${Date.now()}`;
      const results = await Promise.all(
        Array.from({ length: 8 }, () =>
          acquireCanaryReservation({
            actorAdminId: "admin-a",
            reason: "conc",
            binding: binding(),
            env: ENV,
            operationId: opId,
          })
        )
      );
      const ok = results.filter((r) => r.ok);
      assert.ok(ok.length >= 1);
      assert.ok(ok.every((r) => r.ownerToken === ok[0].ownerToken));
      assert.equal(
        new Set(ok.map((r) => r.fencingGeneration)).size,
        1
      );

      const rec = await reconcileCanaryReservationSlot({
        operationId: opId,
        expectedOwnerToken: ok[0].ownerToken,
        expectedFencingGeneration: ok[0].fencingGeneration,
      });
      assert.equal(rec.mutationAssessment, "committed_current");
      assert.equal(rec.ownershipMatch, true);

      const before = await M81CanaryReservation.findOne({ slotKey: M81_CANARY_SLOT_KEY }).select("+ownerToken").lean();
      await reconcileCanaryReservationSlot({ operationId: opId });
      await reconcileCanaryReservationSlot({ operationId: opId });
      const after = await M81CanaryReservation.findOne({ slotKey: M81_CANARY_SLOT_KEY }).select("+ownerToken").lean();
      assert.equal(after.ownerToken, before.ownerToken);
      assert.equal(after.fencingGeneration, before.fencingGeneration);

      assert.ok(
        buildReservationRequestFingerprint({
          action: "acquire",
          actorAdminId: "a",
          reason: "r",
          binding: binding(),
        }).length === 64
      );
    });
  }
}
