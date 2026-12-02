/**
 * Credential ownership for M8.1 isolation.
 *
 * Worker privilege URI: M81_MUTATION_MONGO_URI (preferred) or MONGODB_URI.
 * Ordinary app process under required mode must NOT possess M81_MUTATION_MONGO_URI.
 * Shared unrestricted credentials ⇒ canCloseM81 remains false.
 */

import crypto from "node:crypto";
import {
  isIsolationRequired,
  isIsolationWorkerProcess,
} from "./constants.js";

export const M81_MUTATION_MONGO_URI_ENV = "M81_MUTATION_MONGO_URI";
export const M81_MUTATION_ALLOW_ATLAS_ENV = "M81_MUTATION_ALLOW_ATLAS";
export const M81_MUTATION_ENDPOINT_FINGERPRINT_ENV =
  "M81_MUTATION_EXPLICIT_ENDPOINT_FINGERPRINT";

export function fingerprintMongoEndpoint(uri) {
  const raw = String(uri || "").trim();
  if (!raw) return null;
  try {
    const redacted = raw.replace(/\/\/([^@/]+)@/, "//***:***@");
    const u = new URL(
      redacted.replace(/^mongodb\+srv/i, "http").replace(/^mongodb/i, "http")
    );
    const material = `${u.protocol}//${u.hostname}${u.port ? `:${u.port}` : ""}${u.pathname}`;
    return crypto.createHash("sha256").update(material).digest("hex");
  } catch {
    return crypto
      .createHash("sha256")
      .update(raw.replace(/\/\/([^@/]+)@/, "//***:***@"))
      .digest("hex");
  }
}

export function classifyMongoUriSafety(uri, env = process.env) {
  const raw = String(uri || "").trim();
  if (!raw) return { ok: false, reason: "mongo_uri_missing" };

  const looksAtlas =
    /mongodb\+srv:\/\//i.test(raw) ||
    /\.mongodb\.net\b/i.test(raw) ||
    /atlas/i.test(raw);

  if (!looksAtlas) {
    return { ok: true, class: "local_or_non_atlas", uriPresent: true };
  }

  const allow =
    String(env[M81_MUTATION_ALLOW_ATLAS_ENV] || "") === "1" ||
    String(env[M81_MUTATION_ALLOW_ATLAS_ENV] || "").toLowerCase() === "true";
  if (!allow) {
    return {
      ok: false,
      reason: "atlas_uri_requires_explicit_allow",
      note:
        "Set M81_MUTATION_ALLOW_ATLAS=1 and M81_MUTATION_EXPLICIT_ENDPOINT_FINGERPRINT to the sha256 of host/path (no credentials) for authorized future deploys. Local tests must not set this.",
    };
  }

  const expected = String(env[M81_MUTATION_ENDPOINT_FINGERPRINT_ENV] || "")
    .trim()
    .toLowerCase();
  const actual = fingerprintMongoEndpoint(raw);
  if (!expected || expected.length !== 64 || expected !== actual) {
    return {
      ok: false,
      reason: "atlas_endpoint_fingerprint_mismatch",
      expectedPresent: Boolean(expected),
      actualFingerprintPrefix: actual ? actual.slice(0, 12) : null,
    };
  }

  return {
    ok: true,
    class: "atlas_explicitly_authorized",
    fingerprintPrefix: actual.slice(0, 12),
  };
}

export function resolveWorkerMongoUri(env = process.env) {
  const dedicated = String(env[M81_MUTATION_MONGO_URI_ENV] || "").trim();
  const fallback = String(env.MONGODB_URI || env.MONGO_URI || "").trim();
  const uri = dedicated || fallback;
  const safety = classifyMongoUriSafety(uri, env);
  if (!safety.ok) return { ok: false, reason: safety.reason, detail: safety };
  if (!uri) return { ok: false, reason: "mongo_uri_missing" };
  return {
    ok: true,
    uri,
    source: dedicated ? "M81_MUTATION_MONGO_URI" : "MONGODB_URI",
    safety,
  };
}

/**
 * App process under required mode must not hold the privileged mutation URI env.
 */
export function assertAppProcessCredentialBoundary(env = process.env) {
  if (!isIsolationRequired(env) || isIsolationWorkerProcess(env)) {
    return { ok: true };
  }
  const dedicated = String(env[M81_MUTATION_MONGO_URI_ENV] || "").trim();
  if (dedicated) {
    return {
      ok: false,
      reason: "app_process_must_not_hold_m81_mutation_mongo_uri",
      note:
        "Remove M81_MUTATION_MONGO_URI from the ordinary app process. Only the isolation worker may load it.",
      canCloseM81: false,
    };
  }
  return {
    ok: true,
    residual:
      "app_MONGODB_URI_must_pass_effective_privilege_verification_for_protected_resources",
    privilegeVerifierRequired: true,
    canCloseM81: false,
  };
}

export function describeCredentialOwnershipMatrix() {
  return {
    worker: {
      preferredEnv: M81_MUTATION_MONGO_URI_ENV,
      fallbackEnv: "MONGODB_URI",
      purpose: "privileged_m81_mutations",
    },
    ordinaryApp: {
      mustNotHave: [M81_MUTATION_MONGO_URI_ENV],
      mayHave: ["MONGODB_URI (ideally read-only for M8.1 collections)"],
      residualWithoutRoleSeparation: "CRITICAL_OPEN",
    },
    canCloseM81: false,
  };
}
