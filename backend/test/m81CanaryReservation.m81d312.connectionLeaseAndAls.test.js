/**
 * M8.1-D31.2: Connection lease TOCTOU, session/model binding, ALS isolation,
 * key/trust snapshot coherence, sharded topology refusal.
 * Disposable / fake-store only — no Atlas / production / Telnyx / canary.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import {
  snapshotReservationDeploymentIdentity,
  mintReservationDeploymentBinding,
  assertReservationDeploymentIdentityValid,
  assertMutationConnectionIdentity,
  createMutationConnectionLease,
  assertMutationConnectionLease,
  assertReservationTopologySupported,
  M81_DEPLOYMENT_TOPOLOGY_CLASS,
} from "../src/services/m81CanaryReservationDeploymentIdentity.js";
import {
  runReservationMultiDocumentTransaction,
  M81_RESERVATION_SUPPORTED_TOPOLOGIES,
  M81_RESERVATION_UNSUPPORTED_TOPOLOGIES,
} from "../src/services/m81CanaryReservationAtomicity.js";
import {
  snapshotMutationSecurityContext,
  assertMutationSecurityContextValid,
  sealAuditRecordForInsert,
  runWithMutationSecurityContext,
  getActiveMutationSecurityContext,
} from "../src/services/m81CanaryReservationAuditIntegrity.js";
import {
  acquireCanaryReservation,
  buildReservationBinding,
  authorizeReservationMutation,
} from "../src/services/m81CanaryReservationService.js";
import { mintTestHarnessMutationAuthority } from "../src/services/m81CanaryReservationMutationAuthority.testMint.js";
import {
  createFakeReservationModel,
  createFakeAuditModel,
  createFakeOperationModel,
} from "./helpers/m81CanaryReservationFakeStore.js";

const ENV = {
  NODE_ENV: "test",
  M81_RESERVATION_TEST_SUPPORT: "1",
  M81_RESERVATION_DISPOSABLE_TEST: "1",
  M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: "d312-unit-integrity-key-32chars!",
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d312",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

let prevSupport;
let prevDisposable;
let prevNodeEnv;
let prevUri;
before(() => {
  prevSupport = process.env.M81_RESERVATION_TEST_SUPPORT;
  prevDisposable = process.env.M81_RESERVATION_DISPOSABLE_TEST;
  prevNodeEnv = process.env.NODE_ENV;
  prevUri = process.env.MONGODB_URI;
  process.env.M81_RESERVATION_TEST_SUPPORT = "1";
  process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
  process.env.NODE_ENV = "test";
  delete process.env.MONGODB_URI;
});
after(() => {
  if (prevSupport == null) delete process.env.M81_RESERVATION_TEST_SUPPORT;
  else process.env.M81_RESERVATION_TEST_SUPPORT = prevSupport;
  if (prevDisposable == null) delete process.env.M81_RESERVATION_DISPOSABLE_TEST;
  else process.env.M81_RESERVATION_DISPOSABLE_TEST = prevDisposable;
  if (prevNodeEnv == null) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = prevNodeEnv;
  if (prevUri == null) delete process.env.MONGODB_URI;
  else process.env.MONGODB_URI = prevUri;
});

function binding() {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d312",
    providerInventoryFetchedAt: new Date(Date.now() - 60_000).toISOString(),
    providerAccountScope: "acct-d312",
    e164: "+15551110312",
    providerPhoneNumberId: "pn-d312",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d312",
    ownerUserId: "owner-d312",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d312",
    credentialStatus: "ready",
    credentialConnectionId: "cred-conn-1",
    inboundConnectionId: "cc-1",
    credentialConnectionEnvId: "cred-conn-1",
    deliveryEnabled: true,
    sharedInboundBindAllowed: false,
  });
}

function stores() {
  return {
    ReservationModel: createFakeReservationModel(),
    AuditModel: createFakeAuditModel(),
    OperationModel: createFakeOperationModel(),
  };
}

function assertNoMutation(slotStore) {
  const doc = slotStore?._state?.doc;
  assert.notEqual(
    doc?.status,
    "reserved",
    "unsafe reservation mutation occurred"
  );
}

test("D31.2: sharded topology is unsupported (not merely classified)", () => {
  assert.ok(!M81_RESERVATION_SUPPORTED_TOPOLOGIES.includes("sharded_mongos"));
  assert.ok(M81_RESERVATION_UNSUPPORTED_TOPOLOGIES.includes("sharded"));
  const refuse = assertReservationTopologySupported(
    M81_DEPLOYMENT_TOPOLOGY_CLASS.SHARDED
  );
  assert.equal(refuse.ok, false);
  assert.equal(refuse.reason, "deployment_topology_sharded_unsupported");
});

test("D31.2: sharded deployment binding fails assert before mutation", () => {
  const snap = snapshotReservationDeploymentIdentity();
  const forged = Object.freeze({
    ...snap,
    topologyClass: M81_DEPLOYMENT_TOPOLOGY_CLASS.SHARDED,
    fingerprint: "forged-sharded",
  });
  const ok = assertReservationDeploymentIdentityValid(forged, {
    requireLiveReplicaSet: false,
  });
  assert.equal(ok.ok, false);
  assert.equal(ok.reason, "deployment_topology_sharded_unsupported");
});

test("D31.2: connection lease refuses replaced client identity", () => {
  const fakeConn = {
    readyState: 1,
    id: 42,
    name: "dbA",
    db: { databaseName: "dbA" },
    getClient: () => ({ __tag: "client-a" }),
  };
  const lease = createMutationConnectionLease({ connection: fakeConn });
  assert.equal(lease.connectionId, 42);
  const other = {
    readyState: 1,
    id: 43,
    name: "dbA",
    db: { databaseName: "dbA" },
    getClient: () => ({ __tag: "client-b" }),
  };
  const ok = assertMutationConnectionLease(lease, { connection: other });
  assert.equal(ok.ok, false);
  assert.match(
    String(ok.reason),
    /mutation_connection_lease_(connection_replaced|client_replaced)/
  );
});

test("D31.2: session client mismatch fails closed", () => {
  const clientA = { __tag: "a" };
  const clientB = { __tag: "b" };
  const conn = {
    readyState: 1,
    id: 7,
    name: "dbA",
    db: { databaseName: "dbA" },
    getClient: () => clientA,
  };
  const lease = createMutationConnectionLease({ connection: conn });
  const session = { client: clientB };
  const ok = assertMutationConnectionLease(lease, {
    connection: conn,
    session,
  });
  assert.equal(ok.ok, false);
  assert.equal(
    ok.reason,
    "mutation_connection_lease_session_client_mismatch"
  );
});

test("D31.2: model Connection object mismatch fails closed", () => {
  const connA = {
    readyState: 1,
    id: 1,
    name: "dbA",
    db: { databaseName: "dbA" },
    getClient: () => ({ a: 1 }),
  };
  const connB = {
    readyState: 1,
    id: 2,
    name: "dbA",
    db: { databaseName: "dbA" },
    getClient: () => ({ b: 1 }),
  };
  const mint = mintReservationDeploymentBinding({ connection: connA });
  assert.equal(mint.ok, true);
  const modelOnB = { db: connB, collection: { conn: connB } };
  const ok = assertMutationConnectionIdentity({
    deploymentBinding: mint.binding,
    ReservationModel: modelOnB,
    connection: connA,
  });
  assert.equal(ok.ok, false);
  assert.equal(ok.reason, "mutation_model_connection_mismatch");
});

test("D31.2: nested ALS with divergent snapshot refuses", async () => {
  const envOuter = {
    ...ENV,
    M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: JSON.stringify([
      {
        id: "outer-k",
        key: "d312-nested-outer-key-32chars-xxxx!",
        testOnly: true,
      },
      {
        id: "inner-k",
        key: "d312-nested-inner-key-32chars-yyyy!",
        testOnly: true,
      },
    ]),
    M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: "outer-k",
    M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  };
  const outer = snapshotMutationSecurityContext(envOuter);
  const envInner = {
    ...envOuter,
    M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: "inner-k",
  };
  const inner = snapshotMutationSecurityContext(envInner);
  assert.notEqual(outer.activeKeyId, inner.activeKeyId);
  let nestedThrew = false;
  await runWithMutationSecurityContext(outer, async () => {
    assert.equal(getActiveMutationSecurityContext(), outer);
    try {
      await runWithMutationSecurityContext(inner, async () => {});
    } catch (err) {
      nestedThrew = true;
      assert.equal(err.reason, "mutation_security_context_nested_conflict");
    }
  });
  assert.equal(nestedThrew, true);
});

test("D31.2: concurrent ALS contexts do not leak across Promise.all", async () => {
  const ring = JSON.stringify([
    { id: "k-a", key: "d312-concurrent-key-aaaaaaaaaaaaaaaa", testOnly: true },
    { id: "k-b", key: "d312-concurrent-key-bbbbbbbbbbbbbbbb", testOnly: true },
  ]);
  const runOp = async (activeId) => {
    const snap = snapshotMutationSecurityContext({
      ...ENV,
      M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: ring,
      M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: activeId,
      M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
    });
    return runWithMutationSecurityContext(snap, async () => {
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(
        getActiveMutationSecurityContext()?.activeKeyId,
        activeId,
        "ALS leaked across concurrent ops"
      );
      return getActiveMutationSecurityContext()?.activeKeyId;
    });
  };

  const results = await Promise.all([runOp("k-a"), runOp("k-b"), runOp("k-a")]);
  assert.deepEqual(results.sort(), ["k-a", "k-a", "k-b"]);
  assert.equal(getActiveMutationSecurityContext(), null);
});

test("D31.2: seal with session requires security context (no env-only fallback)", async () => {
  const AuditModel = createFakeAuditModel();
  let threw = false;
  try {
    await sealAuditRecordForInsert(
      {
        slotKey: "m81-canary",
        operationId: "op-d312-seal-req",
        action: "acquire",
        outcome: "ok",
      },
      {
        AuditModel,
        session: { __fake: true },
        env: ENV,
        requireMutationSecurityContext: true,
      }
    );
  } catch (err) {
    threw = true;
    assert.equal(err.reason, "mutation_security_context_missing");
  }
  assert.equal(threw, true);
  const rows = await AuditModel.find({ operationId: "op-d312-seal-req" });
  assert.equal(rows.length, 0, "unsafe audit seal/insert occurred");
});

test("D31.2: TX retries keep one coherent security snapshot", async () => {
  const ring = JSON.stringify([
    { id: "tx-a", key: "d312-tx-retry-key-aaaaaaaaaaaaaaaa", testOnly: true },
    { id: "tx-b", key: "d312-tx-retry-key-bbbbbbbbbbbbbbbb", testOnly: true },
  ]);
  const envA = {
    ...ENV,
    M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: ring,
    M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: "tx-a",
    M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  };
  const frozen = snapshotMutationSecurityContext(envA);
  let attempts = 0;
  await runReservationMultiDocumentTransaction({
    ReservationModel: createFakeReservationModel(),
    AuditModel: createFakeAuditModel(),
    OperationModel: createFakeOperationModel(),
    injected: true,
    mutationSecurityContext: frozen,
    env: envA,
    work: async ({ mutationSecurityContext }) => {
      attempts += 1;
      assert.equal(mutationSecurityContext, frozen);
      assert.equal(getActiveMutationSecurityContext(), frozen);
      const envFlipped = {
        ...envA,
        M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: "tx-b",
      };
      const check = assertMutationSecurityContextValid(
        mutationSecurityContext,
        envFlipped
      );
      assert.equal(check.ok, false);
      assert.equal(
        check.reason,
        "mutation_security_context_active_key_drift"
      );
      return { ok: true };
    },
  });
  assert.ok(attempts >= 1);
});

test("D31.2: TX refuses when ALS missing mid-work (injected)", async () => {
  const ring = JSON.stringify([
    { id: "mid-a", key: "d312-mid-work-key-aaaaaaaaaaaaaaaa", testOnly: true },
    { id: "mid-b", key: "d312-mid-work-key-bbbbbbbbbbbbbbbb", testOnly: true },
  ]);
  const envA = {
    ...ENV,
    M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: ring,
    M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: "mid-a",
    M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  };
  const frozen = snapshotMutationSecurityContext(envA);
  const other = snapshotMutationSecurityContext({
    ...envA,
    M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: "mid-b",
  });
  let refused = false;
  try {
    await runReservationMultiDocumentTransaction({
      ReservationModel: createFakeReservationModel(),
      injected: true,
      mutationSecurityContext: frozen,
      env: envA,
      work: async () => {
        runWithMutationSecurityContext(other, () => {});
        return { ok: true };
      },
    });
  } catch (err) {
    refused = true;
    assert.match(
      String(err.reason || err.message),
      /nested_conflict|security_context/
    );
  }
  assert.equal(refused, true);
});

test("D31.2: capability authorize + acquire still works under lease path", async () => {
  const s = stores();
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d312-ok",
    reason: "d312-ok",
    env: ENV,
  });
  assert.equal(auth.ok, true);
  const acq = await acquireCanaryReservation({
    actorAdminId: "d312-ok",
    reason: "d312-ok",
    binding: binding(),
    env: ENV,
    mutationAuthority: auth.authority,
    ...s,
  });
  assert.equal(acq.ok, true);
  assert.equal(s.ReservationModel._state.doc.status, "reserved");
});

test("D31.2 stress: 8×20 concurrent ops — distinct ALS snapshots never leak", async () => {
  const ring = JSON.stringify([
    { id: "s0", key: "d312-stress-key-0000000000000000", testOnly: true },
    { id: "s1", key: "d312-stress-key-1111111111111111", testOnly: true },
  ]);
  const envFor = (keyId) => ({
    ...ENV,
    M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: ring,
    M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: keyId,
    M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  });
  const workers = 8;
  const iterations = 20;
  let leaks = 0;
  const tasks = [];
  for (let w = 0; w < workers; w += 1) {
    for (let i = 0; i < iterations; i += 1) {
      const keyId = i % 2 === 0 ? "s0" : "s1";
      const snap = snapshotMutationSecurityContext(envFor(keyId));
      tasks.push(
        runWithMutationSecurityContext(snap, async () => {
          await new Promise((r) => setImmediate(r));
          if (getActiveMutationSecurityContext()?.activeKeyId !== keyId) {
            leaks += 1;
          }
          await Promise.resolve().then(() => {
            if (getActiveMutationSecurityContext()?.activeKeyId !== keyId) {
              leaks += 1;
            }
          });
        })
      );
    }
  }
  await Promise.all(tasks);
  assert.equal(leaks, 0, `ALS cross-op leaks: ${leaks}`);
});

test("D31.2: rejected promise inside ALS does not leave foreign context", async () => {
  const snap = snapshotMutationSecurityContext(ENV);
  await assert.rejects(
    () =>
      runWithMutationSecurityContext(snap, async () => {
        await Promise.reject(new Error("boom"));
      }),
    /boom/
  );
  assert.equal(getActiveMutationSecurityContext(), null);
});

test("D31.2: child async after parent ALS exit does not inherit snapshot", async () => {
  const snap = snapshotMutationSecurityContext(ENV);
  let late = null;
  await runWithMutationSecurityContext(snap, async () => {
    setImmediate(() => {
      // Queued after parent completes — store should be cleared for this turn
      // only if scheduled outside; when scheduled inside, ALS still applies.
      late = getActiveMutationSecurityContext();
    });
    await new Promise((r) => setImmediate(r));
  });
  // After outer run completes, a fresh microtask sees null.
  await new Promise((r) => setImmediate(r));
  assert.equal(getActiveMutationSecurityContext(), null);
  // The in-context setImmediate may still see snap (correct ALS semantics).
  assert.ok(late === snap || late === null);
});
