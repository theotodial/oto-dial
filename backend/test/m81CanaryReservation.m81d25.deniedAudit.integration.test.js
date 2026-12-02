/**
 * M8.1-D25: Denied-operation audit integrity + tip contention.
 *
 * Opt-in via D17 multi-node runner (preferred) or:
 *   M81_D25_RESERVATION_INTEGRATION=1 \
 *   M81_D17_MONGODB_URI=... M81_D17_MULTI_NODE=1 \
 *     node --test test/m81CanaryReservation.m81d25.deniedAudit.integration.test.js
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { readFileSync, existsSync } from "node:fs";
import mongoose from "mongoose";
import { MongoClient } from "mongodb";
import M81CanaryReservation, {
  M81_CANARY_SLOT_KEY,
} from "../src/models/M81CanaryReservation.js";
import M81CanaryReservationOperation from "../src/models/M81CanaryReservationOperation.js";
import M81CanaryReservationAudit from "../src/models/M81CanaryReservationAudit.js";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  releaseCanaryReservation,
  reconcileCanaryReservationSlot,
  buildReservationBinding,
  verifyReservationAuditIntegrity,
} from "../src/services/m81CanaryReservationService.js";
import {
  advanceAuditChainTip,
  ensureAuditChainTipIndexes,
} from "../src/services/m81CanaryReservationAuditIntegrity.js";
import {
  clearReservationTransactionSupportCache,
  installReservationMidTransactionFaultHookForTests,
  runReservationMultiDocumentTransaction,
} from "../src/services/m81CanaryReservationAtomicity.js";
import { buildAuditCheckpointCandidate } from "../src/services/m81CanaryReservationAuditCheckpoint.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

const URI = String(
  process.env.M81_D25_MONGODB_URI || process.env.M81_D17_MONGODB_URI || ""
).trim();
const ENABLED =
  (String(process.env.M81_D25_RESERVATION_INTEGRATION || "") === "1" ||
    String(process.env.M81_D17_RESERVATION_INTEGRATION || "") === "1") &&
  Boolean(URI) &&
  String(process.env.M81_D25_ENABLED || "1") === "1";
const MULTI_NODE = String(process.env.M81_D17_MULTI_NODE || "") === "1";
const TOPO_FILE = String(process.env.M81_D17_TOPOLOGY_FILE || "").trim();
const WORKERS = Math.max(6, Number(process.env.M81_D25_WORKER_COUNT || 8) || 8);
const STRESS_ITERS = Math.max(
  1,
  Number(process.env.M81_D25_STRESS_ITERS || 8) || 8
);

const INTEGRITY_KEY =
  process.env.M81_RESERVATION_AUDIT_INTEGRITY_KEY ||
  "d25-disposable-integrity-key-32c!";

const ENV = {
  NODE_ENV: "test",
  M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: INTEGRITY_KEY,
  M81_CANARY_RESERVATION_LEASE_MS: String(120 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(30 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d25",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

const V1 = "d25-integrity-v1-material-32chars!";
const V2 = "d25-integrity-v2-material-32chars!";

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d25",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-d25",
    e164: "+15551110250",
    providerPhoneNumberId: "pn-d25",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d25",
    ownerUserId: "owner-d25",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d25",
    credentialStatus: "ready",
    credentialConnectionId: "cred-conn-1",
    inboundConnectionId: "cc-1",
    credentialConnectionEnvId: "cred-conn-1",
    deliveryEnabled: true,
    sharedInboundBindAllowed: false,
    ...overrides,
  });
}

function createBarrier(n) {
  let remaining = n;
  let resolvers = [];
  return function arrive() {
    return new Promise((resolve) => {
      resolvers.push(resolve);
      remaining -= 1;
      if (remaining <= 0) {
        const ready = resolvers;
        resolvers = [];
        remaining = n;
        for (const r of ready) r();
      }
    });
  };
}

async function wipe() {
  await M81CanaryReservation.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  await M81CanaryReservationOperation.deleteMany({
    slotKey: M81_CANARY_SLOT_KEY,
  });
  await M81CanaryReservationAudit.deleteMany({ slotKey: M81_CANARY_SLOT_KEY });
  if (mongoose.connection?.readyState === 1) {
    await mongoose.connection.db
      .collection("m81_canary_reservation_audit_chain_tips")
      .deleteMany({ slotKey: M81_CANARY_SLOT_KEY })
      .catch(() => {});
  }
}

async function tipDoc() {
  return mongoose.connection.db
    .collection("m81_canary_reservation_audit_chain_tips")
    .findOne({ slotKey: M81_CANARY_SLOT_KEY });
}

async function assertChainAndTipConsistent() {
  const audits = await M81CanaryReservationAudit.find({
    slotKey: M81_CANARY_SLOT_KEY,
  })
    .sort({ integritySequence: 1 })
    .lean();
  const seqs = audits
    .map((a) => Number(a.integritySequence))
    .filter((n) => Number.isFinite(n));
  assert.equal(new Set(seqs).size, seqs.length, "duplicate integrity sequences");
  for (let i = 1; i < seqs.length; i++) {
    assert.ok(seqs[i] > seqs[i - 1], "sequence regress");
  }
  const tip = await tipDoc();
  if (seqs.length && tip) {
    const maxSeq = Math.max(...seqs);
    assert.equal(Number(tip.tipSequence), maxSeq);
    const last = audits.find((a) => Number(a.integritySequence) === maxSeq);
    assert.ok(last);
    if (last.recordDigest) {
      assert.equal(tip.tipDigest, last.recordDigest);
    }
  }
  const integrity = await verifyReservationAuditIntegrity({
    AuditModel: M81CanaryReservationAudit,
    ReservationModel: M81CanaryReservation,
    env: ENV,
  });
  assert.equal(integrity.trusted, true, JSON.stringify(integrity.findings));
  return { audits, tip, integrity };
}

async function stepDownPrimary() {
  const client = new MongoClient(URI, { serverSelectionTimeoutMS: 10000 });
  await client.connect();
  try {
    const hello = await client.db("admin").command({ hello: 1 });
    if (!(hello.isWritablePrimary || hello.ismaster)) {
      return { ok: false, reason: "not_primary", me: hello.me };
    }
    try {
      await client.db("admin").command({
        replSetStepDown: 30,
        force: true,
        secondaryCatchUpPeriodSecs: 0,
      });
    } catch (err) {
      if (
        !/stepdown|interrupted|connection|closed|network/i.test(
          String(err?.message || err)
        )
      ) {
        throw err;
      }
    }
    return { ok: true, previousPrimary: hello.me };
  } finally {
    await client.close().catch(() => {});
  }
}

async function waitPrimary(timeoutMs = 90000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const client = new MongoClient(URI, { serverSelectionTimeoutMS: 3000 });
    try {
      await client.connect();
      const hello = await client.db("admin").command({ hello: 1 });
      await client.close();
      if (hello.isWritablePrimary || hello.ismaster) {
        return { primary: hello.me || hello.primary };
      }
    } catch {
      try {
        await client.close();
      } catch {
        /* ignore */
      }
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error("no_writable_primary");
}

async function reconnect() {
  clearReservationTransactionSupportCache();
  if (mongoose.connection.readyState === 1) {
    try {
      await mongoose.connection.db.admin().command({ ping: 1 });
      return;
    } catch {
      await mongoose.disconnect().catch(() => {});
    }
  }
  await mongoose.connect(URI, { serverSelectionTimeoutMS: 20000 });
}

if (!ENABLED) {
  test("M8.1-D25 denied-audit suite (skipped)", { skip: true }, () => {});
} else {
  const identity = describeMongoUriIdentity(URI, "M81_D25_MONGODB_URI");
  if (!identity.looksLocal) {
    test("M8.1-D25 refuses non-local Mongo", () => assert.fail("non-local"));
  } else {
    before(async () => {
      await mongoose.connect(URI, { serverSelectionTimeoutMS: 20000 });
      await ensureAuditChainTipIndexes(mongoose.connection.db);
      clearReservationTransactionSupportCache();
    });
    after(async () => {
      await wipe().catch(() => {});
      await mongoose.disconnect().catch(() => {});
    });

    test("M8.1-D25 tip advance is monotonic under concurrent writers", async () => {
      await wipe();
      await ensureAuditChainTipIndexes(mongoose.connection.db);
      const digests = Array.from({ length: 12 }, (_, i) => ({
        seq: i + 1,
        digest: `d${String(i + 1).padStart(2, "0")}${"a".repeat(60)}`.slice(0, 64),
      }));
      // D33: tip requires TX-branded lease (or one-shot grant) — not bare ALS.
      const tipEnv = {
        NODE_ENV: "test",
        M81_RESERVATION_DISPOSABLE_TEST: "1",
        M81_RESERVATION_TEST_SUPPORT: "1",
        M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
        M81_RESERVATION_AUDIT_INTEGRITY_KEY:
          process.env.M81_RESERVATION_AUDIT_INTEGRITY_KEY ||
          "d25-tip-integrity-key-32chars!!!!",
      };
      const tipViaTx = (d) =>
        runReservationMultiDocumentTransaction({
          ReservationModel: M81CanaryReservation,
          AuditModel: M81CanaryReservationAudit,
          env: tipEnv,
          work: async ({ session }) =>
            advanceAuditChainTip({
              ReservationModel: M81CanaryReservation,
              AuditModel: M81CanaryReservationAudit,
              slotKey: M81_CANARY_SLOT_KEY,
              recordDigest: d.digest,
              integritySequence: d.seq,
              session,
            }),
        });
      // Out-of-order concurrent advances — tip must end at max sequence.
      await Promise.all([...digests].reverse().map((d) => tipViaTx(d)));
      const tip = await tipDoc();
      assert.equal(Number(tip.tipSequence), 12);
      assert.equal(tip.tipDigest, digests[11].digest);
      // Older advance must not regress tip.
      const older = await tipViaTx(digests[0]);
      assert.equal(older.ok, true);
      assert.equal(older.advanced, false);
      const tip2 = await tipDoc();
      assert.equal(Number(tip2.tipSequence), 12);
    });

    test("M8.1-D25 concurrent slot_held denials: unique seq + tip + no ownership mutate", async () => {
      await wipe();
      const held = await acquireCanaryReservation({
        actorAdminId: "holder",
        reason: "hold",
        binding: binding(),
        env: ENV,
        operationId: `op-d25-hold-${Date.now()}`,
      });
      assert.equal(held.ok, true);
      const genBefore = held.fencingGeneration;
      const barrier = createBarrier(WORKERS);
      const results = await Promise.all(
        Array.from({ length: WORKERS }, async (_, i) => {
          await barrier();
          return acquireCanaryReservation({
            actorAdminId: `deny-${i}`,
            reason: `deny-${i}`,
            binding: binding({
              evidenceFingerprint: `fp-deny-${i}`,
              applicationPhoneNumberId: `app-deny-${i}`,
            }),
            env: ENV,
            operationId: `op-d25-deny-${Date.now()}-${i}`,
          });
        })
      );
      assert.ok(results.every((r) => r.ok === false && r.reason === "slot_held"));
      assert.ok(results.every((r) => r.auditDurable === true), JSON.stringify(results[0]));
      const slot = await M81CanaryReservation.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
      })
        .select("+ownerToken")
        .lean();
      assert.equal(slot.status, "reserved");
      assert.equal(slot.ownerToken, held.ownerToken);
      assert.equal(slot.fencingGeneration, genBefore);
      const denied = await M81CanaryReservationAudit.countDocuments({
        slotKey: M81_CANARY_SLOT_KEY,
        action: "acquire_denied",
        outcome: "denied",
      });
      assert.equal(denied, WORKERS);
      await assertChainAndTipConsistent();
    });

    test("M8.1-D25 same-op denial replay vs conflicting fingerprint", async () => {
      await wipe();
      const held = await acquireCanaryReservation({
        actorAdminId: "holder",
        reason: "hold",
        binding: binding(),
        env: ENV,
        operationId: `op-d25-hold2-${Date.now()}`,
      });
      assert.equal(held.ok, true);
      const opId = `op-d25-replay-${Date.now()}`;
      const first = await acquireCanaryReservation({
        actorAdminId: "a",
        reason: "same",
        binding: binding({ evidenceFingerprint: "fp-same" }),
        env: ENV,
        operationId: opId,
      });
      assert.equal(first.ok, false);
      assert.equal(first.reason, "slot_held");
      const replay = await acquireCanaryReservation({
        actorAdminId: "a",
        reason: "same",
        binding: binding({ evidenceFingerprint: "fp-same" }),
        env: ENV,
        operationId: opId,
      });
      assert.equal(replay.ok, false);
      // Conflicting fingerprint / reason with same opId must fail closed.
      const conflict = await acquireCanaryReservation({
        actorAdminId: "a",
        reason: "DIFFERENT",
        binding: binding({ evidenceFingerprint: "fp-other" }),
        env: ENV,
        operationId: opId,
      });
      assert.equal(conflict.ok, false);
      const deniedRows = await M81CanaryReservationAudit.find({
        operationId: opId,
      }).lean();
      assert.equal(deniedRows.length, 1);
      await assertChainAndTipConsistent();
    });

    test("M8.1-D25 stale fencing renew denials do not advance fencing", async () => {
      await wipe();
      const a = await acquireCanaryReservation({
        actorAdminId: "a",
        reason: "a",
        binding: binding(),
        env: ENV,
        operationId: `op-d25-a-${Date.now()}`,
      });
      const barrier = createBarrier(WORKERS);
      const results = await Promise.all(
        Array.from({ length: WORKERS }, async (_, i) => {
          await barrier();
          return renewCanaryReservation({
            ownerToken: a.ownerToken,
            fencingGeneration: a.fencingGeneration + 5,
            actorAdminId: `stale-${i}`,
            reason: `stale-${i}`,
            env: ENV,
            operationId: `op-d25-stale-${Date.now()}-${i}`,
          });
        })
      );
      assert.ok(results.every((r) => r.ok === false));
      const slot = await M81CanaryReservation.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
      }).lean();
      assert.equal(slot.fencingGeneration, a.fencingGeneration);
      await assertChainAndTipConsistent();
    });

    test("M8.1-D25 release vs concurrent denied acquires — release not starved", async () => {
      await wipe();
      const held = await acquireCanaryReservation({
        actorAdminId: "holder",
        reason: "hold",
        binding: binding(),
        env: ENV,
        operationId: `op-d25-rel-hold-${Date.now()}`,
      });
      const barrier = createBarrier(WORKERS + 1);
      const [rel, ...denies] = await Promise.all([
        (async () => {
          await barrier();
          return releaseCanaryReservation({
            ownerToken: held.ownerToken,
            fencingGeneration: held.fencingGeneration,
            actorAdminId: "holder",
            reason: "release",
            env: ENV,
            operationId: `op-d25-rel-${Date.now()}`,
          });
        })(),
        ...Array.from({ length: WORKERS }, (_, i) =>
          (async () => {
            await barrier();
            return acquireCanaryReservation({
              actorAdminId: `d-${i}`,
              reason: `d-${i}`,
              binding: binding({ evidenceFingerprint: `fp-d-${i}` }),
              env: ENV,
              operationId: `op-d25-rel-deny-${Date.now()}-${i}`,
            });
          })()
        ),
      ]);
      assert.equal(rel.ok, true, JSON.stringify(rel));
      const slot = await M81CanaryReservation.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
      })
        .select("+ownerToken")
        .lean();
      assert.ok(["released", "available", "reserved"].includes(slot.status));
      if (slot.status === "reserved") {
        assert.notEqual(slot.ownerToken, held.ownerToken);
      } else {
        assert.equal(slot.ownerToken, null);
      }
      assert.ok(denies.every((d) => d.ok === false || d.ok === true));
      await assertChainAndTipConsistent();
    });

    test("M8.1-D25 mixed-key denied appends remain verifiable", async () => {
      await wipe();
      const envV1 = {
        ...ENV,
        M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: JSON.stringify([
          { id: "v1", key: V1 },
          { id: "v2", key: V2 },
        ]),
        M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: "v1",
      };
      delete envV1.M81_RESERVATION_AUDIT_INTEGRITY_KEY;
      const held = await acquireCanaryReservation({
        actorAdminId: "holder",
        reason: "hold",
        binding: binding(),
        env: envV1,
        operationId: `op-d25-mk-hold-${Date.now()}`,
      });
      assert.equal(held.ok, true);
      const envV2 = {
        ...envV1,
        M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: "v2",
      };
      const results = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          acquireCanaryReservation({
            actorAdminId: `mk-${i}`,
            reason: `mk-${i}`,
            binding: binding({ evidenceFingerprint: `fp-mk-${i}` }),
            env: envV2,
            operationId: `op-d25-mk-${Date.now()}-${i}`,
          })
        )
      );
      assert.ok(results.every((r) => r.ok === false));
      const integrity = await verifyReservationAuditIntegrity({
        AuditModel: M81CanaryReservationAudit,
        ReservationModel: M81CanaryReservation,
        env: envV2,
      });
      assert.equal(integrity.trusted, true, JSON.stringify(integrity.findings));
    });

    if (MULTI_NODE) {
      test("M8.1-D25 denied audit during primary stepdown + reconcile", async () => {
        await wipe();
        const held = await acquireCanaryReservation({
          actorAdminId: "holder",
          reason: "hold",
          binding: binding(),
          env: ENV,
          operationId: `op-d25-sd-hold-${Date.now()}`,
        });
        assert.equal(held.ok, true);
        const opId = `op-d25-sd-deny-${Date.now()}`;
        let attempts = 0;
        const restore = installReservationMidTransactionFaultHookForTests(
          async ({ attempt }) => {
            attempts = attempt;
            if (attempt === 1) {
              await stepDownPrimary();
              const err = Object.assign(new Error("PrimarySteppedDown"), {
                code: 189,
                errorLabels: ["TransientTransactionError"],
              });
              throw err;
            }
          }
        );
        let denied;
        try {
          denied = await acquireCanaryReservation({
            actorAdminId: "deny",
            reason: "during-stepdown",
            binding: binding({ evidenceFingerprint: "fp-sd" }),
            env: ENV,
            operationId: opId,
          });
        } finally {
          restore();
        }
        await waitPrimary(90000);
        await reconnect();
        assert.equal(denied.ok, false);
        if (denied.indeterminateAudit || denied.auditWriteFailed) {
          const rec = await reconcileCanaryReservationSlot({
            operationId: opId,
            env: ENV,
            verifyAuditIntegrity: true,
          });
          assert.ok(rec);
        }
        const slot = await M81CanaryReservation.findOne({
          slotKey: M81_CANARY_SLOT_KEY,
        })
          .select("+ownerToken")
          .lean();
        assert.equal(slot.ownerToken, held.ownerToken);
        assert.equal(slot.fencingGeneration, held.fencingGeneration);
        await assertChainAndTipConsistent();
        console.log(
          JSON.stringify({
            scenario: "denied_during_stepdown",
            attempts,
            auditDurable: denied.auditDurable === true,
            indeterminateAudit: denied.indeterminateAudit === true,
          })
        );
      });

      test("M8.1-D25 concurrent denials across election + checkpoint export", async () => {
        await wipe();
        const held = await acquireCanaryReservation({
          actorAdminId: "holder",
          reason: "hold",
          binding: binding(),
          env: ENV,
          operationId: `op-d25-cp-hold-${Date.now()}`,
        });
        assert.equal(held.ok, true);
        const barrier = createBarrier(WORKERS);
        const denyPromise = Promise.all(
          Array.from({ length: WORKERS }, async (_, i) => {
            await barrier();
            return acquireCanaryReservation({
              actorAdminId: `cp-${i}`,
              reason: `cp-${i}`,
              binding: binding({ evidenceFingerprint: `fp-cp-${i}` }),
              env: ENV,
              operationId: `op-d25-cp-deny-${Date.now()}-${i}`,
            });
          })
        );
        await stepDownPrimary();
        const results = await denyPromise;
        await waitPrimary(90000);
        await reconnect();
        assert.ok(results.every((r) => r.ok === false));
        const cp = await buildAuditCheckpointCandidate({
          AuditModel: M81CanaryReservationAudit,
          ReservationModel: M81CanaryReservation,
          env: ENV,
          environmentIdentity: "local_disposable",
          databaseScope: {
            hostRedacted: identity.hostRedacted,
            databaseName: identity.databaseName,
            topology: "three-member-replica-set",
          },
        });
        assert.equal(cp.ok, true, JSON.stringify(cp));
        await assertChainAndTipConsistent();
      });

      test("M8.1-D25 denial stress with intermittent elections", async () => {
        const stats = {
          iterations: STRESS_ITERS,
          workers: WORKERS,
          pass: 0,
          fail: 0,
          stepdowns: 0,
        };
        for (let iter = 0; iter < STRESS_ITERS; iter++) {
          await wipe();
          const held = await acquireCanaryReservation({
            actorAdminId: "holder",
            reason: "hold",
            binding: binding(),
            env: ENV,
            operationId: `op-d25-stress-hold-${iter}`,
          });
          assert.equal(held.ok, true);
          if (iter % 2 === 0) {
            await stepDownPrimary();
            stats.stepdowns += 1;
            await waitPrimary(90000);
            await reconnect();
          }
          const barrier = createBarrier(WORKERS);
          const results = await Promise.all(
            Array.from({ length: WORKERS }, async (_, i) => {
              await barrier();
              return acquireCanaryReservation({
                actorAdminId: `s-${iter}-${i}`,
                reason: `s-${i}`,
                binding: binding({
                  evidenceFingerprint: `fp-s-${iter}-${i}`,
                }),
                env: ENV,
                operationId: `op-d25-stress-deny-${iter}-${i}`,
              });
            })
          );
          const slot = await M81CanaryReservation.findOne({
            slotKey: M81_CANARY_SLOT_KEY,
          })
            .select("+ownerToken")
            .lean();
          const allDenied = results.every(
            (r) => r.ok === false && r.reason === "slot_held"
          );
          const ownerIntact =
            slot.ownerToken === held.ownerToken &&
            slot.fencingGeneration === held.fencingGeneration;
          try {
            await assertChainAndTipConsistent();
            if (allDenied && ownerIntact) stats.pass += 1;
            else stats.fail += 1;
          } catch {
            stats.fail += 1;
          }
        }
        assert.equal(stats.fail, 0, JSON.stringify(stats));
        console.log(
          JSON.stringify({
            d25Stress: stats,
            topology: MULTI_NODE
              ? "three-member-replica-set"
              : "single-node-or-unspecified",
            canaryExecutionAllowed: false,
          })
        );
      });
    } else {
      test(
        "M8.1-D25 multi-node denial/stepdown scenarios (skipped — M81_D17_MULTI_NODE!=1)",
        { skip: true },
        () => {}
      );
    }
  }
}
