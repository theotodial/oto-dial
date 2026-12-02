/**
 * M8.1-D3: Real MongoDB adversarial concurrency / fencing tests.
 *
 *   M81_D3_RESERVATION_INTEGRATION=1 \
 *   M81_D3_MONGODB_URI=mongodb://127.0.0.1:27029/otodial-m81d3 \
 *     node --test test/m81CanaryReservation.m81d3.adversarial.integration.test.js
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
  buildReservationBinding,
  publicReservationView,
  M81_CANARY_CLOCK_SKEW_MS,
} from "../src/services/m81CanaryReservationService.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

const URI = String(process.env.M81_D3_MONGODB_URI || "").trim();
const ENABLED =
  String(process.env.M81_D3_RESERVATION_INTEGRATION || "") === "1" && Boolean(URI);

const ENV = {
  M81_CANARY_RESERVATION_LEASE_MS: String(60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(10 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d3",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-app-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d3",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-d3",
    e164: "+15551110001",
    providerPhoneNumberId: "pn-1",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d3-1",
    ownerUserId: "owner-d3-1",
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
}

if (!ENABLED) {
  test(
    "M8.1-D3 Mongo adversarial suite (skipped — set M81_D3_RESERVATION_INTEGRATION=1)",
    { skip: true },
    () => {}
  );
} else {
  const identity = describeMongoUriIdentity(URI, "M81_D3_MONGODB_URI");
  if (!identity.looksLocal) {
    test("M8.1-D3 refuses non-local Mongo", () => {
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

    test("M8.1-D3 real Mongo: 24 simultaneous contenders → exactly one winner", async () => {
      await resetSlot();
      const now = new Date();
      const CONTENDERS = 24;
      const results = await Promise.all(
        Array.from({ length: CONTENDERS }, (_, i) =>
          acquireCanaryReservation({
            actorAdminId: `admin-${i}`,
            reason: `contend-${i}`,
            binding: binding({
              applicationPhoneNumberId: `app-${i}`,
              ownerUserId: `owner-${i}`,
              evidenceFingerprint: `fp-${i}`,
            }),
            now,
            env: ENV,
          })
        )
      );
      const winners = results.filter((r) => r.ok);
      const losers = results.filter((r) => !r.ok);
      assert.equal(winners.length, 1, `expected 1 winner, got ${winners.length}`);
      assert.equal(losers.length, CONTENDERS - 1);
      assert.ok(losers.every((r) => r.reason === "slot_held"));
      const docs = await M81CanaryReservation.find({
        slotKey: M81_CANARY_SLOT_KEY,
      }).lean();
      assert.equal(docs.length, 1);
      assert.equal(docs[0].fencingGeneration, 1);
      assert.equal(docs[0].status, "reserved");
    });

    test("M8.1-D3 real Mongo: stale gen cannot renew/release/invalidate/JIT after reclaim", async () => {
      await resetSlot();
      const t0 = new Date();
      const first = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "first",
        binding: binding(),
        now: t0,
        env: ENV,
      });
      assert.equal(first.ok, true);
      const staleTok = first.ownerToken;
      const staleGen = first.fencingGeneration;

      await M81CanaryReservation.updateOne(
        { slotKey: M81_CANARY_SLOT_KEY },
        { $set: { leaseExpiresAt: new Date(Date.now() - 1000) } }
      );

      const reclaim = await acquireCanaryReservation({
        actorAdminId: "admin-b",
        reason: "reclaim",
        binding: binding({ evidenceFingerprint: "fp-reclaim" }),
        now: new Date(),
        env: ENV,
      });
      assert.equal(reclaim.ok, true);
      assert.ok(reclaim.fencingGeneration > staleGen);

      assert.equal(
        (
          await renewCanaryReservation({
            ownerToken: staleTok,
            fencingGeneration: staleGen,
            now: new Date(),
            env: ENV,
            actorAdminId: "admin-a",
          })
        ).ok,
        false
      );
      assert.equal(
        (
          await releaseCanaryReservation({
            ownerToken: staleTok,
            fencingGeneration: staleGen,
            actorAdminId: "admin-a",
            reason: "stale",
          })
        ).ok,
        false
      );
      assert.equal(
        (
          await invalidateCanaryReservation({
            ownerToken: staleTok,
            fencingGeneration: staleGen,
            actorAdminId: "admin-a",
            reason: "stale",
          })
        ).ok,
        false
      );
      assert.equal(
        (
          await assertCanaryReservationOwnership({
            ownerToken: staleTok,
            fencingGeneration: staleGen,
            now: new Date(),
          })
        ).ok,
        false
      );
      const jit = await revalidateCanaryReservationJustInTime({
        ownerToken: staleTok,
        fencingGeneration: staleGen,
        providerFetch: {
          ok: true,
          rows: [],
          fetchedAt: new Date().toISOString(),
          complete: true,
          accountScope: "acct-d3",
        },
        candidate: { providerInventoryMissing: true },
        env: ENV,
        now: new Date().toISOString(),
      });
      assert.equal(jit.ok, false);

      // New generation untouched
      const still = await assertCanaryReservationOwnership({
        ownerToken: reclaim.ownerToken,
        fencingGeneration: reclaim.fencingGeneration,
        now: new Date(),
      });
      assert.equal(still.ok, true);
    });

    test("M8.1-D3 real Mongo: exact expiry boundary + no skew renew; max lifetime", async () => {
      await resetSlot();
      const start = new Date();
      const leaseMs = 30 * 1000; // min allowed lease
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "boundary",
        binding: binding(),
        now: start,
        env: {
          ...ENV,
          M81_CANARY_RESERVATION_LEASE_MS: String(leaseMs),
          M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(5 * 60 * 1000),
        },
      });
      assert.equal(acq.ok, true, acq.reason);

      // D4: force lease to exact/past server boundary — caller now cannot revive.
      const leaseEnd = new Date(Date.now() - 1);
      await M81CanaryReservation.updateOne(
        { slotKey: M81_CANARY_SLOT_KEY },
        {
          $set: {
            status: "reserved",
            ownerToken: acq.ownerToken,
            fencingGeneration: acq.fencingGeneration,
            leaseExpiresAt: leaseEnd,
            maxLifetimeExpiresAt: new Date(Date.now() + 5 * 60 * 1000),
          },
        }
      );
      const renewAtExpiry = await renewCanaryReservation({
        ownerToken: acq.ownerToken,
        fencingGeneration: acq.fencingGeneration,
        now: new Date(leaseEnd.getTime() - 60_000), // favorable past caller clock
        env: {
          ...ENV,
          M81_CANARY_RESERVATION_LEASE_MS: String(leaseMs),
        },
        actorAdminId: "admin-a",
      });
      assert.equal(renewAtExpiry.ok, false);
      assert.ok(renewAtExpiry.invalidateHolder === true || renewAtExpiry.ok === false);

      // Favorable future-skewed caller now still cannot renew expired lease
      await M81CanaryReservation.updateOne(
        { slotKey: M81_CANARY_SLOT_KEY },
        {
          $set: {
            status: "reserved",
            ownerToken: acq.ownerToken,
            fencingGeneration: acq.fencingGeneration,
            leaseExpiresAt: leaseEnd,
            maxLifetimeExpiresAt: new Date(Date.now() + 5 * 60 * 1000),
          },
        }
      );
      const skewRenew = await renewCanaryReservation({
        ownerToken: acq.ownerToken,
        fencingGeneration: acq.fencingGeneration,
        now: new Date(Date.now() + Math.min(60_000, M81_CANARY_CLOCK_SKEW_MS / 2)),
        env: ENV,
        actorAdminId: "admin-a",
      });
      assert.equal(skewRenew.ok, false);
    });

    test("M8.1-D3 real Mongo: public view redaction; audit durability compensate", async () => {
      await resetSlot();
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-secret-xyz",
        reason: "redact",
        binding: binding({ e164: "+15559876543", credentialId: "cred-SECRET" }),
        now: new Date(),
        env: ENV,
      });
      assert.equal(acq.ok, true);
      const view = publicReservationView(
        await M81CanaryReservation.findOne({ slotKey: M81_CANARY_SLOT_KEY }).select("+ownerToken").lean()
      );
      const dumped = JSON.stringify(view);
      assert.equal(dumped.includes("+15559876543"), false);
      assert.equal(dumped.includes("cred-SECRET"), false);
      assert.equal(dumped.includes(acq.ownerToken), false);
      assert.equal(dumped.includes("admin-secret-xyz"), false);

      // Duplicate audit operationId fails closed path (unique index)
      const dupId = `dup-${Date.now()}`;
      await M81CanaryReservationAudit.create({
        operationId: dupId,
        action: "acquire",
        outcome: "ok",
      });
      let dupErr = null;
      try {
        await M81CanaryReservationAudit.create({
          operationId: dupId,
          action: "release",
          outcome: "ok",
        });
      } catch (err) {
        dupErr = err;
      }
      assert.ok(dupErr);
      assert.equal(dupErr.code, 11000);
    });

    test("M8.1-D3 real Mongo: process restart cannot resurrect released token", async () => {
      await resetSlot();
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "restart",
        binding: binding(),
        now: new Date(),
        env: ENV,
      });
      const tok = acq.ownerToken;
      const gen = acq.fencingGeneration;
      await releaseCanaryReservation({
        ownerToken: tok,
        fencingGeneration: gen,
        actorAdminId: "admin-a",
        reason: "done",
      });
      // Simulated restart holding old memory token
      assert.equal(
        (
          await assertCanaryReservationOwnership({
            ownerToken: tok,
            fencingGeneration: gen,
            now: new Date(),
          })
        ).ok,
        false
      );
      assert.equal(
        (
          await renewCanaryReservation({
            ownerToken: tok,
            fencingGeneration: gen,
            now: new Date(),
            env: ENV,
            actorAdminId: "admin-a",
          })
        ).ok,
        false
      );
    });

    test("M8.1-D3 real Mongo: renew races reclaim — at most one succeeds", async () => {
      await resetSlot();
      const start = new Date();
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "race",
        binding: binding(),
        now: start,
        env: {
          ...ENV,
          M81_CANARY_RESERVATION_LEASE_MS: String(30 * 1000),
        },
      });
      assert.equal(acq.ok, true, acq.reason);
      // Expire lease so reclaim is eligible
      await M81CanaryReservation.updateOne(
        { slotKey: M81_CANARY_SLOT_KEY },
        { $set: { leaseExpiresAt: new Date(Date.now() - 50) } }
      );
      const now = new Date();
      const [renewRes, reclaimRes] = await Promise.all([
        renewCanaryReservation({
          ownerToken: acq.ownerToken,
          fencingGeneration: acq.fencingGeneration,
          now,
          env: ENV,
          actorAdminId: "admin-a",
        }),
        acquireCanaryReservation({
          actorAdminId: "admin-b",
          reason: "reclaim-race",
          binding: binding({ evidenceFingerprint: "fp-race" }),
          now,
          env: ENV,
        }),
      ]);
      // Expired renew must fail; reclaim should win (or both fail closed — never dual-own)
      assert.equal(renewRes.ok, false);
      assert.equal(reclaimRes.ok, true);
      const docs = await M81CanaryReservation.find({
        slotKey: M81_CANARY_SLOT_KEY,
      })
        .select("+ownerToken")
        .lean();
      assert.equal(docs.length, 1);
      assert.ok(docs[0].fencingGeneration > acq.fencingGeneration);
      assert.notEqual(docs[0].ownerToken, acq.ownerToken);
    });

    test("M8.1-D3 real Mongo: concurrent renewals keep single gen + max lifetime", async () => {
      await resetSlot();
      const start = new Date();
      const leaseMs = 60 * 1000;
      const maxLifeMs = 5 * 60 * 1000; // min allowed max lifetime
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "concurrent-renew",
        binding: binding(),
        now: start,
        env: {
          ...ENV,
          M81_CANARY_RESERVATION_LEASE_MS: String(leaseMs),
          M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(maxLifeMs),
        },
      });
      assert.equal(acq.ok, true, acq.reason);
      const mid = new Date(start.getTime() + 20 * 1000);
      const renewEnv = {
        ...ENV,
        M81_CANARY_RESERVATION_LEASE_MS: String(leaseMs),
        M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(maxLifeMs),
      };
      const renews = await Promise.all(
        Array.from({ length: 8 }, () =>
          renewCanaryReservation({
            ownerToken: acq.ownerToken,
            fencingGeneration: acq.fencingGeneration,
            now: mid,
            env: renewEnv,
            actorAdminId: "admin-a",
          })
        )
      );
      assert.ok(renews.every((r) => r.ok), renews.find((r) => !r.ok)?.reason);
      assert.ok(renews.every((r) => r.fencingGeneration === acq.fencingGeneration));
      // Force max-lifetime into the past (server $$NOW) — renew must fail closed.
      await M81CanaryReservation.updateOne(
        { slotKey: M81_CANARY_SLOT_KEY },
        {
          $set: {
            leaseExpiresAt: new Date(Date.now() + 60_000),
            maxLifetimeExpiresAt: new Date(Date.now() - 1000),
          },
        }
      );
      const late = await renewCanaryReservation({
        ownerToken: acq.ownerToken,
        fencingGeneration: acq.fencingGeneration,
        now: new Date(Date.now() + 4 * 60_000), // skewed caller clock irrelevant
        env: renewEnv,
        actorAdminId: "admin-a",
      });
      assert.equal(late.ok, false, late.reason);
      assert.ok(
        late.reason === "max_lifetime_reached" ||
          late.reason === "lease_expired" ||
          late.reason === "lease_expired_or_max_lifetime" ||
          late.reason === "ownership_lost",
        late.reason
      );
    });

    test("M8.1-D3/D4 real Mongo: caller now is not lease authority", async () => {
      await resetSlot();
      // D4: malformed / far-future caller now must NOT control Mongo $$NOW acquire.
      const bad = await acquireCanaryReservation({
        actorAdminId: "a",
        reason: "bad-now",
        binding: binding(),
        now: "not-a-date",
        env: ENV,
      });
      assert.equal(bad.ok, true, bad.reason);
      assert.equal(bad.timeAuthority, "mongo_server_now");
      await resetSlot();
      const farFuture = new Date(Date.now() + M81_CANARY_CLOCK_SKEW_MS + 60_000);
      const fut = await acquireCanaryReservation({
        actorAdminId: "a",
        reason: "future",
        binding: binding(),
        now: farFuture,
        env: ENV,
      });
      assert.equal(fut.ok, true, fut.reason);
      assert.equal(fut.timeAuthority, "mongo_server_now");
    });

    test("M8.1-D3 real Mongo: expired reclaim with 16 simultaneous contenders", async () => {
      await resetSlot();
      const first = await acquireCanaryReservation({
        actorAdminId: "admin-0",
        reason: "seed",
        binding: binding(),
        now: new Date(),
        env: ENV,
      });
      assert.equal(first.ok, true);
      await M81CanaryReservation.updateOne(
        { slotKey: M81_CANARY_SLOT_KEY },
        { $set: { leaseExpiresAt: new Date(Date.now() - 2000) } }
      );
      const CONTENDERS = 16;
      const now = new Date();
      const results = await Promise.all(
        Array.from({ length: CONTENDERS }, (_, i) =>
          acquireCanaryReservation({
            actorAdminId: `reclaim-${i}`,
            reason: `reclaim-${i}`,
            binding: binding({
              applicationPhoneNumberId: `app-r-${i}`,
              evidenceFingerprint: `fp-r-${i}`,
            }),
            now,
            env: ENV,
          })
        )
      );
      assert.equal(results.filter((r) => r.ok).length, 1);
      assert.equal(results.filter((r) => !r.ok).length, CONTENDERS - 1);
      const doc = await M81CanaryReservation.findOne({ slotKey: M81_CANARY_SLOT_KEY }).select("+ownerToken").lean();
      assert.equal(doc.fencingGeneration, 2);
      assert.equal(doc.status, "reserved");
    });
  }
}
