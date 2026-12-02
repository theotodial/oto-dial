/**
 * M8.1-D18.1 / D29 / D30: Disposable test runtime detection for reservation
 * authority minting, test hooks, and test-support bags.
 *
 * D30 trust model:
 * - Process NODE_ENV / M81_PRODUCTION_RUNTIME always win for refusal.
 * - Caller-supplied `env` cannot open disposable mode when the process is closed.
 * - Caller-supplied NODE_ENV=test cannot mask a production/staging process.
 * - Atlas/SRV refusal cannot be bypassed by caller-only ALLOW flags.
 * - Optional DB identity binding fingerprints disposable mint capabilities.
 */

import crypto from "node:crypto";
import { describeMongoUriIdentity } from "../utils/mongoConnectionIdentity.js";

/** NODE_ENV values that must never open disposable mint/hooks. */
export const M81_NON_DISPOSABLE_NODE_ENVS = Object.freeze([
  "production",
  "prod",
  "staging",
  "stage",
  "canary",
  "preprod",
  "pre-production",
]);

const NON_DISPOSABLE_NODE_ENVS = new Set(M81_NON_DISPOSABLE_NODE_ENVS);

const PRODUCTION_LIKE_DB_NAME =
  /^(prod|production|atlas|staging-shared|live|canary-prod)([-_.]|$)/i;

export function normalizeNodeEnvValue(raw) {
  let nodeEnv = String(raw || "")
    .trim()
    .toLowerCase();
  if (nodeEnv === "undefined" || nodeEnv === "null") nodeEnv = "";
  return nodeEnv;
}

export function processHasNodeTestRunner() {
  try {
    return (
      Array.isArray(process.execArgv) &&
      process.execArgv.some(
        (a) => a === "--test" || String(a).startsWith("--test-")
      )
    );
  } catch {
    return false;
  }
}

function readProcessUri() {
  return String(
    process.env.MONGODB_URI || process.env.M81_FORCE_MONGODB_URI || ""
  );
}

function readCallerUri(env) {
  if (env == null || env === process.env) return "";
  return String(env?.MONGODB_URI || env?.M81_FORCE_MONGODB_URI || "");
}

/**
 * D30 follow-up: prefer process URI for identity binding so a caller localhost
 * string cannot rebind authority away from the process Mongo target.
 */
function readUriForIdentity(env) {
  const processUri = readProcessUri();
  if (processUri) return processUri;
  return readCallerUri(env) || readProcessUri();
}

function isRemoteAtlasLikeUri(uri) {
  if (!uri) return false;
  if (!/mongodb\.net|\.mongodb\.net|mongodb\+srv:\/\//i.test(uri)) return false;
  if (/127\.0\.0\.1|localhost/i.test(uri)) return false;
  return true;
}

function remoteAllowOk(env) {
  const processAllow =
    String(process.env.M81_ALLOW_TEST_MINT_WITH_REMOTE_URI || "") === "1";
  const callerAllow =
    String(env?.M81_ALLOW_TEST_MINT_WITH_REMOTE_URI || "") === "1";
  return processAllow && callerAllow;
}

/**
 * Safe disposable DB identity for binding test-harness capabilities.
 * Never includes credentials or full URIs.
 */
export function describeDisposableRuntimeDbIdentity(env = process.env) {
  const uri = readUriForIdentity(env);
  const identity = describeMongoUriIdentity(uri, "m81_disposable_runtime");
  const fingerprint = crypto
    .createHash("sha256")
    .update(
      `${identity.scheme || ""}|${identity.hostRedacted || ""}|${identity.databaseName || ""}|${uri ? "configured" : "unbound"}`
    )
    .digest("hex")
    .slice(0, 32);
  return {
    configured: identity.configured,
    scheme: identity.scheme,
    hostRedacted: identity.hostRedacted,
    databaseName: identity.databaseName,
    looksLocal: identity.looksLocal,
    fingerprint,
    unbound: !identity.configured,
  };
}

function atlasRemoteRefused(env) {
  // Process URI is authoritative: caller cannot hide process Atlas behind localhost.
  const processUri = readProcessUri();
  if (isRemoteAtlasLikeUri(processUri) && !remoteAllowOk(env)) {
    return {
      refuse: true,
      reason: "process_remote_mongo_uri_refused_for_disposable_runtime",
    };
  }
  const callerUri = readCallerUri(env);
  if (isRemoteAtlasLikeUri(callerUri) && !remoteAllowOk(env)) {
    return {
      refuse: true,
      reason: "remote_mongo_uri_refused_for_disposable_runtime",
    };
  }
  const effective = processUri || callerUri;
  if (isRemoteAtlasLikeUri(effective) && !remoteAllowOk(env)) {
    return {
      refuse: true,
      reason: "remote_mongo_uri_refused_for_disposable_runtime",
    };
  }
  return { refuse: false };
}

function productionLikeDbRefused(env) {
  const identity = describeDisposableRuntimeDbIdentity(env);
  if (!identity.databaseName) return { refuse: false };
  if (PRODUCTION_LIKE_DB_NAME.test(String(identity.databaseName))) {
    return {
      refuse: true,
      reason: "production_like_database_name_refused_for_disposable_runtime",
    };
  }
  return { refuse: false };
}

/**
 * Full classification with stable, non-secret reason codes.
 */
export function classifyDisposableReservationRuntime(env = process.env) {
  const processNodeEnv = normalizeNodeEnvValue(process.env.NODE_ENV);
  const callerNodeEnv = normalizeNodeEnvValue(env?.NODE_ENV);
  const dbIdentity = describeDisposableRuntimeDbIdentity(env);

  if (NON_DISPOSABLE_NODE_ENVS.has(processNodeEnv)) {
    return {
      ok: false,
      reason: "process_node_env_non_disposable",
      processNodeEnv,
      callerNodeEnv,
      dbIdentity,
    };
  }
  if (String(process.env.M81_PRODUCTION_RUNTIME || "") === "1") {
    return {
      ok: false,
      reason: "process_production_runtime_pin",
      processNodeEnv,
      callerNodeEnv,
      dbIdentity,
    };
  }

  // Caller overlay may only further restrict — never open a closed process.
  if (env != null && env !== process.env) {
    // Any named caller NODE_ENV outside test/development refuses (qa, etc.).
    if (
      callerNodeEnv &&
      callerNodeEnv !== "test" &&
      callerNodeEnv !== "development"
    ) {
      return {
        ok: false,
        reason: "caller_node_env_non_disposable",
        processNodeEnv,
        callerNodeEnv,
        dbIdentity,
      };
    }
    if (String(env?.M81_PRODUCTION_RUNTIME || "") === "1") {
      return {
        ok: false,
        reason: "caller_production_runtime_pin",
        processNodeEnv,
        callerNodeEnv,
        dbIdentity,
      };
    }
  }

  const atlas = atlasRemoteRefused(env);
  if (atlas.refuse) {
    return {
      ok: false,
      reason: atlas.reason,
      processNodeEnv,
      callerNodeEnv,
      dbIdentity,
    };
  }

  const prodDb = productionLikeDbRefused(env);
  if (prodDb.refuse) {
    return {
      ok: false,
      reason: prodDb.reason,
      processNodeEnv,
      callerNodeEnv,
      dbIdentity,
    };
  }

  const processSupport =
    String(process.env.M81_RESERVATION_TEST_SUPPORT || "") === "1";
  const callerSupport =
    String(env?.M81_RESERVATION_TEST_SUPPORT || "") === "1";
  const underTestRunner = processHasNodeTestRunner();

  // D30: caller TEST_SUPPORT alone is insufficient unless the process is already
  // a test runner (NODE_ENV=test or node --test). Process support always counts.
  const supportOk =
    processSupport ||
    ((underTestRunner || processNodeEnv === "test") && callerSupport);
  if (!supportOk) {
    return {
      ok: false,
      reason: "reservation_test_support_required",
      processNodeEnv,
      callerNodeEnv,
      dbIdentity,
    };
  }

  // Positive path: process NODE_ENV wins; caller NODE_ENV never upgrades process.
  if (processNodeEnv === "test") {
    return {
      ok: true,
      reason: null,
      processNodeEnv,
      callerNodeEnv,
      dbIdentity,
      openedBy: "process_node_env_test",
    };
  }

  if (underTestRunner && (processNodeEnv === "" || processNodeEnv === "development")) {
    return {
      ok: true,
      reason: null,
      processNodeEnv,
      callerNodeEnv,
      dbIdentity,
      openedBy: "process_node_test_runner",
    };
  }

  const processDisposable =
    String(process.env.M81_RESERVATION_DISPOSABLE_TEST || "") === "1";
  // Local harness: empty/dev process NODE_ENV + process disposable flag.
  // Caller DISPOSABLE alone cannot open when process lacks it.
  if (
    processDisposable &&
    (processNodeEnv === "" || processNodeEnv === "development")
  ) {
    return {
      ok: true,
      reason: null,
      processNodeEnv,
      callerNodeEnv,
      dbIdentity,
      openedBy: "process_disposable_flag",
    };
  }

  return {
    ok: false,
    reason: "disposable_runtime_not_established",
    processNodeEnv,
    callerNodeEnv,
    dbIdentity,
  };
}

export function isDisposableReservationTestRuntime(env = process.env) {
  return classifyDisposableReservationRuntime(env).ok === true;
}

/**
 * Snapshot bound at test-harness mint time; revalidated on authorize.
 */
export function snapshotDisposableRuntimeBinding(env = process.env) {
  const classified = classifyDisposableReservationRuntime(env);
  if (!classified.ok) {
    return {
      ok: false,
      reason: classified.reason,
      binding: null,
    };
  }
  return {
    ok: true,
    reason: null,
    binding: Object.freeze({
      v: 1,
      openedBy: classified.openedBy,
      processNodeEnv: classified.processNodeEnv,
      dbFingerprint: classified.dbIdentity.fingerprint,
      dbUnbound: classified.dbIdentity.unbound,
      dbHostRedacted: classified.dbIdentity.hostRedacted,
      dbName: classified.dbIdentity.databaseName,
      mintedAt: Date.now(),
    }),
  };
}

/**
 * Re-validate that a test-harness capability still matches the current runtime/DB.
 */
export function assertDisposableRuntimeBindingValid(binding, env = process.env) {
  if (!binding || typeof binding !== "object") {
    return { ok: false, reason: "runtime_binding_missing" };
  }
  const now = classifyDisposableReservationRuntime(env);
  if (!now.ok) {
    return { ok: false, reason: "runtime_no_longer_disposable", detail: now.reason };
  }
  if (binding.dbUnbound && now.dbIdentity.unbound) {
    return { ok: true, reason: null };
  }
  if (binding.dbUnbound && !now.dbIdentity.unbound) {
    // Minted without URI later pointed at a real DB — refuse.
    return { ok: false, reason: "runtime_binding_unbound_to_configured_db" };
  }
  if (!binding.dbUnbound && now.dbIdentity.unbound) {
    return { ok: false, reason: "runtime_binding_configured_to_unbound_db" };
  }
  if (String(binding.dbFingerprint) !== String(now.dbIdentity.fingerprint)) {
    return { ok: false, reason: "runtime_binding_db_mismatch" };
  }
  return { ok: true, reason: null };
}
