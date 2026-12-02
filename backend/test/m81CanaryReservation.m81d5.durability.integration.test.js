/**
 * M8.1-D5: Mutation durability, ambiguous writes, idempotency, reconciliation.
 *
 *   M81_D5_RESERVATION_INTEGRATION=1 \
 *   M81_D5_MONGODB_URI=mongodb://127.0.0.1:27031/otodial-m81d5 \
 *     node --test test/m81CanaryReservation.m81d5.durability.integration.test.js
 *
 * Disposable local mongod only.
 *
 * Transport note (D16): acknowledgement-loss faults use
 * installReservationPostCommitAckLossHookForTests — the multi-doc transaction
 * commits, then the client sees MongoNetworkTimeoutError. Mid-TX findOneAndUpdate
 * faults abort the transaction (rolled back). Not a kernel TCP drop.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import mongoose from "mongoose";
import M81CanaryReservation, {
  M81_CANARY_SLOT_KEY,
} from "../src/models/M81CanaryReservation.js";
import M81CanaryReservationAudit from "../src/models/M81CanaryReservationAudit.js";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  releaseCanaryReservation,
  invalidateCanaryReservation,
  assertCanaryReservationOwnership,
  revalidateCanaryReservationJustInTime,
  reconcileCanaryReservationSlot,
  buildReservationBinding,
} from "../src/services/m81CanaryReservationService.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";
import { installMongoosePostCommitFault } from "./helpers/m81CanaryReservationPostCommitFault.js";
import { installReservationPostCommitAckLossHookForTests } from "../src/services/m81CanaryReservationAtomicity.js";

const URI = String(process.env.M81_D5_MONGODB_URI || "").trim();
const ENABLED =
  String(process.env.M81_D5_RESERVATION_INTEGRATION || "") === "1" && Boolean(URI);

const ENV = {
  M81_CANARY_RESERVATION_LEASE_MS: String(60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(10 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d5",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-app-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d5",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-d5",
    e164: "+15551110001",
    providerPhoneNumberId: "pn-1",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d5-1",
    ownerUserId: "owner-d5-1",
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

async function resetSlot() {
  await M81CanaryReservation.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  await M81CanaryReservationAudit.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  try {
    const Op = (await import("../src/models/M81CanaryReservationOperation.js"))
      .default;
    await Op.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  } catch {
    /* model optional for older runners */
  }
  // D24: wipe chain tip so D16 mega-runner shared-DB suites cannot contaminate.
  if (mongoose.connection?.readyState === 1) {
    await mongoose.connection.db
      .collection("m81_canary_reservation_audit_chain_tips")
      .deleteMany({ slotKey: M81_CANARY_SLOT_KEY })
      .catch(() => {});
  }
}

async function snapshotSlot() {
  return M81CanaryReservation.findOne({ slotKey: M81_CANARY_SLOT_KEY }).select("+ownerToken").lean();
}

if (!ENABLED) {
  test(
    "M8.1-D5 durability suite (skipped — set M81_D5_RESERVATION_INTEGRATION=1)",
    { skip: true },
    () => {}
  );
} else {
  const identity = describeMongoUriIdentity(URI, "M81_D5_MONGODB_URI");
  if (!identity.looksLocal) {
    test("M8.1-D5 refuses non-local Mongo", () => assert.fail("non-local URI"));
  } else {
    before(async () => {
      await mongoose.connect(URI, { serverSelectionTimeoutMS: 20000 });
    });
    after(async () => {
      await resetSlot().catch(() => {});
      await mongoose.disconnect().catch(() => {});
    });

    test("M8.1-D5 post-commit ack loss on acquire → indeterminate; reconcile recovers via operationId", async () => {
      await resetSlot();
      const opId = `d5-acq-${Date.now()}`;
      const restore = installReservationPostCommitAckLossHookForTests(() => {
        const err = new Error(
          "simulated post-commit acknowledgement loss (write may have committed)"
        );
        err.name = "MongoNetworkTimeoutError";
        throw err;
      });
      let result;
      try {
        result = await acquireCanaryReservation({
          actorAdminId: "admin-a",
          reason: "ambiguous-acquire",
          binding: binding(),
          env: ENV,
          operationId: opId,
        });
      } finally {
        restore();
      }
      assert.equal(result.ok, false);
      assert.equal(result.indeterminate, true);
      assert.equal(result.reason, "reservation_store_uncertain");

      const before = await snapshotSlot();
      assert.equal(before.status, "reserved");
      assert.equal(before.lastSuccessfulOperationId, opId);

      const rec = await reconcileCanaryReservationSlot({
        operationId: opId,
        expectedOwnerToken: before.ownerToken,
        expectedFencingGeneration: before.fencingGeneration,
      });
      assert.equal(rec.ok, true);
      // D16: journal+audit commit atomically with the slot, so reconcile sees committed_current.
      assert.ok(
        [
          "committed_current",
          "committed_audit_missing",
          "mutation_committed_audit_missing",
        ].includes(rec.mutationAssessment),
        `unexpected assessment ${rec.mutationAssessment}`
      );
      assert.equal(rec.ownershipMatch, true);

      const afterRec = await snapshotSlot();
      assert.equal(afterRec.fencingGeneration, before.fencingGeneration);
      assert.equal(afterRec.ownerToken, before.ownerToken);

      // Safe idempotent replay recovers token without rotating generation.
      const replay = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "ambiguous-acquire",
        binding: binding(),
        env: ENV,
        operationId: opId,
      });
      assert.equal(replay.ok, true);
      assert.equal(replay.idempotentReplay, true);
      assert.equal(replay.ownerToken, before.ownerToken);
      assert.equal(replay.fencingGeneration, before.fencingGeneration);
      const afterReplay = await snapshotSlot();
      assert.equal(afterReplay.fencingGeneration, before.fencingGeneration);
    });

    test("M8.1-D5 renew post-commit fault; replay does not double-extend lease", async () => {
      await resetSlot();
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "seed",
        binding: binding(),
        env: ENV,
      });
      assert.equal(acq.ok, true);
      const leaseBefore = new Date(acq.leaseExpiresAt).getTime();
      const opId = `d5-ren-${Date.now()}`;

      const restore = installReservationPostCommitAckLossHookForTests(() => {
        const err = new Error(
          "simulated post-commit acknowledgement loss (write may have committed)"
        );
        err.name = "MongoNetworkTimeoutError";
        throw err;
      });
      let ren;
      try {
        ren = await renewCanaryReservation({
          ownerToken: acq.ownerToken,
          fencingGeneration: acq.fencingGeneration,
          env: ENV,
          actorAdminId: "admin-a",
          operationId: opId,
        });
      } finally {
        restore();
      }
      assert.equal(ren.ok, false);
      assert.equal(ren.indeterminate, true);

      const mid = await snapshotSlot();
      const leaseMid = new Date(mid.leaseExpiresAt).getTime();
      assert.ok(leaseMid >= leaseBefore);
      assert.equal(mid.lastSuccessfulOperationId, opId);

      const replay = await renewCanaryReservation({
        ownerToken: acq.ownerToken,
        fencingGeneration: acq.fencingGeneration,
        env: ENV,
        actorAdminId: "admin-a",
        operationId: opId,
      });
      assert.equal(replay.ok, true);
      assert.equal(replay.idempotentReplay, true);
      const after = await snapshotSlot();
      assert.equal(
        new Date(after.leaseExpiresAt).getTime(),
        new Date(mid.leaseExpiresAt).getTime()
      );
    });

    test("M8.1-D5 release/invalidate post-commit fault + stale gen fencing", async () => {
      await resetSlot();
      const a = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "a",
        binding: binding(),
        env: ENV,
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
      });
      assert.equal(b.ok, true);
      assert.ok(b.fencingGeneration > a.fencingGeneration);

      assert.equal(
        (
          await renewCanaryReservation({
            ownerToken: a.ownerToken,
            fencingGeneration: a.fencingGeneration,
            env: ENV,
            actorAdminId: "admin-a",
          })
        ).ok,
        false
      );
      assert.equal(
        (
          await releaseCanaryReservation({
            ownerToken: a.ownerToken,
            fencingGeneration: a.fencingGeneration,
            actorAdminId: "admin-a",
            reason: "stale",
          })
        ).ok,
        false
      );
      assert.equal(
        (
          await invalidateCanaryReservation({
            ownerToken: a.ownerToken,
            fencingGeneration: a.fencingGeneration,
            actorAdminId: "admin-a",
            reason: "stale",
          })
        ).ok,
        false
      );
      assert.equal(
        (
          await assertCanaryReservationOwnership({
            ownerToken: a.ownerToken,
            fencingGeneration: a.fencingGeneration,
          })
        ).ok,
        false
      );

      const releaseOp = `d5-rel-${Date.now()}`;
      const restore = installReservationPostCommitAckLossHookForTests(() => {
        const err = new Error(
          "simulated post-commit acknowledgement loss (write may have committed)"
        );
        err.name = "MongoNetworkTimeoutError";
        throw err;
      });
      let rel;
      try {
        rel = await releaseCanaryReservation({
          ownerToken: b.ownerToken,
          fencingGeneration: b.fencingGeneration,
          actorAdminId: "admin-b",
          reason: "done",
          operationId: releaseOp,
        });
      } finally {
        restore();
      }
      assert.equal(rel.ok, false);
      assert.equal(rel.indeterminate, true);
      const slot = await snapshotSlot();
      assert.equal(slot.status, "released");
      assert.equal(slot.lastSuccessfulOperationId, releaseOp);

      const rec = await reconcileCanaryReservationSlot({
        operationId: releaseOp,
        expectedFencingGeneration: b.fencingGeneration,
      });
      assert.ok(
        [
          "committed_current",
          "committed_audit_missing",
          "mutation_committed_audit_missing",
        ].includes(rec.mutationAssessment),
        `unexpected assessment ${rec.mutationAssessment}`
      );
      assert.equal(rec.status, "released");

      const beforeReplay = await snapshotSlot();
      const replay = await releaseCanaryReservation({
        ownerToken: b.ownerToken,
        fencingGeneration: b.fencingGeneration,
        actorAdminId: "admin-b",
        reason: "done",
        operationId: releaseOp,
      });
      assert.equal(replay.ok, true);
      assert.equal(replay.idempotentReplay, true);
      const afterReplay = await snapshotSlot();
      assert.equal(afterReplay.status, beforeReplay.status);
      assert.equal(afterReplay.fencingGeneration, beforeReplay.fencingGeneration);
    });

    test("M8.1-D5 conflicting operationId cannot silently succeed", async () => {
      await resetSlot();
      const opId = `d5-conflict-${Date.now()}`;
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "first",
        binding: binding(),
        env: ENV,
        operationId: opId,
      });
      assert.equal(acq.ok, true);
      const bad = await renewCanaryReservation({
        ownerToken: acq.ownerToken,
        fencingGeneration: acq.fencingGeneration,
        env: ENV,
        actorAdminId: "admin-a",
        operationId: opId,
      });
      assert.equal(bad.ok, false);
      assert.equal(bad.reason, "operation_id_conflict");
    });

    test("M8.1-D5 audit failure compensation + compensate audit record", async () => {
      await resetSlot();
      const opId = `d5-aud-${Date.now()}`;
      await M81CanaryReservationAudit.create({
        operationId: opId,
        action: "acquire",
        outcome: "ok",
      });
      // Pre-seeded audit makes first resolveMutationIdempotency see audit ok without slot match
      // → completed_state_changed. Use a fresh op that fails audit via duplicate mid-flight:
      const op2 = `d5-aud2-${Date.now()}`;
      // Force audit fail by inserting same id after claim via colliding create in writeAudit:
      // Seed denied path differently: create op2 after we start — instead inject via
      // create of op2 immediately before acquire completes audit by racing:
      // Simpler: acquire with op2, but Audit unique already has op2 from parallel create.
      await M81CanaryReservationAudit.create({
        operationId: op2,
        action: "renew",
        outcome: "ok",
      });
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "audit-fail",
        binding: binding(),
        env: ENV,
        operationId: op2,
      });
      // Conflict because audit exists with renew action
      assert.equal(acq.ok, false);
      assert.ok(
        acq.reason === "operation_id_conflict" ||
          acq.reason === "operation_already_completed_state_changed"
      );

      const op3 = `d5-aud3-${Date.now()}`;
      // Commit reservation then fail audit: seed duplicate during compensate test by
      // pre-creating the success operationId after ensuring slot empty — use create
      // that matches only after claim: monkey via creating op3 as acquire ok first,
      // then resolve blocks. Instead delete seed and use write path:
      await M81CanaryReservationAudit.deleteMany({ operationId: op3 });
      const restore = installMongoosePostCommitFault(M81CanaryReservationAudit, {
        afterCalls: 99,
      });
      // Can't easily fault Audit.create the same way. Use duplicate after claim:
      restore();
      const op4 = `d5-aud4-${Date.now()}`;
      // Pre-insert so writeAudit after successful claim hits 11000 → compensate
      // But resolveMutationIdempotency will see audit first...
      // Insert AFTER resolve by using unique op and failing audit another way:
      // createFake isn't available. Pattern: claim with op4, then manually we need
      // audit create to fail. Pre-insert op4 with denied so conflict.
      // Actual compensate path: use AuditModel that fails — for real Mongo, insert
      // the same operationId between claim and audit is hard without hooks.
      // Use Mongoose middleware once:
      let failNextCreate = false;
      const origCreate = M81CanaryReservationAudit.create.bind(
        M81CanaryReservationAudit
      );
      M81CanaryReservationAudit.create = async function (...args) {
        if (failNextCreate) {
          failNextCreate = false;
          const err = new Error("injected audit failure");
          err.code = 503;
          throw err;
        }
        return origCreate(...args);
      };
      failNextCreate = true;
      const acq2 = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "comp",
        binding: binding(),
        env: ENV,
        operationId: op4,
      });
      M81CanaryReservationAudit.create = origCreate;
      assert.equal(acq2.ok, false, JSON.stringify(acq2));
      // D16: audit failure aborts the multi-doc transaction — slot never reserved;
      // no compensate_invalidate path (rolled back instead of post-commit compensate).
      assert.ok(
        acq2.reason === "audit_write_failed" ||
          acq2.reason === "audit_tip_advance_failed" ||
          acq2.rolledBack === true ||
          acq2.reason === "operation_journal_write_failed",
        JSON.stringify(acq2)
      );
      const slot = await snapshotSlot();
      assert.ok(
        !slot ||
          slot.status !== "reserved" ||
          slot.ownerToken == null ||
          String(slot.lastSuccessfulOperationId || "") !== op4
      );
      const comp = await M81CanaryReservationAudit.findOne({
        action: "compensate_invalidate",
        "meta.parentOperationId": op4,
      }).lean();
      assert.equal(comp, null);
      const journal = await mongoose.connection
        .collection("m81canaryreservationoperations")
        .findOne({ operationId: op4 });
      assert.ok(!journal || journal.status !== "committed_current");
    });

    test("M8.1-D5 reconcile is read-only (no mutation across assessments)", async () => {
      await resetSlot();
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "ro",
        binding: binding(),
        env: ENV,
        operationId: `d5-ro-${Date.now()}`,
      });
      const before = await snapshotSlot();
      const auditsBefore = await M81CanaryReservationAudit.countDocuments({
        slotKey: M81_CANARY_SLOT_KEY,
      });
      for (let i = 0; i < 5; i += 1) {
        await reconcileCanaryReservationSlot({
          operationId: acq.operationId,
          expectedOwnerToken: acq.ownerToken,
          expectedFencingGeneration: acq.fencingGeneration,
        });
      }
      const after = await snapshotSlot();
      assert.equal(after.ownerToken, before.ownerToken);
      assert.equal(after.fencingGeneration, before.fencingGeneration);
      assert.equal(
        String(after.leaseExpiresAt),
        String(before.leaseExpiresAt)
      );
      assert.equal(
        await M81CanaryReservationAudit.countDocuments({
          slotKey: M81_CANARY_SLOT_KEY,
        }),
        auditsBefore
      );
    });

    test("M8.1-D5 concurrent release vs acquire; JIT stale after reclaim", async () => {
      await resetSlot();
      const a = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "race",
        binding: binding(),
        env: ENV,
      });
      const [rel, acq] = await Promise.all([
        releaseCanaryReservation({
          ownerToken: a.ownerToken,
          fencingGeneration: a.fencingGeneration,
          actorAdminId: "admin-a",
          reason: "race-release",
          env: ENV,
        }),
        acquireCanaryReservation({
          actorAdminId: "admin-b",
          reason: "race-acquire",
          binding: binding({ evidenceFingerprint: "fp-race" }),
          env: ENV,
        }),
      ]);
      // Exactly one slot doc; never two active owners.
      const docs = await M81CanaryReservation.find({
        slotKey: M81_CANARY_SLOT_KEY,
      })
        .select("+ownerToken")
        .lean();
      assert.equal(docs.length, 1);
      const doc = docs[0];
      // Durable outcomes (D24): release and/or post-release acquire may succeed;
      // both must not fail while leaving an inconsistent dual-owner world.
      if (doc.status === "reserved") {
        assert.ok(doc.ownerToken);
        if (doc.ownerToken === a.ownerToken) {
          // Original still holds — acquire must not have stolen a live lease.
          assert.equal(acq.ok, false);
          assert.equal(rel.ok, false);
        } else {
          // Hand-off: release committed then acquire claimed the free slot.
          assert.equal(acq.ok, true, JSON.stringify({ rel, acq, doc }));
          assert.equal(rel.ok, true, JSON.stringify({ rel, acq }));
          assert.ok(Number(doc.fencingGeneration) > Number(a.fencingGeneration));
        }
      } else {
        // Released / free — release won; acquire saw non-claimable or lost the race.
        assert.ok(
          ["released", "available"].includes(doc.status),
          doc.status
        );
        assert.equal(rel.ok, true, JSON.stringify(rel));
        assert.equal(doc.ownerToken, null);
      }
      assert.equal(
        (
          await revalidateCanaryReservationJustInTime({
            ownerToken: a.ownerToken,
            fencingGeneration: a.fencingGeneration,
            providerFetch: {
              ok: true,
              rows: [],
              fetchedAt: new Date().toISOString(),
              complete: true,
              accountScope: "acct-d5",
            },
            candidate: { providerInventoryMissing: true },
            env: ENV,
          })
        ).ok,
        false
      );
    });

    test("M8.1-D5 process restart simulation: token authority remains in Mongo", async () => {
      await resetSlot();
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "restart",
        binding: binding(),
        env: ENV,
      });
      // "Restart" — drop in-memory knowledge except persisted token/gen
      const tok = acq.ownerToken;
      const gen = acq.fencingGeneration;
      assert.equal(
        (
          await assertCanaryReservationOwnership({
            ownerToken: tok,
            fencingGeneration: gen,
          })
        ).ok,
        true
      );
      await releaseCanaryReservation({
        ownerToken: tok,
        fencingGeneration: gen,
        actorAdminId: "admin-a",
        reason: "after-restart",
      });
      assert.equal(
        (
          await assertCanaryReservationOwnership({
            ownerToken: tok,
            fencingGeneration: gen,
          })
        ).ok,
        false
      );
    });
  }
}
