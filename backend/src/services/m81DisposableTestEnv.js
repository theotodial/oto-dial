/**
 * M8.1-D24: Disposable test-environment isolation helpers.
 *
 * Test-only permissions (integrity test keys, provenance test signing, NODE_ENV=test)
 * may be injected only into child processes of disposable runners after local URI
 * verification. Never mutate process.env / .env / shell profiles from these helpers.
 *
 * Production NODE_ENV must reject test-only integrity keys even if
 * M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS=1 (enforced in audit integrity resolver).
 */

import { describeMongoUriIdentity } from "../utils/mongoConnectionIdentity.js";

export const M81_DISPOSABLE_TEST_ENV_KEYS = Object.freeze([
  "NODE_ENV",
  "M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS",
  "M81_RESERVATION_TEST_SUPPORT",
  "M81_RESERVATION_DISPOSABLE_TEST",
  "M81_PROVENANCE_ALLOW_TEST_SIGNING",
]);

/**
 * Refuse non-local / Atlas URIs before any test-only env is constructed.
 */
export function assertLocalDisposableMongoUri(uri, {
  expectedDatabaseName = null,
  expectedReplicaSet = null,
  sourceHint = "disposable_runner",
} = {}) {
  const identity = describeMongoUriIdentity(uri, sourceHint);
  if (!identity.configured) {
    return {
      ok: false,
      reason: "mongo_uri_required",
      identity,
      canaryExecutionAllowed: false,
    };
  }
  if (!identity.looksLocal) {
    return {
      ok: false,
      reason: "non_local_mongo_refused",
      identity,
      canaryExecutionAllowed: false,
    };
  }
  if (
    expectedDatabaseName != null &&
    String(identity.databaseName || "") !== String(expectedDatabaseName)
  ) {
    return {
      ok: false,
      reason: "unexpected_database_name",
      identity,
      expectedDatabaseName,
      canaryExecutionAllowed: false,
    };
  }
  if (expectedReplicaSet != null) {
    const rs =
      String(uri).match(/[?&]replicaSet=([^&]+)/i)?.[1] ||
      null;
    if (String(rs || "") !== String(expectedReplicaSet)) {
      return {
        ok: false,
        reason: "unexpected_replica_set",
        identity,
        expectedReplicaSet,
        observedReplicaSet: rs,
        canaryExecutionAllowed: false,
      };
    }
  }
  return {
    ok: true,
    reason: null,
    identity,
    canaryExecutionAllowed: false,
  };
}

/**
 * Build an isolated child-process env for disposable runners.
 * Does not mutate the parent `process.env`.
 *
 * Requires a prior successful assertLocalDisposableMongoUri.
 */
export function buildDisposableChildProcessEnv({
  parentEnv = process.env,
  localUriOk = false,
  overrides = {},
  integrityKey = null,
  allowTestSigning = false,
} = {}) {
  if (!localUriOk) {
    throw new Error("disposable_child_env_requires_verified_local_uri");
  }
  const child = { ...parentEnv, ...overrides };
  // Explicit disposable markers — never inherit production NODE_ENV for child tests.
  child.NODE_ENV = "test";
  child.M81_RESERVATION_TEST_SUPPORT = "1";
  child.M81_RESERVATION_DISPOSABLE_TEST = "1";
  // D37: allow Model.deleteMany wipe in integration before()/after only under
  // disposable runners — not a production or ambient authorization flag.
  child.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE = "1";
  child.M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS = "1";
  if (allowTestSigning) {
    child.M81_PROVENANCE_ALLOW_TEST_SIGNING = "1";
  }
  if (integrityKey != null) {
    child.M81_RESERVATION_AUDIT_INTEGRITY_KEY = String(integrityKey);
  }
  return child;
}

/**
 * Snapshot selected env keys (values redacted when secret-like).
 */
export function snapshotEnvKeys(env = process.env, keys = M81_DISPOSABLE_TEST_ENV_KEYS) {
  const out = {};
  for (const k of keys) {
    const v = env?.[k];
    if (v == null || v === "") {
      out[k] = null;
      continue;
    }
    if (/KEY|SECRET|TOKEN|PASSWORD/i.test(k)) {
      out[k] = `[redacted_len_${String(v).length}]`;
    } else {
      out[k] = String(v);
    }
  }
  return out;
}

export function isProductionNodeEnv(env = process.env) {
  return String(env?.NODE_ENV || "").trim().toLowerCase() === "production";
}
