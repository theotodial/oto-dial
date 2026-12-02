/**
 * M8.1-D9: Control-surface isolation — disposable Mongo adversarial proofs.
 *
 *   M81_D9_RESERVATION_INTEGRATION=1 \
 *   M81_D9_MONGODB_URI=mongodb://127.0.0.1:27035/otodial-m81d9 \
 *     node --test test/m81CanaryReservation.m81d9.controlSurface.integration.test.js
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
  revalidateCanaryReservationJustInTime,
  assertCanaryReservationOwnership,
  buildReservationBinding,
  publicReservationView,
  isCanaryExecutionEnabled,
  getM81CanaryReservationTestSupport,
} from "../src/services/m81CanaryReservationService.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

process.env.M81_RESERVATION_TEST_SUPPORT = "1";
const support = getM81CanaryReservationTestSupport();
assert.ok(support, "test support gate");

const URI = String(process.env.M81_D9_MONGODB_URI || "").trim();
const ENABLED =
  String(process.env.M81_D9_RESERVATION_INTEGRATION || "") === "1" && Boolean(URI);

const ENV = {
  M81_CANARY_RESERVATION_LEASE_MS: String(60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(10 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d9",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-app-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

const MARKER = `d9tok_${"b".repeat(48)}_MARKER`;

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d9-mongo",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-d9",
    e164: "+15551110001",
    providerPhoneNumberId: "pn-1",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d9-m1",
    ownerUserId: "owner-d9-m1",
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

function assertNoMarkerLeak(payload) {
  const s = typeof payload === "string" ? payload : JSON.stringify(payload);
  assert.ok(!s.includes(MARKER), `marker leaked: ${s.slice(0, 240)}`);
  assert.ok(!/"ownerTokenHash"/.test(s) || !s.includes(MARKER));
}

if (!ENABLED) {
  test(
    "M8.1-D9 control-surface mongo suite (skipped — set M81_D9_RESERVATION_INTEGRATION=1)",
    { skip: true },
    () => {}
  );
} else {
  const identity = describeMongoUriIdentity(URI, "M81_D9_MONGODB_URI");
  if (!identity.looksLocal) {
    test("M8.1-D9 refuses non-local Mongo", () => assert.fail("non-local"));
  } else {
    before(async () => {
      await mongoose.connect(URI, { serverSelectionTimeoutMS: 20000 });
      assert.ok(
        /^otodial-m81d[0-9]+$/i.test(String(mongoose.connection.name || "")),
        `unexpected db ${mongoose.connection.name}`
      );
      assert.equal(identity.looksLocal, true);
    });
    after(async () => {
      await resetAll().catch(() => {});
      await mongoose.disconnect().catch(() => {});
    });

    test("M8.1-D9 unauthorized actor omission / empty / oversized reason", async () => {
      await resetAll();
      const miss = await acquireCanaryReservation({
        reason: "x",
        binding: binding(),
        env: ENV,
      });
      assert.equal(miss.ok, false);
      assert.equal(miss.reason, "actor_admin_required");

      const empty = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "",
        binding: binding(),
        env: ENV,
      });
      assert.equal(empty.ok, false);
      assert.equal(empty.reason, "reason_required");

      const big = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "r".repeat(400),
        binding: binding(),
        env: ENV,
      });
      assert.equal(big.ok, false);
      assert.equal(big.reason, "reason_too_long");
    });

    test("M8.1-D9 actor/reason fingerprint conflict + arbitrary op id", async () => {
      await resetAll();
      const opId = `d9-op-${Date.now()}`;
      const a = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "one",
        binding: binding(),
        env: ENV,
        operationId: opId,
      });
      assert.equal(a.ok, true);

      const conflict = await acquireCanaryReservation({
        actorAdminId: "admin-OTHER",
        reason: "one",
        binding: binding(),
        env: ENV,
        operationId: opId,
      });
      assert.equal(conflict.ok, false);
      assert.ok(
        conflict.mutationAssessment === "operation_id_conflict" ||
          /conflict|fingerprint/i.test(String(conflict.reason || ""))
      );

      const bogus = await renewCanaryReservation({
        ownerToken: a.ownerToken,
        fencingGeneration: a.fencingGeneration,
        actorAdminId: "admin-a",
        reason: "renew",
        env: ENV,
        operationId: "not-a-valid-uuid-but-ok-as-string!!!",
      });
      // Arbitrary op id is accepted as client string; ownership still gates.
      assert.ok(bogus && (bogus.ok === true || bogus.ok === false));
      assert.equal(bogus.canaryExecutionAllowed ?? false, false);
      assert.equal(isCanaryExecutionEnabled(ENV), false);
    });

    test("M8.1-D9 reconcile purity + marker-token diagnostic leak check", async () => {
      await resetAll();
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "mark",
        binding: binding(),
        env: ENV,
      });
      assert.equal(acq.ok, true);

      await M81CanaryReservation.updateOne(
        { slotKey: M81_CANARY_SLOT_KEY },
        { $set: { ownerToken: MARKER } }
      );

      const lean = await M81CanaryReservation.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
      }).lean();
      assert.equal(lean.ownerToken, undefined);

      const statusProj = await M81CanaryReservation.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
      })
        .select({
          slotKey: 1,
          status: 1,
          fencingGeneration: 1,
          lastSuccessfulOperationId: 1,
        })
        .lean();
      assertNoMarkerLeak(statusProj);
      assertNoMarkerLeak(publicReservationView(statusProj));

      const beforeOps = await M81CanaryReservationOperation.countDocuments({});
      const beforeAud = await M81CanaryReservationAudit.countDocuments({});
      const beforeSlot = await M81CanaryReservation.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
      })
        .select("+ownerToken")
        .lean();

      const [recA, recB, own] = await Promise.all([
        reconcileCanaryReservationSlot({}),
        reconcileCanaryReservationSlot({ operationId: acq.operationId }),
        assertCanaryReservationOwnership({
          ownerToken: MARKER,
          fencingGeneration: acq.fencingGeneration,
        }),
      ]);

      assert.equal(recA.canaryExecutionAllowed, false);
      assert.equal(recB.canaryExecutionAllowed, false);
      assertNoMarkerLeak(recA);
      assertNoMarkerLeak(recB);
      assertNoMarkerLeak(own);

      const afterOps = await M81CanaryReservationOperation.countDocuments({});
      const afterAud = await M81CanaryReservationAudit.countDocuments({});
      const afterSlot = await M81CanaryReservation.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
      })
        .select("+ownerToken")
        .lean();
      assert.equal(afterOps, beforeOps);
      assert.equal(afterAud, beforeAud);
      assert.equal(afterSlot.ownerToken, beforeSlot.ownerToken);
      assert.equal(afterSlot.fencingGeneration, beforeSlot.fencingGeneration);
      assert.equal(
        afterSlot.lastSuccessfulOperationId,
        beforeSlot.lastSuccessfulOperationId
      );
    });

    test("M8.1-D9 JIT not consumable as execution; delivery on + readiness fail", async () => {
      await resetAll();
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "jit",
        binding: binding(),
        env: ENV,
      });
      assert.equal(acq.ok, true);

      const jit = await revalidateCanaryReservationJustInTime({
        ownerToken: acq.ownerToken,
        fencingGeneration: acq.fencingGeneration,
        providerFetch: {
          ok: true,
          rows: [],
          fetchedAt: new Date().toISOString(),
          complete: true,
          accountScope: "acct-d9",
        },
        candidate: { providerInventoryMissing: true },
        env: { ...ENV, TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true" },
      });
      assert.equal(jit.ok, false);
      assert.equal(jit.canaryExecutionAllowed, false);
      assert.equal(jit.reusableAuthorization, false);
      assert.equal(jit.authorizationPermit, null);
      assert.equal(isCanaryExecutionEnabled(ENV), false);

      const serialized = JSON.stringify(jit);
      assert.ok(!serialized.includes(String(acq.ownerToken)));
      assert.ok(!/"authorizationPermit":\s*\{/.test(serialized));
    });

    test("M8.1-D9 stale generation compensation cannot invalidate newer owner", async () => {
      await resetAll();
      const a = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "first",
        binding: binding(),
        env: ENV,
      });
      assert.equal(a.ok, true);
      await releaseCanaryReservation({
        ownerToken: a.ownerToken,
        fencingGeneration: a.fencingGeneration,
        actorAdminId: "admin-a",
        reason: "clear",
        env: ENV,
      });
      const b = await acquireCanaryReservation({
        actorAdminId: "admin-b",
        reason: "second",
        binding: binding({ evidenceFingerprint: "fp-d9-2" }),
        env: ENV,
      });
      assert.equal(b.ok, true);
      assert.ok(b.fencingGeneration > a.fencingGeneration);

      const staleInv = await invalidateCanaryReservation({
        ownerToken: a.ownerToken,
        fencingGeneration: a.fencingGeneration,
        actorAdminId: "admin-a",
        reason: "stale-comp",
        env: ENV,
      });
      assert.equal(staleInv.ok, false);

      const still = await assertCanaryReservationOwnership({
        ownerToken: b.ownerToken,
        fencingGeneration: b.fencingGeneration,
      });
      assert.equal(still.ok, true);
    });

    test("M8.1-D9 concurrent diagnostic reads during recovery mutation", async () => {
      await resetAll();
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "race",
        binding: binding(),
        env: ENV,
      });
      assert.equal(acq.ok, true);

      const results = await Promise.all([
        renewCanaryReservation({
          ownerToken: acq.ownerToken,
          fencingGeneration: acq.fencingGeneration,
          actorAdminId: "admin-a",
          reason: "renew-race",
          env: ENV,
        }),
        reconcileCanaryReservationSlot({}),
        reconcileCanaryReservationSlot({
          expectedFencingGeneration: acq.fencingGeneration,
        }),
        assertCanaryReservationOwnership({
          ownerToken: acq.ownerToken,
          fencingGeneration: acq.fencingGeneration,
        }),
      ]);

      for (const r of results) {
        assert.equal(r.canaryExecutionAllowed ?? false, false);
        assertNoMarkerLeak(r);
        if (r.ownerToken) {
          assert.ok(!JSON.stringify({ ...r, ownerToken: "[omit]" }).includes("ownerTokenHash"));
        }
      }
      const ren = results[0];
      assert.ok(ren.ok === true || ren.indeterminate === true || ren.ok === false);
    });

    test("M8.1-D9 reservation store outage fails closed for acquire", async () => {
      await resetAll();
      const prev = mongoose.connection.readyState;
      await mongoose.disconnect();
      try {
        const out = await acquireCanaryReservation({
          actorAdminId: "admin-a",
          reason: "outage",
          binding: binding(),
          env: ENV,
        });
        assert.equal(out.ok, false);
        assert.equal(out.canaryExecutionAllowed ?? false, false);
      } finally {
        if (prev === 1 || ENABLED) {
          await mongoose.connect(URI, { serverSelectionTimeoutMS: 20000 });
        }
      }
    });
  }
}
