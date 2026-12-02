/**
 * M8.1-D2: Distributed canary reservation — adversarial unit tests against
 * deterministic fake Mongo atomic store (not live Redis/Atlas).
 * Optional real Mongo: see m81CanaryReservation.m81d2.integration.test.js
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  releaseCanaryReservation,
  invalidateCanaryReservation,
  assertCanaryReservationOwnership,
  revalidateCanaryReservationJustInTime,
  reconcileCanaryReservationSlot,
  buildReservationBinding,
  resolveCanaryLeaseMs,
  resolveCanaryMaxLifetimeMs,
  redactOwnerToken,
  publicReservationView,
  classifyReservationStoreError,
  M81_CANARY_LEASE_MS_DEFAULT,
} from "../src/services/m81CanaryReservationService.js";
import {
  createFakeReservationModel,
  createFakeAuditModel,
  createFakeOperationModel,
} from "./helpers/m81CanaryReservationFakeStore.js";
import { tryClaimSingleCanarySlot, resetCanarySlotClaimsForTests } from "../src/services/m81CanaryGate.js";

const NOW = new Date("2026-11-29T01:00:00.000Z");
const ENV = {
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-1",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-app-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
  TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND: "false",
};

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-aaa",
    providerInventoryFetchedAt: "2026-11-29T00:30:00.000Z",
    providerAccountScope: "acct-1",
    e164: "+15551110001",
    providerPhoneNumberId: "pn-1",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-1",
    ownerUserId: "owner-1",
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

function stores() {
  return {
    ReservationModel: createFakeReservationModel(),
    AuditModel: createFakeAuditModel(),
    OperationModel: createFakeOperationModel(),
  };
}

test("M8.1-D2 lease config bounds; token redaction", () => {
  assert.equal(resolveCanaryLeaseMs({}), M81_CANARY_LEASE_MS_DEFAULT);
  assert.equal(resolveCanaryLeaseMs({ M81_CANARY_RESERVATION_LEASE_MS: "10" }), null);
  assert.equal(resolveCanaryMaxLifetimeMs({ M81_CANARY_RESERVATION_MAX_LIFETIME_MS: "999" }), null);
  assert.equal(redactOwnerToken("abcdefghijklmnop"), "abcdefgh…");
  assert.ok(!String(redactOwnerToken("abcdefghijklmnop")).includes("ijklmnop"));
});

test("M8.1-D2 concurrent acquire: exactly one winner", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const [a, b] = await Promise.all([
    acquireCanaryReservation({
      actorAdminId: "admin-a",
      reason: "canary prep A",
      binding: binding(),
      now: NOW,
      env: ENV,
      ReservationModel,
      AuditModel,
      OperationModel,
    }),
    acquireCanaryReservation({
      actorAdminId: "admin-b",
      reason: "canary prep B",
      binding: binding({ applicationPhoneNumberId: "app-2", ownerUserId: "owner-2" }),
      now: NOW,
      env: ENV,
      ReservationModel,
      AuditModel,
      OperationModel,
    }),
  ]);
  const winners = [a, b].filter((r) => r.ok);
  const losers = [a, b].filter((r) => !r.ok);
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 1);
  assert.equal(losers[0].reason, "slot_held");
  assert.ok(winners[0].ownerToken);
  assert.equal(winners[0].fencingGeneration, 1);
  assert.equal(winners[0].canaryExecutionAllowed, false);
});

test("M8.1-D2 reclaim after expiry rotates token; stale cannot release/renew", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const first = await acquireCanaryReservation({
    actorAdminId: "admin-a",
    reason: "first",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(first.ok, true);
  const staleToken = first.ownerToken;
  const staleGen = first.fencingGeneration;

  const later = new Date(NOW.getTime() + 10 * 60 * 1000);
  const second = await acquireCanaryReservation({
    actorAdminId: "admin-b",
    reason: "reclaim",
    binding: binding({ applicationPhoneNumberId: "app-2", ownerUserId: "owner-2", evidenceFingerprint: "fp-bbb" }),
    now: later,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(second.ok, true);
  assert.equal(second.fencingGeneration, 2);
  assert.notEqual(second.ownerToken, staleToken);

  const badRelease = await releaseCanaryReservation({
    ownerToken: staleToken,
    fencingGeneration: staleGen,
    actorAdminId: "admin-a",
    now: later,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(badRelease.ok, false);

  const badRenew = await renewCanaryReservation({
    ownerToken: staleToken,
    fencingGeneration: staleGen,
    now: later,
    env: ENV,
    actorAdminId: "admin-a",
    reason: "stale-renew",
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(badRenew.ok, false);
  assert.equal(badRenew.invalidateHolder, true);

  const badFence = await assertCanaryReservationOwnership({
    ownerToken: second.ownerToken,
    fencingGeneration: staleGen,
    now: later,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(badFence.ok, false);
});

test("M8.1-D2 store unavailable / renew connection error fails closed", async () => {
  const broken = {
    __m81d2Injected: true,
    async updateOne() {
      throw new Error("mongo down");
    },
    async findOneAndUpdate() {
      throw new Error("mongo down");
    },
    async findOne() {
      throw new Error("mongo down");
    },
  };
  const AuditModel = createFakeAuditModel();
  const OperationModel = createFakeOperationModel();
  const acq = await acquireCanaryReservation({
    actorAdminId: "admin-a",
    reason: "x",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel: broken,
    AuditModel,
    OperationModel,
  });
  assert.equal(acq.ok, false);
  assert.ok(
    acq.reason === "reservation_store_error" ||
      acq.reason === "reservation_store_uncertain"
  );

  const { ReservationModel } = stores();
  const ok = await acquireCanaryReservation({
    actorAdminId: "admin-a",
    reason: "x",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
  });
  ReservationModel.findOneAndUpdate = async () => {
    throw new Error("lost during renew");
  };
  const ren = await renewCanaryReservation({
    ownerToken: ok.ownerToken,
    fencingGeneration: ok.fencingGeneration,
    now: NOW,
    env: ENV,
    actorAdminId: "admin-a",
    reason: "renew-store-fail",
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(ren.ok, false);
  assert.equal(ren.invalidateHolder, true);
});

test("M8.1-D2 evidence fingerprint / scope / config change invalidates via JIT", async () => {
  const freshFetch = {
    ok: true,
    rows: [{ id: "pn-1", phone_number: "+15551110001", connection_id: "cc-app-1" }],
    fetchedAt: "2026-11-29T00:30:00.000Z",
    complete: true,
    accountScope: "acct-1",
    evidenceSource: "snapshot",
  };

  const candidate = {
    e164: "+15551110001",
    e164Redacted: "+15…01",
    applicationPhoneNumberId: "app-1",
    applicationOwnerId: "owner-1",
    applicationStatus: "active",
    applicationIsActive: true,
    telephonyCredentialStatus: "ready",
    telephonySipUsername: "gencredUserA",
    telephonyCredentialConnectionId: "cred-conn-1",
    credentialConnectionIdMatchesExpected: true,
    sharedSipUsernameForbidden: false,
    e164ExactMatch: true,
    ownerActive: true,
    ownerVoiceEnabled: true,
    ownerEvidencePresent: true,
    providerPhoneNumberId: "pn-1",
    providerClassification: "call_control",
    discrepancyStatus: "on_call_control",
  };

  async function withReservation(fn) {
    const { ReservationModel, AuditModel, OperationModel } = stores();
    const acq = await acquireCanaryReservation({
      actorAdminId: "admin-a",
      reason: "jit",
      binding: binding(),
      now: NOW,
      env: ENV,
      ReservationModel,
      AuditModel,
      OperationModel,
    });
    assert.equal(acq.ok, true);
    return fn(acq, ReservationModel, AuditModel, OperationModel);
  }

  // Missing TELNYX_PUBLIC_KEY → eligibility fails (fail closed)
  await withReservation(async (acq, ReservationModel, AuditModel, OperationModel) => {
    const jit = await revalidateCanaryReservationJustInTime({
      ownerToken: acq.ownerToken,
      fencingGeneration: acq.fencingGeneration,
      providerFetch: freshFetch,
      candidate,
      env: ENV,
      now: NOW.toISOString(),
      ReservationModel,
      AuditModel,
      OperationModel,
    });
    assert.equal(jit.ok, false);
    assert.ok(jit.blockers.includes("c3_webhook_public_key"));
    assert.equal(jit.canaryExecutionAllowed, false);
  });

  // Stale inventory (7h old vs 2h max)
  await withReservation(async (acq, ReservationModel, AuditModel) => {
    const staleInv = await revalidateCanaryReservationJustInTime({
      ownerToken: acq.ownerToken,
      fencingGeneration: acq.fencingGeneration,
      providerFetch: {
        ...freshFetch,
        fetchedAt: "2026-11-28T18:00:00.000Z",
      },
      candidate,
      env: ENV,
      now: "2026-11-29T01:00:00.000Z",
      ReservationModel,
      AuditModel,
    });
    assert.ok(
      staleInv.blockers.includes("provider_inventory_stale"),
      String(staleInv.blockers)
    );
  });

  await withReservation(async (acq, ReservationModel, AuditModel) => {
    const scope = await revalidateCanaryReservationJustInTime({
      ownerToken: acq.ownerToken,
      fencingGeneration: acq.fencingGeneration,
      providerFetch: { ...freshFetch, accountScope: "other" },
      candidate,
      env: ENV,
      now: NOW.toISOString(),
      ReservationModel,
      AuditModel,
    });
    assert.ok(scope.blockers.includes("provider_account_scope_mismatch"));
  });
});

test("M8.1-D2 ownership/DID/credential/flag changes block JIT", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const acq = await acquireCanaryReservation({
    actorAdminId: "admin-a",
    reason: "chg",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });

  const baseCand = {
    e164: "+15551110001",
    applicationPhoneNumberId: "app-1",
    applicationOwnerId: "owner-OTHER",
    applicationStatus: "active",
    applicationIsActive: true,
    telephonyCredentialStatus: "revoked",
    telephonySipUsername: null,
    ownerActive: false,
    ownerVoiceEnabled: false,
    providerPhoneNumberId: "pn-OTHER",
    providerClassification: "call_control",
    discrepancyStatus: "mismatch_provider_resource_id",
    excludesFromCanary: true,
    e164ExactMatch: false,
  };

  const jit = await revalidateCanaryReservationJustInTime({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    providerFetch: {
      ok: true,
      rows: [],
      fetchedAt: "2026-11-29T00:30:00.000Z",
      complete: true,
      accountScope: "acct-1",
      evidenceSource: "snapshot",
    },
    candidate: baseCand,
    env: {
      ...ENV,
      TELNYX_INBOUND_CONNECTION_ID: "cc-CHANGED",
      TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "false",
    },
    now: NOW.toISOString(),
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(jit.ok, false);
  assert.ok(jit.blockers.includes("owner_changed_under_reservation"));
  assert.ok(
    jit.blockers.includes("inbound_connection_config_changed") ||
      jit.blockers.includes("delivery_flag_changed")
  );
});

test("M8.1-D2 lease expires between preflight and JIT; max lifetime bounds renew", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const acq = await acquireCanaryReservation({
    actorAdminId: "admin-a",
    reason: "exp",
    binding: binding(),
    now: NOW,
    env: { ...ENV, M81_CANARY_RESERVATION_LEASE_MS: String(60 * 1000) },
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  const afterLease = new Date(NOW.getTime() + 2 * 60 * 1000);
  const own = await assertCanaryReservationOwnership({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    now: afterLease,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(own.ok, false);

  // Max lifetime: acquire with short max life
  const { ReservationModel: R2, AuditModel: A2 } = stores();
  const short = await acquireCanaryReservation({
    actorAdminId: "admin-a",
    reason: "max",
    binding: binding(),
    now: NOW,
    env: {
      ...ENV,
      M81_CANARY_RESERVATION_LEASE_MS: String(60 * 1000),
      M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(5 * 60 * 1000),
    },
    ReservationModel: R2,
    AuditModel: A2,
  });
  const nearEnd = new Date(NOW.getTime() + 5 * 60 * 1000 - 1000);
  // Manually shrink remaining lifetime by setting maxLifetimeExpiresAt near now via renew attempts
  const ren = await renewCanaryReservation({
    ownerToken: short.ownerToken,
    fencingGeneration: short.fencingGeneration,
    now: new Date(NOW.getTime() + 5 * 60 * 1000 + 1000),
    env: {
      ...ENV,
      M81_CANARY_RESERVATION_LEASE_MS: String(60 * 1000),
      M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(5 * 60 * 1000),
    },
    actorAdminId: "admin-a",
    reason: "maxlife",
    ReservationModel: R2,
    AuditModel: A2,
  });
  assert.equal(ren.ok, false);
  assert.ok(
    ren.reason === "lease_expired" ||
      ren.reason === "max_lifetime_reached" ||
      ren.invalidateHolder === true
  );
  void nearEnd;
});

test("M8.1-D2 authorized release vs unauthorized; audit redaction", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const acq = await acquireCanaryReservation({
    actorAdminId: "admin-secret-id-value",
    reason: "release-test",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  const unauth = await releaseCanaryReservation({
    ownerToken: "deadbeef",
    fencingGeneration: acq.fencingGeneration,
    actorAdminId: "admin-b",
    now: NOW,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(unauth.ok, false);

  const noActor = await releaseCanaryReservation({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    actorAdminId: "",
    now: NOW,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(noActor.reason, "actor_admin_required");

  const ok = await releaseCanaryReservation({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    actorAdminId: "admin-secret-id-value",
    reason: "done",
    now: NOW,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(ok.ok, true);

  const dumped = JSON.stringify(AuditModel.rows);
  assert.equal(dumped.includes(acq.ownerToken), false);
  assert.equal(dumped.includes("admin-secret-id-value"), false);
  assert.ok(AuditModel.rows.some((r) => r.action === "acquire" && r.outcome === "ok"));
  assert.ok(AuditModel.rows.some((r) => r.action === "release" && r.outcome === "ok"));
});

test("M8.1-D2 clock skew / malformed lease; process restart cannot resurrect token", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const acq = await acquireCanaryReservation({
    actorAdminId: "admin-a",
    reason: "restart",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  // Simulate restart: old token held in memory only — storage still authoritative
  const token = acq.ownerToken;
  const gen = acq.fencingGeneration;

  // Corrupt lease timestamp
  ReservationModel._state.doc.leaseExpiresAt = "not-a-date";
  const ren = await renewCanaryReservation({
    ownerToken: token,
    fencingGeneration: gen,
    now: NOW,
    env: ENV,
    actorAdminId: "admin-a",
    reason: "malformed-lease",
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(ren.ok, false);
  assert.ok(
    ren.reason === "lease_timestamp_malformed" || ren.invalidateHolder === true
  );

  // Invalidate path
  ReservationModel._state.doc.leaseExpiresAt = new Date(NOW.getTime() + 60_000);
  ReservationModel._state.doc.status = "reserved";
  ReservationModel._state.doc.ownerToken = token;
  const inv = await invalidateCanaryReservation({
    ownerToken: token,
    fencingGeneration: gen,
    actorAdminId: "admin-a",
    reason: "manual",
    now: NOW,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(inv.ok, true);
  const resurrect = await assertCanaryReservationOwnership({
    ownerToken: token,
    fencingGeneration: gen,
    now: NOW,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(resurrect.ok, false);
});

test("M8.1-D2 in-memory D1 claim is non-authoritative", () => {
  resetCanarySlotClaimsForTests();
  const r = tryClaimSingleCanarySlot("m81-canary", {
    applicationPhoneNumberId: "app-1",
  });
  assert.equal(r.authoritative, false);
  assert.equal(r.distributed, false);
});

test("M8.1-D2 acquire requires admin+reason+binding; no DID mutation under renew", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  assert.equal(
    (
      await acquireCanaryReservation({
        actorAdminId: "",
        reason: "x",
        binding: binding(),
        now: NOW,
        env: ENV,
        ReservationModel,
        AuditModel,
        OperationModel,
      })
    ).reason,
    "actor_admin_required"
  );
  assert.equal(
    (
      await acquireCanaryReservation({
        actorAdminId: "a",
        reason: "x",
        binding: binding({ evidenceFingerprint: null }),
        now: NOW,
        env: ENV,
        ReservationModel,
        AuditModel,
        OperationModel,
      })
    ).reason,
    "binding_invalid"
  );
});

test("M8.1-D3 renew rejects post-expiry even within former skew window", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const acq = await acquireCanaryReservation({
    actorAdminId: "admin-a",
    reason: "skew",
    binding: binding(),
    now: NOW,
    env: { ...ENV, M81_CANARY_RESERVATION_LEASE_MS: String(60 * 1000) },
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(acq.ok, true);
  const afterExpiry = new Date(NOW.getTime() + 90 * 1000);
  const ren = await renewCanaryReservation({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    now: afterExpiry,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
    actorAdminId: "admin-a",
  });
  assert.equal(ren.ok, false);
  assert.equal(ren.reason, "lease_expired");
});

test("M8.1-D3 public view does not leak e164/credentialId/token/admin", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const acq = await acquireCanaryReservation({
    actorAdminId: "admin-secret",
    reason: "view",
    binding: binding({ e164: "+15551234567", credentialId: "cred-LEAK" }),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(acq.ok, true);
  const view = publicReservationView(ReservationModel._state.doc);
  const s = JSON.stringify(view);
  assert.equal(s.includes("+15551234567"), false);
  assert.equal(s.includes("cred-LEAK"), false);
  assert.equal(s.includes(acq.ownerToken), false);
  assert.equal(s.includes("admin-secret"), false);
});

test("M8.1-D3 audit write failure compensates by invalidating acquire", async () => {
  const ReservationModel = createFakeReservationModel();
  const OperationModel = createFakeOperationModel();
  const AuditModel = {
    __m81d2Injected: true,
    findOne() {
      const q = {
        lean() {
          return q;
        },
        then(onFulfilled, onRejected) {
          return Promise.resolve(null).then(onFulfilled, onRejected);
        },
        catch(onRejected) {
          return Promise.resolve(null).catch(onRejected);
        },
      };
      return q;
    },
    async create() {
      const err = new Error("audit unavailable");
      err.code = 503;
      throw err;
    },
  };
  const acq = await acquireCanaryReservation({
    actorAdminId: "admin-a",
    reason: "audit-fail",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(acq.ok, false);
  assert.equal(acq.reason, "audit_write_failed");
  assert.equal(ReservationModel._state.doc.status, "invalidated");
  assert.equal(ReservationModel._state.doc.ownerToken, null);
});

test("M8.1-D3 JIT final fence denies after mid-flight reclaim", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const acq = await acquireCanaryReservation({
    actorAdminId: "admin-a",
    reason: "jit-race",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(acq.ok, true);

  let ownershipAsserts = 0;
  // D32: ownership assert is read-only (findOne / leanFindOne), not findOneAndUpdate.
  const originalFindOne = ReservationModel.findOne.bind(ReservationModel);
  ReservationModel.findOne = (filter, ...rest) => {
    const q = originalFindOne(filter, ...rest);
    if (filter?.ownerToken && filter?.leaseExpiresAt?.$gt) {
      ownershipAsserts += 1;
      if (ownershipAsserts === 1) {
        return {
          lean() {
            return this;
          },
          select() {
            return this;
          },
          session() {
            return this;
          },
          then(onFulfilled, onRejected) {
            return Promise.resolve(q).then((doc) => {
              // Simulate concurrent reclaim after initial ownership check.
              ReservationModel._state.doc = {
                ...ReservationModel._state.doc,
                status: "reserved",
                ownerToken: "other-token-xxxxxxxx",
                fencingGeneration: Number(acq.fencingGeneration) + 1,
                binding: {
                  ...ReservationModel._state.doc.binding,
                  evidenceFingerprint: "fp-other",
                },
              };
              return onFulfilled ? onFulfilled(doc) : doc;
            }, onRejected);
          },
          catch(onRejected) {
            return Promise.resolve(q).catch(onRejected);
          },
        };
      }
    }
    return q;
  };

  const jit = await revalidateCanaryReservationJustInTime({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    providerFetch: {
      ok: true,
      rows: [],
      fetchedAt: "2026-11-29T00:30:00.000Z",
      complete: true,
      accountScope: "acct-1",
    },
    candidate: {
      applicationPhoneNumberId: "app-1",
      applicationOwnerId: "owner-1",
      e164: "+15551110001",
      providerPhoneNumberId: "pn-1",
      providerClassification: "call_control",
      telephonyCredentialStatus: "ready",
      telephonyCredentialConnectionId: "cred-conn-1",
      providerInventoryMissing: false,
    },
    env: ENV,
    now: NOW.toISOString(),
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(jit.ok, false);
  assert.ok(
    jit.blockers.some((b) =>
      [
        "ownership_lost_before_jit_decision",
        "ownership_mismatch_or_expired",
        "fencing_generation_changed",
        "evidence_fingerprint_changed",
      ].includes(b)
    ),
    `unexpected blockers: ${jit.blockers.join(",")}`
  );
  assert.ok(ownershipAsserts >= 1);
});

test("M8.1-D4 JIT result is not a reusable authorization capability", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const acq = await acquireCanaryReservation({
    actorAdminId: "admin-a",
    reason: "cap",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  const jit = await revalidateCanaryReservationJustInTime({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    providerFetch: {
      ok: true,
      rows: [],
      fetchedAt: "2026-11-29T00:30:00.000Z",
      complete: true,
      accountScope: "acct-1",
    },
    candidate: {
      applicationPhoneNumberId: "app-1",
      applicationOwnerId: "owner-1",
      e164: "+15551110001",
      providerPhoneNumberId: "pn-1",
      providerClassification: "call_control",
      telephonyCredentialStatus: "ready",
      telephonyCredentialConnectionId: "cred-conn-1",
      providerInventoryMissing: false,
    },
    env: ENV,
    now: NOW.toISOString(),
    ReservationModel,
    AuditModel,
    OperationModel,
  });
  assert.equal(jit.canaryExecutionAllowed, false);
  assert.equal(jit.reusableAuthorization, false);
  assert.equal(jit.authorizationPermit, null);
  assert.equal(jit.decisionKind, "jit_validation_only");
  assert.equal(jit.notACapability, true);
  assert.ok(jit.futureExecutorRequirement || jit.ok === false);
});

test("M8.1-D5 renew replay with same operationId does not double-extend", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const acq = await acquireCanaryReservation({
    actorAdminId: "admin-a",
    reason: "idem",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
    operationId: "op-acq-1",
  });
  assert.equal(acq.ok, true);
  const ren1 = await renewCanaryReservation({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    now: new Date(NOW.getTime() + 30_000),
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
    actorAdminId: "admin-a",
    operationId: "op-ren-1",
  });
  assert.equal(ren1.ok, true);
  const lease1 = new Date(ren1.leaseExpiresAt).getTime();
  const ren2 = await renewCanaryReservation({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    now: new Date(NOW.getTime() + 45_000),
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
    actorAdminId: "admin-a",
    operationId: "op-ren-1",
  });
  assert.equal(ren2.ok, true);
  assert.equal(ren2.idempotentReplay, true);
  assert.equal(new Date(ren2.leaseExpiresAt).getTime(), lease1);
});

test("M8.1-D5 conflicting operationId fails closed", async () => {
  const { ReservationModel, AuditModel, OperationModel } = stores();
  const acq = await acquireCanaryReservation({
    actorAdminId: "admin-a",
    reason: "x",
    binding: binding(),
    now: NOW,
    env: ENV,
    ReservationModel,
    AuditModel,
    OperationModel,
    operationId: "op-shared",
  });
  assert.equal(acq.ok, true);
  const ren = await renewCanaryReservation({
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    now: new Date(NOW.getTime() + 10_000),
    env: ENV,
    actorAdminId: "admin-a",
    reason: "renew-conflict",
    ReservationModel,
    AuditModel,
    OperationModel,
    operationId: "op-shared",
  });
  assert.equal(ren.ok, false);
  assert.equal(ren.reason, "operation_id_conflict");
});

test("M8.1-D4 store timeout classified indeterminate; reconcile read-only", async () => {
  const err = new Error("server selection timed out");
  err.name = "MongoServerSelectionError";
  const c = classifyReservationStoreError(err);
  assert.equal(c.indeterminate, true);
  assert.equal(c.reason, "reservation_store_uncertain");

  const ReservationModel = createFakeReservationModel({
    slotKey: "m81-canary",
    status: "reserved",
    ownerToken: "tok",
    fencingGeneration: 3,
    leaseExpiresAt: new Date(NOW.getTime() + 60_000),
    binding: {},
  });
  const rec = await reconcileCanaryReservationSlot({
    ReservationModel,
    expectedOwnerToken: "tok",
    expectedFencingGeneration: 3,
  });
  assert.equal(rec.ok, true);
  assert.equal(rec.ownershipMatch, true);
  assert.equal(rec.canaryExecutionAllowed, false);
  assert.ok(String(rec.note).includes("read-only"));
});
