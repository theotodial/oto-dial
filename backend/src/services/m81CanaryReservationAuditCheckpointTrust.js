/**
 * M8.1-D22: Checkpoint trust-anchor governance & substitution resistance.
 *
 * A valid Ed25519 signature proves correspondence to a supplied public key.
 * It does NOT prove that public key is the authorized trust root.
 *
 * Authoritative pin: M81_AUDIT_CHECKPOINT_TRUST_POLICY_DIGEST (deployment env only).
 * Trust-policy files and trust-anchor files are authenticated against that pin.
 * CLI argv / checkpoint payloads / caller digests cannot override the pin.
 *
 * Intentionally does NOT import m81CanaryReservationAuditCheckpoint.js
 * (checkpoint module imports this module — avoid cycles).
 *
 * Offline only. No production key generation. No Mongo trust registry.
 */

import crypto from "node:crypto";
import { lstatSync, realpathSync, readFileSync } from "node:fs";
import path from "node:path";
import { fingerprintPublicKeySpkiDer } from "./m81EvidenceProvenance.js";

export const M81_CHECKPOINT_TRUST_POLICY_SCHEMA =
  "m81-d22-checkpoint-trust-policy-v1";
export const M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV =
  "M81_AUDIT_CHECKPOINT_TRUST_POLICY_DIGEST";
export const M81_CHECKPOINT_TRUST_MAX_ANCHOR_BYTES = 256 * 1024;

export const M81_CHECKPOINT_KEY_AUTH = Object.freeze({
  CURRENT: "authorized_current",
  HISTORICAL_PERMITTED: "authorized_historical_verify_only",
  REVOKED: "revoked",
  EXPIRED: "expired",
  UNPINNED: "unpinned",
  UNKNOWN: "unknown",
  WRONG_PURPOSE: "wrong_purpose",
  WRONG_SCOPE: "wrong_scope",
});

/** Mirror of D21 exit codes — keep numeric parity without importing checkpoint. */
export const M81_CHECKPOINT_TRUST_EXIT = Object.freeze({
  OK: 0,
  INVALID_OR_UNTRUSTED: 1,
  MISSING: 2,
  STALE: 3,
  CONTRADICTION_OR_ROLLBACK: 4,
  INDETERMINATE: 5,
  SAFETY_REFUSED: 6,
});

const POLICY_DIGEST_FIELDS = Object.freeze([
  "schemaVersion",
  "policyId",
  "policyVersion",
  "issuedAt",
  "expiresAt",
  "verificationContext",
  "permittedEnvironments",
  "permittedSlotKeys",
  "permittedDatabaseNames",
  "keys",
  "authorizedAnchorSetDigest",
  "previousPolicyDigest",
]);

function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
    .join(",")}}`;
}

function hashPayload(payload) {
  return crypto.createHash("sha256").update(stableStringify(payload)).digest("hex");
}

function sortedCopy(arr) {
  if (!Array.isArray(arr)) return arr ?? null;
  return [...arr].map(String).sort();
}

function isIsoTimestamp(value) {
  if (typeof value !== "string" || !value.trim()) return false;
  return Number.isFinite(Date.parse(value));
}

export function canonicalizeCheckpointTrustKeyRecord(key) {
  return {
    keyId: String(key.keyId || ""),
    algorithm: String(key.algorithm || "ed25519"),
    publicKeyFingerprint: String(key.publicKeyFingerprint || "").toLowerCase(),
    status: String(key.status || "active"),
    expiresAt: key.expiresAt == null ? null : String(key.expiresAt),
    allowedEnvironments: sortedCopy(key.allowedEnvironments),
    allowedSlotKeys: sortedCopy(key.allowedSlotKeys),
    trustClass: String(key.trustClass || "test_only"),
    purpose: String(key.purpose || "audit_checkpoint"),
  };
}

export function computeCheckpointAuthorizedAnchorSetDigest(keysInput) {
  const list = Array.isArray(keysInput) ? keysInput : [];
  const canonical = list
    .map((k) => canonicalizeCheckpointTrustKeyRecord(k))
    .sort((a, b) => a.keyId.localeCompare(b.keyId));
  return hashPayload({
    schema: "m81-d22-checkpoint-authorized-anchor-set-v1",
    keys: canonical,
  });
}

export function computeCheckpointTrustPolicyDigest(policy) {
  const payload = {};
  for (const key of POLICY_DIGEST_FIELDS) {
    if (policy?.[key] === undefined) continue;
    if (key === "keys") {
      payload.keys = (policy.keys || [])
        .map((k) => canonicalizeCheckpointTrustKeyRecord(k))
        .sort((a, b) => a.keyId.localeCompare(b.keyId));
    } else if (
      key === "permittedEnvironments" ||
      key === "permittedSlotKeys" ||
      key === "permittedDatabaseNames"
    ) {
      payload[key] = sortedCopy(policy[key]);
    } else {
      payload[key] = policy[key];
    }
  }
  return hashPayload({
    schema: "m81-d22-checkpoint-trust-policy-digest-v1",
    policy: payload,
  });
}

/**
 * Resolve deployment pin for checkpoint trust policy.
 * Never reads CLI argv, checkpoint files, or anchor files.
 */
export function resolveCheckpointTrustPolicyPin(env = process.env) {
  const raw = String(env?.[M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV] || "").trim();
  if (!raw) {
    return {
      ok: false,
      digest: null,
      source: M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV,
      reason: "missing_checkpoint_trust_policy_digest",
    };
  }
  if (!/^[a-f0-9]{64}$/i.test(raw)) {
    return {
      ok: false,
      digest: null,
      source: M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV,
      reason: "malformed_checkpoint_trust_policy_digest",
    };
  }
  return {
    ok: true,
    digest: raw.toLowerCase(),
    source: M81_CHECKPOINT_TRUST_POLICY_DIGEST_ENV,
    reason: null,
  };
}

/**
 * Test-only policy builder. Does not install production pins.
 */
export function buildCheckpointTrustPolicyForTests({
  policyId = "d22-checkpoint-policy",
  policyVersion = "1",
  issuedAt = new Date().toISOString(),
  expiresAt = null,
  verificationContext = "test_only",
  permittedEnvironments = ["local_disposable"],
  permittedSlotKeys = ["m81-canary"],
  permittedDatabaseNames = null,
  keys = [],
  previousPolicyDigest = null,
} = {}) {
  if (verificationContext !== "test_only") {
    throw new Error("d22_only_test_policies_may_be_built");
  }
  const normalizedKeys = keys.map((k) => canonicalizeCheckpointTrustKeyRecord(k));
  const ids = new Set();
  const fps = new Set();
  for (const k of normalizedKeys) {
    if (ids.has(k.keyId)) throw new Error(`duplicate_key_id:${k.keyId}`);
    if (fps.has(k.publicKeyFingerprint)) {
      throw new Error(`duplicate_fingerprint:${k.publicKeyFingerprint.slice(0, 12)}`);
    }
    ids.add(k.keyId);
    fps.add(k.publicKeyFingerprint);
  }
  const authorizedAnchorSetDigest =
    computeCheckpointAuthorizedAnchorSetDigest(normalizedKeys);
  const policy = {
    schemaVersion: M81_CHECKPOINT_TRUST_POLICY_SCHEMA,
    policyId,
    policyVersion: String(policyVersion),
    issuedAt,
    expiresAt,
    verificationContext,
    permittedEnvironments: sortedCopy(permittedEnvironments),
    permittedSlotKeys: sortedCopy(permittedSlotKeys),
    permittedDatabaseNames: sortedCopy(permittedDatabaseNames),
    keys: normalizedKeys.sort((a, b) => a.keyId.localeCompare(b.keyId)),
    authorizedAnchorSetDigest,
    previousPolicyDigest: previousPolicyDigest || null,
    trustRootReplaceable: false,
    production: false,
    testOnly: true,
  };
  return {
    ...policy,
    policyDigest: computeCheckpointTrustPolicyDigest(policy),
  };
}

function parseAnchorMaterial(raw) {
  const blockers = [];
  if (raw?.fromDatabase === true || raw?.selfAuthorized === true) {
    return { ok: false, blockers: ["checkpoint_self_authorized_anchor_rejected"] };
  }
  if (raw?.embeddedInMongo === true) {
    return { ok: false, blockers: ["checkpoint_mongo_embedded_anchor_rejected"] };
  }
  const keyId = raw?.keyId;
  const publicKeySpkiDerBase64 = raw?.publicKeySpkiDerBase64;
  if (!keyId || typeof keyId !== "string") {
    blockers.push("checkpoint_key_id_required");
  }
  if (!publicKeySpkiDerBase64) {
    blockers.push("checkpoint_public_key_required");
  }
  let publicKeyFingerprint = null;
  let algorithm = "ed25519";
  try {
    const der = Buffer.from(String(publicKeySpkiDerBase64), "base64");
    if (!der.length) throw new Error("empty");
    const keyObj = crypto.createPublicKey({ key: der, type: "spki", format: "der" });
    if (keyObj.asymmetricKeyType !== "ed25519") {
      blockers.push("checkpoint_key_not_ed25519");
    }
    publicKeyFingerprint = fingerprintPublicKeySpkiDer(der);
  } catch {
    blockers.push("checkpoint_public_key_invalid");
  }
  let status = String(raw?.status || "active");
  if (raw?.revoked || status === "revoked") status = "revoked";
  if (blockers.length) {
    return { ok: false, blockers, keyId: keyId || null };
  }
  return {
    ok: true,
    blockers: [],
    anchor: {
      keyId,
      algorithm,
      publicKeySpkiDerBase64,
      publicKeyFingerprint,
      status,
      expiresAt: raw?.expiresAt ?? null,
      allowedEnvironments: raw?.allowedEnvironments || null,
      allowedSlotKeys: raw?.allowedSlotKeys || null,
      trustClass: raw?.trustClass || "test_only",
    },
  };
}

export function normalizeAnchorsForTrustAuth(anchorsInput) {
  const list = Array.isArray(anchorsInput) ? anchorsInput : [];
  const blockers = [];
  const byId = new Map();
  for (const raw of list) {
    const parsed = parseAnchorMaterial(raw);
    if (!parsed.ok) {
      blockers.push(
        ...parsed.blockers.map((b) => `${parsed.keyId || "unknown"}:${b}`)
      );
      continue;
    }
    if (byId.has(parsed.anchor.keyId)) {
      blockers.push(`checkpoint_key_id_collision:${parsed.anchor.keyId}`);
      continue;
    }
    byId.set(parsed.anchor.keyId, parsed.anchor);
  }
  return {
    ok: blockers.length === 0,
    blockers,
    anchors: [...byId.values()],
    byId,
  };
}

/**
 * Load and validate a trust-anchor JSON file from disk.
 * Rejects symlinks, oversized files, and non-files where detectable.
 */
export function loadCheckpointTrustAnchorsFile(
  filePath,
  { maxBytes = M81_CHECKPOINT_TRUST_MAX_ANCHOR_BYTES } = {}
) {
  const blockers = [];
  if (!filePath || typeof filePath !== "string") {
    return { ok: false, anchors: null, blockers: ["trust_anchors_path_required"] };
  }
  const trimmed = filePath.trim();
  if (!trimmed) {
    return { ok: false, anchors: null, blockers: ["trust_anchors_path_empty"] };
  }

  let st;
  try {
    st = lstatSync(trimmed);
  } catch (err) {
    return {
      ok: false,
      anchors: null,
      blockers: [`trust_anchors_unreadable:${String(err?.code || err?.message || err)}`],
    };
  }
  if (st.isSymbolicLink()) {
    return { ok: false, anchors: null, blockers: ["trust_anchors_symlink_rejected"] };
  }
  if (!st.isFile()) {
    return { ok: false, anchors: null, blockers: ["trust_anchors_not_a_file"] };
  }
  if (st.size > maxBytes) {
    return { ok: false, anchors: null, blockers: ["trust_anchors_file_too_large"] };
  }

  let realPath;
  try {
    realPath = realpathSync(trimmed);
  } catch (err) {
    return {
      ok: false,
      anchors: null,
      blockers: [`trust_anchors_realpath_failed:${String(err?.code || err?.code || err)}`],
    };
  }

  let parsed;
  try {
    const raw = readFileSync(realPath, "utf8");
    if (Buffer.byteLength(raw, "utf8") > maxBytes) {
      return { ok: false, anchors: null, blockers: ["trust_anchors_file_too_large"] };
    }
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      ok: false,
      anchors: null,
      blockers: [`trust_anchors_json_malformed:${String(err?.message || err).slice(0, 80)}`],
    };
  }

  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.anchors)
      ? parsed.anchors
      : null;
  if (!list) {
    return { ok: false, anchors: null, blockers: ["trust_anchors_schema_invalid"] };
  }
  if (parsed?.trustPolicy != null || parsed?.policyDigest != null) {
    blockers.push("trust_anchor_file_must_not_embed_policy");
  }
  if (
    parsed?.expectedPolicyDigest != null ||
    parsed?.configuredPolicyDigest != null
  ) {
    blockers.push("trust_anchor_file_must_not_embed_pin");
  }

  const normalized = normalizeAnchorsForTrustAuth(list);
  if (!normalized.ok) {
    return {
      ok: false,
      anchors: null,
      blockers: [...blockers, ...normalized.blockers],
      pathRedacted: path.basename(realPath),
    };
  }
  if (blockers.length) {
    return {
      ok: false,
      anchors: null,
      blockers,
      pathRedacted: path.basename(realPath),
    };
  }
  return {
    ok: true,
    anchors: normalized.anchors,
    byId: normalized.byId,
    blockers: [],
    pathRedacted: path.basename(realPath),
  };
}

export function loadCheckpointTrustPolicyFile(
  filePath,
  { maxBytes = M81_CHECKPOINT_TRUST_MAX_ANCHOR_BYTES } = {}
) {
  if (!filePath || !String(filePath).trim()) {
    return { ok: false, policy: null, blockers: ["trust_policy_path_required"] };
  }
  const trimmed = String(filePath).trim();
  let st;
  try {
    st = lstatSync(trimmed);
  } catch (err) {
    return {
      ok: false,
      policy: null,
      blockers: [`trust_policy_unreadable:${String(err?.code || err)}`],
    };
  }
  if (st.isSymbolicLink()) {
    return { ok: false, policy: null, blockers: ["trust_policy_symlink_rejected"] };
  }
  if (!st.isFile()) {
    return { ok: false, policy: null, blockers: ["trust_policy_not_a_file"] };
  }
  if (st.size > maxBytes) {
    return { ok: false, policy: null, blockers: ["trust_policy_file_too_large"] };
  }
  let realPath;
  try {
    realPath = realpathSync(trimmed);
  } catch (err) {
    return {
      ok: false,
      policy: null,
      blockers: [`trust_policy_realpath_failed:${String(err?.code || err)}`],
    };
  }
  let policy;
  try {
    policy = JSON.parse(readFileSync(realPath, "utf8"));
  } catch (err) {
    return {
      ok: false,
      policy: null,
      blockers: [`trust_policy_json_malformed:${String(err?.message || err).slice(0, 80)}`],
    };
  }
  return {
    ok: true,
    policy,
    blockers: [],
    pathRedacted: path.basename(realPath),
  };
}

/**
 * Authenticate trust-policy + anchors against deployment pin.
 * Rejects caller digest overrides and unpinned substitution.
 */
export function authenticateCheckpointTrustMaterial({
  trustPolicy = null,
  trustAnchors = [],
  env = process.env,
  /** @deprecated rejected — never authoritative */
  expectedPolicyDigest = null,
  untrustedCallerDigestAttempt = null,
  now = new Date(),
} = {}) {
  const blockers = [];
  const pin = resolveCheckpointTrustPolicyPin(env);

  if (expectedPolicyDigest != null && String(expectedPolicyDigest).trim()) {
    blockers.push("caller_expected_policy_digest_override_rejected");
  }
  if (
    untrustedCallerDigestAttempt != null &&
    String(untrustedCallerDigestAttempt).trim()
  ) {
    blockers.push("untrusted_caller_digest_not_authoritative");
  }

  if (!pin.ok) {
    return {
      ok: false,
      trusted: false,
      status: "untrusted",
      reason: pin.reason,
      blockers: [...blockers, pin.reason],
      exitCode: M81_CHECKPOINT_TRUST_EXIT.INVALID_OR_UNTRUSTED,
      pin,
      policyDigest: null,
      authorizedAnchors: null,
      canaryExecutionAllowed: false,
      operationallyVerified: false,
      m81Status: "CRITICAL_OPEN",
    };
  }

  if (!trustPolicy) {
    return {
      ok: false,
      trusted: false,
      status: "untrusted",
      reason: "checkpoint_trust_policy_missing",
      blockers: [...blockers, "checkpoint_trust_policy_missing"],
      exitCode: M81_CHECKPOINT_TRUST_EXIT.INVALID_OR_UNTRUSTED,
      pin,
      policyDigest: null,
      authorizedAnchors: null,
      canaryExecutionAllowed: false,
      operationallyVerified: false,
      m81Status: "CRITICAL_OPEN",
    };
  }

  if (
    trustPolicy.expectedPolicyDigest != null ||
    trustPolicy.configuredPolicyDigest != null ||
    trustPolicy.trustedPin != null
  ) {
    blockers.push("trust_policy_must_not_embed_pin");
  }

  if (trustPolicy.schemaVersion !== M81_CHECKPOINT_TRUST_POLICY_SCHEMA) {
    blockers.push("checkpoint_trust_policy_schema_unsupported");
  }

  const required = [
    "policyId",
    "policyVersion",
    "issuedAt",
    "keys",
    "authorizedAnchorSetDigest",
  ];
  for (const f of required) {
    if (trustPolicy[f] == null) {
      blockers.push(`checkpoint_trust_policy_missing_field:${f}`);
    }
  }
  if (!isIsoTimestamp(trustPolicy.issuedAt)) {
    blockers.push("checkpoint_trust_policy_issuedAt_invalid");
  }
  if (trustPolicy.expiresAt != null && !isIsoTimestamp(trustPolicy.expiresAt)) {
    blockers.push("checkpoint_trust_policy_expiresAt_invalid");
  }

  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  if (
    trustPolicy.expiresAt &&
    Number.isFinite(Date.parse(trustPolicy.expiresAt)) &&
    Date.parse(trustPolicy.expiresAt) < nowMs
  ) {
    blockers.push("checkpoint_trust_policy_expired");
  }

  const idSet = new Set();
  const fpSet = new Set();
  for (const k of trustPolicy.keys || []) {
    const ck = canonicalizeCheckpointTrustKeyRecord(k);
    if (!ck.keyId) blockers.push("policy_key_id_missing");
    if (idSet.has(ck.keyId)) blockers.push(`policy_duplicate_key_id:${ck.keyId}`);
    if (fpSet.has(ck.publicKeyFingerprint)) {
      blockers.push(
        `policy_duplicate_fingerprint:${ck.publicKeyFingerprint.slice(0, 12)}`
      );
    }
    idSet.add(ck.keyId);
    fpSet.add(ck.publicKeyFingerprint);
    if (ck.algorithm !== "ed25519") {
      blockers.push(`policy_unsupported_algorithm:${ck.keyId}`);
    }
    if (ck.purpose !== "audit_checkpoint") {
      blockers.push(`policy_wrong_purpose:${ck.keyId}`);
    }
  }

  const computedAnchorDigest = computeCheckpointAuthorizedAnchorSetDigest(
    trustPolicy.keys || []
  );
  if (computedAnchorDigest !== trustPolicy.authorizedAnchorSetDigest) {
    blockers.push("trust_anchor_set_digest_mismatch_in_policy");
  }

  const policyDigest = computeCheckpointTrustPolicyDigest(trustPolicy);
  if (policyDigest !== pin.digest) {
    blockers.push("trust_root_mismatch");
  }

  const normalized = normalizeAnchorsForTrustAuth(trustAnchors);
  if (!normalized.ok) {
    blockers.push(...normalized.blockers);
  }

  const policyById = new Map(
    (trustPolicy.keys || []).map((k) => [
      k.keyId,
      canonicalizeCheckpointTrustKeyRecord(k),
    ])
  );

  for (const anchor of normalized.anchors || []) {
    const pk = policyById.get(anchor.keyId);
    if (!pk) {
      blockers.push(`unauthorized_key_addition:${anchor.keyId}`);
      continue;
    }
    const fp = String(anchor.publicKeyFingerprint || "").toLowerCase();
    if (fp !== pk.publicKeyFingerprint) {
      blockers.push(`unauthorized_key_replacement:${anchor.keyId}`);
    }
  }
  for (const [keyId, pk] of policyById) {
    if (pk.status === "active" || pk.status === "verify" || pk.status === "historical") {
      if (!normalized.byId?.has(keyId)) {
        blockers.push(`unauthorized_key_removal:${keyId}`);
      }
    }
  }

  if (blockers.length) {
    const reason = blockers.includes("trust_root_mismatch")
      ? "trust_root_mismatch"
      : blockers.includes("caller_expected_policy_digest_override_rejected")
        ? "caller_expected_policy_digest_override_rejected"
        : "checkpoint_trust_authentication_failed";
    return {
      ok: false,
      trusted: false,
      status: "untrusted",
      reason,
      blockers,
      exitCode: M81_CHECKPOINT_TRUST_EXIT.INVALID_OR_UNTRUSTED,
      pin,
      policyDigest,
      authorizedAnchors: null,
      canaryExecutionAllowed: false,
      operationallyVerified: false,
      m81Status: "CRITICAL_OPEN",
      note: "Signature validity is irrelevant until trust material authenticates against the deployment pin.",
    };
  }

  return {
    ok: true,
    trusted: true,
    status: "trust_authenticated",
    reason: null,
    blockers: [],
    exitCode: M81_CHECKPOINT_TRUST_EXIT.OK,
    pin,
    policyDigest,
    trustPolicy,
    authorizedAnchors: normalized.anchors,
    byId: normalized.byId,
    policyById,
    canaryExecutionAllowed: false,
    operationallyVerified: false,
    m81Status: "CRITICAL_OPEN",
  };
}

/**
 * Classify a checkpoint signing key relative to an authenticated policy.
 */
export function classifyCheckpointSigningKeyAuthorization({
  signingKeyId,
  trustPolicy,
  checkpointEnvironment = null,
  checkpointSlotKey = null,
  now = new Date(),
} = {}) {
  const keyId = String(signingKeyId || "");
  const keys = trustPolicy?.keys || [];
  const pk = keys
    .map((k) => canonicalizeCheckpointTrustKeyRecord(k))
    .find((k) => k.keyId === keyId);
  if (!pk) {
    return {
      authorization: M81_CHECKPOINT_KEY_AUTH.UNPINNED,
      mayVerifySignature: false,
      mayBeNewestTrusted: false,
      reason: `signing_key_unpinned:${keyId}`,
    };
  }
  if (pk.purpose !== "audit_checkpoint") {
    return {
      authorization: M81_CHECKPOINT_KEY_AUTH.WRONG_PURPOSE,
      mayVerifySignature: false,
      mayBeNewestTrusted: false,
      reason: `signing_key_wrong_purpose:${keyId}`,
    };
  }
  if (pk.status === "revoked") {
    return {
      authorization: M81_CHECKPOINT_KEY_AUTH.REVOKED,
      mayVerifySignature: true,
      mayBeNewestTrusted: false,
      reason: `signing_key_revoked:${keyId}`,
      explicitClassification: "signature_valid_key_revoked",
      policyKey: pk,
    };
  }
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  if (pk.expiresAt && Date.parse(pk.expiresAt) < nowMs) {
    return {
      authorization: M81_CHECKPOINT_KEY_AUTH.EXPIRED,
      mayVerifySignature: true,
      mayBeNewestTrusted: false,
      reason: `signing_key_expired:${keyId}`,
      explicitClassification: "signature_valid_key_expired",
      policyKey: pk,
    };
  }
  if (
    Array.isArray(pk.allowedEnvironments) &&
    pk.allowedEnvironments.length &&
    checkpointEnvironment != null &&
    !pk.allowedEnvironments.includes(String(checkpointEnvironment))
  ) {
    return {
      authorization: M81_CHECKPOINT_KEY_AUTH.WRONG_SCOPE,
      mayVerifySignature: false,
      mayBeNewestTrusted: false,
      reason: "signing_key_environment_not_allowed",
      policyKey: pk,
    };
  }
  if (
    Array.isArray(pk.allowedSlotKeys) &&
    pk.allowedSlotKeys.length &&
    checkpointSlotKey != null &&
    !pk.allowedSlotKeys.includes(String(checkpointSlotKey))
  ) {
    return {
      authorization: M81_CHECKPOINT_KEY_AUTH.WRONG_SCOPE,
      mayVerifySignature: false,
      mayBeNewestTrusted: false,
      reason: "signing_key_slot_not_allowed",
      policyKey: pk,
    };
  }

  // Policy-level scope
  const envs = trustPolicy?.permittedEnvironments;
  if (
    Array.isArray(envs) &&
    envs.length &&
    checkpointEnvironment != null &&
    !envs.includes(String(checkpointEnvironment))
  ) {
    return {
      authorization: M81_CHECKPOINT_KEY_AUTH.WRONG_SCOPE,
      mayVerifySignature: false,
      mayBeNewestTrusted: false,
      reason: "checkpoint_environment_outside_policy",
      policyKey: pk,
    };
  }
  const slots = trustPolicy?.permittedSlotKeys;
  if (
    Array.isArray(slots) &&
    slots.length &&
    checkpointSlotKey != null &&
    !slots.includes(String(checkpointSlotKey))
  ) {
    return {
      authorization: M81_CHECKPOINT_KEY_AUTH.WRONG_SCOPE,
      mayVerifySignature: false,
      mayBeNewestTrusted: false,
      reason: "checkpoint_slot_outside_policy",
      policyKey: pk,
    };
  }

  if (pk.status === "active") {
    return {
      authorization: M81_CHECKPOINT_KEY_AUTH.CURRENT,
      mayVerifySignature: true,
      mayBeNewestTrusted: true,
      reason: null,
      policyKey: pk,
    };
  }
  if (pk.status === "verify" || pk.status === "historical") {
    return {
      authorization: M81_CHECKPOINT_KEY_AUTH.HISTORICAL_PERMITTED,
      mayVerifySignature: true,
      mayBeNewestTrusted: false,
      reason: null,
      explicitClassification: "historical_verify_only",
      policyKey: pk,
    };
  }
  return {
    authorization: M81_CHECKPOINT_KEY_AUTH.REVOKED,
    mayVerifySignature: true,
    mayBeNewestTrusted: false,
    reason: `signing_key_status_not_trusted:${pk.status}`,
    explicitClassification: `signature_valid_key_${pk.status}`,
    policyKey: pk,
  };
}

/**
 * Detect trust-policy rollback when a newer policy digest was independently retained.
 */
export function assessCheckpointTrustPolicyMonotonicity({
  previousPolicy = null,
  nextPolicy = null,
  retainedNewerPolicyDigest = null,
} = {}) {
  if (!nextPolicy) {
    return {
      ok: false,
      reason: "next_policy_required",
      status: "indeterminate",
    };
  }
  const nextDigest = computeCheckpointTrustPolicyDigest(nextPolicy);
  if (
    retainedNewerPolicyDigest &&
    String(retainedNewerPolicyDigest).toLowerCase() !== nextDigest
  ) {
    // Presenting an older policy while a newer digest was retained independently
    const nextVer = Number(nextPolicy?.policyVersion);
    if (
      previousPolicy &&
      Number.isFinite(nextVer) &&
      Number(previousPolicy.policyVersion) > nextVer
    ) {
      return {
        ok: false,
        reason: "trust_policy_rollback_to_older_retained_digest",
        status: "stale_policy",
        retainedNewerPolicyDigest,
        nextDigest,
      };
    }
    if (
      previousPolicy &&
      computeCheckpointTrustPolicyDigest(previousPolicy) === nextDigest
    ) {
      return {
        ok: false,
        reason: "trust_policy_rollback_to_older_retained_digest",
        status: "stale_policy",
        retainedNewerPolicyDigest,
        nextDigest,
      };
    }
    // retained digest differs from next and next is not the retained newer one
    if (String(retainedNewerPolicyDigest).toLowerCase() !== nextDigest) {
      // Only flag rollback when next is demonstrably older than retained
      // via previousPolicyVersion or previousPolicyDigest chain
      if (
        nextPolicy.previousPolicyDigest &&
        String(retainedNewerPolicyDigest).toLowerCase() ===
          String(nextPolicy.previousPolicyDigest).toLowerCase()
      ) {
        // next points backward oddly — indeterminate
      } else if (previousPolicy) {
        const prevDigest = computeCheckpointTrustPolicyDigest(previousPolicy);
        if (
          String(retainedNewerPolicyDigest).toLowerCase() === prevDigest &&
          nextDigest !== prevDigest
        ) {
          // retained is previous; next is different — OK if advancing
        } else if (
          String(retainedNewerPolicyDigest).toLowerCase() !== nextDigest &&
          String(retainedNewerPolicyDigest).toLowerCase() !== prevDigest &&
          Number(nextPolicy.policyVersion) < Number(previousPolicy.policyVersion)
        ) {
          return {
            ok: false,
            reason: "trust_policy_rollback_to_older_retained_digest",
            status: "stale_policy",
            retainedNewerPolicyDigest,
            nextDigest,
          };
        }
      }
    }
  }
  if (previousPolicy && nextPolicy.previousPolicyDigest) {
    const prevDigest = computeCheckpointTrustPolicyDigest(previousPolicy);
    if (nextPolicy.previousPolicyDigest !== prevDigest) {
      return {
        ok: false,
        reason: "trust_policy_previous_digest_mismatch",
        status: "contradiction",
      };
    }
  }
  const prevVer = Number(previousPolicy?.policyVersion);
  const nextVer = Number(nextPolicy?.policyVersion);
  if (
    previousPolicy &&
    Number.isFinite(prevVer) &&
    Number.isFinite(nextVer) &&
    nextVer < prevVer
  ) {
    return {
      ok: false,
      reason: "trust_policy_version_regressed",
      status: "stale_policy",
    };
  }
  // Explicit: if retainedNewerPolicyDigest is set and equals a known newer
  // digest while nextDigest differs and next version is lower — already handled.
  if (
    retainedNewerPolicyDigest &&
    String(retainedNewerPolicyDigest).toLowerCase() !== nextDigest &&
    previousPolicy &&
    Number.isFinite(nextVer) &&
    Number.isFinite(prevVer) &&
    nextVer <= prevVer &&
    computeCheckpointTrustPolicyDigest(previousPolicy) ===
      String(retainedNewerPolicyDigest).toLowerCase()
  ) {
    return {
      ok: false,
      reason: "trust_policy_rollback_to_older_retained_digest",
      status: "stale_policy",
      retainedNewerPolicyDigest,
      nextDigest,
    };
  }
  return { ok: true, reason: null, status: "monotonic_or_first", nextDigest };
}

/** Helper: build policy key record from ephemeral test keypair + keyId. */
export function checkpointPolicyKeyFromTestKeyPair(kp, keyId, extras = {}) {
  return canonicalizeCheckpointTrustKeyRecord({
    keyId,
    algorithm: "ed25519",
    publicKeyFingerprint: kp.publicKeyFingerprint,
    status: extras.status || "active",
    expiresAt: extras.expiresAt || null,
    allowedEnvironments: extras.allowedEnvironments || ["local_disposable"],
    allowedSlotKeys: extras.allowedSlotKeys || ["m81-canary"],
    trustClass: extras.trustClass || "test_only",
    purpose: "audit_checkpoint",
  });
}

/**
 * Build a raw trust-anchor object from a test keypair (no circular import).
 */
export function anchorFromTestKeyPair(kp, keyId, extras = {}) {
  return {
    keyId,
    algorithm: "ed25519",
    publicKeySpkiDerBase64: kp.publicKeySpkiDerBase64,
    publicKeyFingerprint: kp.publicKeyFingerprint,
    status: extras.status || "active",
    expiresAt: extras.expiresAt || null,
    allowedEnvironments: extras.allowedEnvironments || ["local_disposable"],
    allowedSlotKeys: extras.allowedSlotKeys || ["m81-canary"],
    trustClass: extras.trustClass || "test_only",
    revoked: extras.revoked || false,
  };
}

export { fingerprintPublicKeySpkiDer };
