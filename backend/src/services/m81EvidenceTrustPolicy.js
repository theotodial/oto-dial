/**
 * M8.1-D14: Trust bootstrap & trust-anchor governance.
 *
 * Independently configured trust policy pins the authorized anchor set via a
 * deterministic digest. Evidence bundles and trust-anchor files cannot
 * self-authorize. An attacker replacing evidence+anchors cannot obtain trusted
 * status without also controlling the independently pinned policy digest.
 *
 * Offline only. No Mongo/Redis/Telnyx. No production keys. No canary authorization.
 *
 * Does not import m81EvidenceProvenance (avoids circular dependency).
 */

import crypto from "node:crypto";

export const M81_TRUST_POLICY_SCHEMA_VERSION = "m81-d14-trust-policy-v1";
export const M81_TRUST_ANCHOR_SCHEMA_VERSION = "m81-d13-trust-v1";
export const M81_TRUST_POLICY_ALGORITHM = "ed25519";

export const M81_TRUST_BOOTSTRAP_STATUSES = Object.freeze([
  "established",
  "missing_trust_policy",
  "invalid_trust_policy",
  "unauthenticated_trust_policy",
  "trust_root_mismatch",
  "trust_anchor_set_mismatch",
  "unauthorized_key_addition",
  "unauthorized_key_removal",
  "unauthorized_key_replacement",
  "unauthorized_scope_expansion",
  "test_only_key_in_production_context",
  "verification_indeterminate",
]);

export const M81_VERIFICATION_CONTEXTS = Object.freeze([
  "test_only",
  "production_verification",
]);

const POLICY_DIGEST_FIELDS = Object.freeze([
  "schemaVersion",
  "policyId",
  "policyVersion",
  "issuedAt",
  "expiresAt",
  "verificationContext",
  "permittedEvidenceTypes",
  "permittedSourceClassifications",
  "permittedEnvironments",
  "permittedScopes",
  "keys",
  "authorizedAnchorSetDigest",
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

export function fingerprintPublicKeySpkiDer(spkiDerBuffer) {
  return crypto.createHash("sha256").update(spkiDerBuffer).digest("hex");
}

function isIsoTimestamp(value) {
  if (typeof value !== "string" || !value.trim()) return false;
  return Number.isFinite(Date.parse(value));
}

function parseIsoMs(value) {
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : NaN;
}

function sortedCopy(arr) {
  if (!Array.isArray(arr)) return arr ?? null;
  return [...arr].map(String).sort();
}

export function canonicalizeAuthorizedKeyRecord(key) {
  return {
    keyId: String(key.keyId || ""),
    algorithm: String(key.algorithm || M81_TRUST_POLICY_ALGORITHM),
    publicKeyFingerprint: String(key.publicKeyFingerprint || ""),
    status: String(key.status || "active"),
    expiresAt: key.expiresAt == null ? null : String(key.expiresAt),
    allowedEvidenceTypes: sortedCopy(key.allowedEvidenceTypes),
    allowedEnvironments: sortedCopy(key.allowedEnvironments),
    allowedSources: sortedCopy(key.allowedSources),
    trustClass: String(key.trustClass || "test_only"),
  };
}

export function computeAuthorizedAnchorSetDigest(keysInput) {
  const list = Array.isArray(keysInput) ? keysInput : [];
  const canonical = list
    .map((k) => canonicalizeAuthorizedKeyRecord(k))
    .sort((a, b) => a.keyId.localeCompare(b.keyId));
  return hashPayload({
    schema: "m81-d14-authorized-anchor-set-v1",
    keys: canonical,
  });
}

export function computeTrustPolicyDigest(policy) {
  const payload = {};
  for (const key of POLICY_DIGEST_FIELDS) {
    if (policy?.[key] === undefined) continue;
    if (key === "keys") {
      payload.keys = (policy.keys || [])
        .map((k) => canonicalizeAuthorizedKeyRecord(k))
        .sort((a, b) => a.keyId.localeCompare(b.keyId));
    } else if (
      key === "permittedEvidenceTypes" ||
      key === "permittedSourceClassifications" ||
      key === "permittedEnvironments" ||
      key === "permittedScopes"
    ) {
      payload[key] = sortedCopy(policy[key]);
    } else {
      payload[key] = policy[key];
    }
  }
  return hashPayload({
    schema: "m81-d14-trust-policy-digest-v1",
    policy: payload,
  });
}

export function buildTrustPolicyForTests({
  policyId = "test-policy-d14",
  policyVersion = "1",
  issuedAt = new Date().toISOString(),
  expiresAt = null,
  verificationContext = "test_only",
  permittedEvidenceTypes = null,
  permittedSourceClassifications = null,
  permittedEnvironments = null,
  permittedScopes = null,
  keys = [],
} = {}) {
  if (verificationContext !== "test_only") {
    throw new Error("d14_only_test_policies_may_be_built");
  }
  const normalizedKeys = keys.map((k) => canonicalizeAuthorizedKeyRecord(k));
  const authorizedAnchorSetDigest = computeAuthorizedAnchorSetDigest(normalizedKeys);
  const policy = {
    schemaVersion: M81_TRUST_POLICY_SCHEMA_VERSION,
    policyId,
    policyVersion: String(policyVersion),
    issuedAt,
    expiresAt,
    verificationContext,
    permittedEvidenceTypes: sortedCopy(permittedEvidenceTypes),
    permittedSourceClassifications: sortedCopy(permittedSourceClassifications),
    permittedEnvironments: sortedCopy(permittedEnvironments),
    permittedScopes: sortedCopy(permittedScopes),
    keys: normalizedKeys.sort((a, b) => a.keyId.localeCompare(b.keyId)),
    authorizedAnchorSetDigest,
    trustRootReplaceable: false,
    production: false,
    testOnly: true,
  };
  return {
    ...policy,
    policyDigest: computeTrustPolicyDigest(policy),
  };
}

function normalizeAnchorsForBootstrap(anchorsInput) {
  const list = Array.isArray(anchorsInput) ? anchorsInput : [];
  const blockers = [];
  const anchors = [];
  const byId = new Map();
  const fingerprints = new Map();

  for (const raw of list) {
    if (raw?.fromEvidence === true || raw?.selfAuthorized === true) {
      blockers.push("evidence_self_authorized_trust_anchor_rejected");
      continue;
    }
    if (raw?.trustPolicy != null || raw?.policy != null) {
      blockers.push("trust_anchor_record_must_not_embed_policy");
      continue;
    }
    const keyId = raw?.keyId;
    const publicKeySpkiDerBase64 = raw?.publicKeySpkiDerBase64;
    if (!keyId || !publicKeySpkiDerBase64) {
      blockers.push("trust_anchor_incomplete");
      continue;
    }
    let publicKeyFingerprint = raw.publicKeyFingerprint || null;
    try {
      const der = Buffer.from(String(publicKeySpkiDerBase64), "base64");
      const keyObj = crypto.createPublicKey({ key: der, type: "spki", format: "der" });
      if (keyObj.asymmetricKeyType !== "ed25519") {
        blockers.push(`trust_key_algorithm_not_ed25519:${keyId}`);
        continue;
      }
      publicKeyFingerprint = fingerprintPublicKeySpkiDer(der);
    } catch {
      blockers.push(`trust_public_key_invalid:${keyId}`);
      continue;
    }
    if (raw.trustClass && raw.trustClass !== "test_only") {
      blockers.push(`production_trust_anchor_forbidden:${keyId}`);
      continue;
    }
    if (byId.has(keyId)) {
      blockers.push(`trust_key_id_collision:${keyId}`);
      continue;
    }
    if (
      fingerprints.has(publicKeyFingerprint) &&
      fingerprints.get(publicKeyFingerprint) !== keyId
    ) {
      blockers.push(
        `trust_public_key_fingerprint_collision:${publicKeyFingerprint.slice(0, 12)}`
      );
    }
    const anchor = {
      schemaVersion: M81_TRUST_ANCHOR_SCHEMA_VERSION,
      keyId,
      algorithm: M81_TRUST_POLICY_ALGORITHM,
      publicKeySpkiDerBase64,
      publicKeyFingerprint,
      status: raw.status || "active",
      expiresAt: raw.expiresAt ?? null,
      allowedEvidenceTypes: raw.allowedEvidenceTypes || null,
      allowedEnvironments: raw.allowedEnvironments || null,
      allowedSources: raw.allowedSources || null,
      trustClass: raw.trustClass || "test_only",
    };
    byId.set(keyId, anchor);
    fingerprints.set(publicKeyFingerprint, keyId);
    anchors.push(anchor);
  }

  return { ok: blockers.length === 0, blockers, anchors, byId };
}

export function policyKeysFromAnchors(anchors) {
  return (anchors || []).map((a) => canonicalizeAuthorizedKeyRecord(a));
}

function keyScopesWithinPolicyKey(anchorKey, policyKey) {
  const blockers = [];
  if (
    Array.isArray(policyKey.allowedEvidenceTypes) &&
    policyKey.allowedEvidenceTypes.length
  ) {
    const actual = anchorKey.allowedEvidenceTypes;
    if (!actual || !actual.length) {
      blockers.push("unauthorized_scope_expansion:evidence_types_unrestricted");
    } else if (!actual.every((t) => policyKey.allowedEvidenceTypes.includes(t))) {
      blockers.push("unauthorized_scope_expansion:evidence_types");
    }
  }
  if (
    Array.isArray(policyKey.allowedEnvironments) &&
    policyKey.allowedEnvironments.length
  ) {
    const actual = anchorKey.allowedEnvironments;
    if (!actual || !actual.length) {
      blockers.push("unauthorized_scope_expansion:environments_unrestricted");
    } else if (!actual.every((t) => policyKey.allowedEnvironments.includes(t))) {
      blockers.push("unauthorized_scope_expansion:environments");
    }
  }
  if (Array.isArray(policyKey.allowedSources) && policyKey.allowedSources.length) {
    const actual = anchorKey.allowedSources;
    if (!actual || !actual.length) {
      blockers.push("unauthorized_scope_expansion:sources_unrestricted");
    } else if (!actual.every((t) => policyKey.allowedSources.includes(t))) {
      blockers.push("unauthorized_scope_expansion:sources");
    }
  }
  return blockers;
}

function scopeSubset(actual, permitted) {
  if (!Array.isArray(permitted) || permitted.length === 0) return true;
  if (!Array.isArray(actual) || actual.length === 0) return false;
  return actual.every((v) => permitted.includes(v));
}

/**
 * Resolve deployment-configured trust policy pin from process environment only.
 * A process controller who can set env controls this root — that limitation is explicit.
 * Never reads evidence, anchors, policy files, or CLI argv.
 */
export function resolveDeploymentTrustPolicyPin(env = process.env) {
  const raw = String(env?.M81_TRUST_POLICY_DIGEST || "").trim();
  if (!raw) {
    return {
      ok: false,
      digest: null,
      source: "M81_TRUST_POLICY_DIGEST",
      reason: "missing_configured_policy_digest",
    };
  }
  if (!/^[a-f0-9]{64}$/i.test(raw)) {
    return {
      ok: false,
      digest: null,
      source: "M81_TRUST_POLICY_DIGEST",
      reason: "malformed_configured_policy_digest",
    };
  }
  return {
    ok: true,
    digest: raw.toLowerCase(),
    source: "M81_TRUST_POLICY_DIGEST",
    reason: null,
  };
}

/**
 * Validate independently configured trust policy + supplied trust-anchor set.
 *
 * Authority: configuredPolicyDigest must come from a D15 WeakMap-sealed
 * trustCapability (mintDeploymentTrustCapability from M81_TRUST_POLICY_DIGEST,
 * or mintTestHarnessTrustCapability under test gate). Plain
 * trustedVerifierConfig / configuredPolicyDigest are not authoritative at the
 * verifyEvidenceProvenance boundary. Never from evidence, anchors, policy
 * self-digest, or CLI argv.
 */
export function validateTrustBootstrap({
  trustPolicy = null,
  trustAnchors = [],
  configuredPolicyDigest = null,
  /** @deprecated D14.1: ignored for trust authorization; use configuredPolicyDigest */
  expectedPolicyDigest = null,
  verificationContext = "production_verification",
  now = new Date().toISOString(),
  evidenceEmbeddedTrustPolicy = null,
  anchorsEmbeddedTrustPolicy = null,
  allowPolicyFromEvidence = false,
  untrustedCallerDigestAttempt = null,
} = {}) {
  const blockers = [];
  const nowMs = parseIsoMs(now);
  const ctx = String(verificationContext || "production_verification");

  if (allowPolicyFromEvidence === true) {
    blockers.push("evidence_policy_override_rejected");
  }
  if (evidenceEmbeddedTrustPolicy != null) {
    blockers.push("evidence_embedded_trust_policy_rejected");
  }
  if (anchorsEmbeddedTrustPolicy != null) {
    blockers.push("trust_anchor_file_must_not_embed_policy");
  }
  // Flat/legacy caller digest without trustedVerifierConfig must not authorize trust.
  if (untrustedCallerDigestAttempt != null && String(untrustedCallerDigestAttempt).trim()) {
    blockers.push("untrusted_caller_digest_not_authoritative");
  }
  // Policy must not pin itself via an embedded expected digest field.
  if (
    trustPolicy?.expectedPolicyDigest != null ||
    trustPolicy?.configuredPolicyDigest != null ||
    trustPolicy?.trustedPin != null
  ) {
    blockers.push("trust_policy_must_not_embed_pin");
  }
  // expectedPolicyDigest alone is no longer authoritative (D14.1).
  if (
    expectedPolicyDigest != null &&
    String(expectedPolicyDigest).trim() &&
    (configuredPolicyDigest == null || !String(configuredPolicyDigest).trim())
  ) {
    blockers.push("legacy_expected_policy_digest_not_authoritative");
  }

  if (!trustPolicy || typeof trustPolicy !== "object") {
    return {
      ok: false,
      established: false,
      status: "missing_trust_policy",
      policyDigest: null,
      policyVersion: null,
      policyId: null,
      authorizedAnchorSetDigest: null,
      suppliedAnchorSetDigest: null,
      verificationContext: ctx,
      blockers: [...blockers, "missing_trust_policy"],
      canaryExecutionAllowed: false,
      operationallyVerified: false,
      m81Status: "CRITICAL_OPEN",
      note: "Without an independently configured trust policy, anchors cannot be trusted",
    };
  }

  if (trustPolicy.trustRootReplaceable === true) {
    blockers.push("policy_must_not_replace_own_trust_root");
  }
  if (trustPolicy.schemaVersion !== M81_TRUST_POLICY_SCHEMA_VERSION) {
    return {
      ok: false,
      established: false,
      status: "invalid_trust_policy",
      policyDigest: null,
      policyVersion: trustPolicy.policyVersion || null,
      policyId: trustPolicy.policyId || null,
      authorizedAnchorSetDigest: null,
      suppliedAnchorSetDigest: null,
      verificationContext: ctx,
      blockers: [...blockers, "unsupported_trust_policy_schema"],
      canaryExecutionAllowed: false,
      operationallyVerified: false,
      m81Status: "CRITICAL_OPEN",
      note: "Unsupported trust policy schema",
    };
  }

  const required = ["policyId", "policyVersion", "issuedAt", "keys", "authorizedAnchorSetDigest"];
  for (const field of required) {
    if (
      trustPolicy[field] === undefined ||
      trustPolicy[field] === null ||
      trustPolicy[field] === ""
    ) {
      blockers.push(`trust_policy_missing_field:${field}`);
    }
  }
  if (!Array.isArray(trustPolicy.keys)) {
    blockers.push("trust_policy_keys_not_array");
  }
  if (!isIsoTimestamp(trustPolicy.issuedAt)) {
    blockers.push("trust_policy_issued_at_invalid");
  }
  if (trustPolicy.expiresAt != null) {
    if (!isIsoTimestamp(trustPolicy.expiresAt)) {
      blockers.push("trust_policy_expires_at_invalid");
    } else if (Number.isFinite(nowMs) && nowMs > parseIsoMs(trustPolicy.expiresAt)) {
      blockers.push("trust_policy_expired");
    }
  }
  if (trustPolicy.production === true || trustPolicy.verificationContext === "production") {
    blockers.push("production_trust_policy_forbidden_in_d14");
  }

  if (blockers.some((b) => b.startsWith("trust_policy_") || b.includes("forbidden") || b.includes("replace_own"))) {
    return {
      ok: false,
      established: false,
      status: "invalid_trust_policy",
      policyDigest: null,
      policyVersion: trustPolicy.policyVersion || null,
      policyId: trustPolicy.policyId || null,
      authorizedAnchorSetDigest: trustPolicy.authorizedAnchorSetDigest || null,
      suppliedAnchorSetDigest: null,
      verificationContext: ctx,
      blockers,
      canaryExecutionAllowed: false,
      operationallyVerified: false,
      m81Status: "CRITICAL_OPEN",
      note: "Malformed or forbidden trust policy",
    };
  }

  const policyDigest = computeTrustPolicyDigest(trustPolicy);
  // Never use the policy's own policyDigest field as the pin.
  const pin = configuredPolicyDigest
    ? String(configuredPolicyDigest).trim().toLowerCase()
    : "";
  if (!pin) {
    return {
      ok: false,
      established: false,
      status: "unauthenticated_trust_policy",
      policyDigest,
      policyVersion: String(trustPolicy.policyVersion),
      policyId: String(trustPolicy.policyId),
      authorizedAnchorSetDigest: trustPolicy.authorizedAnchorSetDigest,
      suppliedAnchorSetDigest: null,
      verificationContext: ctx,
      blockers: [...new Set([...blockers, "configured_policy_digest_required"])].sort(),
      canaryExecutionAllowed: false,
      operationallyVerified: false,
      m81Status: "CRITICAL_OPEN",
      note: "Trust policy without deployment-configured pin cannot establish trust root",
    };
  }
  if (!/^[a-f0-9]{64}$/.test(pin)) {
    return {
      ok: false,
      established: false,
      status: "unauthenticated_trust_policy",
      policyDigest,
      policyVersion: String(trustPolicy.policyVersion),
      policyId: String(trustPolicy.policyId),
      authorizedAnchorSetDigest: trustPolicy.authorizedAnchorSetDigest,
      suppliedAnchorSetDigest: null,
      verificationContext: ctx,
      blockers: [...blockers, "configured_policy_digest_malformed"],
      canaryExecutionAllowed: false,
      operationallyVerified: false,
      m81Status: "CRITICAL_OPEN",
      note: "Configured trust policy pin is malformed",
    };
  }
  if (pin !== policyDigest.toLowerCase()) {
    return {
      ok: false,
      established: false,
      status: "trust_root_mismatch",
      policyDigest,
      policyVersion: String(trustPolicy.policyVersion),
      policyId: String(trustPolicy.policyId),
      authorizedAnchorSetDigest: trustPolicy.authorizedAnchorSetDigest,
      suppliedAnchorSetDigest: null,
      verificationContext: ctx,
      blockers: [...blockers, "trust_policy_digest_mismatch"],
      canaryExecutionAllowed: false,
      operationallyVerified: false,
      m81Status: "CRITICAL_OPEN",
      note: "Configured policy digest does not match supplied policy — attacker-controlled policy rejected",
    };
  }

  const policyKeyIds = new Set();
  const policyFingerprints = new Set();
  for (const k of trustPolicy.keys) {
    const ck = canonicalizeAuthorizedKeyRecord(k);
    if (!ck.keyId || !ck.publicKeyFingerprint) {
      blockers.push("trust_policy_key_incomplete");
      continue;
    }
    if (policyKeyIds.has(ck.keyId)) {
      blockers.push(`trust_policy_duplicate_key_id:${ck.keyId}`);
    }
    if (policyFingerprints.has(ck.publicKeyFingerprint)) {
      blockers.push(`trust_policy_duplicate_public_key:${ck.publicKeyFingerprint.slice(0, 12)}`);
    }
    policyKeyIds.add(ck.keyId);
    policyFingerprints.add(ck.publicKeyFingerprint);
    if (ck.algorithm !== M81_TRUST_POLICY_ALGORITHM) {
      blockers.push("trust_policy_algorithm_substitution");
    }
    if (ck.trustClass === "test_only" && ctx === "production_verification") {
      blockers.push("test_only_key_in_production_context");
    }
  }

  const expectedAnchorDigest = computeAuthorizedAnchorSetDigest(trustPolicy.keys);
  if (expectedAnchorDigest !== trustPolicy.authorizedAnchorSetDigest) {
    blockers.push("trust_policy_authorized_anchor_digest_inconsistent");
  }

  const trustSet = normalizeAnchorsForBootstrap(trustAnchors);
  if (!trustSet.ok) {
    blockers.push(...trustSet.blockers);
  }

  const suppliedKeys = policyKeysFromAnchors(trustSet.anchors);
  const suppliedDigest = computeAuthorizedAnchorSetDigest(suppliedKeys);

  const policyById = new Map(
    trustPolicy.keys.map((k) => [k.keyId, canonicalizeAuthorizedKeyRecord(k)])
  );
  const suppliedById = new Map(suppliedKeys.map((k) => [k.keyId, k]));

  for (const id of suppliedById.keys()) {
    if (!policyById.has(id)) {
      blockers.push(`unauthorized_key_addition:${id}`);
    }
  }
  for (const id of policyById.keys()) {
    if (!suppliedById.has(id)) {
      blockers.push(`unauthorized_key_removal:${id}`);
    }
  }
  for (const [id, policyKey] of policyById) {
    const supplied = suppliedById.get(id);
    if (!supplied) continue;
    if (supplied.publicKeyFingerprint !== policyKey.publicKeyFingerprint) {
      blockers.push(`unauthorized_key_replacement:${id}`);
    }
    if (supplied.algorithm !== policyKey.algorithm) {
      blockers.push(`unauthorized_algorithm_substitution:${id}`);
    }
    if (supplied.status !== policyKey.status) {
      blockers.push(`unauthorized_key_status_divergence:${id}`);
    }
    blockers.push(...keyScopesWithinPolicyKey(supplied, policyKey).map((b) => `${b}:${id}`));
    if (policyKey.trustClass === "test_only" && ctx === "production_verification") {
      blockers.push("test_only_key_in_production_context");
    }
  }

  for (const anchor of trustSet.anchors) {
    if (
      Array.isArray(trustPolicy.permittedEvidenceTypes) &&
      trustPolicy.permittedEvidenceTypes.length &&
      Array.isArray(anchor.allowedEvidenceTypes)
    ) {
      if (!scopeSubset(anchor.allowedEvidenceTypes, trustPolicy.permittedEvidenceTypes)) {
        blockers.push(`unauthorized_scope_expansion:policy_evidence_types:${anchor.keyId}`);
      }
    }
    if (
      Array.isArray(trustPolicy.permittedEnvironments) &&
      trustPolicy.permittedEnvironments.length &&
      Array.isArray(anchor.allowedEnvironments)
    ) {
      if (!scopeSubset(anchor.allowedEnvironments, trustPolicy.permittedEnvironments)) {
        blockers.push(`unauthorized_scope_expansion:policy_environments:${anchor.keyId}`);
      }
    }
    if (
      Array.isArray(trustPolicy.permittedSourceClassifications) &&
      trustPolicy.permittedSourceClassifications.length &&
      Array.isArray(anchor.allowedSources)
    ) {
      if (!scopeSubset(anchor.allowedSources, trustPolicy.permittedSourceClassifications)) {
        blockers.push(`unauthorized_scope_expansion:policy_sources:${anchor.keyId}`);
      }
    }
  }

  if (suppliedDigest !== trustPolicy.authorizedAnchorSetDigest) {
    blockers.push("trust_anchor_set_digest_mismatch");
  }

  let status = "established";
  if (blockers.includes("test_only_key_in_production_context")) {
    status = "test_only_key_in_production_context";
  } else if (blockers.some((b) => b.startsWith("unauthorized_key_addition"))) {
    status = "unauthorized_key_addition";
  } else if (blockers.some((b) => b.startsWith("unauthorized_key_removal"))) {
    status = "unauthorized_key_removal";
  } else if (blockers.some((b) => b.startsWith("unauthorized_key_replacement"))) {
    status = "unauthorized_key_replacement";
  } else if (blockers.some((b) => b.includes("unauthorized_scope_expansion"))) {
    status = "unauthorized_scope_expansion";
  } else if (
    blockers.includes("trust_anchor_set_digest_mismatch") ||
    blockers.includes("trust_policy_authorized_anchor_digest_inconsistent")
  ) {
    status = "trust_anchor_set_mismatch";
  } else if (blockers.length) {
    status = "verification_indeterminate";
  }

  const established = status === "established" && blockers.length === 0;

  return {
    ok: established,
    established,
    status: established ? "established" : status,
    policyDigest,
    policyVersion: String(trustPolicy.policyVersion),
    policyId: String(trustPolicy.policyId),
    authorizedAnchorSetDigest: trustPolicy.authorizedAnchorSetDigest,
    suppliedAnchorSetDigest: suppliedDigest,
    verificationContext: ctx,
    permittedEvidenceTypes: trustPolicy.permittedEvidenceTypes,
    permittedSourceClassifications: trustPolicy.permittedSourceClassifications,
    permittedEnvironments: trustPolicy.permittedEnvironments,
    permittedScopes: trustPolicy.permittedScopes,
    policyKeys: trustPolicy.keys,
    blockers: [...new Set(blockers)].sort(),
    canaryExecutionAllowed: false,
    operationallyVerified: false,
    m81Status: "CRITICAL_OPEN",
    note: established
      ? "Trust bootstrap established via independently pinned policy digest"
      : "Trust bootstrap not established — anchors remain untrusted",
  };
}

export function authorizeEnvelopeAgainstTrustPolicy(envelope, bootstrap) {
  const blockers = [];
  if (!bootstrap?.established) {
    return { ok: false, blockers: ["trust_bootstrap_not_established"] };
  }
  const types = bootstrap.permittedEvidenceTypes;
  if (Array.isArray(types) && types.length && !types.includes(envelope.evidenceType)) {
    blockers.push("policy_evidence_type_not_permitted");
  }
  const sources = bootstrap.permittedSourceClassifications;
  if (
    Array.isArray(sources) &&
    sources.length &&
    !sources.includes(envelope.sourceClassification)
  ) {
    blockers.push("policy_source_classification_not_permitted");
  }
  const envs = bootstrap.permittedEnvironments;
  if (
    Array.isArray(envs) &&
    envs.length &&
    !envs.includes(envelope.environmentIdentity)
  ) {
    blockers.push("policy_environment_not_permitted");
  }
  const scopes = bootstrap.permittedScopes;
  if (Array.isArray(scopes) && scopes.length && !scopes.includes(envelope.scopeIdentifier)) {
    blockers.push("policy_scope_not_permitted");
  }
  return { ok: blockers.length === 0, blockers };
}

/**
 * Build anchor + matching test policy + pin digest from an ephemeral key object
 * that already has publicKeySpkiDerBase64 / publicKeyFingerprint.
 */
export function buildTestTrustBundleFromKey(key, {
  keyId = "test-key-1",
  allowedEvidenceTypes = ["application_inventory"],
  allowedEnvironments = ["local_fixture"],
  allowedSources = ["fixture"],
  status = "active",
  expiresAt = null,
  verificationContext = "test_only",
  permittedEvidenceTypes = ["application_inventory"],
  permittedSourceClassifications = ["fixture"],
  permittedEnvironments = ["local_fixture"],
  permittedScopes = ["fixture-d13", "fixture-d14"],
} = {}) {
  const der = Buffer.from(String(key.publicKeySpkiDerBase64), "base64");
  const publicKeyFingerprint =
    key.publicKeyFingerprint || fingerprintPublicKeySpkiDer(der);
  const anchor = {
    schemaVersion: M81_TRUST_ANCHOR_SCHEMA_VERSION,
    keyId,
    algorithm: M81_TRUST_POLICY_ALGORITHM,
    publicKeySpkiDerBase64: key.publicKeySpkiDerBase64,
    publicKeyFingerprint,
    status,
    expiresAt,
    allowedEvidenceTypes,
    allowedEnvironments,
    allowedSources,
    trustClass: "test_only",
    ok: true,
    blockers: [],
  };
  const policy = buildTrustPolicyForTests({
    verificationContext,
    permittedEvidenceTypes,
    permittedSourceClassifications,
    permittedEnvironments,
    permittedScopes,
    keys: [
      {
        keyId,
        publicKeyFingerprint,
        algorithm: M81_TRUST_POLICY_ALGORITHM,
        status,
        expiresAt,
        allowedEvidenceTypes,
        allowedEnvironments,
        allowedSources,
        trustClass: "test_only",
      },
    ],
  });
  return {
    anchors: [anchor],
    policy,
    expectedPolicyDigest: policy.policyDigest,
  };
}

export function assertTrustBootstrapSafe(result) {
  if (!result) {
    throw new Error("trust_bootstrap_must_forbid_canary");
  }
  if (result.canaryExecutionAllowed === true) {
    throw new Error("trust_bootstrap_must_forbid_canary");
  }
  if (result.operationallyVerified === true) {
    throw new Error("trust_bootstrap_must_not_claim_operational");
  }
  const dump = JSON.stringify(result);
  if (/_testPrivateKey|BEGIN PRIVATE KEY|mongodb(\+srv)?:\/\//i.test(dump)) {
    throw new Error("trust_bootstrap_secret_or_uri_leak");
  }
  return true;
}
