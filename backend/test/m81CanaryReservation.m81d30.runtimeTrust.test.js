/**
 * M8.1-D30: Runtime environment trust, configuration integrity, test isolation.
 * No live Mongo / Telnyx / canary / Atlas mutations.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  authorizeReservationMutation,
  acquireCanaryReservation,
  buildReservationBinding,
  getM81CanaryReservationTestSupport,
  installReservationMutationPhaseFaultHookForTests,
  finalizeReservationOutcome,
} from "../src/services/m81CanaryReservationService.js";
import { mintTestHarnessMutationAuthority } from "../src/services/m81CanaryReservationMutationAuthority.testMint.js";
import {
  isDisposableReservationTestRuntime,
  classifyDisposableReservationRuntime,
  snapshotDisposableRuntimeBinding,
  assertDisposableRuntimeBindingValid,
  describeDisposableRuntimeDbIdentity,
} from "../src/services/m81CanaryReservationMutationAuthority.testRuntime.js";
import { mintTrustedLocalCliMutationAuthority } from "../src/services/m81CanaryReservationMutationAuthority.cliMint.js";
import {
  attachAuthoritativeAdminPrincipalForTests,
  isDisposableAdminPrincipalTestRuntime,
} from "../src/services/m81AdminRequestPrincipal.js";
import {
  resolveAuditIntegrityKeyring,
  M81_AUDIT_INTEGRITY_KEYRING_ENV,
} from "../src/services/m81CanaryReservationAuditIntegrity.js";
import {
  createFakeReservationModel,
  createFakeAuditModel,
  createFakeOperationModel,
} from "./helpers/m81CanaryReservationFakeStore.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const NOW = new Date(Date.now() - 5_000);

const ENV = {
  NODE_ENV: "test",
  M81_RESERVATION_TEST_SUPPORT: "1",
  M81_RESERVATION_DISPOSABLE_TEST: "1",
  M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: "d30-unit-integrity-key-32chars!!",
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d30",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

let prevSupport;
let prevDisposable;
let prevNodeEnv;
before(() => {
  prevSupport = process.env.M81_RESERVATION_TEST_SUPPORT;
  prevDisposable = process.env.M81_RESERVATION_DISPOSABLE_TEST;
  prevNodeEnv = process.env.NODE_ENV;
  process.env.M81_RESERVATION_TEST_SUPPORT = "1";
  process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
  process.env.NODE_ENV = "test";
});
after(() => {
  if (prevSupport == null) delete process.env.M81_RESERVATION_TEST_SUPPORT;
  else process.env.M81_RESERVATION_TEST_SUPPORT = prevSupport;
  if (prevDisposable == null) delete process.env.M81_RESERVATION_DISPOSABLE_TEST;
  else process.env.M81_RESERVATION_DISPOSABLE_TEST = prevDisposable;
  if (prevNodeEnv == null) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = prevNodeEnv;
});

function binding() {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d30",
    providerInventoryFetchedAt: new Date(Date.now() - 60_000).toISOString(),
    providerAccountScope: "acct-d30",
    e164: "+15551110300",
    providerPhoneNumberId: "pn-d30",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d30",
    ownerUserId: "owner-d30",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d30",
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

function assertNoSecrets(obj) {
  const dumped = JSON.stringify(obj);
  assert.equal(dumped.includes("mongodb+srv://"), false);
  assert.equal(/password|secret|integrityKey|privateKey/i.test(dumped) && dumped.includes(":\"sk"), false);
  for (const k of ["MONGODB_URI", "ownerTokenHash", "signingKey", "keyMaterial"]) {
    assert.equal(k in (obj || {}), false, `leaked ${k}`);
  }
}

test("D30: caller NODE_ENV=test cannot mask process production", () => {
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const spoof = {
      NODE_ENV: "test",
      M81_RESERVATION_TEST_SUPPORT: "1",
      M81_RESERVATION_DISPOSABLE_TEST: "1",
    };
    assert.equal(isDisposableReservationTestRuntime(spoof), false);
    assert.equal(
      classifyDisposableReservationRuntime(spoof).reason,
      "process_node_env_non_disposable"
    );
    const minted = mintTestHarnessMutationAuthority({
      env: spoof,
      actorAdminId: "attacker",
      reason: "spoof",
    });
    assert.equal(minted.ok, false);
    assert.equal(getM81CanaryReservationTestSupport(), null);
    let hooked = false;
    installReservationMutationPhaseFaultHookForTests(() => {
      hooked = true;
    });
    assert.equal(hooked, false);
  } finally {
    process.env.NODE_ENV = prev;
  }
});

test("D30: caller NODE_ENV=test cannot mask process staging", () => {
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = "staging";
  try {
    assert.equal(
      isDisposableReservationTestRuntime({
        NODE_ENV: "test",
        M81_RESERVATION_TEST_SUPPORT: "1",
        M81_RESERVATION_DISPOSABLE_TEST: "1",
      }),
      false
    );
  } finally {
    process.env.NODE_ENV = prev;
  }
});

test("D30: whitespace / undefined / null NODE_ENV normalize fail-closed with production pin", () => {
  const prev = process.env.M81_PRODUCTION_RUNTIME;
  process.env.M81_PRODUCTION_RUNTIME = "1";
  try {
    for (const nodeEnv of ["", "   ", "undefined", "null"]) {
      assert.equal(
        isDisposableReservationTestRuntime({
          NODE_ENV: nodeEnv,
          M81_RESERVATION_TEST_SUPPORT: "1",
          M81_RESERVATION_DISPOSABLE_TEST: "1",
        }),
        false
      );
    }
  } finally {
    if (prev == null) delete process.env.M81_PRODUCTION_RUNTIME;
    else process.env.M81_PRODUCTION_RUNTIME = prev;
  }
});

test("D30: caller-only Atlas ALLOW cannot open remote mint", () => {
  const minted = mintTestHarnessMutationAuthority({
    env: {
      NODE_ENV: "test",
      M81_RESERVATION_TEST_SUPPORT: "1",
      M81_RESERVATION_DISPOSABLE_TEST: "1",
      MONGODB_URI: "mongodb+srv://u:p@cluster0.abc.mongodb.net/app",
      M81_ALLOW_TEST_MINT_WITH_REMOTE_URI: "1",
    },
    actorAdminId: "admin-x",
    reason: "atlas-allow-caller",
  });
  assert.equal(minted.ok, false);
});

test("D30 follow-up: process Atlas URI refuses even when caller claims localhost", () => {
  const prevUri = process.env.MONGODB_URI;
  process.env.MONGODB_URI = "mongodb+srv://u:p@cluster0.abc.mongodb.net/prod";
  try {
    assert.equal(
      isDisposableReservationTestRuntime({
        NODE_ENV: "test",
        M81_RESERVATION_TEST_SUPPORT: "1",
        M81_RESERVATION_DISPOSABLE_TEST: "1",
        MONGODB_URI: "mongodb://127.0.0.1:27017/local-spoof",
      }),
      false
    );
    assert.equal(
      classifyDisposableReservationRuntime({
        NODE_ENV: "test",
        M81_RESERVATION_TEST_SUPPORT: "1",
        MONGODB_URI: "mongodb://127.0.0.1:27017/local-spoof",
      }).reason,
      "process_remote_mongo_uri_refused_for_disposable_runtime"
    );
  } finally {
    if (prevUri == null) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = prevUri;
  }
});

test("D30 follow-up: audit destructive flags alone cannot open under production", () => {
  const prev = {
    NODE_ENV: process.env.NODE_ENV,
    DISPOSABLE: process.env.M81_RESERVATION_DISPOSABLE_TEST,
    DESTRUCT: process.env.M81_AUDIT_ALLOW_DESTRUCTIVE_FOR_TESTS,
    SUPPORT: process.env.M81_RESERVATION_TEST_SUPPORT,
  };
  process.env.NODE_ENV = "production";
  process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
  process.env.M81_AUDIT_ALLOW_DESTRUCTIVE_FOR_TESTS = "1";
  process.env.M81_RESERVATION_TEST_SUPPORT = "1";
  try {
    // Audit model now requires full disposable classifier — production stays closed.
    assert.equal(isDisposableReservationTestRuntime(process.env), false);
    const src = readFileSync(
      join(__dirname, "../src/models/M81CanaryReservationAudit.js"),
      "utf8"
    );
    assert.match(src, /isDisposableReservationTestRuntime/);
    assert.equal(src.includes("DISPOSABLE_TEST || \"\") === \"1\")"), false);
  } finally {
    if (prev.NODE_ENV == null) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prev.NODE_ENV;
    if (prev.DISPOSABLE == null) delete process.env.M81_RESERVATION_DISPOSABLE_TEST;
    else process.env.M81_RESERVATION_DISPOSABLE_TEST = prev.DISPOSABLE;
    if (prev.DESTRUCT == null) delete process.env.M81_AUDIT_ALLOW_DESTRUCTIVE_FOR_TESTS;
    else process.env.M81_AUDIT_ALLOW_DESTRUCTIVE_FOR_TESTS = prev.DESTRUCT;
    if (prev.SUPPORT == null) delete process.env.M81_RESERVATION_TEST_SUPPORT;
    else process.env.M81_RESERVATION_TEST_SUPPORT = prev.SUPPORT;
    process.env.NODE_ENV = "test";
    process.env.M81_RESERVATION_TEST_SUPPORT = "1";
    process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
  }
});

test("D30: production-like database name refused for disposable runtime", () => {
  assert.equal(
    isDisposableReservationTestRuntime({
      NODE_ENV: "test",
      M81_RESERVATION_TEST_SUPPORT: "1",
      MONGODB_URI: "mongodb://127.0.0.1:27017/production",
    }),
    false
  );
  assert.equal(
    classifyDisposableReservationRuntime({
      NODE_ENV: "test",
      M81_RESERVATION_TEST_SUPPORT: "1",
      MONGODB_URI: "mongodb://127.0.0.1:27017/prod-shared",
    }).reason,
    "production_like_database_name_refused_for_disposable_runtime"
  );
});

test("D30: admin principal attach shares disposable classifier", () => {
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    assert.equal(
      isDisposableAdminPrincipalTestRuntime({
        NODE_ENV: "test",
        M81_RESERVATION_TEST_SUPPORT: "1",
      }),
      false
    );
    const attach = attachAuthoritativeAdminPrincipalForTests(
      {},
      { id: "a", _id: "a", role: "admin", status: "active", adminRoles: [] },
      { NODE_ENV: "test", M81_RESERVATION_TEST_SUPPORT: "1" }
    );
    assert.equal(attach.ok, false);
  } finally {
    process.env.NODE_ENV = prev;
  }
});

test("D30: CLI mint requires process gate; caller-only spoof refused", () => {
  const prev = process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI;
  delete process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI;
  try {
    const spoof = mintTrustedLocalCliMutationAuthority({
      env: { M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI: "1" },
      operatorAttestedAdminId: "ops",
      reason: "cli-spoof",
    });
    assert.equal(spoof.ok, false);
    assert.equal(spoof.reason, "trusted_local_cli_gate_required");
  } finally {
    if (prev == null) delete process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI;
    else process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI = prev;
  }
});

test("D30: test-harness authority bound to DB identity; mismatch refuses authorize", () => {
  const minted = mintTestHarnessMutationAuthority({
    env: {
      ...ENV,
      MONGODB_URI: "mongodb://127.0.0.1:27017/otodial-d30-a",
    },
    actorAdminId: "admin-bind",
    reason: "bind",
  });
  assert.equal(minted.ok, true, minted.reason);
  assert.equal(minted.runtimeBinding.dbUnbound, false);
  assert.ok(minted.runtimeBinding.dbFingerprint);

  const other = authorizeReservationMutation({
    mutationAuthority: minted.authority,
    actorAdminId: "admin-bind",
    reason: "bind",
    action: "acquire",
    env: {
      ...ENV,
      MONGODB_URI: "mongodb://127.0.0.1:27017/otodial-d30-b",
    },
  });
  assert.equal(other.ok, false);
  assert.equal(other.reason, "runtime_binding_db_mismatch");

  const same = authorizeReservationMutation({
    mutationAuthority: minted.authority,
    actorAdminId: "admin-bind",
    reason: "bind",
    action: "acquire",
    env: {
      ...ENV,
      MONGODB_URI: "mongodb://127.0.0.1:27017/otodial-d30-a",
    },
  });
  assert.equal(same.ok, true, same.reason);
});

test("D30: unbound mint cannot authorize after URI becomes configured", () => {
  const minted = mintTestHarnessMutationAuthority({
    env: { ...ENV },
    actorAdminId: "admin-unbound",
    reason: "unbound",
  });
  assert.equal(minted.ok, true, minted.reason);
  assert.equal(minted.runtimeBinding.dbUnbound, true);

  const later = authorizeReservationMutation({
    mutationAuthority: minted.authority,
    actorAdminId: "admin-unbound",
    reason: "unbound",
    action: "acquire",
    env: {
      ...ENV,
      MONGODB_URI: "mongodb://127.0.0.1:27017/otodial-d30-later",
    },
  });
  assert.equal(later.ok, false);
  assert.equal(later.reason, "runtime_binding_unbound_to_configured_db");
});

test("D30: runtime binding invalidates when process leaves disposable mode", () => {
  const minted = mintTestHarnessMutationAuthority({
    env: ENV,
    actorAdminId: "admin-stale",
    reason: "stale",
  });
  assert.equal(minted.ok, true, minted.reason);
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const authz = authorizeReservationMutation({
      mutationAuthority: minted.authority,
      actorAdminId: "admin-stale",
      reason: "stale",
      action: "acquire",
      env: ENV,
    });
    assert.equal(authz.ok, false);
    assert.match(
      String(authz.reason),
      /test_authority_runtime_no_longer_disposable|runtime_no_longer_disposable/
    );
  } finally {
    process.env.NODE_ENV = prev;
  }
});

test("D30: child process with production NODE_ENV cannot open via caller test spoof", () => {
  const modUrl = new URL(
    "../src/services/m81CanaryReservationMutationAuthority.testRuntime.js",
    import.meta.url
  ).href;
  const script = `
    process.env.NODE_ENV = "production";
    process.env.M81_RESERVATION_TEST_SUPPORT = "1";
    process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
    const { isDisposableReservationTestRuntime } = await import(${JSON.stringify(modUrl)});
    const open = isDisposableReservationTestRuntime({
      NODE_ENV: "test",
      M81_RESERVATION_TEST_SUPPORT: "1",
      M81_RESERVATION_DISPOSABLE_TEST: "1",
    });
    process.stdout.write(open ? "OPEN" : "CLOSED");
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    env: { ...process.env, NODE_ENV: "production" },
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.equal(String(r.stdout).trim(), "CLOSED");
});

test("D30: malformed audit keyring fails closed without leaking key material", () => {
  const ring = resolveAuditIntegrityKeyring({
    NODE_ENV: "test",
    M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
    [M81_AUDIT_INTEGRITY_KEYRING_ENV]: "{not-json",
  });
  assert.equal(ring.ok, false);
  assert.match(String(ring.reason || ""), /malformed|keyring/i);
  const dumped = JSON.stringify(ring);
  assert.equal(dumped.includes("{not-json"), false);
  assertNoSecrets(ring);
});

test("D30: disposable acquire still works under honest test runtime", async () => {
  const minted = mintTestHarnessMutationAuthority({
    env: ENV,
    actorAdminId: "admin-ok",
    reason: "ok",
  });
  assert.equal(minted.ok, true, minted.reason);
  const acq = await acquireCanaryReservation({
    env: ENV,
    now: NOW,
    actorAdminId: "admin-ok",
    reason: "ok",
    mutationAuthority: minted.authority,
    binding: binding(),
    ...stores(),
  });
  assert.equal(acq.ok, true, acq.reason);
  assertNoSecrets(finalizeReservationOutcome(acq));
});

test("D30: classify + snapshot helpers expose no secrets", () => {
  const c = classifyDisposableReservationRuntime(ENV);
  assert.equal(c.ok, true);
  assertNoSecrets(c);
  const snap = snapshotDisposableRuntimeBinding(ENV);
  assert.equal(snap.ok, true);
  assertNoSecrets(snap);
  const id = describeDisposableRuntimeDbIdentity(ENV);
  assertNoSecrets(id);
  assert.equal(assertDisposableRuntimeBindingValid(snap.binding, ENV).ok, true);
});
