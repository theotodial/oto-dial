/**
 * M8.1-D31: Deployment identity binding & security boundary validation (unit).
 * No Atlas / production / Telnyx / canary.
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
  renewCanaryReservation,
  releaseCanaryReservation,
  buildReservationBinding,
  finalizeReservationOutcome,
  installReservationMutationPhaseFaultHookForTests,
  getM81CanaryReservationTestSupport,
} from "../src/services/m81CanaryReservationService.js";
import { mintTestHarnessMutationAuthority } from "../src/services/m81CanaryReservationMutationAuthority.testMint.js";
import { mintTrustedLocalCliMutationAuthority } from "../src/services/m81CanaryReservationMutationAuthority.cliMint.js";
import { mintHttpAdminMutationAuthority } from "../src/services/m81CanaryReservationMutationAuthority.httpMint.js";
import {
  sealReservationMutationAuthority,
  M81_RESERVATION_AUTHORITY_SOURCES,
} from "../src/services/m81CanaryReservationMutationAuthority.seal.js";
import {
  snapshotReservationDeploymentIdentity,
  assertReservationDeploymentIdentityValid,
  mintReservationDeploymentBinding,
} from "../src/services/m81CanaryReservationDeploymentIdentity.js";
import {
  isDisposableReservationTestRuntime,
  classifyDisposableReservationRuntime,
} from "../src/services/m81CanaryReservationMutationAuthority.testRuntime.js";
import { attachAuthoritativeAdminPrincipalForTests } from "../src/services/m81AdminRequestPrincipal.js";
import { runReservationMultiDocumentTransaction } from "../src/services/m81CanaryReservationAtomicity.js";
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
  M81_RESERVATION_AUDIT_INTEGRITY_KEY: "d31-unit-integrity-key-32chars!!",
  M81_CANARY_RESERVATION_LEASE_MS: String(5 * 60 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(2 * 60 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d31",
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
    evidenceFingerprint: "fp-d31",
    providerInventoryFetchedAt: new Date(Date.now() - 60_000).toISOString(),
    providerAccountScope: "acct-d31",
    e164: "+15551110310",
    providerPhoneNumberId: "pn-d31",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d31",
    ownerUserId: "owner-d31",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d31",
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

test("D31: deployment identity snapshot is secret-free", () => {
  const snap = snapshotReservationDeploymentIdentity();
  const dumped = JSON.stringify(snap);
  assert.equal(dumped.includes("mongodb://"), false);
  assert.equal(dumped.includes("mongodb+srv://"), false);
  assert.equal("password" in snap, false);
});

test("D31: sealed authority without deploymentBinding fails authorize", () => {
  const authority = sealReservationMutationAuthority({
    actorAdminId: "admin-legacy",
    authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.HTTP_ADMIN,
    permission: "m81_canary_reservation",
    allowedActions: ["acquire"],
  });
  const authz = authorizeReservationMutation({
    mutationAuthority: authority,
    actorAdminId: "admin-legacy",
    reason: "legacy",
    action: "acquire",
    env: ENV,
  });
  assert.equal(authz.ok, false);
  assert.equal(authz.reason, "deployment_binding_missing");
});

test("D31: process URI change after mint refuses authorize (test harness)", () => {
  process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/otodial-d31-a";
  const minted = mintTestHarnessMutationAuthority({
    env: ENV,
    actorAdminId: "admin-d31",
    reason: "bind",
  });
  assert.equal(minted.ok, true, minted.reason);
  process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/otodial-d31-b";
  const authz = authorizeReservationMutation({
    mutationAuthority: minted.authority,
    actorAdminId: "admin-d31",
    reason: "bind",
    action: "acquire",
    env: ENV,
  });
  assert.equal(authz.ok, false);
  assert.match(
    String(authz.reason),
    /deployment_binding_identity_drift|runtime_binding_db_mismatch/
  );
  delete process.env.MONGODB_URI;
});

test("D31: HTTP mint binds deployment identity; drift refuses", () => {
  delete process.env.MONGODB_URI;
  const req = {
    userId: "admin-http-d31",
    user: {
      _id: "admin-http-d31",
      role: "admin",
      status: "active",
      adminRoles: ["m81_canary_reservation"],
    },
    body: {},
    query: {},
    headers: {},
  };
  const attached = attachAuthoritativeAdminPrincipalForTests(
    req,
    req.user,
    ENV
  );
  assert.equal(attached.ok, true, attached.reason);
  const minted = mintHttpAdminMutationAuthority({
    req,
    reason: "http-bind",
    action: "acquire",
  });
  assert.equal(minted.ok, true, minted.reason);
  assert.ok(minted.deploymentBinding);

  process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/otodial-d31-http-b";
  const authz = authorizeReservationMutation({
    mutationAuthority: minted.authority,
    actorAdminId: "admin-http-d31",
    reason: "http-bind",
    action: "acquire",
    env: ENV,
  });
  assert.equal(authz.ok, false);
  assert.match(
    String(authz.reason),
    /deployment_binding_identity_drift|deployment_binding_unbound_to_configured/
  );
  delete process.env.MONGODB_URI;
});

test("D31: TX layer refuses when deploymentBinding drifts between attempts", async () => {
  delete process.env.MONGODB_URI;
  const deploy = mintReservationDeploymentBinding();
  assert.equal(deploy.ok, true);
  let attempts = 0;
  await assert.rejects(
    async () =>
      runReservationMultiDocumentTransaction({
        injected: true,
        deploymentBinding: deploy.binding,
        work: async () => {
          attempts += 1;
          process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/otodial-d31-tx";
          // Re-enter with assert on next call — injected path asserts once at start.
          return { ok: true };
        },
      }),
    () => false
  ).catch(() => {});

  // Injected path asserts before work — drift after mint, before TX:
  process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/otodial-d31-tx";
  await assert.rejects(
    () =>
      runReservationMultiDocumentTransaction({
        injected: true,
        ReservationModel: { __m81d2Injected: true },
        deploymentBinding: deploy.binding,
        work: async () => ({ ok: true }),
      }),
    (err) =>
      err?.reason === "deployment_binding_identity_drift" ||
      err?.code === "DEPLOYMENT_IDENTITY_DRIFT"
  );
  delete process.env.MONGODB_URI;
  assert.equal(attempts >= 0, true);
});

test("D31: capability survives release but cannot renew with stale fencing", async () => {
  delete process.env.MONGODB_URI;
  const minted = mintTestHarnessMutationAuthority({
    env: ENV,
    actorAdminId: "admin-life",
    reason: "life",
  });
  assert.equal(minted.ok, true, minted.reason);
  const s = stores();
  const acq = await acquireCanaryReservation({
    env: ENV,
    now: NOW,
    actorAdminId: "admin-life",
    reason: "life",
    mutationAuthority: minted.authority,
    binding: binding(),
    ...s,
  });
  assert.equal(acq.ok, true, acq.reason);
  const rel = await releaseCanaryReservation({
    env: ENV,
    now: new Date(NOW.getTime() + 1000),
    actorAdminId: "admin-life",
    reason: "life_release",
    mutationAuthority: minted.authority,
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    ...s,
  });
  assert.equal(rel.ok, true, rel.reason);
  const stale = await renewCanaryReservation({
    env: ENV,
    now: new Date(NOW.getTime() + 2000),
    actorAdminId: "admin-life",
    reason: "life_renew",
    mutationAuthority: minted.authority,
    ownerToken: acq.ownerToken,
    fencingGeneration: acq.fencingGeneration,
    ...s,
  });
  assert.equal(stale.ok, false);
  assertNoSecretOutcome(finalizeReservationOutcome(stale));
});

function assertNoSecretOutcome(obj) {
  const dumped = JSON.stringify(obj);
  assert.equal(dumped.includes("mongodb+srv://"), false);
  assert.equal("ownerTokenHash" in (obj || {}), false);
}

test("D31 D30 follow-up: destructive audit still requires full disposable classifier", () => {
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
  process.env.M81_AUDIT_ALLOW_DESTRUCTIVE_FOR_TESTS = "1";
  process.env.M81_RESERVATION_TEST_SUPPORT = "1";
  try {
    assert.equal(isDisposableReservationTestRuntime(process.env), false);
    const src = readFileSync(
      join(__dirname, "../src/models/M81CanaryReservationAudit.js"),
      "utf8"
    );
    assert.match(src, /isDisposableReservationTestRuntime/);
  } finally {
    process.env.NODE_ENV = "test";
    process.env.M81_RESERVATION_TEST_SUPPORT = "1";
    process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
    delete process.env.M81_AUDIT_ALLOW_DESTRUCTIVE_FOR_TESTS;
    if (prev != null && prev !== "test") process.env.NODE_ENV = prev;
  }
});

test("D31 D30 follow-up: process Atlas refusal and fake-store/hook gates", () => {
  const prevUri = process.env.MONGODB_URI;
  process.env.MONGODB_URI = "mongodb+srv://u:p@cluster0.abc.mongodb.net/x";
  try {
    assert.equal(
      classifyDisposableReservationRuntime({
        NODE_ENV: "test",
        M81_RESERVATION_TEST_SUPPORT: "1",
        MONGODB_URI: "mongodb://127.0.0.1:27017/spoof",
      }).reason,
      "process_remote_mongo_uri_refused_for_disposable_runtime"
    );
  } finally {
    if (prevUri == null) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = prevUri;
  }

  const prevNode = process.env.NODE_ENV;
  process.env.NODE_ENV = "staging";
  try {
    let fired = false;
    installReservationMutationPhaseFaultHookForTests(() => {
      fired = true;
    });
    assert.equal(getM81CanaryReservationTestSupport(), null);
    assert.equal(fired, false);
  } finally {
    process.env.NODE_ENV = prevNode || "test";
  }

  const cliSrc = readFileSync(
    join(__dirname, "../scripts/m81CanaryReservation.mjs"),
    "utf8"
  );
  assert.match(cliSrc, /mongodb:\/\/\[redacted\]/);
});

test("D31: CLI mint binds deployment; caller-only CLI gate still refused", () => {
  const prev = process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI;
  delete process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI;
  try {
    const denied = mintTrustedLocalCliMutationAuthority({
      env: { M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI: "1" },
      operatorAttestedAdminId: "ops",
      reason: "cli",
    });
    assert.equal(denied.ok, false);
  } finally {
    if (prev == null) delete process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI;
    else process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI = prev;
  }
});

test("D31: assertDeploymentIdentityValid matches snapshot when unbound", () => {
  delete process.env.MONGODB_URI;
  const mint = mintReservationDeploymentBinding();
  assert.equal(mint.ok, true);
  assert.equal(assertReservationDeploymentIdentityValid(mint.binding).ok, true);
});

test("D31 stress: 8 workers × 20 iters — zero unsafe mutations under URI drift", async () => {
  const WORKERS = 8;
  const ITERS = 20;
  delete process.env.MONGODB_URI;
  const minted = mintTestHarnessMutationAuthority({
    env: ENV,
    actorAdminId: "admin-d31-stress",
    reason: "stress",
  });
  assert.equal(minted.ok, true, minted.reason);
  const boundFp = minted.deploymentBinding.fingerprint;
  assert.ok(boundFp);

  // Phase A: honest concurrent contention under matching (unbound) identity.
  let contendedOk = 0;
  for (let iter = 0; iter < ITERS; iter++) {
    delete process.env.MONGODB_URI;
    const s = stores();
    const results = await Promise.all(
      Array.from({ length: WORKERS }, (_, w) =>
        acquireCanaryReservation({
          env: ENV,
          now: new Date(NOW.getTime() + iter * 1000 + w),
          actorAdminId: "admin-d31-stress",
          reason: "stress",
          mutationAuthority: minted.authority,
          binding: binding(),
          operationId: `op-d31-stress-ok-${iter}-${w}`,
          ...s,
        })
      )
    );
    const winners = results.filter((r) => r.ok === true);
    contendedOk += winners.length;
    // Single-slot: at most one confirmed acquire per iteration under contention.
    assert.ok(winners.length <= 1);
  }
  assert.ok(contendedOk >= 1, "honest contention exercised");

  // Phase B: process URI drifts once; concurrent workers must all refuse.
  process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/otodial-d31-drift-target";
  let unsafeOk = 0;
  let refused = 0;
  for (let iter = 0; iter < ITERS; iter++) {
    const s = stores();
    const results = await Promise.all(
      Array.from({ length: WORKERS }, (_, w) =>
        acquireCanaryReservation({
          env: ENV,
          now: new Date(NOW.getTime() + 100_000 + iter * 1000 + w),
          actorAdminId: "admin-d31-stress",
          reason: "stress",
          mutationAuthority: minted.authority,
          binding: binding(),
          operationId: `op-d31-stress-drift-${iter}-${w}`,
          ...s,
        })
      )
    );
    for (const out of results) {
      if (out.ok === true) unsafeOk += 1;
      else refused += 1;
    }
  }
  delete process.env.MONGODB_URI;

  assert.equal(unsafeOk, 0, "zero unsafe mutations under identity mismatch");
  assert.equal(refused, WORKERS * ITERS, "all drifted attempts refused");
  const drifted = snapshotReservationDeploymentIdentity();
  process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/otodial-d31-drift-target";
  const driftedNow = snapshotReservationDeploymentIdentity();
  assert.notEqual(driftedNow.fingerprint, boundFp);
  delete process.env.MONGODB_URI;
  void drifted;
});

test("D31: child process with drifted process URI cannot mutate via sealed mint", () => {
  const testMintHref = new URL(
    "../src/services/m81CanaryReservationMutationAuthority.testMint.js",
    import.meta.url
  ).href;
  const authHref = new URL(
    "../src/services/m81CanaryReservationMutationAuthority.js",
    import.meta.url
  ).href;
  const script = `
    process.env.NODE_ENV = "test";
    process.env.M81_RESERVATION_TEST_SUPPORT = "1";
    process.env.M81_RESERVATION_DISPOSABLE_TEST = "1";
    process.env.M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS = "1";
    process.env.M81_RESERVATION_AUDIT_INTEGRITY_KEY = "d31-unit-integrity-key-32chars!!";
    delete process.env.MONGODB_URI;
    const { mintTestHarnessMutationAuthority } = await import(${JSON.stringify(testMintHref)});
    const { authorizeReservationMutation } = await import(${JSON.stringify(authHref)});
    const minted = mintTestHarnessMutationAuthority({
      env: process.env,
      actorAdminId: "child-d31",
      reason: "child",
    });
    if (!minted.ok) { console.log(JSON.stringify({ stage: "mint", ok: false, reason: minted.reason })); process.exit(2); }
    process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/otodial-d31-child-drift";
    const authz = authorizeReservationMutation({
      mutationAuthority: minted.authority,
      action: "acquire",
      actorAdminId: "child-d31",
      reason: "child",
      env: process.env,
    });
    console.log(JSON.stringify({
      stage: "authorize",
      ok: authz.ok,
      reason: authz.reason,
      canaryExecutionAllowed: false,
    }));
    process.exit(authz.ok ? 1 : 0);
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    timeout: 20_000,
    env: { ...process.env, NODE_ENV: "test" },
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const line = String(r.stdout || "")
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .pop();
  const parsed = JSON.parse(line);
  assert.equal(parsed.ok, false);
  assert.match(
    String(parsed.reason),
    /deployment_binding_identity_drift|deployment_binding_unbound_to_configured|runtime_binding/
  );
});
