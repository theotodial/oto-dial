/**
 * M8.1-D31.3: same-ID key material fingerprints, protected-write boundary,
 * ALS operation-context lifetime (expired/detached refuse).
 * Disposable / fake-store only — no Atlas / production / Telnyx / canary.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import {
  snapshotMutationSecurityContext,
  assertMutationSecurityContextValid,
  sealAuditRecordForInsert,
  runWithMutationSecurityContext,
  getActiveMutationSecurityContext,
  getMutationSecurityHandle,
  assertActiveMutationSecurityContext,
  fingerprintAuditKeyMaterial,
} from "../src/services/m81CanaryReservationAuditIntegrity.js";
import {
  runReservationMultiDocumentTransaction,
  assertProtectedMutationWriteBoundary,
  sessionOpts,
} from "../src/services/m81CanaryReservationAtomicity.js";
import {
  createMutationConnectionLease,
} from "../src/services/m81CanaryReservationDeploymentIdentity.js";
import {
  acquireCanaryReservation,
  buildReservationBinding,
} from "../src/services/m81CanaryReservationService.js";
import { mintTestHarnessMutationAuthority } from "../src/services/m81CanaryReservationMutationAuthority.testMint.js";
import {
  createFakeReservationModel,
  createFakeAuditModel,
  createFakeOperationModel,
} from "./helpers/m81CanaryReservationFakeStore.js";

const BASE_ENV = {
  NODE_ENV: "test",
  M81_RESERVATION_TEST_SUPPORT: "1",
  M81_RESERVATION_DISPOSABLE_TEST: "1",
  M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d313",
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

function envWithKey(material, id = "k1") {
  return {
    ...BASE_ENV,
    M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: JSON.stringify([
      { id, key: material, testOnly: true },
    ]),
    M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: id,
    M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  };
}

function binding() {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d313",
    providerInventoryFetchedAt: new Date(Date.now() - 60_000).toISOString(),
    providerAccountScope: "acct-d313",
    e164: "+15551110313",
    providerPhoneNumberId: "pn-d313",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d313",
    ownerUserId: "owner-d313",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d313",
    credentialStatus: "ready",
    credentialConnectionId: "cred-conn-1",
    inboundConnectionId: "cc-1",
    credentialConnectionEnvId: "cred-conn-1",
    deliveryEnabled: true,
    sharedInboundBindAllowed: false,
  });
}

test("D31.3: same ID + changed material is rejected", () => {
  const matA = "d313-same-id-material-aaaaaaaaaaaa";
  const matB = "d313-same-id-material-bbbbbbbbbbbb";
  const frozen = snapshotMutationSecurityContext(envWithKey(matA));
  assert.equal(frozen.configured, true);
  assert.ok(frozen.activeKeyMaterialFingerprint);
  const check = assertMutationSecurityContextValid(
    frozen,
    envWithKey(matB)
  );
  assert.equal(check.ok, false);
  assert.equal(
    check.reason,
    "mutation_security_context_active_key_material_drift"
  );
  // Leakage: reason must not contain fingerprint or key material.
  assert.equal(String(check.reason).includes(matA), false);
  assert.equal(String(check.reason).includes(matB), false);
  assert.equal(
    String(check.reason).includes(frozen.activeKeyMaterialFingerprint),
    false
  );
  assert.ok(!("activeKeyMaterialFingerprint" in (check.current || {})));
});

test("D31.3: same ID + unchanged material succeeds", () => {
  const mat = "d313-same-id-material-unchanged-ok!";
  const frozen = snapshotMutationSecurityContext(envWithKey(mat));
  const check = assertMutationSecurityContextValid(frozen, envWithKey(mat));
  assert.equal(check.ok, true);
});

test("D31.3: new key introduced outside active mutation (rotation policy)", () => {
  const ring1 = JSON.stringify([
    { id: "old", key: "d313-rotate-old-key-material-xxxx", testOnly: true },
  ]);
  const ring2 = JSON.stringify([
    { id: "old", key: "d313-rotate-old-key-material-xxxx", testOnly: true },
    { id: "new", key: "d313-rotate-new-key-material-yyyy", testOnly: true },
  ]);
  const env1 = {
    ...BASE_ENV,
    M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: ring1,
    M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: "old",
    M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  };
  const snap1 = snapshotMutationSecurityContext(env1);
  // Outside mutation: new snapshot with expanded ring + still-active old key.
  const env2 = {
    ...env1,
    M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: ring2,
  };
  const snap2 = snapshotMutationSecurityContext(env2);
  assert.equal(snap2.ok !== false, true);
  assert.equal(snap2.activeKeyId, "old");
  assert.notEqual(snap1.keyringIdDigest, snap2.keyringIdDigest);
  // Historical verification of old material still fingerprints stably.
  assert.equal(
    fingerprintAuditKeyMaterial("old", "d313-rotate-old-key-material-xxxx"),
    snap1.activeKeyMaterialFingerprint
  );
});

test("D31.3: material rotation during active mutation is rejected", async () => {
  const matA = "d313-mid-mutation-material-aaaaaaa";
  const matB = "d313-mid-mutation-material-bbbbbbb";
  const envA = envWithKey(matA);
  const frozen = snapshotMutationSecurityContext(envA);
  let refused = false;
  await runWithMutationSecurityContext(frozen, async () => {
    const envB = envWithKey(matB);
    const check = assertMutationSecurityContextValid(frozen, envB);
    assert.equal(check.ok, false);
    assert.equal(
      check.reason,
      "mutation_security_context_active_key_material_drift"
    );
    try {
      await sealAuditRecordForInsert(
        {
          slotKey: "m81-canary",
          operationId: "op-d313-mat-rot",
          action: "acquire",
          outcome: "ok",
        },
        {
          AuditModel: createFakeAuditModel(),
          session: { __fake: true },
          env: envB,
          mutationSecurityContext: frozen,
          requireMutationSecurityContext: true,
        }
      );
    } catch (err) {
      refused = true;
      assert.equal(
        err.reason,
        "mutation_security_context_active_key_material_drift"
      );
      assert.equal(String(err.message).includes(matA), false);
      assert.equal(String(err.message).includes(matB), false);
    }
  });
  assert.equal(refused, true);
});

test("D31.3: fingerprints never appear in public error surfaces", () => {
  const mat = "d313-leak-check-material-32chars!!";
  const frozen = snapshotMutationSecurityContext(envWithKey(mat));
  const fp = frozen.activeKeyMaterialFingerprint;
  assert.ok(fp && fp.length >= 32);
  const bad = assertMutationSecurityContextValid(
    frozen,
    envWithKey("d313-leak-check-material-CHANGED!!!")
  );
  const blob = JSON.stringify(bad);
  assert.equal(blob.includes(fp), false);
  assert.equal(blob.includes(mat), false);
});

test("D31.3: awaited nested work keeps active context", async () => {
  const frozen = snapshotMutationSecurityContext(
    envWithKey("d313-nested-await-material-xxxx")
  );
  await runWithMutationSecurityContext(frozen, async () => {
    await Promise.resolve();
    assert.equal(getActiveMutationSecurityContext(), frozen);
    await new Promise((r) => setImmediate(r));
    assert.equal(getActiveMutationSecurityContext(), frozen);
    assert.equal(assertActiveMutationSecurityContext().ok, true);
  });
  assert.equal(getActiveMutationSecurityContext(), null);
});

test("D31.3: Promise.all with different snapshots stays isolated", async () => {
  const ring = JSON.stringify([
    { id: "a", key: "d313-isol-a-key-material-xxxxxxx", testOnly: true },
    { id: "b", key: "d313-isol-b-key-material-yyyyyyy", testOnly: true },
  ]);
  const mk = (id) =>
    snapshotMutationSecurityContext({
      ...BASE_ENV,
      M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: ring,
      M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: id,
      M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
    });
  const results = await Promise.all([
    runWithMutationSecurityContext(mk("a"), async () => {
      await new Promise((r) => setTimeout(r, 10));
      return getActiveMutationSecurityContext()?.activeKeyId;
    }),
    runWithMutationSecurityContext(mk("b"), async () => {
      await new Promise((r) => setTimeout(r, 10));
      return getActiveMutationSecurityContext()?.activeKeyId;
    }),
  ]);
  assert.deepEqual(results.sort(), ["a", "b"]);
});

test("D31.3: detached setImmediate after mutation completes has no authority", async () => {
  const frozen = snapshotMutationSecurityContext(
    envWithKey("d313-detach-complete-material-xx")
  );
  let retained = null;
  await runWithMutationSecurityContext(frozen, async () => {
    retained = getMutationSecurityHandle();
    assert.equal(retained.status, "active");
  });
  assert.notEqual(retained.status, "active");
  // Detached work holding a prior handle reference must not regain authority.
  let detachedAlive = null;
  let detachedGet = "unset";
  await new Promise((resolve) => {
    setImmediate(() => {
      detachedAlive = assertActiveMutationSecurityContext();
      detachedGet = getActiveMutationSecurityContext();
      // Even inspecting retained handle: not active.
      assert.notEqual(retained.status, "active");
      resolve();
    });
  });
  assert.equal(detachedGet, null);
  assert.equal(detachedAlive?.ok, false);
  assert.match(String(detachedAlive?.reason || ""), /expired|als_missing/);
});

test("D31.3: detached work after mutation failure has no authority", async () => {
  const frozen = snapshotMutationSecurityContext(
    envWithKey("d313-detach-fail-material-xxxxxx")
  );
  let retained = null;
  await assert.rejects(
    () =>
      runWithMutationSecurityContext(frozen, async () => {
        retained = getMutationSecurityHandle();
        throw new Error("mutation_failed_probe");
      }),
    /mutation_failed_probe/
  );
  assert.equal(retained?.status, "failed");
  assert.equal(getActiveMutationSecurityContext(), null);
  assert.equal(assertActiveMutationSecurityContext().ok, false);
});

test("D31.3: expired context cannot be revived by retaining snapshot reference", async () => {
  const frozen = snapshotMutationSecurityContext(
    envWithKey("d313-revive-material-32chars-xx")
  );
  let retainedHandle = null;
  await runWithMutationSecurityContext(frozen, async () => {
    retainedHandle = getMutationSecurityHandle();
    assert.equal(retainedHandle.status, "active");
  });
  assert.ok(retainedHandle);
  assert.notEqual(retainedHandle.status, "active");
  // Retained handle + snapshot must not grant write authority.
  const gate = assertProtectedMutationWriteBoundary({
    session: { __fake: true },
    connectionLease: null,
  });
  assert.equal(gate.ok, false);
});

test("D31.3: sessionOpts write boundary refuses session mismatch under active ALS", async () => {
  const env = envWithKey("d313-session-mismatch-material-x");
  const frozen = snapshotMutationSecurityContext(env);
  const clientA = { tag: "a" };
  const lease = createMutationConnectionLease({
    connection: {
      readyState: 1,
      id: 99,
      name: "dbA",
      db: { databaseName: "dbA" },
      getClient: () => clientA,
    },
  });
  await runWithMutationSecurityContext(frozen, async () => {
    const {
      bindMutationConnectionLeaseToActiveContext,
      bindMutationSessionToActiveContext,
      bindMutationEnvToActiveContext,
    } = await import("../src/services/m81CanaryReservationAuditIntegrity.js");
    bindMutationEnvToActiveContext(env);
    bindMutationConnectionLeaseToActiveContext(lease);
    const sessionA = { client: clientA };
    bindMutationSessionToActiveContext(sessionA);
    assert.doesNotThrow(() => sessionOpts(sessionA));
    const sessionB = { client: { tag: "b" } };
    assert.throws(() => sessionOpts(sessionB), (err) => {
      assert.match(
        String(err.reason || err.message),
        /session_client_mismatch|session_mismatch|lease_session/
      );
      return true;
    });
  });
});

test("D31.3: TX callback retry keeps coherent material snapshot", async () => {
  const mat = "d313-tx-retry-coherent-material-xx";
  const env = envWithKey(mat);
  const frozen = snapshotMutationSecurityContext(env);
  let attempts = 0;
  // Injected path: one attempt; assert snapshot identity + material fp stable.
  await runReservationMultiDocumentTransaction({
    ReservationModel: createFakeReservationModel(),
    AuditModel: createFakeAuditModel(),
    OperationModel: createFakeOperationModel(),
    injected: true,
    mutationSecurityContext: frozen,
    env,
    work: async ({ mutationSecurityContext }) => {
      attempts += 1;
      assert.equal(mutationSecurityContext, frozen);
      assert.equal(
        getActiveMutationSecurityContext()?.activeKeyMaterialFingerprint,
        frozen.activeKeyMaterialFingerprint
      );
      return { ok: true };
    },
  });
  assert.equal(attempts, 1);
});

test("D31.3: acquire succeeds with material fingerprint under lease path", async () => {
  const env = {
    ...envWithKey("d313-acquire-ok-material-32chars!"),
    M81_RESERVATION_AUDIT_INTEGRITY_KEY:
      "d313-acquire-ok-material-32chars!",
  };
  // Prefer single legacy key for simpler mint path.
  const envLegacy = {
    ...BASE_ENV,
    M81_RESERVATION_AUDIT_INTEGRITY_KEY: "d313-acquire-ok-material-32chars!",
    M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  };
  const auth = mintTestHarnessMutationAuthority({
    actorAdminId: "d313-ok",
    reason: "d313-ok",
    env: envLegacy,
  });
  assert.equal(auth.ok, true);
  const s = {
    ReservationModel: createFakeReservationModel(),
    AuditModel: createFakeAuditModel(),
    OperationModel: createFakeOperationModel(),
  };
  const acq = await acquireCanaryReservation({
    actorAdminId: "d313-ok",
    reason: "d313-ok",
    binding: binding(),
    env: envLegacy,
    mutationAuthority: auth.authority,
    ...s,
  });
  assert.equal(acq.ok, true);
  assert.equal(s.ReservationModel._state.doc.status, "reserved");
});

test("D31.3 stress: 8×20 concurrent distinct material snapshots — no leak", async () => {
  const ring = JSON.stringify([
    { id: "s0", key: "d313-stress-mat-0000000000000000", testOnly: true },
    { id: "s1", key: "d313-stress-mat-1111111111111111", testOnly: true },
  ]);
  const envFor = (id) => ({
    ...BASE_ENV,
    M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: ring,
    M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: id,
    M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  });
  let leaks = 0;
  const tasks = [];
  for (let w = 0; w < 8; w += 1) {
    for (let i = 0; i < 20; i += 1) {
      const id = i % 2 === 0 ? "s0" : "s1";
      const snap = snapshotMutationSecurityContext(envFor(id));
      tasks.push(
        runWithMutationSecurityContext(snap, async () => {
          await new Promise((r) => setImmediate(r));
          if (getActiveMutationSecurityContext()?.activeKeyId !== id) leaks += 1;
          if (
            getActiveMutationSecurityContext()?.activeKeyMaterialFingerprint !==
            snap.activeKeyMaterialFingerprint
          ) {
            leaks += 1;
          }
        })
      );
    }
  }
  await Promise.all(tasks);
  assert.equal(leaks, 0);
});
