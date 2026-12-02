/**
 * M8.1-D8: Token protection, audit-only non-authority, reconcile purity.
 *
 *   M81_D8_RESERVATION_INTEGRATION=1 \
 *   M81_D8_MONGODB_URI=mongodb://127.0.0.1:27034/otodial-m81d8 \
 *     node --test test/m81CanaryReservation.m81d8.tokenAuthority.integration.test.js
 *
 * Transport note: post-commit faults use installMongoosePostCommitFault
 * (simulated acknowledgement loss, not kernel TCP drop).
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
  releaseCanaryReservation,
  invalidateCanaryReservation,
  renewCanaryReservation,
  reconcileCanaryReservationSlot,
  buildReservationBinding,
  publicReservationView,
  publicOperationView,
  hashOpaqueValue,
  getM81CanaryReservationTestSupport,
} from "../src/services/m81CanaryReservationService.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";
import { installMongoosePostCommitFault } from "./helpers/m81CanaryReservationPostCommitFault.js";
import { installReservationPostCommitAckLossHookForTests } from "../src/services/m81CanaryReservationAtomicity.js";

process.env.M81_RESERVATION_TEST_SUPPORT = "1";
const _testSupport = getM81CanaryReservationTestSupport();
if (!_testSupport) {
  throw new Error("M81_RESERVATION_TEST_SUPPORT required for D8 internal helpers");
}
const { resolveMutationIdempotency } = _testSupport;

const URI = String(process.env.M81_D8_MONGODB_URI || "").trim();
const ENABLED =
  String(process.env.M81_D8_RESERVATION_INTEGRATION || "") === "1" && Boolean(URI);

const ENV = {
  M81_CANARY_RESERVATION_LEASE_MS: String(60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(10 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d8",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-app-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

const MARKER = `d8tok_${"a".repeat(48)}_UNIQUE`;

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d8",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-d8",
    e164: "+15551110001",
    providerPhoneNumberId: "pn-1",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d8-1",
    ownerUserId: "owner-d8-1",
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

function assertNoTokenLeak(payload, token) {
  const s = typeof payload === "string" ? payload : JSON.stringify(payload);
  assert.ok(!s.includes(token), `token leaked in: ${s.slice(0, 200)}`);
}

if (!ENABLED) {
  test(
    "M8.1-D8 token authority suite (skipped — set M81_D8_RESERVATION_INTEGRATION=1)",
    { skip: true },
    () => {}
  );
} else {
  const identity = describeMongoUriIdentity(URI, "M81_D8_MONGODB_URI");
  if (!identity.looksLocal) {
    test("M8.1-D8 refuses non-local Mongo", () => assert.fail("non-local"));
  } else {
    before(async () => {
      await mongoose.connect(URI, { serverSelectionTimeoutMS: 20000 });
      assert.ok(
        /^otodial-m81d[0-9]+$/i.test(String(mongoose.connection.name || "")),
        `unexpected db ${mongoose.connection.name}`
      );
    });
    after(async () => {
      await resetAll().catch(() => {});
      await mongoose.disconnect().catch(() => {});
    });

    test("M8.1-D8 serialization: lean/toJSON/reconcile never expose ownerToken", async () => {
      await resetAll();
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "ser",
        binding: binding(),
        env: ENV,
      });
      assert.equal(acq.ok, true);
      const tok = acq.ownerToken;
      assert.ok(tok && tok.length > 16);

      const plainLean = await M81CanaryReservation.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
      }).lean();
      assert.equal(plainLean.ownerToken, undefined);
      assertNoTokenLeak(plainLean, tok);

      const doc = await M81CanaryReservation.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
      }).select("+ownerToken");
      assertNoTokenLeak(doc.toJSON(), tok);
      assertNoTokenLeak(doc.toObject(), tok);
      assertNoTokenLeak(publicReservationView(doc), tok);
      assert.equal(publicReservationView(doc).ownerTokenRedacted, null);

      const rec = await reconcileCanaryReservationSlot({
        operationId: acq.operationId,
        expectedOwnerToken: tok,
        expectedFencingGeneration: acq.fencingGeneration,
      });
      assert.equal(rec.ownershipMatch, true);
      assertNoTokenLeak(rec, tok);
      assert.ok(!("ownerToken" in (rec.reservation || {})));

      const journal = await M81CanaryReservationOperation.findOne({
        operationId: acq.operationId,
      }).lean();
      assertNoTokenLeak(publicOperationView(journal), tok);
      assertNoTokenLeak(journal, tok);

      const audit = await M81CanaryReservationAudit.findOne({
        operationId: acq.operationId,
      }).lean();
      assertNoTokenLeak(audit, tok);
      assert.ok(String(audit.ownerTokenRedacted || "").includes("…") || !audit.ownerTokenRedacted);
    });

    test("M8.1-D8 audit-only never restores token or owns slot", async () => {
      await resetAll();
      const opId = `d8-aud-${Date.now()}`;
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "aud",
        binding: binding(),
        env: ENV,
        operationId: opId,
      });
      assert.equal(acq.ok, true);

      // Newer owner
      await releaseCanaryReservation({
        ownerToken: acq.ownerToken,
        fencingGeneration: acq.fencingGeneration,
        actorAdminId: "admin-a",
        reason: "done",
      });
      const b = await acquireCanaryReservation({
        actorAdminId: "admin-b",
        reason: "next",
        binding: binding({ evidenceFingerprint: "fp-b" }),
        env: ENV,
      });
      assert.equal(b.ok, true);

      // Keep old audit; remove old journal; force adversarial audit-only look
      await M81CanaryReservationOperation.deleteOne({ operationId: opId });
      const idem = await resolveMutationIdempotency({
        operationId: opId,
        expectedOkActions: ["acquire", "reclaim"],
      });
      assert.equal(idem.kind, "committed_superseded");
      assert.equal(idem.currentOwnership, false);
      assert.ok(!idem.recoverableToken);
      assert.equal(idem.historicalEvidence, "audit_only");

      const replay = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "aud",
        binding: binding(),
        env: ENV,
        operationId: opId,
      });
      assert.equal(replay.ok, false);
      assert.ok(!replay.ownerToken);
      assert.ok(replay.ownerToken !== b.ownerToken);

      const slot = await M81CanaryReservation.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
      })
        .select("+ownerToken")
        .lean();
      assert.equal(slot.ownerToken, b.ownerToken);
    });

    test("M8.1-D8 journal committed_current alone cannot recover token", async () => {
      await resetAll();
      const opId = `d8-j-${Date.now()}`;
      const a = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "j",
        binding: binding(),
        env: ENV,
        operationId: opId,
      });
      await releaseCanaryReservation({
        ownerToken: a.ownerToken,
        fencingGeneration: a.fencingGeneration,
        actorAdminId: "admin-a",
        reason: "x",
      });
      const b = await acquireCanaryReservation({
        actorAdminId: "admin-b",
        reason: "nb",
        binding: binding({ evidenceFingerprint: "fp-nb" }),
        env: ENV,
      });
      // Force old journal to claim current
      await M81CanaryReservationOperation.updateOne(
        { operationId: opId },
        {
          $set: {
            status: "committed_current",
            ownerTokenHash: hashOpaqueValue(b.ownerToken),
            fencingGeneration: b.fencingGeneration,
            supersededByOperationId: null,
          },
        }
      );
      const replay = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "j",
        binding: binding(),
        env: ENV,
        operationId: opId,
      });
      assert.equal(replay.ok, false);
      assert.ok(!replay.ownerToken);
      assert.notEqual(replay.ownerToken, b.ownerToken);
    });

    test("M8.1-D8 release/invalidate/expire/reclaim invalidate old token recovery", async () => {
      await resetAll();
      const opRel = `d8-rel-${Date.now()}`;
      const a = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "lifecycle",
        binding: binding(),
        env: ENV,
        operationId: opRel,
      });
      await releaseCanaryReservation({
        ownerToken: a.ownerToken,
        fencingGeneration: a.fencingGeneration,
        actorAdminId: "admin-a",
        reason: "rel",
      });
      let replay = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "lifecycle",
        binding: binding(),
        env: ENV,
        operationId: opRel,
      });
      assert.equal(replay.ok, false);
      assert.ok(!replay.ownerToken);

      await resetAll();
      const opInv = `d8-inv-${Date.now()}`;
      const inv = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "inv",
        binding: binding(),
        env: ENV,
        operationId: opInv,
      });
      await invalidateCanaryReservation({
        ownerToken: inv.ownerToken,
        fencingGeneration: inv.fencingGeneration,
        actorAdminId: "admin-a",
        reason: "inv",
      });
      replay = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "inv",
        binding: binding(),
        env: ENV,
        operationId: opInv,
      });
      assert.equal(replay.ok, false);

      await resetAll();
      const opExp = `d8-exp-${Date.now()}`;
      const exp = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "exp",
        binding: binding(),
        env: ENV,
        operationId: opExp,
      });
      await M81CanaryReservation.updateOne(
        { slotKey: M81_CANARY_SLOT_KEY },
        { $set: { leaseExpiresAt: new Date(Date.now() - 1000) } }
      );
      const reclaimer = await acquireCanaryReservation({
        actorAdminId: "admin-b",
        reason: "reclaim",
        binding: binding({ evidenceFingerprint: "fp-rc" }),
        env: ENV,
      });
      assert.equal(reclaimer.ok, true);
      replay = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "exp",
        binding: binding(),
        env: ENV,
        operationId: opExp,
      });
      assert.equal(replay.ok, false);
      assert.ok(!replay.ownerToken);
      assert.notEqual(replay.ownerToken, reclaimer.ownerToken);

      const staleRenew = await renewCanaryReservation({
        ownerToken: exp.ownerToken,
        fencingGeneration: exp.fencingGeneration,
        env: ENV,
        actorAdminId: "admin-a",
      });
      assert.equal(staleRenew.ok, false);
    });

    test("M8.1-D8 reconcile is pure + ack-loss still recovers via slot authority", async () => {
      await resetAll();
      const opId = `d8-ack-${Date.now()}`;
      const restore = installReservationPostCommitAckLossHookForTests(() => {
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
          reason: "ack",
          binding: binding(),
          env: ENV,
          operationId: opId,
        });
      } finally {
        restore();
      }
      assert.equal(lost.indeterminate, true);

      const beforeSlot = await M81CanaryReservation.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
      })
        .select("+ownerToken")
        .lean();
      assert.ok(beforeSlot);
      const beforeOps = await M81CanaryReservationOperation.countDocuments({});
      const beforeAud = await M81CanaryReservationAudit.countDocuments({});

      const snap = {
        status: beforeSlot.status,
        gen: beforeSlot.fencingGeneration,
        lease: beforeSlot.leaseExpiresAt?.getTime?.() || beforeSlot.leaseExpiresAt,
        op: beforeSlot.lastSuccessfulOperationId,
        tok: beforeSlot.ownerToken,
      };

      for (let i = 0; i < 3; i += 1) {
        await reconcileCanaryReservationSlot({
          operationId: opId,
          expectedOwnerToken: snap.tok,
          expectedFencingGeneration: snap.gen,
        });
      }

      const afterSlot = await M81CanaryReservation.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
      })
        .select("+ownerToken")
        .lean();
      assert.equal(afterSlot.status, snap.status);
      assert.equal(afterSlot.fencingGeneration, snap.gen);
      assert.equal(afterSlot.ownerToken, snap.tok);
      assert.equal(afterSlot.lastSuccessfulOperationId, snap.op);
      assert.equal(
        await M81CanaryReservationOperation.countDocuments({}),
        beforeOps
      );
      assert.equal(
        await M81CanaryReservationAudit.countDocuments({}),
        beforeAud
      );

      const healed = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "ack",
        binding: binding(),
        env: ENV,
        operationId: opId,
      });
      assert.equal(healed.ok, true);
      assert.equal(healed.ownerToken, snap.tok);
      assert.equal(healed.fencingGeneration, snap.gen);
    });

    test("M8.1-D8 marker token absent from diagnostic surfaces", async () => {
      await resetAll();
      // Inject marker into slot after acquire for leakage scan of public paths
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "mark",
        binding: binding(),
        env: ENV,
      });
      await M81CanaryReservation.updateOne(
        { slotKey: M81_CANARY_SLOT_KEY },
        { $set: { ownerToken: MARKER } }
      );
      // Keep journal hash consistent so we don't confuse other paths
      await M81CanaryReservationOperation.updateOne(
        { operationId: acq.operationId },
        { $set: { ownerTokenHash: hashOpaqueValue(MARKER) } }
      );

      const lean = await M81CanaryReservation.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
      }).lean();
      assertNoTokenLeak(lean, MARKER);
      assertNoTokenLeak(
        publicReservationView(
          await M81CanaryReservation.findOne({
            slotKey: M81_CANARY_SLOT_KEY,
          }).select("+ownerToken")
        ),
        MARKER
      );
      const rec = await reconcileCanaryReservationSlot({
        operationId: acq.operationId,
      });
      assertNoTokenLeak(rec, MARKER);
    });
  }
}
