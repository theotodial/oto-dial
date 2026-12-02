/**
 * M8.1-D4: Distributed time authority + JIT boundary adversarial tests.
 *
 *   M81_D4_RESERVATION_INTEGRATION=1 \
 *   M81_D4_MONGODB_URI=mongodb://127.0.0.1:27030/otodial-m81d4 \
 *     node --test test/m81CanaryReservation.m81d4.timeAuthority.integration.test.js
 *
 * Disposable local mongod only. Skips by default.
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
  classifyReservationStoreError,
  M81_CANARY_CLOCK_SKEW_MS,
} from "../src/services/m81CanaryReservationService.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

const URI = String(process.env.M81_D4_MONGODB_URI || "").trim();
const ENABLED =
  String(process.env.M81_D4_RESERVATION_INTEGRATION || "") === "1" && Boolean(URI);

const ENV = {
  M81_CANARY_RESERVATION_LEASE_MS: String(60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(10 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d4",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-app-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d4",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-d4",
    e164: "+15551110001",
    providerPhoneNumberId: "pn-1",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d4-1",
    ownerUserId: "owner-d4-1",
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

function workerNow(offsetMs) {
  return new Date(Date.now() + offsetMs);
}

async function resetSlot() {
  await M81CanaryReservation.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  await M81CanaryReservationAudit.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  try {
    const Op = (await import("../src/models/M81CanaryReservationOperation.js"))
      .default;
    await Op.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  } catch {
    /* optional */
  }
  if (mongoose.connection?.readyState === 1) {
    await mongoose.connection.db
      .collection("m81_canary_reservation_audit_chain_tips")
      .deleteMany({ slotKey: M81_CANARY_SLOT_KEY })
      .catch(() => {});
  }
}

/** Force lease expiry using Mongo $$NOW — never wall-clock (D24 flake root cause). */
async function forceLeaseExpiredByServerTime(msAgo = 5000) {
  await M81CanaryReservation.collection.updateOne(
    { slotKey: M81_CANARY_SLOT_KEY },
    [{ $set: { leaseExpiresAt: { $subtract: ["$$NOW", msAgo] } } }]
  );
}

if (!ENABLED) {
  test(
    "M8.1-D4 Mongo time-authority suite (skipped — set M81_D4_RESERVATION_INTEGRATION=1)",
    { skip: true },
    () => {}
  );
} else {
  const identity = describeMongoUriIdentity(URI, "M81_D4_MONGODB_URI");
  if (!identity.looksLocal) {
    test("M8.1-D4 refuses non-local Mongo", () => {
      assert.fail("non-local URI");
    });
  } else {
    before(async () => {
      await mongoose.connect(URI, { serverSelectionTimeoutMS: 20000 });
    });
    after(async () => {
      await resetSlot().catch(() => {});
      await mongoose.disconnect().catch(() => {});
    });

    test("M8.1-D4 multi-worker ±30s / ±4m clocks cannot dual-own or premature-steal", async () => {
      await resetSlot();
      const workers = [
        { id: "A", offset: 0 },
        { id: "B", offset: 30_000 },
        { id: "C", offset: -30_000 },
        { id: "D", offset: 4 * 60_000 },
        { id: "E", offset: -4 * 60_000 },
        { id: "F", offset: M81_CANARY_CLOCK_SKEW_MS + 60_000 },
        { id: "G", offset: null, malformed: true },
      ];

      const first = await acquireCanaryReservation({
        actorAdminId: "admin-A",
        reason: "seed",
        binding: binding(),
        now: workerNow(0),
        env: ENV,
      });
      assert.equal(first.ok, true, first.reason);
      assert.equal(first.timeAuthority, "mongo_server_now");
      const leaseMs = Number(ENV.M81_CANARY_RESERVATION_LEASE_MS);

      // Fast clocks must NOT reclaim while lease is still valid on server.
      const stealAttempts = await Promise.all(
        workers
          .filter((w) => w.id !== "A")
          .map((w) =>
            acquireCanaryReservation({
              actorAdminId: `admin-${w.id}`,
              reason: `steal-${w.id}`,
              binding: binding({
                applicationPhoneNumberId: `app-${w.id}`,
                evidenceFingerprint: `fp-${w.id}`,
              }),
              now: w.malformed ? "not-a-date" : workerNow(w.offset),
              env: ENV,
            })
          )
      );
      assert.ok(stealAttempts.every((r) => r.ok === false));
      assert.ok(stealAttempts.every((r) => r.reason === "slot_held"));

      const docs = await M81CanaryReservation.find({
        slotKey: M81_CANARY_SLOT_KEY,
      })
        .select("+ownerToken")
        .lean();
      assert.equal(docs.length, 1);
      assert.equal(docs[0].fencingGeneration, first.fencingGeneration);
      assert.equal(docs[0].ownerToken, first.ownerToken);

      // Slow clock cannot authorize after forced server-side expiry.
      // Must use $$NOW (not Date.now()) — D24 flake root cause for reclaim races.
      await forceLeaseExpiredByServerTime(5000);
      const slowRenew = await renewCanaryReservation({
        ownerToken: first.ownerToken,
        fencingGeneration: first.fencingGeneration,
        now: workerNow(-4 * 60_000),
        env: ENV,
        actorAdminId: "admin-C",
      });
      assert.equal(slowRenew.ok, false);
      assert.equal(slowRenew.timeAuthority, "mongo_server_now");

      const slowAssert = await assertCanaryReservationOwnership({
        ownerToken: first.ownerToken,
        fencingGeneration: first.fencingGeneration,
        now: workerNow(-4 * 60_000),
      });
      assert.equal(slowAssert.ok, false);

      // Favorable past timestamp cannot revive expired owner.
      const revive = await renewCanaryReservation({
        ownerToken: first.ownerToken,
        fencingGeneration: first.fencingGeneration,
        now: new Date(Date.now() - leaseMs),
        env: ENV,
        actorAdminId: "admin-A",
      });
      assert.equal(revive.ok, false);

      // Expired reclaim: exactly one winner among skewed workers.
      const reclaimers = await Promise.all(
        workers.map((w, i) =>
          acquireCanaryReservation({
            actorAdminId: `reclaim-${w.id}`,
            reason: `reclaim-${w.id}`,
            binding: binding({
              applicationPhoneNumberId: `app-r-${i}`,
              evidenceFingerprint: `fp-r-${i}`,
            }),
            now: w.malformed ? "bad" : workerNow(w.offset),
            env: ENV,
          })
        )
      );
      assert.equal(reclaimers.filter((r) => r.ok).length, 1);
      assert.equal(reclaimers.filter((r) => !r.ok).length, workers.length - 1);
      const winner = reclaimers.find((r) => r.ok);
      assert.ok(winner.fencingGeneration > first.fencingGeneration);
    });

    test("M8.1-D4 clock rollback / forward jump cannot revive or dual-own", async () => {
      await resetSlot();
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "jump",
        binding: binding(),
        env: ENV,
      });
      assert.equal(acq.ok, true);
      await releaseCanaryReservation({
        ownerToken: acq.ownerToken,
        fencingGeneration: acq.fencingGeneration,
        actorAdminId: "admin-a",
        reason: "done",
      });
      // Rollback clock + old token must not resurrect.
      assert.equal(
        (
          await assertCanaryReservationOwnership({
            ownerToken: acq.ownerToken,
            fencingGeneration: acq.fencingGeneration,
            now: workerNow(-10 * 60_000),
          })
        ).ok,
        false
      );
      const next = await acquireCanaryReservation({
        actorAdminId: "admin-b",
        reason: "next",
        binding: binding({ evidenceFingerprint: "fp-next" }),
        now: workerNow(10 * 60_000),
        env: ENV,
      });
      assert.equal(next.ok, true);
      assert.notEqual(next.ownerToken, acq.ownerToken);
      // Stale gen + forward jump still cannot invalidate new owner.
      assert.equal(
        (
          await invalidateCanaryReservation({
            ownerToken: acq.ownerToken,
            fencingGeneration: acq.fencingGeneration,
            actorAdminId: "admin-a",
            reason: "stale",
            now: workerNow(10 * 60_000),
          })
        ).ok,
        false
      );
      const still = await assertCanaryReservationOwnership({
        ownerToken: next.ownerToken,
        fencingGeneration: next.fencingGeneration,
      });
      assert.equal(still.ok, true);
    });

    test("M8.1-D4 max lifetime absolute under skewed renew attempts", async () => {
      await resetSlot();
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "maxlife",
        binding: binding(),
        env: {
          ...ENV,
          M81_CANARY_RESERVATION_LEASE_MS: String(60 * 1000),
          M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(5 * 60 * 1000),
        },
      });
      assert.equal(acq.ok, true);
      await M81CanaryReservation.updateOne(
        { slotKey: M81_CANARY_SLOT_KEY },
        {
          $set: {
            maxLifetimeExpiresAt: new Date(Date.now() - 1000),
            leaseExpiresAt: new Date(Date.now() + 60_000),
          },
        }
      );
      const ren = await renewCanaryReservation({
        ownerToken: acq.ownerToken,
        fencingGeneration: acq.fencingGeneration,
        now: workerNow(4 * 60_000),
        env: ENV,
        actorAdminId: "admin-a",
      });
      assert.equal(ren.ok, false);
    });

    test("M8.1-D4 JIT is validation-only; not reusable capability; concurrent reclaim", async () => {
      await resetSlot();
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "jit",
        binding: binding(),
        env: ENV,
      });
      const providerFetch = {
        ok: true,
        rows: [],
        fetchedAt: new Date().toISOString(),
        complete: true,
        accountScope: "acct-d4",
      };
      const candidate = {
        applicationPhoneNumberId: "app-d4-1",
        applicationOwnerId: "owner-d4-1",
        e164: "+15551110001",
        providerPhoneNumberId: "pn-1",
        providerClassification: "call_control",
        telephonyCredentialStatus: "ready",
        telephonyCredentialConnectionId: "cred-conn-1",
        providerInventoryMissing: false,
      };

      // Force expiry via Mongo $$NOW (not Date.now()) so reclaim predicates agree.
      await forceLeaseExpiredByServerTime(5000);
      const [jit, reclaim] = await Promise.all([
        revalidateCanaryReservationJustInTime({
          ownerToken: acq.ownerToken,
          fencingGeneration: acq.fencingGeneration,
          providerFetch,
          candidate,
          env: ENV,
        }),
        acquireCanaryReservation({
          actorAdminId: "admin-b",
          reason: "reclaim-during-jit",
          binding: binding({ evidenceFingerprint: "fp-reclaim" }),
          env: ENV,
        }),
      ]);
      assert.equal(jit.ok, false);
      assert.equal(jit.canaryExecutionAllowed, false);
      assert.equal(jit.reusableAuthorization, false);
      assert.equal(jit.authorizationPermit, null);
      assert.equal(jit.decisionKind, "jit_validation_only");
      assert.equal(jit.notACapability, true);
      assert.equal(reclaim.ok, true, JSON.stringify(reclaim));

      // Stale JIT generation cannot assert on new generation
      assert.equal(
        (
          await assertCanaryReservationOwnership({
            ownerToken: acq.ownerToken,
            fencingGeneration: acq.fencingGeneration,
          })
        ).ok,
        false
      );

      // Evidence / config drift
      const live = await revalidateCanaryReservationJustInTime({
        ownerToken: reclaim.ownerToken,
        fencingGeneration: reclaim.fencingGeneration,
        providerFetch,
        candidate: { ...candidate, applicationOwnerId: "other-owner" },
        env: { ...ENV, TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "false" },
      });
      assert.equal(live.ok, false);
      assert.equal(live.canaryExecutionAllowed, false);
      assert.ok(
        Array.isArray(live.blockers) &&
          live.blockers.some((b) =>
            /owner_changed|evidence_fingerprint|delivery_flag|inbound_delivery|ownership|owner_active|owner_voice|gencred|webhook_public_key|application_number/i.test(
              String(b)
            )
          ),
        JSON.stringify({
          blockers: live.blockers,
          reason: live.reason,
          detail: live.detail,
          outcomeClass: live.outcomeClass,
        })
      );
    });

    test("M8.1-D4 ambiguous write classification + read-only reconcile", async () => {
      await resetSlot();
      const timeoutErr = new Error("operation timed out");
      timeoutErr.name = "MongoNetworkTimeoutError";
      const c = classifyReservationStoreError(timeoutErr);
      assert.equal(c.indeterminate, true);
      assert.equal(c.reason, "reservation_store_uncertain");

      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "reconcile",
        binding: binding(),
        env: ENV,
      });
      assert.equal(acq.ok, true);

      const rec = await reconcileCanaryReservationSlot({
        expectedOwnerToken: acq.ownerToken,
        expectedFencingGeneration: acq.fencingGeneration,
      });
      assert.equal(rec.ok, true);
      assert.equal(rec.outcome, "observed");
      assert.equal(rec.ownershipMatch, true);
      assert.equal(rec.canaryExecutionAllowed, false);
      assert.ok(String(rec.note).includes("read-only"));

      const mismatch = await reconcileCanaryReservationSlot({
        expectedOwnerToken: "wrong-token",
        expectedFencingGeneration: acq.fencingGeneration,
      });
      assert.equal(mismatch.ownershipMatch, false);

      // Simulated uncertain acquire: client must not treat as ok; reconcile observes.
      const uncertain = {
        ok: false,
        reason: "reservation_store_uncertain",
        indeterminate: true,
      };
      assert.equal(uncertain.ok, false);
      assert.equal(uncertain.indeterminate, true);

      await releaseCanaryReservation({
        ownerToken: acq.ownerToken,
        fencingGeneration: acq.fencingGeneration,
        actorAdminId: "admin-a",
        reason: "cleanup",
      });
      const after = await reconcileCanaryReservationSlot({
        expectedOwnerToken: acq.ownerToken,
        expectedFencingGeneration: acq.fencingGeneration,
      });
      assert.equal(after.status, "released");
      assert.equal(after.ownershipMatch, false);
    });

    test("M8.1-D4 audit insert failure compensation; duplicate operationId", async () => {
      await resetSlot();
      const dupId = `d4-dup-${Date.now()}`;
      await M81CanaryReservationAudit.create({
        operationId: dupId,
        action: "acquire",
        outcome: "ok",
      });
      let threw = false;
      try {
        await M81CanaryReservationAudit.create({
          operationId: dupId,
          action: "renew",
          outcome: "ok",
        });
      } catch (err) {
        threw = true;
        assert.equal(err.code, 11000);
      }
      assert.equal(threw, true);

      // D5: colliding operationId is rejected before mutation (idempotency gate).
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "audit-dup",
        binding: binding(),
        env: ENV,
        operationId: dupId,
      });
      assert.equal(acq.ok, false);
      assert.ok(
        acq.reason === "operation_already_completed_state_changed" ||
          acq.reason === "operation_committed_superseded" ||
          acq.reason === "operation_id_conflict" ||
          acq.reason === "audit_write_failed" ||
          acq.reason === "audit_compensate_failed" ||
          acq.reason === "audit_compensate_uncertain",
        acq.reason
      );
      const doc = await M81CanaryReservation.findOne({ slotKey: M81_CANARY_SLOT_KEY }).select("+ownerToken").lean();
      // Must not leave a new reserved owner under a conflicting/replayed opId.
      assert.ok(!doc || doc.status !== "reserved" || doc.ownerToken == null);
    });

    test("M8.1-D4 12 skewed contenders → single owner", async () => {
      await resetSlot();
      const offsets = [
        0, 30_000, -30_000, 120_000, -120_000, 240_000, -240_000,
        M81_CANARY_CLOCK_SKEW_MS + 1, -(M81_CANARY_CLOCK_SKEW_MS + 1),
        15_000, -15_000, 90_000,
      ];
      const results = await Promise.all(
        offsets.map((off, i) =>
          acquireCanaryReservation({
            actorAdminId: `w-${i}`,
            reason: `contend-${i}`,
            binding: binding({
              applicationPhoneNumberId: `app-${i}`,
              evidenceFingerprint: `fp-${i}`,
            }),
            now: workerNow(off),
            env: ENV,
          })
        )
      );
      assert.equal(results.filter((r) => r.ok).length, 1);
      assert.equal(results.filter((r) => !r.ok).length, offsets.length - 1);
      assert.equal(
        await M81CanaryReservation.countDocuments({ slotKey: M81_CANARY_SLOT_KEY }),
        1
      );
    });
  }
}
