/**
 * M8.1-D13/D14: Offline evidence authenticity, provenance & trust validation.
 *
 * Distinguishes structural validity, integrity, cryptographic authenticity,
 * trust-policy authenticity, trusted-source status, and operational verification.
 * These must never be conflated. Signature verification proves authenticity of
 * signed content — not factual accuracy or media isolation.
 *
 * D14: trust anchors cannot self-authorize. Trusted verification requires an
 * independently pinned trust policy digest (deployment-controlled). Evidence and
 * anchor files alone never establish trusted status.
 *
 * Pure offline. No Mongo, Redis, Telnyx, provisioning, reservation, or network deps.
 * Production CLI must not sign. Test signing requires an in-process capability
 * issued only by generateEphemeralTestKeyPair (not a caller boolean alone).
 *
 * D1 canary fingerprints are not forked. canaryExecutionAllowed remains false.
 */

import crypto from "node:crypto";
import {
  validateTrustBootstrap,
  authorizeEnvelopeAgainstTrustPolicy,
} from "./m81EvidenceTrustPolicy.js";
import { resolveTrustVerifierCapability } from "./m81EvidenceTrustCapability.js";

export const M81_EVIDENCE_ENVELOPE_SCHEMA_VERSION = "m81-d13-envelope-v1";
export const M81_TRUST_ANCHOR_SCHEMA_VERSION = "m81-d13-trust-v1";
export const M81_PROVENANCE_SIGNATURE_ALGORITHM = "ed25519";

/** In-process only; cannot be forged via JSON/CLI. */
const testSigningCapabilities = new WeakMap();

/** Authenticity/trust dimensions — separate from D10 readiness statuses. */
export const M81_PROVENANCE_STRUCTURAL = Object.freeze([
  "structurally_valid",
  "structurally_invalid",
]);

export const M81_PROVENANCE_INTEGRITY = Object.freeze([
  "integrity_verified",
  "integrity_failed",
  "integrity_missing",
]);

export const M81_PROVENANCE_SIGNATURE = Object.freeze([
  "signature_verified",
  "invalid_signature",
  "missing_provenance",
  "unsupported_algorithm",
  "malformed_signature",
]);

export const M81_PROVENANCE_TRUST = Object.freeze([
  "trusted_source",
  "untrusted_source",
  "unknown_signer",
  "revoked_signer",
  "expired_trust",
  "invalid_trust_anchor",
]);

export const M81_PROVENANCE_FRESHNESS = Object.freeze([
  "fresh",
  "expired",
  "future_timestamp",
  "invalid_timestamp",
  "stale_age",
  "freshness_indeterminate",
]);

export const M81_PROVENANCE_REPLAY = Object.freeze([
  "no_replay_detected_in_set",
  "replay_duplicate_capture_id",
  "replay_conflicting_metadata",
  "replay_fingerprint_metadata_mismatch",
  "replay_older_replacing_newer",
  "replay_detection_unavailable_stateless",
]);

export const M81_PROVENANCE_CLASSIFICATIONS = Object.freeze([
  "unsigned_fixture_integrity_only",
  "signed_untrusted_source",
  "valid_signature_untrusted_trust_root",
  "authentic_test_evidence_not_operational",
  "trusted_source_incomplete",
  "trusted_origin_stale",
  "authentic_but_contradictory",
  "provider_claimed_authenticity_unverified",
  "sandbox_media_unverified",
  "missing_provenance",
  "invalid_signature",
  "missing_trust_policy",
  "unauthenticated_trust_policy",
  "trust_root_mismatch",
  "verification_indeterminate",
  "scope_mismatch",
]);

const SUPPORTED_EVIDENCE_MANIFEST_SCHEMAS = Object.freeze([
  "m81-d10-v1",
  "m81-d12-app-inv-v1",
  "m81-provider-inv-snapshot-v1",
]);

const ENVELOPE_SIGNED_KEYS = Object.freeze([
  "envelopeSchemaVersion",
  "evidenceManifestSchemaVersion",
  "evidenceType",
  "sourceClassification",
  "environmentIdentity",
  "scopeIdentifier",
  "captureId",
  "capturedAt",
  "expiresAt",
  "maxAgeMs",
  "collectorIdentity",
  "collectorVersion",
  "evidenceFingerprint",
  "recordCounts",
  "completeness",
  "signatureAlgorithm",
  "signingKeyId",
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

export function hashProvenancePayload(payload) {
  return crypto
    .createHash("sha256")
    .update(stableStringify(payload))
    .digest("hex");
}

export function fingerprintPublicKeySpkiDer(spkiDerBuffer) {
  return crypto.createHash("sha256").update(spkiDerBuffer).digest("hex");
}

function isIsoTimestamp(value) {
  if (typeof value !== "string" || !value.trim()) return false;
  const t = Date.parse(value);
  return Number.isFinite(t);
}

function parseIsoMs(value) {
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : NaN;
}

/**
 * Canonical signed payload — all security-relevant metadata + fingerprint.
 * Signature field must never be included.
 */
export function buildCanonicalEnvelopePayload(fields) {
  const payload = {};
  for (const key of ENVELOPE_SIGNED_KEYS) {
    if (fields[key] === undefined) continue;
    payload[key] = fields[key];
  }
  return payload;
}

export function canonicalizeEnvelopeBytes(fields) {
  return Buffer.from(stableStringify(buildCanonicalEnvelopePayload(fields)), "utf8");
}

/**
 * Ephemeral test-only Ed25519 keypair. Private key must not be persisted.
 * Issues an in-process signing capability (WeakMap) that JSON/CLI cannot forge.
 */
export function generateEphemeralTestKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const spkiDer = publicKey.export({ type: "spki", format: "der" });
  const pkcs8Der = privateKey.export({ type: "pkcs8", format: "der" });
  const publicKeyFingerprint = fingerprintPublicKeySpkiDer(spkiDer);
  const signingCapability = Object.freeze({
    testOnly: true,
    issuedAt: Date.now(),
    nonce: crypto.randomBytes(16).toString("hex"),
  });
  testSigningCapabilities.set(signingCapability, {
    publicKeyFingerprint,
    issuedAt: Date.now(),
  });
  return {
    algorithm: M81_PROVENANCE_SIGNATURE_ALGORITHM,
    publicKeySpkiDerBase64: spkiDer.toString("base64"),
    publicKeyFingerprint,
    // Private material for in-process tests only — never serialize to fixtures/repo.
    _testPrivateKeyPkcs8DerBase64: pkcs8Der.toString("base64"),
    signingCapability,
    testOnly: true,
  };
}

export function isTestSigningCapability(capability) {
  return Boolean(capability && testSigningCapabilities.has(capability));
}

/**
 * Build an independently supplied trust anchor record (never from evidence envelope).
 */
export function buildTrustAnchorRecord({
  keyId,
  publicKeySpkiDerBase64,
  status = "active",
  expiresAt = null,
  allowedEvidenceTypes = null,
  allowedEnvironments = null,
  allowedSources = null,
  trustClass = "test_only",
  note = null,
} = {}) {
  const blockers = [];
  if (!keyId || typeof keyId !== "string") blockers.push("trust_key_id_required");
  if (!publicKeySpkiDerBase64) blockers.push("trust_public_key_required");

  let publicKeyFingerprint = null;
  let algorithm = M81_PROVENANCE_SIGNATURE_ALGORITHM;
  try {
    const der = Buffer.from(String(publicKeySpkiDerBase64), "base64");
    if (!der.length) throw new Error("empty");
    const keyObj = crypto.createPublicKey({ key: der, type: "spki", format: "der" });
    if (keyObj.asymmetricKeyType !== "ed25519") {
      blockers.push("trust_key_algorithm_not_ed25519");
    }
    publicKeyFingerprint = fingerprintPublicKeySpkiDer(der);
  } catch {
    blockers.push("trust_public_key_invalid");
  }

  if (trustClass !== "test_only") {
    // D13: no production trust anchors may be created/configured.
    blockers.push("production_trust_anchor_forbidden_in_d13");
  }

  return {
    schemaVersion: M81_TRUST_ANCHOR_SCHEMA_VERSION,
    keyId: keyId || null,
    algorithm,
    publicKeySpkiDerBase64: publicKeySpkiDerBase64 || null,
    publicKeyFingerprint,
    status,
    expiresAt,
    allowedEvidenceTypes: allowedEvidenceTypes || null,
    allowedEnvironments: allowedEnvironments || null,
    allowedSources: allowedSources || null,
    trustClass,
    note,
    ok: blockers.length === 0,
    blockers,
  };
}

export function normalizeTrustAnchorSet(anchorsInput) {
  const list = Array.isArray(anchorsInput) ? anchorsInput : [];
  const blockers = [];
  const byId = new Map();
  const fingerprints = new Map();

  // Evidence must never supply trust anchors; reject nested self-auth patterns.
  for (const raw of list) {
    if (raw?.fromEvidence === true || raw?.selfAuthorized === true) {
      blockers.push("evidence_self_authorized_trust_anchor_rejected");
      continue;
    }
    const anchor = buildTrustAnchorRecord(raw);
    if (!anchor.ok) {
      blockers.push(...anchor.blockers.map((b) => `${anchor.keyId || "unknown"}:${b}`));
      continue;
    }
    if (byId.has(anchor.keyId)) {
      blockers.push(`trust_key_id_collision:${anchor.keyId}`);
      continue;
    }
    if (
      fingerprints.has(anchor.publicKeyFingerprint) &&
      fingerprints.get(anchor.publicKeyFingerprint) !== anchor.keyId
    ) {
      blockers.push(`trust_public_key_fingerprint_collision:${anchor.publicKeyFingerprint.slice(0, 12)}`);
    }
    byId.set(anchor.keyId, anchor);
    fingerprints.set(anchor.publicKeyFingerprint, anchor.keyId);
  }

  return {
    ok: blockers.length === 0,
    blockers,
    anchors: [...byId.values()],
    byId,
  };
}

/**
 * Test-only signing. Requires in-process capability from generateEphemeralTestKeyPair
 * plus testSigningOnly=true. A boolean alone is insufficient. Never used by CLI.
 *
 * Residual limitation: any in-process importer can call generateEphemeralTestKeyPair;
 * JSON/CLI/evidence input cannot.
 */
export function buildSignedEvidenceEnvelopeForTests({
  testSigningOnly = false,
  signingCapability = null,
  privateKeyPkcs8DerBase64,
  signingKeyId,
  evidenceManifestSchemaVersion = "m81-d12-app-inv-v1",
  evidenceType = "application_inventory",
  sourceClassification = "fixture",
  environmentIdentity = "local_fixture",
  scopeIdentifier = "fixture-d13",
  captureId,
  capturedAt,
  expiresAt = null,
  maxAgeMs = 24 * 60 * 60 * 1000,
  collectorIdentity = "m81-d13-test-collector",
  collectorVersion = "d13-test",
  evidenceFingerprint,
  recordCounts = {},
  completeness = "complete",
} = {}) {
  if (testSigningOnly !== true) {
    throw new Error("signing_requires_testSigningOnly_true");
  }
  if (!isTestSigningCapability(signingCapability)) {
    throw new Error("signing_requires_ephemeral_test_capability");
  }
  // D24: production never permits test signing — ALLOW_TEST_SIGNING cannot override.
  if (String(process.env.NODE_ENV || "").trim().toLowerCase() === "production") {
    throw new Error("test_signing_forbidden_in_production");
  }
  if (process.env.M81_PROVENANCE_ALLOW_TEST_SIGNING !== "1") {
    // Default-deny outside explicit test processes that set the env gate.
    // node:test suites set this in their setup; CLI never does.
    throw new Error("signing_requires_M81_PROVENANCE_ALLOW_TEST_SIGNING");
  }
  if (!privateKeyPkcs8DerBase64) {
    throw new Error("test_private_key_required");
  }
  if (!evidenceFingerprint || !captureId || !capturedAt || !signingKeyId) {
    throw new Error("signed_envelope_required_fields_missing");
  }

  const fields = {
    envelopeSchemaVersion: M81_EVIDENCE_ENVELOPE_SCHEMA_VERSION,
    evidenceManifestSchemaVersion,
    evidenceType,
    sourceClassification,
    environmentIdentity,
    scopeIdentifier,
    captureId,
    capturedAt,
    expiresAt,
    maxAgeMs,
    collectorIdentity,
    collectorVersion,
    evidenceFingerprint,
    recordCounts,
    completeness,
    signatureAlgorithm: M81_PROVENANCE_SIGNATURE_ALGORITHM,
    signingKeyId,
  };

  const bytes = canonicalizeEnvelopeBytes(fields);
  const privateKey = crypto.createPrivateKey({
    key: Buffer.from(privateKeyPkcs8DerBase64, "base64"),
    type: "pkcs8",
    format: "der",
  });
  const signature = crypto.sign(null, bytes, privateKey).toString("base64");

  return {
    ...fields,
    signature,
    // Never embed trust anchors or private keys in the envelope.
  };
}

function classifyFreshness(envelope, nowMs, policy = {}) {
  const capturedAt = envelope.capturedAt;
  if (!isIsoTimestamp(capturedAt)) {
    return { status: "invalid_timestamp", blockers: ["capture_timestamp_invalid"] };
  }
  const capturedMs = parseIsoMs(capturedAt);
  const futureSkewMs = policy.futureSkewMs ?? 60_000;
  if (capturedMs > nowMs + futureSkewMs) {
    return { status: "future_timestamp", blockers: ["capture_timestamp_in_future"] };
  }

  const maxAgeMs =
    typeof envelope.maxAgeMs === "number" && Number.isFinite(envelope.maxAgeMs)
      ? envelope.maxAgeMs
      : policy.defaultMaxAgeMs ?? 24 * 60 * 60 * 1000;

  if (envelope.expiresAt != null) {
    if (!isIsoTimestamp(envelope.expiresAt)) {
      return { status: "invalid_timestamp", blockers: ["expires_at_invalid"] };
    }
    const expMs = parseIsoMs(envelope.expiresAt);
    if (expMs < capturedMs) {
      return {
        status: "invalid_timestamp",
        blockers: ["expires_at_before_captured_at"],
      };
    }
    if (nowMs > expMs) {
      return { status: "expired", blockers: ["evidence_expired"] };
    }
  }

  const age = nowMs - capturedMs;
  if (age > maxAgeMs) {
    return { status: "stale_age", blockers: ["evidence_max_age_exceeded"] };
  }

  return { status: "fresh", blockers: [], maxAgeMs, ageMs: age };
}

function detectReplayInSet(envelope, priorEnvelopes = []) {
  if (!Array.isArray(priorEnvelopes) || priorEnvelopes.length === 0) {
    return {
      status: "replay_detection_unavailable_stateless",
      blockers: [],
      note: "Stateless verifier cannot detect global replay without trusted persisted state",
    };
  }

  const blockers = [];
  let status = "no_replay_detected_in_set";

  for (const prior of priorEnvelopes) {
    if (!prior || prior === envelope) continue;
    if (prior.captureId && prior.captureId === envelope.captureId) {
      status = "replay_duplicate_capture_id";
      blockers.push("duplicate_capture_id_in_set");
      if (
        prior.scopeIdentifier !== envelope.scopeIdentifier ||
        prior.environmentIdentity !== envelope.environmentIdentity
      ) {
        status = "replay_conflicting_metadata";
        blockers.push("capture_id_scope_or_environment_conflict");
      }
    }
    if (
      prior.evidenceFingerprint &&
      prior.evidenceFingerprint === envelope.evidenceFingerprint &&
      status !== "replay_conflicting_metadata" &&
      status !== "replay_duplicate_capture_id"
    ) {
      const criticalDiffer =
        prior.scopeIdentifier !== envelope.scopeIdentifier ||
        prior.environmentIdentity !== envelope.environmentIdentity ||
        prior.evidenceType !== envelope.evidenceType ||
        prior.capturedAt !== envelope.capturedAt;
      if (criticalDiffer) {
        status = "replay_fingerprint_metadata_mismatch";
        blockers.push("same_fingerprint_different_critical_metadata");
      }
    }
    if (
      prior.scopeIdentifier === envelope.scopeIdentifier &&
      prior.evidenceType === envelope.evidenceType &&
      isIsoTimestamp(prior.capturedAt) &&
      isIsoTimestamp(envelope.capturedAt)
    ) {
      if (parseIsoMs(envelope.capturedAt) < parseIsoMs(prior.capturedAt)) {
        status = "replay_older_replacing_newer";
        blockers.push("older_evidence_replacing_newer_in_set");
      }
    }
  }

  return { status, blockers, note: null };
}

function classifyProvenance({
  structural,
  integrity,
  signature,
  trust,
  freshness,
  replay,
  completeness,
  contradictory,
  sourceClassification,
  evidenceType,
  scopeOk,
  trustBootstrap = null,
}) {
  if (structural !== "structurally_valid") {
    return "verification_indeterminate";
  }
  if (!scopeOk) return "scope_mismatch";
  if (signature === "missing_provenance") {
    if (sourceClassification === "fixture" || sourceClassification === "unsigned_fixture") {
      return "unsigned_fixture_integrity_only";
    }
    if (/provider/i.test(String(sourceClassification || ""))) {
      return "provider_claimed_authenticity_unverified";
    }
    return "missing_provenance";
  }
  if (signature === "invalid_signature" || signature === "malformed_signature") {
    // Prefer unknown/revoked classification when that is the reason
    if (
      trust === "unknown_signer" ||
      trust === "untrusted_source" ||
      trust === "revoked_signer" ||
      trust === "expired_trust" ||
      trust === "invalid_trust_anchor"
    ) {
      return "signed_untrusted_source";
    }
    return "invalid_signature";
  }
  // Signature cryptographically valid but trust root not established (D14).
  if (
    signature === "signature_verified" &&
    trustBootstrap &&
    trustBootstrap.established !== true
  ) {
    if (trustBootstrap.status === "missing_trust_policy") return "missing_trust_policy";
    if (trustBootstrap.status === "unauthenticated_trust_policy") {
      return "unauthenticated_trust_policy";
    }
    if (trustBootstrap.status === "trust_root_mismatch") return "trust_root_mismatch";
    if (trustBootstrap.status === "invalid_trust_policy") return "verification_indeterminate";
    return "valid_signature_untrusted_trust_root";
  }
  if (
    trust === "unknown_signer" ||
    trust === "untrusted_source" ||
    trust === "revoked_signer" ||
    trust === "expired_trust" ||
    trust === "invalid_trust_anchor"
  ) {
    return "signed_untrusted_source";
  }
  if (evidenceType === "media_isolation_tenant_ab" || /sandbox|media/i.test(String(evidenceType))) {
    return "sandbox_media_unverified";
  }
  if (contradictory) return "authentic_but_contradictory";
  if (completeness !== "complete") return "trusted_source_incomplete";
  if (freshness === "expired" || freshness === "stale_age") return "trusted_origin_stale";
  if (trust === "trusted_source") {
    return "authentic_test_evidence_not_operational";
  }
  if (integrity === "integrity_verified" && signature === "signature_verified") {
    return "valid_signature_untrusted_trust_root";
  }
  return "verification_indeterminate";
}

/**
 * Pure offline verification of a signed (or unsigned) evidence envelope.
 *
 * Trust boundary (D14.1 / D15):
 * - Untrusted inputs: envelope, trustAnchors, trustPolicy, priorEnvelopes
 * - Trusted pin: only via unforgeable trustCapability (WeakMap-sealed)
 * - Plain trustedVerifierConfig / configuredPolicyDigest / expectedPolicyDigest
 *   cannot establish trusted_source (D15)
 * - CLI mints capability from M81_TRUST_POLICY_DIGEST only
 */
export function verifyEvidenceProvenance({
  envelope = null,
  trustAnchors = [],
  trustPolicy = null,
  /** D15: unforgeable capability from mintDeployment… / mintTestHarness… */
  trustCapability = null,
  /** @deprecated D14.1/D15 — not authoritative */
  expectedPolicyDigest = null,
  /** @deprecated D15 — plain digest cannot establish trust */
  configuredPolicyDigest: configuredPolicyDigestInput = null,
  /** @deprecated D15 — plain object cannot establish trust */
  trustedVerifierConfig = null,
  verificationContext: verificationContextInput = "production_verification",
  expectedScope = null,
  expectedEnvironment = null,
  expectedEvidenceType = null,
  expectedFingerprint = null,
  evidenceContradictory = false,
  priorEnvelopes = null,
  now = new Date().toISOString(),
  allowTrustOverride = false,
  evidenceEmbeddedTrustAnchors = null,
  evidenceEmbeddedTrustPolicy = null,
  anchorsEmbeddedTrustPolicy = null,
  allowPolicyFromEvidence = false,
} = {}) {
  const blockers = [];
  const nowMs = parseIsoMs(now);

  const capabilityMaterial = resolveTrustVerifierCapability(trustCapability);
  const configuredPolicyDigest = capabilityMaterial
    ? capabilityMaterial.configuredPolicyDigest
    : null;
  const verificationContext = capabilityMaterial
    ? capabilityMaterial.verificationContext
    : verificationContextInput || "production_verification";

  // Plain / serialized / evidence-supplied configs are never authoritative.
  const untrustedCallerDigestAttempt =
    expectedPolicyDigest != null && String(expectedPolicyDigest).trim()
      ? expectedPolicyDigest
      : null;
  if (!capabilityMaterial) {
    if (configuredPolicyDigestInput != null && String(configuredPolicyDigestInput).trim()) {
      blockers.push("plain_configured_policy_digest_not_authoritative");
    }
    if (trustedVerifierConfig != null) {
      blockers.push("plain_trusted_verifier_config_not_authoritative");
    }
  }
  if (trustCapability != null && !capabilityMaterial) {
    blockers.push("forged_or_serialized_trust_capability");
  }
  // Capability digest is sole pin — reject attempts to override with a different plain digest.
  if (
    capabilityMaterial &&
    configuredPolicyDigestInput &&
    String(configuredPolicyDigestInput).trim().toLowerCase() !==
      capabilityMaterial.configuredPolicyDigest
  ) {
    blockers.push("capability_digest_mismatch_with_plain_override");
  }
  if (
    capabilityMaterial &&
    trustedVerifierConfig?.configuredPolicyDigest &&
    String(trustedVerifierConfig.configuredPolicyDigest).trim().toLowerCase() !==
      capabilityMaterial.configuredPolicyDigest
  ) {
    blockers.push("capability_digest_mismatch_with_plain_override");
  }
  if (!Number.isFinite(nowMs)) {
    return {
      ok: false,
      verificationIndeterminate: true,
      structural: "structurally_invalid",
      integrity: "integrity_missing",
      signature: "missing_provenance",
      trust: "untrusted_source",
      freshness: "freshness_indeterminate",
      replay: "replay_detection_unavailable_stateless",
      provenanceClassification: "verification_indeterminate",
      blockers: ["verifier_now_invalid"],
      canaryExecutionAllowed: false,
      m81Status: "CRITICAL_OPEN",
      operationallyVerified: false,
      diagnostics: allowlistedDiagnostics(null),
    };
  }

  if (allowTrustOverride === true) {
    blockers.push("caller_trust_override_rejected");
  }

  if (evidenceEmbeddedTrustAnchors != null) {
    blockers.push("evidence_embedded_trust_anchors_rejected");
  }
  if (envelope?.trustAnchors != null || envelope?.publicKeys != null) {
    blockers.push("envelope_must_not_supply_trust_anchors");
  }
  if (envelope?.trustPolicy != null || envelope?.policy != null) {
    blockers.push("envelope_must_not_supply_trust_policy");
  }
  if (evidenceEmbeddedTrustPolicy != null) {
    blockers.push("evidence_embedded_trust_policy_rejected");
  }
  if (
    envelope?.expectedPolicyDigest != null ||
    envelope?.configuredPolicyDigest != null ||
    envelope?.trustedPin != null ||
    envelope?.trustCapability != null ||
    envelope?.trustedVerifierConfig != null
  ) {
    blockers.push("evidence_must_not_embed_policy_digest_pin");
  }
  if (
    Array.isArray(trustAnchors) &&
    trustAnchors.some(
      (a) =>
        a?.expectedPolicyDigest != null ||
        a?.configuredPolicyDigest != null ||
        a?.trustedPin != null ||
        a?.trustCapability != null ||
        a?.trustedVerifierConfig != null
    )
  ) {
    blockers.push("anchors_must_not_embed_policy_digest_pin");
  }
  if (
    trustPolicy?.trustCapability != null ||
    trustPolicy?.trustedVerifierConfig != null ||
    trustPolicy?.expectedPolicyDigest != null ||
    trustPolicy?.configuredPolicyDigest != null
  ) {
    blockers.push("policy_must_not_embed_trust_capability_or_pin");
  }

  if (!envelope || typeof envelope !== "object") {
    return finalizeProvenanceResult({
      // Absence is a known outcome (missing_provenance), not a malformed envelope.
      structural: "structurally_valid",
      integrity: "integrity_missing",
      signature: "missing_provenance",
      trust: "untrusted_source",
      freshness: "freshness_indeterminate",
      replay: priorEnvelopes
        ? "no_replay_detected_in_set"
        : "replay_detection_unavailable_stateless",
      completeness: null,
      contradictory: evidenceContradictory,
      sourceClassification: null,
      evidenceType: null,
      scopeOk: true,
      blockers: [...blockers, "envelope_missing"],
      envelope: null,
      now,
    });
  }

  // Unsigned path: integrity-only if fingerprint present; never authentic.
  const hasSignature =
    envelope.signature != null && String(envelope.signature).trim() !== "";

  if (!hasSignature) {
    const integrity =
      envelope.evidenceFingerprint &&
      typeof envelope.evidenceFingerprint === "string" &&
      /^[a-f0-9]{64}$/i.test(envelope.evidenceFingerprint)
        ? expectedFingerprint && expectedFingerprint !== envelope.evidenceFingerprint
          ? "integrity_failed"
          : "integrity_verified"
        : "integrity_missing";
    if (integrity === "integrity_failed") blockers.push("evidence_fingerprint_mismatch");
    if (integrity === "integrity_missing") blockers.push("evidence_fingerprint_missing");

    const freshness = classifyFreshness(envelope, nowMs);
    blockers.push(...freshness.blockers);
    const replay = detectReplayInSet(envelope, priorEnvelopes || []);
    blockers.push(...replay.blockers);

    let scopeOk = true;
    if (expectedScope && envelope.scopeIdentifier !== expectedScope) {
      scopeOk = false;
      blockers.push("scope_mismatch");
    }
    if (expectedEnvironment && envelope.environmentIdentity !== expectedEnvironment) {
      scopeOk = false;
      blockers.push("environment_mismatch");
    }

    return finalizeProvenanceResult({
      structural: "structurally_valid",
      integrity,
      signature: "missing_provenance",
      trust: "untrusted_source",
      freshness: freshness.status,
      replay: replay.status,
      completeness: envelope.completeness || null,
      contradictory: evidenceContradictory,
      sourceClassification: envelope.sourceClassification || "unsigned_fixture",
      evidenceType: envelope.evidenceType || null,
      scopeOk,
      blockers,
      envelope,
      now,
      signer: null,
    });
  }

  // Structural envelope checks
  if (envelope.envelopeSchemaVersion !== M81_EVIDENCE_ENVELOPE_SCHEMA_VERSION) {
    blockers.push("unsupported_envelope_schema");
    return finalizeProvenanceResult({
      structural: "structurally_invalid",
      integrity: "integrity_missing",
      signature: "unsupported_algorithm",
      trust: "untrusted_source",
      freshness: "freshness_indeterminate",
      replay: "replay_detection_unavailable_stateless",
      completeness: envelope.completeness || null,
      contradictory: evidenceContradictory,
      sourceClassification: envelope.sourceClassification,
      evidenceType: envelope.evidenceType,
      scopeOk: false,
      blockers,
      envelope,
      now,
    });
  }

  for (const key of ENVELOPE_SIGNED_KEYS) {
    if (key === "expiresAt") continue; // null allowed
    if (key === "recordCounts") {
      if (envelope.recordCounts == null || typeof envelope.recordCounts !== "object") {
        blockers.push("envelope_missing_field:recordCounts");
      }
      continue;
    }
    if (key === "maxAgeMs") {
      if (
        envelope.maxAgeMs == null ||
        typeof envelope.maxAgeMs !== "number" ||
        !Number.isFinite(envelope.maxAgeMs)
      ) {
        blockers.push("envelope_missing_field:maxAgeMs");
      }
      continue;
    }
    if (envelope[key] === undefined || envelope[key] === null || envelope[key] === "") {
      blockers.push(`envelope_missing_field:${key}`);
    }
  }
  if (
    envelope.evidenceManifestSchemaVersion &&
    !SUPPORTED_EVIDENCE_MANIFEST_SCHEMAS.includes(envelope.evidenceManifestSchemaVersion)
  ) {
    blockers.push("unsupported_evidence_manifest_schema");
  }
  if (envelope.signatureAlgorithm !== M81_PROVENANCE_SIGNATURE_ALGORITHM) {
    blockers.push("unsupported_signature_algorithm");
  }

  if (blockers.some((b) => b.startsWith("envelope_missing_field") || b.startsWith("unsupported_"))) {
    return finalizeProvenanceResult({
      structural: "structurally_invalid",
      integrity: "integrity_missing",
      signature: blockers.includes("unsupported_signature_algorithm")
        ? "unsupported_algorithm"
        : "malformed_signature",
      trust: "untrusted_source",
      freshness: "freshness_indeterminate",
      replay: priorEnvelopes
        ? detectReplayInSet(envelope, priorEnvelopes).status
        : "replay_detection_unavailable_stateless",
      completeness: envelope.completeness || null,
      contradictory: evidenceContradictory,
      sourceClassification: envelope.sourceClassification,
      evidenceType: envelope.evidenceType,
      scopeOk: false,
      blockers,
      envelope,
      now,
    });
  }

  let integrity = "integrity_verified";
  if (!/^[a-f0-9]{64}$/i.test(String(envelope.evidenceFingerprint || ""))) {
    integrity = "integrity_failed";
    blockers.push("evidence_fingerprint_malformed");
  }
  if (expectedFingerprint && expectedFingerprint !== envelope.evidenceFingerprint) {
    integrity = "integrity_failed";
    blockers.push("evidence_fingerprint_mismatch");
  }

  let scopeOk = true;
  if (expectedScope && envelope.scopeIdentifier !== expectedScope) {
    scopeOk = false;
    blockers.push("scope_mismatch");
  }
  if (expectedEnvironment && envelope.environmentIdentity !== expectedEnvironment) {
    scopeOk = false;
    blockers.push("environment_mismatch");
  }
  if (expectedEvidenceType && envelope.evidenceType !== expectedEvidenceType) {
    scopeOk = false;
    blockers.push("evidence_type_mismatch");
  }

  const freshness = classifyFreshness(envelope, nowMs);
  blockers.push(...freshness.blockers);
  const replay = detectReplayInSet(envelope, priorEnvelopes || []);
  blockers.push(...replay.blockers);

  // D14.1 trust bootstrap — configuredPolicyDigest from trustedVerifierConfig only.
  const trustBootstrap = validateTrustBootstrap({
    trustPolicy,
    trustAnchors,
    configuredPolicyDigest,
    expectedPolicyDigest: null, // never authoritative
    untrustedCallerDigestAttempt,
    verificationContext,
    now,
    evidenceEmbeddedTrustPolicy,
    anchorsEmbeddedTrustPolicy,
    allowPolicyFromEvidence,
  });
  blockers.push(...(trustBootstrap.blockers || []));

  // Trust anchors — structural set (signature check); trust requires bootstrap.
  const trustSet = normalizeTrustAnchorSet(trustAnchors);
  if (!trustSet.ok) {
    blockers.push(...trustSet.blockers);
  }

  const signer = trustSet.byId.get(envelope.signingKeyId) || null;
  let trust = "unknown_signer";
  let signatureStatus = "invalid_signature";
  let publicKeyFingerprint = null;
  let keyStatusOk = false;

  if (!signer) {
    trust = "unknown_signer";
    blockers.push("unknown_signing_key_id");
  } else {
    publicKeyFingerprint = signer.publicKeyFingerprint;
    if (signer.status === "revoked") {
      trust = "revoked_signer";
      blockers.push("signing_key_revoked");
    } else if (signer.status !== "active") {
      trust = "untrusted_source";
      blockers.push(`signing_key_status_${signer.status}`);
    } else if (signer.expiresAt && isIsoTimestamp(signer.expiresAt) && nowMs > parseIsoMs(signer.expiresAt)) {
      trust = "expired_trust";
      blockers.push("trust_anchor_expired");
    } else {
      keyStatusOk = true;
      if (
        Array.isArray(signer.allowedEvidenceTypes) &&
        signer.allowedEvidenceTypes.length &&
        !signer.allowedEvidenceTypes.includes(envelope.evidenceType)
      ) {
        keyStatusOk = false;
        trust = "untrusted_source";
        blockers.push("trust_anchor_evidence_type_scope_denied");
      }
      if (
        Array.isArray(signer.allowedEnvironments) &&
        signer.allowedEnvironments.length &&
        !signer.allowedEnvironments.includes(envelope.environmentIdentity)
      ) {
        keyStatusOk = false;
        trust = "untrusted_source";
        blockers.push("trust_anchor_environment_scope_denied");
      }
      if (
        Array.isArray(signer.allowedSources) &&
        signer.allowedSources.length &&
        !signer.allowedSources.includes(envelope.sourceClassification)
      ) {
        keyStatusOk = false;
        trust = "untrusted_source";
        blockers.push("trust_anchor_source_scope_denied");
      }
      if (signer.trustClass !== "test_only") {
        keyStatusOk = false;
        trust = "invalid_trust_anchor";
        blockers.push("non_test_trust_class_forbidden");
      }
      if (
        signer.trustClass === "test_only" &&
        verificationContext === "production_verification"
      ) {
        keyStatusOk = false;
        trust = "untrusted_source";
        blockers.push("test_only_key_in_production_context");
      }
    }

    try {
      const der = Buffer.from(signer.publicKeySpkiDerBase64, "base64");
      const publicKey = crypto.createPublicKey({ key: der, type: "spki", format: "der" });
      const sigBuf = Buffer.from(String(envelope.signature), "base64");
      if (sigBuf.length !== 64) {
        signatureStatus = "malformed_signature";
        blockers.push("signature_length_invalid");
      } else {
        const bytes = canonicalizeEnvelopeBytes(envelope);
        const ok = crypto.verify(null, bytes, publicKey, sigBuf);
        if (ok) {
          signatureStatus = "signature_verified";
        } else {
          signatureStatus = "invalid_signature";
          blockers.push("signature_cryptographic_failure");
        }
      }
    } catch {
      signatureStatus = "malformed_signature";
      trust = "invalid_trust_anchor";
      blockers.push("signature_verify_exception");
    }
  }

  if (!signer) {
    signatureStatus = "invalid_signature";
  }

  // Policy-level envelope authorization (only meaningful once bootstrap established)
  if (trustBootstrap.established) {
    const authz = authorizeEnvelopeAgainstTrustPolicy(envelope, trustBootstrap);
    if (!authz.ok) {
      blockers.push(...authz.blockers);
      scopeOk = false;
    }
  }

  // Trusted only when: bootstrap established + signature valid + key status ok + scopes ok.
  // Never overwrite revoked/expired/unknown/invalid classifications.
  const terminalTrust = new Set([
    "revoked_signer",
    "expired_trust",
    "invalid_trust_anchor",
    "unknown_signer",
  ]);
  if (
    signatureStatus === "signature_verified" &&
    trustBootstrap.established &&
    keyStatusOk &&
    signer &&
    scopeOk
  ) {
    trust = "trusted_source";
  } else if (!terminalTrust.has(trust)) {
    if (signatureStatus === "signature_verified") {
      trust = "untrusted_source";
    }
  }

  return finalizeProvenanceResult({
    structural: "structurally_valid",
    integrity,
    signature: signatureStatus,
    trust,
    freshness: freshness.status,
    replay: replay.status,
    completeness: envelope.completeness || null,
    contradictory: evidenceContradictory,
    sourceClassification: envelope.sourceClassification,
    evidenceType: envelope.evidenceType,
    scopeOk,
    trustBootstrap,
    blockers: [...new Set(blockers)],
    envelope,
    now,
    signer: signer
      ? {
          keyId: signer.keyId,
          publicKeyFingerprint,
          trustClass: signer.trustClass,
          status: signer.status,
        }
      : {
          keyId: envelope.signingKeyId || null,
          publicKeyFingerprint: null,
          trustClass: null,
          status: null,
        },
  });
}

function allowlistedDiagnostics(envelope, extra = {}) {
  return {
    envelopeSchemaVersion: envelope?.envelopeSchemaVersion || null,
    evidenceType: envelope?.evidenceType || null,
    sourceClassification: envelope?.sourceClassification || null,
    environmentIdentity: envelope?.environmentIdentity || null,
    scopeIdentifier: envelope?.scopeIdentifier || null,
    captureId: envelope?.captureId || null,
    capturedAt: envelope?.capturedAt || null,
    expiresAt: envelope?.expiresAt ?? null,
    completeness: envelope?.completeness || null,
    evidenceFingerprint: envelope?.evidenceFingerprint || null,
    signingKeyId: envelope?.signingKeyId || null,
    signatureAlgorithm: envelope?.signatureAlgorithm || null,
    hasSignature: Boolean(envelope?.signature),
    recordCounts: envelope?.recordCounts || null,
    collectorIdentity: envelope?.collectorIdentity || null,
    collectorVersion: envelope?.collectorVersion || null,
    ...extra,
  };
}

function finalizeProvenanceResult(state) {
  const trustBootstrap = state.trustBootstrap || {
    established: false,
    status: "missing_trust_policy",
    policyDigest: null,
    policyVersion: null,
    blockers: ["trust_bootstrap_not_run"],
  };

  const classification = classifyProvenance({
    structural: state.structural,
    integrity: state.integrity,
    signature: state.signature,
    trust: state.trust,
    freshness: state.freshness,
    replay: state.replay,
    completeness: state.completeness,
    contradictory: state.contradictory,
    sourceClassification: state.sourceClassification,
    evidenceType: state.evidenceType,
    scopeOk: state.scopeOk,
    trustBootstrap,
  });

  const authentic =
    state.signature === "signature_verified" &&
    state.structural === "structurally_valid" &&
    state.integrity !== "integrity_failed";

  const trustedAuthentic =
    authentic &&
    state.trust === "trusted_source" &&
    state.scopeOk &&
    trustBootstrap.established === true;

  const operationallyVerified = false;

  const ok =
    trustedAuthentic &&
    state.freshness === "fresh" &&
    state.completeness === "complete" &&
    !state.contradictory &&
    !state.blockers.some((b) =>
      /mismatch|invalid|revoked|expired|collision|self_authorized|override|embedded|digest/i.test(
        b
      )
    );

  return {
    ok: false,
    provenanceOk: ok,
    authentic,
    trustedAuthentic,
    operationallyVerified,
    verificationIndeterminate:
      classification === "verification_indeterminate" ||
      state.structural === "structurally_invalid" ||
      trustBootstrap.status === "verification_indeterminate",
    structural: state.structural,
    integrity: state.integrity,
    signature: state.signature,
    trust: state.trust,
    trustBootstrap: {
      status: trustBootstrap.status,
      established: trustBootstrap.established === true,
      policyId: trustBootstrap.policyId || null,
      policyVersion: trustBootstrap.policyVersion || null,
      policyDigest: trustBootstrap.policyDigest || null,
      authorizedAnchorSetDigest: trustBootstrap.authorizedAnchorSetDigest || null,
      suppliedAnchorSetDigest: trustBootstrap.suppliedAnchorSetDigest || null,
      verificationContext: trustBootstrap.verificationContext || null,
      blockers: trustBootstrap.blockers || [],
    },
    freshness: state.freshness,
    replay: state.replay,
    scopeOk: state.scopeOk,
    completeness: state.completeness,
    provenanceClassification: classification,
    blockers: [...new Set(state.blockers || [])].sort(),
    signer: state.signer || null,
    diagnostics: allowlistedDiagnostics(state.envelope, {
      assessedAt: state.now,
      signerTrustStatus: state.trust,
      publicKeyFingerprint: state.signer?.publicKeyFingerprint || null,
      trustBootstrapStatus: trustBootstrap.status,
      policyDigest: trustBootstrap.policyDigest || null,
      policyVersion: trustBootstrap.policyVersion || null,
    }),
    canaryExecutionAllowed: false,
    canCloseM81: false,
    m81Status: "CRITICAL_OPEN",
    readOnly: true,
    note: "Signature authenticity ≠ trust-policy authenticity ≠ factual accuracy ≠ media isolation",
  };
}

/**
 * Apply provenance results to D10-style evidence without escalating readiness.
 *
 * Provenance/authenticity is a separate dimension from D10 structural readiness.
 * Hard authenticity failures (invalid signature, scope mismatch) invalidate the
 * entry. Missing provenance is recorded explicitly but does not rewrite an
 * already-failing structural status; it also cannot promote anything to verified.
 * Trusted test evidence never satisfies sandbox/media requirements.
 */
export function applyProvenanceToEvidenceEntry(entry, provenanceResult) {
  const next = { ...(entry || {}) };
  next.provenance = {
    structural: provenanceResult.structural,
    integrity: provenanceResult.integrity,
    signature: provenanceResult.signature,
    trust: provenanceResult.trust,
    freshness: provenanceResult.freshness,
    replay: provenanceResult.replay,
    classification: provenanceResult.provenanceClassification,
    authenticityStatus:
      provenanceResult.signature === "signature_verified" &&
      provenanceResult.trust === "trusted_source" &&
      provenanceResult.scopeOk
        ? "authentic_test_only"
        : provenanceResult.signature === "missing_provenance"
          ? "missing_provenance"
          : provenanceResult.signature === "invalid_signature" ||
              provenanceResult.signature === "malformed_signature"
            ? "invalid"
            : "untrusted",
    trustedAuthentic: provenanceResult.trustedAuthentic === true,
    operationallyVerified: false,
    blockers: provenanceResult.blockers || [],
  };

  // Authenticity never promotes verificationResult to verified.
  if (next.verificationResult !== "verified") {
    // keep structural status; authenticity is in provenance.*
  }

  const externalish = [
    "provider_inventory",
    "application_ownership",
    "per_user_credential",
    "media_isolation_tenant_ab",
  ];
  if (externalish.includes(next.evidenceType)) {
    if (
      provenanceResult.signature === "invalid_signature" ||
      provenanceResult.signature === "malformed_signature"
    ) {
      next.verificationResult = "invalid";
      next.reasonUnavailable =
        provenanceResult.blockers?.[0] || "provenance_invalid_signature";
    }
    if (
      provenanceResult.scopeOk === false &&
      provenanceResult.signature !== "missing_provenance"
    ) {
      next.verificationResult = "invalid";
      next.reasonUnavailable = "provenance_scope_mismatch";
    }
    if (
      (provenanceResult.freshness === "expired" ||
        provenanceResult.freshness === "stale_age") &&
      provenanceResult.signature === "signature_verified"
    ) {
      if (
        next.verificationResult === "verified" ||
        next.verificationResult === "unverified"
      ) {
        next.verificationResult = "stale";
        next.reasonUnavailable =
          provenanceResult.blockers?.[0] || "provenance_stale";
      }
    }
    // Missing/untrusted provenance: demote structural "verified" for external
    // snapshot nodes so authenticity is not conflated with readiness.
    if (
      next.verificationResult === "verified" &&
      (provenanceResult.signature === "missing_provenance" ||
        provenanceResult.trust === "unknown_signer" ||
        provenanceResult.trust === "untrusted_source" ||
        provenanceResult.trust === "revoked_signer" ||
        provenanceResult.trust === "expired_trust")
    ) {
      next.verificationResult = "unverified";
      next.reasonUnavailable =
        next.reasonUnavailable ||
        provenanceResult.blockers?.[0] ||
        "provenance_untrusted_or_missing";
    }
    // Trusted test evidence still cannot satisfy sandbox/media
    if (next.evidenceType === "media_isolation_tenant_ab") {
      next.verificationResult = "missing";
      next.reasonUnavailable = "sandbox_tenant_ab_media_isolation_unproven";
    }
  }

  return next;
}

/**
 * Aggregate provenance summary for D10 manifest inject.
 */
export function buildProvenanceManifestSummary({
  results = [],
  now = new Date().toISOString(),
} = {}) {
  const classifications = results.map((r) => r.provenanceClassification);
  const anyInvalid = results.some(
    (r) =>
      r.signature === "invalid_signature" ||
      r.structural === "structurally_invalid" ||
      r.scopeOk === false
  );
  const anyMissing = results.length === 0 || results.some((r) => r.signature === "missing_provenance");
  const anyTrustedTest = results.some((r) => r.trustedAuthentic === true);

  return {
    schemaVersion: "m81-d13-provenance-summary-v1",
    assessedAt: now,
    resultCount: results.length,
    classifications: [...new Set(classifications)].sort(),
    anyInvalidSignature: anyInvalid,
    anyMissingProvenance: anyMissing,
    anyTrustedTestEvidence: anyTrustedTest,
    operationallyVerified: false,
    mediaIsolationProven: false,
    canaryExecutionAllowed: false,
    canCloseM81: false,
    m81Status: "CRITICAL_OPEN",
    blockers: [...new Set(results.flatMap((r) => r.blockers || []))].sort(),
    note: "D13 provenance is orthogonal to D10 readiness; never authorizes canary",
  };
}

export function assertProvenanceResultSafe(result) {
  if (!result || result.canaryExecutionAllowed !== false) {
    throw new Error("provenance_must_forbid_canary_execution");
  }
  if (result.canCloseM81 === true) {
    throw new Error("provenance_must_keep_m81_open");
  }
  if (result.operationallyVerified === true) {
    throw new Error("provenance_must_not_claim_operational_verification");
  }
  const dump = JSON.stringify(result);
  if (
    /_testPrivateKey|BEGIN PRIVATE KEY|sipPassword|ownerToken|mongodb(\+srv)?:\/\/|apiKey|api_key/i.test(
      dump
    )
  ) {
    throw new Error("provenance_secret_or_uri_leak");
  }
  return true;
}

/**
 * Environment gate for offline provenance CLI — fixture/trust files only.
 */
export function assessProvenanceEnvironmentSafety({
  evidenceMode = process.env.M81_EVIDENCE_MODE,
  mongoUri = null,
  redisUrl = null,
  telnyxKey = null,
} = {}) {
  const blockers = [];
  const mode = String(evidenceMode || "").trim().toLowerCase();
  if (!mode || !["read", "readonly", "evidence", "1", "true"].includes(mode)) {
    blockers.push("evidence_mode_required");
  }
  if (mongoUri) blockers.push("mongo_uri_not_allowed_in_provenance_cli");
  if (redisUrl) blockers.push("redis_not_allowed_in_provenance_cli");
  if (telnyxKey) blockers.push("telnyx_key_not_allowed_in_provenance_cli");
  return {
    ok: blockers.length === 0,
    blockers,
    offline: true,
    canaryExecutionAllowed: false,
    m81Status: "CRITICAL_OPEN",
    readOnly: true,
  };
}
