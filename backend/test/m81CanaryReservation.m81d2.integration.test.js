/**
 * M8.1-D2 opt-in real Mongo fencing integration.
 *
 *   M81_D2_RESERVATION_INTEGRATION=1 M81_D2_MONGODB_URI=mongodb://127.0.0.1:27027/otodial-m81d2 \
 *     node --test test/m81CanaryReservation.m81d2.integration.test.js
 *
 * Prefer disposable local mongod only. Skips by default.
 */
import assert from "node:assert/strict";
import { test, after } from "node:test";
import mongoose from "mongoose";
import M81CanaryReservation, {
  M81_CANARY_SLOT_KEY,
} from "../src/models/M81CanaryReservation.js";
import {
  acquireCanaryReservation,
  releaseCanaryReservation,
  assertCanaryReservationOwnership,
  buildReservationBinding,
} from "../src/services/m81CanaryReservationService.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

const URI = String(process.env.M81_D2_MONGODB_URI || "").trim();
const ENABLED =
  String(process.env.M81_D2_RESERVATION_INTEGRATION || "") === "1" && Boolean(URI);

function binding() {
  return buildReservationBinding({
    evidenceFingerprint: "fp-int-1",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-int",
    e164: "+15551110001",
    providerPhoneNumberId: "pn-1",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-int-1",
    ownerUserId: "owner-int-1",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-1",
    credentialStatus: "ready",
    credentialConnectionId: "cred-conn-1",
    inboundConnectionId: "cc-1",
    credentialConnectionEnvId: "cred-conn-1",
    deliveryEnabled: true,
    sharedInboundBindAllowed: false,
  });
}

if (!ENABLED) {
  test(
    "M8.1-D2 Mongo reservation integration (skipped — set M81_D2_RESERVATION_INTEGRATION=1)",
    { skip: true },
    () => {}
  );
} else {
  const identity = describeMongoUriIdentity(URI, "M81_D2_MONGODB_URI");
  if (!identity.looksLocal) {
    test("M8.1-D2 refuses non-local Mongo URI", () => {
      assert.fail("Refusing non-local URI for D2 integration");
    });
  } else {
    after(async () => {
      await M81CanaryReservation.deleteMany({ slotKey: M81_CANARY_SLOT_KEY }).catch(() => {});
      await mongoose.disconnect().catch(() => {});
    });

    test("M8.1-D2 real Mongo: concurrent acquire + stale reclaim fencing", async () => {
      await mongoose.connect(URI, { serverSelectionTimeoutMS: 15000 });
      await M81CanaryReservation.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });

      const env = {
        M81_CANARY_RESERVATION_LEASE_MS: String(60 * 1000),
        M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(30 * 60 * 1000),
      };
      const now = new Date();
      const [a, b] = await Promise.all([
        acquireCanaryReservation({
          actorAdminId: "admin-a",
          reason: "int-a",
          binding: binding(),
          now,
          env,
        }),
        acquireCanaryReservation({
          actorAdminId: "admin-b",
          reason: "int-b",
          binding: binding({
            applicationPhoneNumberId: "app-int-2",
            ownerUserId: "owner-int-2",
            evidenceFingerprint: "fp-int-2",
          }),
          now,
          env,
        }),
      ]);
      assert.equal([a, b].filter((x) => x.ok).length, 1);

      const winner = a.ok ? a : b;
      const staleToken = winner.ownerToken;
      const staleGen = winner.fencingGeneration;

      // Force expiry in DB
      await M81CanaryReservation.updateOne(
        { slotKey: M81_CANARY_SLOT_KEY },
        { $set: { leaseExpiresAt: new Date(Date.now() - 1000) } }
      );

      const reclaim = await acquireCanaryReservation({
        actorAdminId: "admin-c",
        reason: "reclaim",
        binding: binding({ evidenceFingerprint: "fp-int-3" }),
        now: new Date(),
        env,
      });
      assert.equal(reclaim.ok, true);
      assert.ok(reclaim.fencingGeneration > staleGen);

      const staleOwn = await assertCanaryReservationOwnership({
        ownerToken: staleToken,
        fencingGeneration: staleGen,
        now: new Date(),
      });
      assert.equal(staleOwn.ok, false);

      await releaseCanaryReservation({
        ownerToken: reclaim.ownerToken,
        fencingGeneration: reclaim.fencingGeneration,
        actorAdminId: "admin-c",
        reason: "cleanup",
      });
    });
  }
}
