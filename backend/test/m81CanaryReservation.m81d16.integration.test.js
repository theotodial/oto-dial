/**
 * M8.1-D16 real Mongo multi-document transaction integration.
 *
 * Requires a local replica-set (or mongos) topology:
 *
 *   M81_D16_RESERVATION_INTEGRATION=1 \
 *   M81_D16_MONGODB_URI=mongodb://127.0.0.1:27036/otodial-m81d16?replicaSet=rs0 \
 *     node --test test/m81CanaryReservation.m81d16.integration.test.js
 *
 * Prefer disposable local RS only. Skips by default. Never Atlas/production.
 */
import assert from "node:assert/strict";
import { test, after } from "node:test";
import mongoose from "mongoose";
import M81CanaryReservation, {
  M81_CANARY_SLOT_KEY,
} from "../src/models/M81CanaryReservation.js";
import M81CanaryReservationOperation from "../src/models/M81CanaryReservationOperation.js";
import M81CanaryReservationAudit from "../src/models/M81CanaryReservationAudit.js";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  releaseCanaryReservation,
  invalidateCanaryReservation,
  reconcileCanaryReservationSlot,
  buildReservationBinding,
  describeReservationAtomicitySupport,
  M81_RESERVATION_ATOMICITY_MODE,
} from "../src/services/m81CanaryReservationService.js";
import {
  clearReservationTransactionSupportCache,
  probeReservationTransactionSupport,
} from "../src/services/m81CanaryReservationAtomicity.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

const URI = String(process.env.M81_D16_MONGODB_URI || "").trim();
const ENABLED =
  String(process.env.M81_D16_RESERVATION_INTEGRATION || "") === "1" &&
  Boolean(URI);

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d16-int",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-d16",
    e164: "+15551110001",
    providerPhoneNumberId: "pn-d16",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d16",
    ownerUserId: "owner-d16",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d16",
    credentialStatus: "ready",
    credentialConnectionId: "cred-conn-1",
    inboundConnectionId: "cc-1",
    credentialConnectionEnvId: "cred-conn-1",
    deliveryEnabled: true,
    sharedInboundBindAllowed: false,
    ...overrides,
  });
}

async function wipe() {
  await M81CanaryReservation.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  await M81CanaryReservationOperation.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  await M81CanaryReservationAudit.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
}

if (!ENABLED) {
  test(
    "M8.1-D16 Mongo TX integration (skipped — set M81_D16_RESERVATION_INTEGRATION=1)",
    { skip: true },
    () => {}
  );
} else {
  const identity = describeMongoUriIdentity(URI, "M81_D16_MONGODB_URI");
  if (!identity.looksLocal) {
    test("M8.1-D16 refuses non-local Mongo URI", () => {
      assert.fail("Refusing non-local URI for D16 integration");
    });
  } else {
    after(async () => {
      await wipe().catch(() => {});
      await mongoose.disconnect().catch(() => {});
    });

    test("M8.1-D16 real Mongo: topology supports transactions", async () => {
      await mongoose.connect(URI, { serverSelectionTimeoutMS: 20000 });
      clearReservationTransactionSupportCache();
      const support = await probeReservationTransactionSupport({ force: true });
      assert.equal(support.ok, true);
      assert.equal(support.transactionsSupported, true);
      assert.equal(support.nonTransactionalFallback, false);
      const diag = await describeReservationAtomicitySupport({ force: true });
      assert.equal(diag.transactionsRequired, true);
      assert.equal(diag.canaryExecutionAllowed, false);
      assert.equal(diag.canCloseM81, false);
    });

    test("M8.1-D16 real Mongo: acquire commits slot+journal+audit atomically", async () => {
      await wipe();
      const env = {
        M81_CANARY_RESERVATION_LEASE_MS: String(120 * 1000),
        M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(30 * 60 * 1000),
      };
      const r = await acquireCanaryReservation({
        actorAdminId: "admin-d16",
        reason: "d16-tx-acquire",
        binding: binding(),
        env,
        operationId: "op-d16-tx-acq",
      });
      assert.equal(r.ok, true);
      assert.equal(r.atomicMode, M81_RESERVATION_ATOMICITY_MODE.MONGO_TRANSACTION);
      assert.equal(r.canaryExecutionAllowed, false);

      const slot = await M81CanaryReservation.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
      })
        .select("+ownerToken")
        .lean();
      const journal = await M81CanaryReservationOperation.findOne({
        operationId: "op-d16-tx-acq",
      }).lean();
      const audit = await M81CanaryReservationAudit.findOne({
        operationId: "op-d16-tx-acq",
      }).lean();
      assert.equal(slot.status, "reserved");
      assert.equal(journal.status, "committed_current");
      assert.equal(journal.auditWritten, true);
      assert.equal(audit.outcome, "ok");
      assert.ok(!journal.ownerTokenCurrent);
      assert.ok(journal.ownerTokenHash);
      assert.ok(!JSON.stringify(audit).includes(r.ownerToken));
    });

    test("M8.1-D16 real Mongo: concurrent conflicting acquire — one winner", async () => {
      await wipe();
      const env = {
        M81_CANARY_RESERVATION_LEASE_MS: String(120 * 1000),
        M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(30 * 60 * 1000),
      };
      const results = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          acquireCanaryReservation({
            actorAdminId: `admin-${i}`,
            reason: `d16-conflict-${i}`,
            binding: binding({
              evidenceFingerprint: `fp-${i}`,
              applicationPhoneNumberId: `app-${i}`,
              ownerUserId: `owner-${i}`,
            }),
            env,
            operationId: `op-d16-conflict-${i}`,
          })
        )
      );
      assert.equal(results.filter((r) => r.ok).length, 1);
    });

    test("M8.1-D16 real Mongo: ack-loss replay after commit", async () => {
      await wipe();
      const env = {
        M81_CANARY_RESERVATION_LEASE_MS: String(120 * 1000),
        M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(30 * 60 * 1000),
      };
      const first = await acquireCanaryReservation({
        actorAdminId: "admin-d16",
        reason: "d16-ackloss",
        binding: binding(),
        env,
        operationId: "op-d16-ackloss",
      });
      assert.equal(first.ok, true);
      const replay = await acquireCanaryReservation({
        actorAdminId: "admin-d16",
        reason: "d16-ackloss",
        binding: binding(),
        env,
        operationId: "op-d16-ackloss",
      });
      assert.equal(replay.ok, true);
      assert.equal(replay.idempotentReplay, true);
      assert.equal(replay.ownerToken, first.ownerToken);
    });

    test("M8.1-D16 real Mongo: renew/release/invalidate use transactions", async () => {
      await wipe();
      const env = {
        M81_CANARY_RESERVATION_LEASE_MS: String(120 * 1000),
        M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(30 * 60 * 1000),
      };
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-d16",
        reason: "d16-lifecycle",
        binding: binding(),
        env,
        operationId: "op-d16-life-acq",
      });
      assert.equal(acq.ok, true);

      const renewed = await renewCanaryReservation({
        ownerToken: acq.ownerToken,
        fencingGeneration: acq.fencingGeneration,
        actorAdminId: "admin-d16",
        reason: "d16-renew",
        env,
        operationId: "op-d16-life-renew",
      });
      assert.equal(renewed.ok, true);
      assert.equal(renewed.atomicMode, M81_RESERVATION_ATOMICITY_MODE.MONGO_TRANSACTION);

      const released = await releaseCanaryReservation({
        ownerToken: acq.ownerToken,
        fencingGeneration: acq.fencingGeneration,
        actorAdminId: "admin-d16",
        reason: "d16-release",
        operationId: "op-d16-life-release",
      });
      assert.equal(released.ok, true);
      assert.equal(released.atomicMode, M81_RESERVATION_ATOMICITY_MODE.MONGO_TRANSACTION);

      const acq2 = await acquireCanaryReservation({
        actorAdminId: "admin-d16",
        reason: "d16-lifecycle-2",
        binding: binding({ evidenceFingerprint: "fp-d16-int-2" }),
        env,
        operationId: "op-d16-life-acq2",
      });
      assert.equal(acq2.ok, true);
      const inv = await invalidateCanaryReservation({
        ownerToken: acq2.ownerToken,
        fencingGeneration: acq2.fencingGeneration,
        actorAdminId: "admin-d16",
        reason: "d16-invalidate",
        operationId: "op-d16-life-inv",
      });
      assert.equal(inv.ok, true);
      assert.equal(inv.atomicMode, M81_RESERVATION_ATOMICITY_MODE.MONGO_TRANSACTION);

      const rec = await reconcileCanaryReservationSlot({});
      assert.equal(rec.canaryExecutionAllowed, false);
      assert.ok(!JSON.stringify(rec).includes(acq2.ownerToken));
    });

    test("M8.1-D16 real Mongo: stale fencing cannot renew", async () => {
      await wipe();
      const env = {
        M81_CANARY_RESERVATION_LEASE_MS: String(120 * 1000),
        M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(30 * 60 * 1000),
      };
      const first = await acquireCanaryReservation({
        actorAdminId: "admin-d16",
        reason: "d16-stale",
        binding: binding(),
        env,
        operationId: "op-d16-stale-1",
      });
      assert.equal(first.ok, true, first.reason || "first acquire failed");
      // D24: force expiry via Mongo $$NOW — wall-clock skew vs server predicates flakes reclaim.
      await M81CanaryReservation.collection.updateOne(
        { slotKey: M81_CANARY_SLOT_KEY },
        [{ $set: { leaseExpiresAt: { $subtract: ["$$NOW", 60_000] } } }]
      );
      const reclaim = await acquireCanaryReservation({
        actorAdminId: "admin-d16b",
        reason: "d16-stale-reclaim",
        binding: binding({
          evidenceFingerprint: "fp-reclaim",
          applicationPhoneNumberId: "app-d16-reclaim",
          ownerUserId: "owner-d16-reclaim",
        }),
        env,
        operationId: "op-d16-stale-2",
      });
      assert.equal(reclaim.ok, true, reclaim.reason || "reclaim failed");
      assert.ok(reclaim.fencingGeneration > first.fencingGeneration);
      const stale = await renewCanaryReservation({
        ownerToken: first.ownerToken,
        fencingGeneration: first.fencingGeneration,
        actorAdminId: "admin-d16",
        reason: "stale-renew",
        env,
        operationId: "op-d16-stale-renew",
      });
      assert.equal(stale.ok, false);
    });
  }
}
