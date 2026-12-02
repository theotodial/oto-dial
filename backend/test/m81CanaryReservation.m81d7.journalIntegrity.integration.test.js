/**
 * M8.1-D7: Journal concurrency, recovery integrity, hash-only token handling.
 *
 *   M81_D7_RESERVATION_INTEGRATION=1 \
 *   M81_D7_MONGODB_URI=mongodb://127.0.0.1:27033/otodial-m81d7 \
 *     node --test test/m81CanaryReservation.m81d7.journalIntegrity.integration.test.js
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
import M81CanaryReservationOperation, {
  M81_CANARY_OPERATION_TERMINAL,
} from "../src/models/M81CanaryReservationOperation.js";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  releaseCanaryReservation,
  reconcileCanaryReservationSlot,
  buildReservationBinding,
  buildReservationRequestFingerprint,
  publicOperationView,
  hashOpaqueValue,
  getM81CanaryReservationTestSupport,
} from "../src/services/m81CanaryReservationService.js";
import { mintTestHarnessMutationAuthority } from "../src/services/m81CanaryReservationMutationAuthority.testMint.js";
import { M81_RESERVATION_AUTHORITY_SOURCES } from "../src/services/m81CanaryReservationMutationAuthority.seal.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";
import { installMongoosePostCommitFault } from "./helpers/m81CanaryReservationPostCommitFault.js";
import { installReservationPostCommitAckLossHookForTests } from "../src/services/m81CanaryReservationAtomicity.js";

process.env.M81_RESERVATION_TEST_SUPPORT = "1";
process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
if (!process.env.NODE_ENV || process.env.NODE_ENV === "production") {
  process.env.NODE_ENV = "test";
}
const _testSupport = getM81CanaryReservationTestSupport();
if (!_testSupport) {
  throw new Error("M81_RESERVATION_TEST_SUPPORT required for D7 internal helpers");
}
const {
  beginPendingOperation,
  recordCommittedOperation,
  supersedePriorOperations,
  markOperationCompensated,
} = _testSupport;

const AUTH_SOURCE = M81_RESERVATION_AUTHORITY_SOURCES.TEST_HARNESS;

function mintActor(actorAdminId, reason) {
  const minted = mintTestHarnessMutationAuthority({
    env: ENV,
    actorAdminId,
    reason,
  });
  assert.equal(minted.ok, true, minted.reason);
  return minted.authority;
}

const URI = String(process.env.M81_D7_MONGODB_URI || "").trim();
const ENABLED =
  String(process.env.M81_D7_RESERVATION_INTEGRATION || "") === "1" && Boolean(URI);

const ENV = {
  NODE_ENV: "test",
  M81_RESERVATION_DISPOSABLE_TEST: "1",
  M81_RESERVATION_TEST_SUPPORT: "1",
  M81_CANARY_RESERVATION_LEASE_MS: String(60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(10 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d7",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-app-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d7",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-d7",
    e164: "+15551110001",
    providerPhoneNumberId: "pn-1",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d7-1",
    ownerUserId: "owner-d7-1",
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
    "M8.1-D7 journal integrity suite (skipped — set M81_D7_RESERVATION_INTEGRATION=1)",
    { skip: true },
    () => {}
  );
} else {
  const identity = describeMongoUriIdentity(URI, "M81_D7_MONGODB_URI");
  if (!identity.looksLocal) {
    test("M8.1-D7 refuses non-local Mongo", () => assert.fail("non-local"));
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

    for (const n of [2, 8, 16, 32]) {
      test(`M8.1-D7 concurrent identical acquire n=${n} → one gen/token`, async () => {
        await resetAll();
        const opId = `d7-conc-${n}-${Date.now()}`;
        const authority = mintActor("admin-a", "conc");
        const results = await Promise.all(
          Array.from({ length: n }, () =>
            acquireCanaryReservation({
              actorAdminId: "admin-a",
              reason: "conc",
              binding: binding(),
              env: ENV,
              mutationAuthority: authority,
              operationId: opId,
            })
          )
        );
        const ok = results.filter((r) => r.ok);
        assert.ok(
          ok.length >= 1,
          `expected >=1 ok; sample=${JSON.stringify(results[0])}`
        );
        assert.equal(new Set(ok.map((r) => r.ownerToken)).size, 1);
        assert.equal(new Set(ok.map((r) => r.fencingGeneration)).size, 1);
        assert.equal(
          await M81CanaryReservationOperation.countDocuments({
            operationId: opId,
          }),
          1
        );
        const slot = await M81CanaryReservation.findOne({ slotKey: M81_CANARY_SLOT_KEY }).select("+ownerToken").lean();
        assert.equal(slot.fencingGeneration, ok[0].fencingGeneration);
        const journal = await M81CanaryReservationOperation.findOne({
          operationId: opId,
        })
          .select("+ownerTokenCurrent")
          .lean();
        assert.equal(journal.ownerTokenCurrent, null);
        assert.ok(journal.ownerTokenHash);
        assert.equal(
          journal.ownerTokenHash,
          hashOpaqueValue(slot.ownerToken)
        );
      });
    }

    test("M8.1-D7 same opId different actors/actions/fingerprints → conflict", async () => {
      await resetAll();
      const opId = `d7-fp-${Date.now()}`;
      const authA = mintActor("admin-a", "one");
      const a = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "one",
        binding: binding(),
        env: ENV,
        mutationAuthority: authA,
        operationId: opId,
      });
      assert.equal(a.ok, true);

      const authOther = mintActor("admin-OTHER", "one");
      const badActor = await acquireCanaryReservation({
        actorAdminId: "admin-OTHER",
        reason: "one",
        binding: binding(),
        env: ENV,
        mutationAuthority: authOther,
        operationId: opId,
      });
      assert.equal(badActor.ok, false);
      assert.equal(badActor.mutationAssessment, "operation_id_conflict");

      const badReason = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "DIFFERENT",
        binding: binding(),
        env: ENV,
        mutationAuthority: authA,
        operationId: opId,
      });
      assert.equal(badReason.ok, false);
      assert.equal(badReason.mutationAssessment, "operation_id_conflict");

      // D32.1/D34: sessionless journal commit outside ALS fails closed (preferred),
      // or refuses with OPERATION_ID_CONFLICT if invoked under a mutation context.
      await assert.rejects(
        () =>
          recordCommittedOperation({
            operationId: opId,
            action: "renew",
            requestFingerprint: buildReservationRequestFingerprint({
              action: "renew",
              actorAdminId: "admin-a",
              reason: "renew",
              authorizationSource: AUTH_SOURCE,
            }),
            actorAdminId: "admin-a",
            fencingGeneration: a.fencingGeneration,
            ownerToken: a.ownerToken,
            statusAfter: "reserved",
          }),
        (err) =>
          err.code === "OPERATION_ID_CONFLICT" ||
          err.reason === "journal_commit_requires_mutation_context" ||
          err.code === "MUTATION_WRITE_BOUNDARY"
      );

      const slot = await M81CanaryReservation.findOne({ slotKey: M81_CANARY_SLOT_KEY }).select("+ownerToken").lean();
      assert.equal(slot.ownerToken, a.ownerToken);
    });

    test("M8.1-D7 pending journal + dual heal; no plaintext token; supersession blocks resurrection", async () => {
      await resetAll();
      const opId = `d7-pend-${Date.now()}`;
      const authA = mintActor("admin-a", "pend");
      const fp = buildReservationRequestFingerprint({
        action: "acquire",
        actorAdminId: "admin-a",
        reason: "pend",
        binding: binding(),
        leaseMs: 60_000,
        maxLifeMs: 600_000,
        authorizationSource: AUTH_SOURCE,
      });
      await beginPendingOperation({
        operationId: opId,
        action: "acquire",
        requestFingerprint: fp,
        actorAdminId: "admin-a",
        reason: "pend",
      });
      let pending = await M81CanaryReservationOperation.findOne({
        operationId: opId,
      }).lean();
      assert.equal(pending.status, "pending");

      const recPending = await reconcileCanaryReservationSlot({
        operationId: opId,
      });
      // Slot may not exist yet — pending alone is indeterminate or slot_missing.
      assert.ok(
        ["outcome_indeterminate", "slot_missing"].includes(
          recPending.mutationAssessment
        ),
        recPending.mutationAssessment
      );

      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "pend",
        binding: binding(),
        env: ENV,
        mutationAuthority: authA,
        operationId: opId,
      });
      assert.equal(acq.ok, true);
      pending = await M81CanaryReservationOperation.findOne({
        operationId: opId,
      }).lean();
      assert.equal(pending.status, "committed_current");

      // Dual heal race after deleting journal (crash before journal)
      const token = acq.ownerToken;
      const gen = acq.fencingGeneration;
      await M81CanaryReservationOperation.deleteOne({ operationId: opId });
      const healResults = await Promise.all([
        acquireCanaryReservation({
          actorAdminId: "admin-a",
          reason: "pend",
          binding: binding(),
          env: ENV,
          mutationAuthority: authA,
          operationId: opId,
        }),
        acquireCanaryReservation({
          actorAdminId: "admin-a",
          reason: "pend",
          binding: binding(),
          env: ENV,
          mutationAuthority: authA,
          operationId: opId,
        }),
      ]);
      const healedOk = healResults.filter((r) => r.ok);
      assert.ok(
        healedOk.length >= 1,
        `heal sample=${JSON.stringify(healResults.map((r) => ({ ok: r.ok, reason: r.reason, assessment: r.mutationAssessment })))}`
      );
      assert.ok(healedOk.every((r) => r.ownerToken === token));
      assert.ok(healedOk.every((r) => r.fencingGeneration === gen));
      assert.equal(
        await M81CanaryReservationOperation.countDocuments({
          operationId: opId,
        }),
        1
      );

      await supersedePriorOperations({
        exceptOperationId: "other",
        supersededByOperationId: "other",
      });
      const afterSup = await M81CanaryReservationOperation.findOne({
        operationId: opId,
      }).lean();
      assert.equal(afterSup.status, "committed_superseded");

      // D32.1: sessionless resurrection attempt fails closed outside ALS.
      await assert.rejects(
        () =>
          recordCommittedOperation({
            operationId: opId,
            action: "acquire",
            requestFingerprint: fp,
            actorAdminId: "admin-a",
            reason: "pend",
            fencingGeneration: gen,
            ownerToken: token,
            statusAfter: "reserved",
          }),
        (err) =>
          err.reason === "journal_commit_requires_mutation_context" ||
          err.code === "MUTATION_WRITE_BOUNDARY" ||
          err.code === "OPERATION_ID_CONFLICT"
      );
      const still = await M81CanaryReservationOperation.findOne({
        operationId: opId,
      }).lean();
      assert.equal(still.status, "committed_superseded");
      assert.ok(M81_CANARY_OPERATION_TERMINAL.includes(still.status));
    });

    test("M8.1-D7 slot/journal divergence matrix + audit mismatch", async () => {
      await resetAll();
      const opA = `d7-div-a-${Date.now()}`;
      const authA = mintActor("admin-a", "div");
      const a = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "div",
        binding: binding(),
        env: ENV,
        mutationAuthority: authA,
        operationId: opA,
      });
      assert.equal(a.ok, true);

      let rec = await reconcileCanaryReservationSlot({
        operationId: opA,
        expectedOwnerToken: a.ownerToken,
        expectedFencingGeneration: a.fencingGeneration,
      });
      assert.equal(rec.mutationAssessment, "committed_current");
      assert.equal(rec.ownershipMatch, true);
      assert.ok(!String(JSON.stringify(rec)).includes(a.ownerToken));

      // Journal + audit missing, slot matches → recovery required
      await M81CanaryReservationOperation.deleteOne({ operationId: opA });
      await M81CanaryReservationAudit.deleteOne({ operationId: opA });
      rec = await reconcileCanaryReservationSlot({ operationId: opA });
      assert.equal(rec.mutationAssessment, "committed_audit_missing");

      // Restore via replay
      const replay = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "div",
        binding: binding(),
        env: ENV,
        mutationAuthority: authA,
        operationId: opA,
      });
      assert.equal(
        replay.ok,
        true,
        `replay=${JSON.stringify({ ok: replay.ok, reason: replay.reason, assessment: replay.mutationAssessment })}`
      );

      // Newer op on slot; old journal still current until supersede
      const opB = `d7-div-b-${Date.now()}`;
      await releaseCanaryReservation({
        ownerToken: a.ownerToken,
        fencingGeneration: a.fencingGeneration,
        actorAdminId: "admin-a",
        reason: "clear",
        mutationAuthority: authA,
        env: ENV,
      });
      const authB = mintActor("admin-b", "next");
      const b = await acquireCanaryReservation({
        actorAdminId: "admin-b",
        reason: "next",
        binding: binding({ evidenceFingerprint: "fp-b" }),
        env: ENV,
        mutationAuthority: authB,
        operationId: opB,
      });
      assert.equal(b.ok, true);

      // Force stale journal to claim current (adversarial DB state)
      await M81CanaryReservationOperation.updateOne(
        { operationId: opA },
        {
          $set: {
            status: "committed_current",
            supersededByOperationId: null,
            ownerTokenHash: hashOpaqueValue("not-bs-token"),
          },
        }
      );
      rec = await reconcileCanaryReservationSlot({ operationId: opA });
      assert.equal(rec.mutationAssessment, "operation_id_conflict");
      assert.equal(rec.journalAuditDivergence, "journal_current_slot_diverged");

      const staleReplay = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "div",
        binding: binding(),
        env: ENV,
        mutationAuthority: authA,
        operationId: opA,
      });
      assert.equal(staleReplay.ok, false);
      assert.ok(!staleReplay.ownerToken);
      assert.ok(staleReplay.ownerToken !== b.ownerToken);

      const slot = await M81CanaryReservation.findOne({ slotKey: M81_CANARY_SLOT_KEY }).select("+ownerToken").lean();
      assert.equal(slot.ownerToken, b.ownerToken);

      // Audit action mismatch
      await M81CanaryReservationAudit.updateOne(
        { operationId: opB },
        { $set: { action: "renew" } }
      );
      rec = await reconcileCanaryReservationSlot({ operationId: opB });
      assert.equal(rec.mutationAssessment, "operation_id_conflict");
      assert.equal(rec.journalAuditDivergence, "audit_action_mismatch");
    });

    test("M8.1-D7 post-commit journal ack loss + compensated transition + public view", async () => {
      await resetAll();
      const opId = `d7-ack-${Date.now()}`;
      const authA = mintActor("admin-a", "ack");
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
          mutationAuthority: authA,
          operationId: opId,
        });
      } finally {
        restore();
      }
      assert.equal(lost.ok, false);
      assert.equal(lost.indeterminate, true);

      const before = await M81CanaryReservation.findOne({ slotKey: M81_CANARY_SLOT_KEY }).select("+ownerToken").lean();
      assert.ok(before);
      assert.equal(before.lastSuccessfulOperationId, opId);

      const healed = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "ack",
        binding: binding(),
        env: ENV,
        mutationAuthority: authA,
        operationId: opId,
      });
      assert.equal(healed.ok, true);
      assert.equal(healed.ownerToken, before.ownerToken);

      const journal = await M81CanaryReservationOperation.findOne({
        operationId: opId,
      })
        .select("+ownerTokenCurrent")
        .lean();
      assert.equal(journal.ownerTokenCurrent ?? null, null);
      assert.ok(journal.ownerTokenHash);
      const pub = publicOperationView(journal);
      assert.ok(!("ownerTokenCurrent" in pub) || pub.ownerTokenCurrent == null);
      assert.ok(!("ownerTokenHash" in pub));
      assert.equal(pub.hasTokenHash, true);

      const json = JSON.stringify(
        (
          await M81CanaryReservationOperation.findOne({ operationId: opId })
        ).toJSON()
      );
      assert.ok(!json.includes(before.ownerToken));
      assert.ok(!json.includes('"ownerTokenHash"'));

      await markOperationCompensated(opId);
      const comp = await M81CanaryReservationOperation.findOne({
        operationId: opId,
      }).lean();
      assert.equal(comp.status, "compensated");

      // Cannot mark compensated → committed_current via record
      const fp = journal.requestFingerprint;
      await recordCommittedOperation({
        operationId: opId,
        action: journal.action,
        requestFingerprint: fp,
        actorAdminId: "admin-a",
        fencingGeneration: journal.fencingGeneration,
        ownerToken: before.ownerToken,
        statusAfter: "reserved",
      }).catch(() => null);
      const still = await M81CanaryReservationOperation.findOne({
        operationId: opId,
      }).lean();
      assert.equal(still.status, "compensated");
    });

    test("M8.1-D7 renew concurrency + release does not expose journal secrets", async () => {
      await resetAll();
      const authA = mintActor("admin-a", "ren");
      const acq = await acquireCanaryReservation({
        actorAdminId: "admin-a",
        reason: "ren",
        binding: binding(),
        env: ENV,
        mutationAuthority: authA,
      });
      assert.equal(acq.ok, true, acq.reason);
      const results = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          renewCanaryReservation({
            ownerToken: acq.ownerToken,
            fencingGeneration: acq.fencingGeneration,
            env: ENV,
            actorAdminId: "admin-a",
            mutationAuthority: authA,
            operationId: `d7-ren-${Date.now()}-${i}`,
          })
        )
      );
      assert.ok(results.filter((r) => r.ok).length >= 1);
      const slot = await M81CanaryReservation.findOne({ slotKey: M81_CANARY_SLOT_KEY }).select("+ownerToken").lean();
      assert.equal(slot.fencingGeneration, acq.fencingGeneration);

      const relOp = `d7-rel-${Date.now()}`;
      await releaseCanaryReservation({
        ownerToken: acq.ownerToken,
        fencingGeneration: acq.fencingGeneration,
        actorAdminId: "admin-a",
        reason: "done",
        mutationAuthority: authA,
        env: ENV,
        operationId: relOp,
      });
      const relJournal = await M81CanaryReservationOperation.findOne({
        operationId: relOp,
      })
        .select("+ownerTokenCurrent")
        .lean();
      assert.equal(relJournal.ownerTokenCurrent, null);
      assert.equal(relJournal.status, "committed_current");
    });
  }
}
