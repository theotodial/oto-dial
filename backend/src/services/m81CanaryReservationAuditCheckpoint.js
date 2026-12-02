/**
 * M8.1-D21: Independent reservation-audit checkpointing & rollback detection.
 *
 * Threat model:
 * - D19/D20 HMAC+tip is database-local. A privileged DB attacker with the
 *   integrity keyring can rewrite audits + tip into a locally consistent lie.
 * - Restoring an older consistent Mongo backup evades detection unless a
 *   *newer* checkpoint was retained outside the DB trust boundary.
 *
 * This module provides an offline export / independent Ed25519-signed checkpoint
 * protocol. Checkpoints must be operator-retained outside Mongo. A local Mongo
 * copy of a checkpoint is NOT an independent trust anchor.
 *
 * Classification: offline_operator_retained checkpoint — not automatic external
 * anchoring, not absolute immutability.
 *
 * Signing private keys are never stored in Mongo and are never derived from the
 * D20 HMAC keyring. Test signing requires an in-process WeakMap capability
 * (same family as D13) plus M81_PROVENANCE_ALLOW_TEST_SIGNING=1.
 */

import crypto from "node:crypto";
import {
  verifyReservationAuditIntegrity,
  loadPersistedAuditChainTipReadOnly,
  M81_AUDIT_INTEGRITY_ALG,
  M81_AUDIT_LEGACY_KEY_ID,
} from "./m81CanaryReservationAuditIntegrity.js";
import {
  fingerprintPublicKeySpkiDer,
  M81_PROVENANCE_SIGNATURE_ALGORITHM,
} from "./m81EvidenceProvenance.js";
import {
  authenticateCheckpointTrustMaterial,
  classifyCheckpointSigningKeyAuthorization,
  M81_CHECKPOINT_KEY_AUTH,
} from "./m81CanaryReservationAuditCheckpointTrust.js";

export const M81_AUDIT_CHECKPOINT_SCHEMA_VERSION =
  "m81-reservation-audit-checkpoint-v1";

export const M81_AUDIT_CHECKPOINT_TRUST_CLASS = Object.freeze({
  TEST_ONLY: "test_only",
  OFFLINE_OPERATOR_RETAINED: "offline_operator_retained",
});

export const M81_AUDIT_CHECKPOINT_COMPARE = Object.freeze({
  ABSENT: "absent",
  VALID_COVERED: "valid_covered",
  VALID_LOCAL_AHEAD: "valid_local_ahead_unanchored_suffix",
  STALE_CHECKPOINT: "stale_checkpoint",
  AHEAD_OF_LOCAL: "checkpoint_ahead_of_local",
  ROLLBACK_OR_TRUNCATION: "rollback_or_truncation",
  CONTRADICTION: "contradiction",
  INVALID: "invalid",
  UNTRUSTED: "untrusted",
  INDETERMINATE: "indeterminate",
  /** D22: crypto-valid under historical verify-only key — not newest-trusted */
  SIGNATURE_VALID_HISTORICAL: "signature_valid_historical_policy",
  /** D22: crypto-valid under revoked key — explicit non-trust */
  SIGNATURE_VALID_REVOKED: "signature_valid_revoked_key",
  /** D22: crypto-valid under expired key */
  SIGNATURE_VALID_EXPIRED: "signature_valid_expired_key",
});

/** CLI / process exit codes for checkpoint verification outcomes. */
export const M81_AUDIT_CHECKPOINT_EXIT = Object.freeze({
  OK: 0,
  INVALID_OR_UNTRUSTED: 1,
  MISSING: 2,
  STALE: 3,
  CONTRADICTION_OR_ROLLBACK: 4,
  INDETERMINATE: 5,
  SAFETY_REFUSED: 6,
});

const CHECKPOINT_SIGNED_KEYS = Object.freeze([
  "schemaVersion",
  "checkpointId",
  "createdAt",
  "environmentIdentity",
  "databaseScope",
  "slotKey",
  "highestIntegritySequence",
  "latestRecordDigest",
  "tipSequence",
  "tipDigest",
  "tipKeyId",
  "integrityAlg",
  "coveredKeyIds",
  "signatureAlgorithm",
  "signingKeyId",
  "trustClassification",
]);

const testCheckpointSigningCapabilities = new WeakMap();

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

function isIsoTimestamp(value) {
  if (typeof value !== "string" || !value.trim()) return false;
  return Number.isFinite(Date.parse(value));
}

function baseInvariants() {
  return {
    canaryExecutionAllowed: false,
    operationallyVerified: false,
    m81Status: "CRITICAL_OPEN",
    canCloseM81: false,
    classification: "offline_operator_retained_checkpoint",
  };
}

/**
 * Canonical signed payload — excludes signature and any secrets.
 */
export function buildCanonicalCheckpointPayload(fields = {}) {
  const payload = {};
  for (const key of CHECKPOINT_SIGNED_KEYS) {
    if (fields[key] === undefined) continue;
    payload[key] = fields[key];
  }
  // Normalize databaseScope to sorted object for determinism.
  if (payload.databaseScope && typeof payload.databaseScope === "object") {
    const ds = payload.databaseScope;
    payload.databaseScope = {
      hostRedacted: ds.hostRedacted ?? null,
      databaseName: ds.databaseName ?? null,
      replicaSet: ds.replicaSet ?? null,
      topology: ds.topology ?? null,
    };
  }
  if (Array.isArray(payload.coveredKeyIds)) {
    payload.coveredKeyIds = [...payload.coveredKeyIds].map(String).sort();
  }
  return payload;
}

export function canonicalizeCheckpointBytes(fields) {
  return Buffer.from(
    stableStringify(buildCanonicalCheckpointPayload(fields)),
    "utf8"
  );
}

export function hashCheckpointPayload(fields) {
  return crypto
    .createHash("sha256")
    .update(canonicalizeCheckpointBytes(fields))
    .digest("hex");
}

/**
 * Ephemeral test-only Ed25519 keypair for checkpoint signing.
 * Independent of D20 HMAC keys. Never persist private material.
 */
export function generateEphemeralCheckpointTestKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const spkiDer = publicKey.export({ type: "spki", format: "der" });
  const pkcs8Der = privateKey.export({ type: "pkcs8", format: "der" });
  const publicKeyFingerprint = fingerprintPublicKeySpkiDer(spkiDer);
  const signingCapability = Object.freeze({
    testOnly: true,
    purpose: "m81-d21-audit-checkpoint",
    issuedAt: Date.now(),
    nonce: crypto.randomBytes(16).toString("hex"),
  });
  testCheckpointSigningCapabilities.set(signingCapability, {
    publicKeyFingerprint,
    issuedAt: Date.now(),
  });
  return {
    algorithm: M81_PROVENANCE_SIGNATURE_ALGORITHM,
    publicKeySpkiDerBase64: spkiDer.toString("base64"),
    publicKeyFingerprint,
    _testPrivateKeyPkcs8DerBase64: pkcs8Der.toString("base64"),
    signingCapability,
    testOnly: true,
  };
}

export function isCheckpointTestSigningCapability(capability) {
  return Boolean(
    capability && testCheckpointSigningCapabilities.has(capability)
  );
}

/**
 * Build a checkpoint trust-anchor record (public only).
 * Production anchors are allowed only as offline-operator-retained public pins
 * supplied by the operator — never generated/installed by this task into prod.
 */
export function buildCheckpointTrustAnchor({
  keyId,
  publicKeySpkiDerBase64,
  status = "active",
  expiresAt = null,
  allowedEnvironments = null,
  allowedSlotKeys = null,
  trustClass = M81_AUDIT_CHECKPOINT_TRUST_CLASS.TEST_ONLY,
  revoked = false,
  note = null,
} = {}) {
  const blockers = [];
  if (!keyId || typeof keyId !== "string") blockers.push("checkpoint_key_id_required");
  if (!publicKeySpkiDerBase64) blockers.push("checkpoint_public_key_required");

  let publicKeyFingerprint = null;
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

  if (
    trustClass !== M81_AUDIT_CHECKPOINT_TRUST_CLASS.TEST_ONLY &&
    trustClass !== M81_AUDIT_CHECKPOINT_TRUST_CLASS.OFFLINE_OPERATOR_RETAINED
  ) {
    blockers.push("checkpoint_trust_class_invalid");
  }

  if (revoked || status === "revoked") {
    status = "revoked";
  }

  return {
    keyId: keyId || null,
    algorithm: M81_PROVENANCE_SIGNATURE_ALGORITHM,
    publicKeySpkiDerBase64: publicKeySpkiDerBase64 || null,
    publicKeyFingerprint,
    status,
    expiresAt,
    allowedEnvironments: allowedEnvironments || null,
    allowedSlotKeys: allowedSlotKeys || null,
    trustClass,
    note,
    ok: blockers.length === 0,
    blockers,
  };
}

export function normalizeCheckpointTrustAnchors(anchorsInput) {
  const list = Array.isArray(anchorsInput) ? anchorsInput : [];
  const blockers = [];
  const byId = new Map();

  for (const raw of list) {
    if (raw?.fromDatabase === true || raw?.selfAuthorized === true) {
      blockers.push("checkpoint_self_authorized_anchor_rejected");
      continue;
    }
    if (raw?.embeddedInMongo === true) {
      blockers.push("checkpoint_mongo_embedded_anchor_rejected");
      continue;
    }
    const anchor = buildCheckpointTrustAnchor(raw);
    if (!anchor.ok) {
      blockers.push(
        ...anchor.blockers.map((b) => `${anchor.keyId || "unknown"}:${b}`)
      );
      continue;
    }
    if (byId.has(anchor.keyId)) {
      blockers.push(`checkpoint_key_id_collision:${anchor.keyId}`);
      continue;
    }
    byId.set(anchor.keyId, anchor);
  }

  return {
    ok: blockers.length === 0,
    blockers,
    anchors: [...byId.values()],
    byId,
  };
}

async function loadAuditRows(AuditModel, slotKey, limit = 10_000) {
  if (typeof AuditModel.find === "function") {
    let q = AuditModel.find({ slotKey }).sort({
      integritySequence: 1,
      createdAt: 1,
    });
    if (typeof q.limit === "function") q = q.limit(limit);
    if (typeof q.lean === "function") q = q.lean();
    return await q;
  }
  if (Array.isArray(AuditModel.rows)) {
    return [...AuditModel.rows]
      .filter((r) => String(r.slotKey || "m81-canary") === String(slotKey))
      .sort(
        (a, b) =>
          Number(a.integritySequence || 0) - Number(b.integritySequence || 0)
      );
  }
  return [];
}

async function loadTipSnapshot(ReservationModel, AuditModel, slotKey) {
  // D40: read-only tip helper — no local db.collection mutation surface.
  const tip = await loadPersistedAuditChainTipReadOnly({
    ReservationModel,
    AuditModel,
    slotKey,
  });
  return {
    sequence: tip.sequence ?? null,
    digest: tip.digest ?? null,
    keyId: tip.keyId ?? null,
  };
}

/**
 * Read-only: build an *unsigned* checkpoint candidate from a fully verified chain.
 * Never labels the candidate as trusted. Concurrent tip movement → indeterminate.
 */
export async function buildAuditCheckpointCandidate({
  AuditModel,
  ReservationModel = null,
  env = process.env,
  slotKey = "m81-canary",
  environmentIdentity = "local_disposable",
  databaseScope = null,
  trustClassification = M81_AUDIT_CHECKPOINT_TRUST_CLASS.TEST_ONLY,
  now = new Date(),
} = {}) {
  const inv = baseInvariants();
  if (!AuditModel) {
    return {
      ok: false,
      trusted: false,
      signed: false,
      reason: "audit_model_required",
      candidate: null,
      ...inv,
    };
  }

  const integrity = await verifyReservationAuditIntegrity({
    AuditModel,
    ReservationModel,
    slotKey,
    env,
  });
  if (integrity.trusted !== true) {
    return {
      ok: false,
      trusted: false,
      signed: false,
      reason: "local_chain_not_trusted",
      findings: integrity.findings || [],
      candidate: null,
      integrity,
      ...inv,
    };
  }

  const tipBefore = await loadTipSnapshot(ReservationModel, AuditModel, slotKey);
  const rows = await loadAuditRows(AuditModel, slotKey);
  if (!rows.length) {
    return {
      ok: false,
      trusted: false,
      signed: false,
      reason: "audit_chain_empty",
      candidate: null,
      ...inv,
    };
  }

  const tipAfter = await loadTipSnapshot(ReservationModel, AuditModel, slotKey);
  if (
    tipBefore.digest !== tipAfter.digest ||
    Number(tipBefore.sequence) !== Number(tipAfter.sequence)
  ) {
    return {
      ok: false,
      trusted: false,
      signed: false,
      reason: "concurrent_chain_mutation_during_export",
      candidate: null,
      compareStatus: M81_AUDIT_CHECKPOINT_COMPARE.INDETERMINATE,
      ...inv,
    };
  }

  const last = rows[rows.length - 1];
  const highestIntegritySequence = Number(last.integritySequence);
  const latestRecordDigest = String(last.recordDigest || "");
  if (
    tipAfter.sequence != null &&
    Number(tipAfter.sequence) !== highestIntegritySequence
  ) {
    return {
      ok: false,
      trusted: false,
      signed: false,
      reason: "tip_sequence_mismatch_at_export",
      candidate: null,
      ...inv,
    };
  }
  if (tipAfter.digest && tipAfter.digest !== latestRecordDigest) {
    return {
      ok: false,
      trusted: false,
      signed: false,
      reason: "tip_digest_mismatch_at_export",
      candidate: null,
      ...inv,
    };
  }

  const createdAt =
    now instanceof Date ? now.toISOString() : new Date(now).toISOString();
  if (!isIsoTimestamp(createdAt)) {
    return {
      ok: false,
      trusted: false,
      signed: false,
      reason: "invalid_checkpoint_timestamp",
      candidate: null,
      ...inv,
    };
  }

  const coveredKeyIds = [
    ...new Set(
      rows.map((r) =>
        r.integrityKeyId ? String(r.integrityKeyId) : M81_AUDIT_LEGACY_KEY_ID
      )
    ),
  ].sort();

  const candidate = {
    schemaVersion: M81_AUDIT_CHECKPOINT_SCHEMA_VERSION,
    checkpointId: crypto.randomUUID(),
    createdAt,
    environmentIdentity: String(environmentIdentity || "unknown"),
    databaseScope: {
      hostRedacted: databaseScope?.hostRedacted ?? null,
      databaseName: databaseScope?.databaseName ?? null,
      replicaSet: databaseScope?.replicaSet ?? null,
      topology: databaseScope?.topology ?? null,
    },
    slotKey: String(slotKey),
    highestIntegritySequence,
    latestRecordDigest,
    tipSequence:
      tipAfter.sequence == null ? highestIntegritySequence : Number(tipAfter.sequence),
    tipDigest: tipAfter.digest || latestRecordDigest,
    tipKeyId: tipAfter.keyId || last.integrityKeyId || null,
    integrityAlg: M81_AUDIT_INTEGRITY_ALG,
    coveredKeyIds,
    signatureAlgorithm: M81_PROVENANCE_SIGNATURE_ALGORITHM,
    signingKeyId: null, // filled at sign time
    trustClassification,
    // Explicitly unsigned — never treat as trusted.
    signed: false,
    trusted: false,
    note: "Unsigned candidate only. Independent signing + operator retention required for rollback detection.",
  };

  return {
    ok: true,
    reason: null,
    candidate,
    payloadDigest: hashCheckpointPayload(candidate),
    integritySummary: {
      checked: integrity.checked,
      keyIdsSeen: integrity.keyIdsSeen,
      activeKeyId: integrity.activeKeyId,
    },
    ...inv,
    // D23: top-level must never omit these — unsigned candidates are never trusted.
    trusted: false,
    signed: false,
  };
}

/**
 * Test-only signing. CLI must never call this with production keys.
 */
export function signAuditCheckpointForTests({
  candidate,
  testSigningOnly = false,
  signingCapability = null,
  privateKeyPkcs8DerBase64 = null,
  signingKeyId,
} = {}) {
  const inv = baseInvariants();
  if (testSigningOnly !== true) {
    return { ok: false, reason: "signing_requires_testSigningOnly_true", ...inv };
  }
  if (!isCheckpointTestSigningCapability(signingCapability)) {
    return {
      ok: false,
      reason: "signing_requires_ephemeral_checkpoint_capability",
      ...inv,
    };
  }
  // D24: production never permits test signing — ALLOW_TEST_SIGNING cannot override.
  if (String(process.env.NODE_ENV || "").trim().toLowerCase() === "production") {
    return {
      ok: false,
      reason: "test_signing_forbidden_in_production",
      ...inv,
    };
  }
  if (process.env.M81_PROVENANCE_ALLOW_TEST_SIGNING !== "1") {
    return {
      ok: false,
      reason: "signing_requires_M81_PROVENANCE_ALLOW_TEST_SIGNING",
      ...inv,
    };
  }
  if (!candidate || candidate.signed === true) {
    return { ok: false, reason: "unsigned_candidate_required", ...inv };
  }
  if (!privateKeyPkcs8DerBase64 || !signingKeyId) {
    return { ok: false, reason: "signing_key_material_required", ...inv };
  }

  const fields = {
    ...candidate,
    signingKeyId: String(signingKeyId),
  };
  delete fields.signed;
  delete fields.trusted;
  delete fields.note;
  delete fields.signature;

  const bytes = canonicalizeCheckpointBytes(fields);
  const privateKey = crypto.createPrivateKey({
    key: Buffer.from(String(privateKeyPkcs8DerBase64), "base64"),
    type: "pkcs8",
    format: "der",
  });
  const signature = crypto.sign(null, bytes, privateKey);

  const signed = {
    schemaVersion: M81_AUDIT_CHECKPOINT_SCHEMA_VERSION,
    checkpoint: {
      ...fields,
    },
    signatureAlgorithm: M81_PROVENANCE_SIGNATURE_ALGORITHM,
    signatureBase64: signature.toString("base64"),
    trusted: false, // still requires independent trust verification
    signed: true,
    note: "Signed but not yet independently verified against pinned trust anchors.",
  };

  return { ok: true, reason: null, envelope: signed, ...inv };
}

/**
 * Verify checkpoint signature + scope against independently supplied anchors.
 * Does not accept caller public keys as authoritative unless present in anchors.
 */
/**
 * Verify a signed checkpoint against deployment-pinned trust policy + anchors.
 *
 * D22: trustAnchors alone are NEVER authoritative. Callers must supply
 * trustPolicy authenticated to M81_AUDIT_CHECKPOINT_TRUST_POLICY_DIGEST.
 * Caller-provided expectedPolicyDigest is rejected (never overrides the pin).
 *
 * `trusted: true` only when signature is valid AND signing key is authorized_current.
 * Historical / revoked / expired keys may yield signatureValid without trust.
 */
export function verifyAuditCheckpointEnvelope({
  envelope,
  trustAnchors,
  trustPolicy = null,
  env = process.env,
  /** @deprecated rejected — never authoritative */
  expectedPolicyDigest = null,
  expectedEnvironmentIdentity = null,
  expectedSlotKey = null,
  expectedDatabaseScope = null,
  now = new Date(),
} = {}) {
  const inv = baseInvariants();
  if (!envelope) {
    return {
      ok: false,
      trusted: false,
      signatureValid: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.ABSENT,
      reason: "checkpoint_missing",
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.MISSING,
      ...inv,
    };
  }

  // D22: authenticate trust material against deployment pin BEFORE crypto trust.
  const auth = authenticateCheckpointTrustMaterial({
    trustPolicy,
    trustAnchors,
    env,
    expectedPolicyDigest,
    now,
  });
  if (!auth.ok) {
    return {
      ok: false,
      trusted: false,
      signatureValid: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.UNTRUSTED,
      reason: auth.reason,
      findings: auth.blockers,
      trustAuth: {
        ok: false,
        pinSource: auth.pin?.source || null,
        policyDigest: auth.policyDigest || null,
      },
      exitCode: auth.exitCode ?? M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      note: auth.note || null,
      ...inv,
    };
  }

  const normalized = {
    ok: true,
    blockers: [],
    anchors: auth.authorizedAnchors,
    byId: auth.byId,
  };

  const cp = envelope.checkpoint || envelope;
  const signatureBase64 = envelope.signatureBase64 || envelope.signature;

  // Unsigned candidate must never be reported as trusted
  if (envelope.signed === false && !signatureBase64) {
    return {
      ok: false,
      trusted: false,
      signatureValid: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.UNTRUSTED,
      reason: "unsigned_candidate_not_trusted",
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      ...inv,
    };
  }
  if (!signatureBase64) {
    return {
      ok: false,
      trusted: false,
      signatureValid: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.UNTRUSTED,
      reason: "checkpoint_signature_missing",
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      ...inv,
    };
  }

  // Checkpoint must not select its own trust policy
  if (
    cp.trustPolicy != null ||
    cp.policyDigest != null ||
    cp.expectedPolicyDigest != null ||
    envelope.trustPolicy != null ||
    envelope.expectedPolicyDigest != null
  ) {
    return {
      ok: false,
      trusted: false,
      signatureValid: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.UNTRUSTED,
      reason: "checkpoint_must_not_embed_trust_policy",
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      ...inv,
    };
  }

  if (cp.schemaVersion !== M81_AUDIT_CHECKPOINT_SCHEMA_VERSION) {
    return {
      ok: false,
      trusted: false,
      signatureValid: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.INVALID,
      reason: "checkpoint_schema_unsupported",
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      ...inv,
    };
  }

  if (
    cp.signatureAlgorithm &&
    String(cp.signatureAlgorithm).toLowerCase() !== "ed25519"
  ) {
    return {
      ok: false,
      trusted: false,
      signatureValid: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.INVALID,
      reason: "checkpoint_signature_algorithm_unsupported",
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      ...inv,
    };
  }

  if (!isIsoTimestamp(cp.createdAt)) {
    return {
      ok: false,
      trusted: false,
      signatureValid: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.INVALID,
      reason: "checkpoint_timestamp_invalid",
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      ...inv,
    };
  }

  const createdMs = Date.parse(cp.createdAt);
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  if (createdMs > nowMs + 5 * 60 * 1000) {
    return {
      ok: false,
      trusted: false,
      signatureValid: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.INVALID,
      reason: "checkpoint_timestamp_future",
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      ...inv,
    };
  }

  const keyId = String(cp.signingKeyId || "");
  const anchor = normalized.byId.get(keyId);
  if (!anchor) {
    return {
      ok: false,
      trusted: false,
      signatureValid: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.UNTRUSTED,
      reason: `checkpoint_signing_key_unknown:${keyId}`,
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      ...inv,
    };
  }

  // Policy-level database scope
  const permittedDbs = auth.trustPolicy?.permittedDatabaseNames;
  if (
    Array.isArray(permittedDbs) &&
    permittedDbs.length &&
    cp.databaseScope?.databaseName &&
    !permittedDbs.includes(String(cp.databaseScope.databaseName))
  ) {
    return {
      ok: false,
      trusted: false,
      signatureValid: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.UNTRUSTED,
      reason: "checkpoint_database_outside_policy",
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      ...inv,
    };
  }

  if (
    expectedEnvironmentIdentity != null &&
    String(expectedEnvironmentIdentity) !== String(cp.environmentIdentity)
  ) {
    return {
      ok: false,
      trusted: false,
      signatureValid: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.UNTRUSTED,
      reason: "checkpoint_environment_mismatch",
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      ...inv,
    };
  }
  if (expectedSlotKey != null && String(expectedSlotKey) !== String(cp.slotKey)) {
    return {
      ok: false,
      trusted: false,
      signatureValid: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.UNTRUSTED,
      reason: "checkpoint_slot_mismatch",
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      ...inv,
    };
  }
  if (expectedDatabaseScope?.databaseName) {
    const got = cp.databaseScope?.databaseName;
    if (String(got || "") !== String(expectedDatabaseScope.databaseName)) {
      return {
        ok: false,
        trusted: false,
        signatureValid: false,
        status: M81_AUDIT_CHECKPOINT_COMPARE.UNTRUSTED,
        reason: "checkpoint_database_scope_mismatch",
        exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
        ...inv,
      };
    }
  }

  const keyAuth = classifyCheckpointSigningKeyAuthorization({
    signingKeyId: keyId,
    trustPolicy: auth.trustPolicy,
    checkpointEnvironment: cp.environmentIdentity,
    checkpointSlotKey: cp.slotKey,
    now,
  });

  if (!keyAuth.mayVerifySignature) {
    return {
      ok: false,
      trusted: false,
      signatureValid: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.UNTRUSTED,
      reason: keyAuth.reason,
      authorization: keyAuth.authorization,
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      ...inv,
    };
  }

  let signatureValid = false;
  try {
    const publicKey = crypto.createPublicKey({
      key: Buffer.from(String(anchor.publicKeySpkiDerBase64), "base64"),
      type: "spki",
      format: "der",
    });
    const bytes = canonicalizeCheckpointBytes(cp);
    const sig = Buffer.from(String(signatureBase64), "base64");
    signatureValid = crypto.verify(null, bytes, publicKey, sig);
    if (!signatureValid) {
      return {
        ok: false,
        trusted: false,
        signatureValid: false,
        status: M81_AUDIT_CHECKPOINT_COMPARE.INVALID,
        reason: "checkpoint_signature_invalid",
        authorization: keyAuth.authorization,
        exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
        ...inv,
      };
    }
  } catch {
    return {
      ok: false,
      trusted: false,
      signatureValid: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.INVALID,
      reason: "checkpoint_signature_verify_error",
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      ...inv,
    };
  }

  // Cryptographically valid but not currently authorized for trust decisions
  if (keyAuth.authorization === M81_CHECKPOINT_KEY_AUTH.REVOKED) {
    return {
      ok: false,
      trusted: false,
      signatureValid: true,
      status: M81_AUDIT_CHECKPOINT_COMPARE.SIGNATURE_VALID_REVOKED,
      reason: keyAuth.reason,
      explicitClassification: keyAuth.explicitClassification,
      authorization: keyAuth.authorization,
      mayBeNewestTrusted: false,
      checkpoint: cp,
      signingKeyId: keyId,
      policyDigest: auth.policyDigest,
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      note: "Signature cryptographically valid but signing key is revoked under the authoritative policy.",
      ...inv,
    };
  }
  if (keyAuth.authorization === M81_CHECKPOINT_KEY_AUTH.EXPIRED) {
    return {
      ok: false,
      trusted: false,
      signatureValid: true,
      status: M81_AUDIT_CHECKPOINT_COMPARE.SIGNATURE_VALID_EXPIRED,
      reason: keyAuth.reason,
      explicitClassification: keyAuth.explicitClassification,
      authorization: keyAuth.authorization,
      mayBeNewestTrusted: false,
      checkpoint: cp,
      signingKeyId: keyId,
      policyDigest: auth.policyDigest,
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      note: "Signature cryptographically valid but signing key is expired under the authoritative policy.",
      ...inv,
    };
  }
  if (keyAuth.authorization === M81_CHECKPOINT_KEY_AUTH.HISTORICAL_PERMITTED) {
    return {
      ok: true,
      trusted: false,
      signatureValid: true,
      status: M81_AUDIT_CHECKPOINT_COMPARE.SIGNATURE_VALID_HISTORICAL,
      reason: "historical_verify_only",
      explicitClassification: keyAuth.explicitClassification,
      authorization: keyAuth.authorization,
      mayBeNewestTrusted: false,
      checkpoint: cp,
      signingKeyId: keyId,
      trustClass: keyAuth.policyKey?.trustClass || anchor.trustClass,
      policyDigest: auth.policyDigest,
      independentlyRetained: true,
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.OK,
      note: "Valid under historical verify-only key. Must not be treated as the newest trusted checkpoint.",
      ...inv,
    };
  }

  if (!keyAuth.mayBeNewestTrusted) {
    return {
      ok: false,
      trusted: false,
      signatureValid: true,
      status: M81_AUDIT_CHECKPOINT_COMPARE.UNTRUSTED,
      reason: keyAuth.reason || "signing_key_not_current",
      authorization: keyAuth.authorization,
      mayBeNewestTrusted: false,
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      ...inv,
    };
  }

  return {
    ok: true,
    trusted: true,
    signatureValid: true,
    status: "signature_verified",
    reason: null,
    authorization: M81_CHECKPOINT_KEY_AUTH.CURRENT,
    mayBeNewestTrusted: true,
    checkpoint: cp,
    signingKeyId: keyId,
    trustClass: keyAuth.policyKey?.trustClass || anchor.trustClass,
    policyDigest: auth.policyDigest,
    independentlyRetained: true,
    note: "Cryptographically authentic under the deployment-pinned trust policy. Rollback detection requires this checkpoint be newer than any attacker-controlled DB restore and retained outside Mongo.",
    exitCode: M81_AUDIT_CHECKPOINT_EXIT.OK,
    ...inv,
  };
}

/**
 * Compare a verified checkpoint against the current local chain (read-only).
 */
export async function compareAuditCheckpointToLocalChain({
  envelope,
  trustAnchors,
  trustPolicy = null,
  AuditModel,
  ReservationModel = null,
  env = process.env,
  expectedPolicyDigest = null,
  expectedEnvironmentIdentity = null,
  expectedSlotKey = "m81-canary",
  expectedDatabaseScope = null,
  now = new Date(),
} = {}) {
  const inv = baseInvariants();
  const verified = verifyAuditCheckpointEnvelope({
    envelope,
    trustAnchors,
    trustPolicy,
    env,
    expectedPolicyDigest,
    expectedEnvironmentIdentity,
    expectedSlotKey,
    expectedDatabaseScope,
    now,
  });
  // Only currently-authorized checkpoints may drive compare trust decisions.
  // Historical verify-only is ok:true but trusted:false — not newest trusted.
  if (!verified.trusted) {
    return {
      ...verified,
      localIntegrity: null,
      coverage: null,
    };
  }

  const cp = verified.checkpoint;
  const local = await verifyReservationAuditIntegrity({
    AuditModel,
    ReservationModel,
    slotKey: cp.slotKey,
    env,
  });

  const rows = await loadAuditRows(AuditModel, cp.slotKey);
  const tip = await loadTipSnapshot(ReservationModel, AuditModel, cp.slotKey);

  if (!rows.length) {
    if (Number(cp.highestIntegritySequence) > 0) {
      return {
        ok: false,
        trusted: false,
        status: M81_AUDIT_CHECKPOINT_COMPARE.ROLLBACK_OR_TRUNCATION,
        reason: "local_chain_empty_below_checkpoint",
        checkpointSequence: cp.highestIntegritySequence,
        localSequence: 0,
        exitCode: M81_AUDIT_CHECKPOINT_EXIT.CONTRADICTION_OR_ROLLBACK,
        localIntegrity: local,
        ...inv,
      };
    }
  }

  const localLast = rows[rows.length - 1];
  const localSeq = localLast ? Number(localLast.integritySequence) : 0;
  const localDigest = localLast ? String(localLast.recordDigest || "") : null;
  const cpSeq = Number(cp.highestIntegritySequence);

  // Find local record at checkpoint sequence
  const atCp = rows.find((r) => Number(r.integritySequence) === cpSeq);

  if (localSeq < cpSeq) {
    return {
      ok: false,
      trusted: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.ROLLBACK_OR_TRUNCATION,
      reason: "local_sequence_behind_checkpoint",
      checkpointSequence: cpSeq,
      localSequence: localSeq,
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.CONTRADICTION_OR_ROLLBACK,
      localIntegrity: local,
      note: "Local history is behind an independently retained checkpoint — rollback or truncation.",
      ...inv,
    };
  }

  if (!atCp) {
    return {
      ok: false,
      trusted: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.CONTRADICTION,
      reason: "checkpoint_sequence_missing_locally",
      checkpointSequence: cpSeq,
      localSequence: localSeq,
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.CONTRADICTION_OR_ROLLBACK,
      localIntegrity: local,
      ...inv,
    };
  }

  if (String(atCp.recordDigest || "") !== String(cp.latestRecordDigest)) {
    return {
      ok: false,
      trusted: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.CONTRADICTION,
      reason: "checkpoint_digest_divergence_at_sequence",
      checkpointSequence: cpSeq,
      localSequence: localSeq,
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.CONTRADICTION_OR_ROLLBACK,
      localIntegrity: local,
      note: "Local history diverges at or before the checkpoint sequence.",
      ...inv,
    };
  }

  // Tip rewritten with matching prefix still fails local integrity usually;
  // also check tip vs checkpoint tip when localSeq === cpSeq.
  if (
    localSeq === cpSeq &&
    tip.digest &&
    cp.tipDigest &&
    tip.digest !== cp.tipDigest
  ) {
    return {
      ok: false,
      trusted: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.CONTRADICTION,
      reason: "local_tip_diverges_from_checkpoint",
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.CONTRADICTION_OR_ROLLBACK,
      localIntegrity: local,
      ...inv,
    };
  }

  if (!local.trusted) {
    return {
      ok: false,
      trusted: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.CONTRADICTION,
      reason: "local_chain_integrity_failed_under_checkpoint",
      findings: local.findings,
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.CONTRADICTION_OR_ROLLBACK,
      localIntegrity: local,
      coverage: {
        coveredThroughSequence: cpSeq,
        unanchoredSuffix: localSeq > cpSeq,
      },
      ...inv,
    };
  }

  if (localSeq === cpSeq) {
    return {
      ok: true,
      trusted: true,
      status: M81_AUDIT_CHECKPOINT_COMPARE.VALID_COVERED,
      reason: null,
      checkpointSequence: cpSeq,
      localSequence: localSeq,
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.OK,
      localIntegrity: local,
      coverage: {
        coveredThroughSequence: cpSeq,
        unanchoredSuffix: false,
        locallyVerified: true,
        cryptographicallyAuthenticCheckpoint: true,
        independentlyRetainedCheckpoint: true,
        historyCoveredByCheckpoint: true,
        newerUnanchoredHistory: false,
      },
      ...inv,
    };
  }

  // local ahead — checkpoint covers prefix; suffix is unanchored
  return {
    ok: true,
    trusted: true,
    status: M81_AUDIT_CHECKPOINT_COMPARE.VALID_LOCAL_AHEAD,
    reason: "unanchored_suffix_beyond_checkpoint",
    checkpointSequence: cpSeq,
    localSequence: localSeq,
    localDigest,
    exitCode: M81_AUDIT_CHECKPOINT_EXIT.OK,
    localIntegrity: local,
    coverage: {
      coveredThroughSequence: cpSeq,
      unanchoredSuffix: true,
      unanchoredFromSequence: cpSeq + 1,
      locallyVerified: true,
      cryptographicallyAuthenticCheckpoint: true,
      independentlyRetainedCheckpoint: true,
      historyCoveredByCheckpoint: true,
      newerUnanchoredHistory: true,
    },
    note: "Local history extends beyond the checkpoint; suffix is locally verified only, not externally anchored.",
    ...inv,
  };
}

/**
 * Monotonicity between two independently verified checkpoints (same scope).
 * Newer checkpoint must not be silently replaced by an older one.
 */
export function assessCheckpointMonotonicity({
  previousEnvelope,
  nextEnvelope,
  trustAnchors,
  trustPolicy = null,
  env = process.env,
  expectedPolicyDigest = null,
  now = new Date(),
} = {}) {
  const inv = baseInvariants();
  const prev = verifyAuditCheckpointEnvelope({
    envelope: previousEnvelope,
    trustAnchors,
    trustPolicy,
    env,
    expectedPolicyDigest,
    now,
  });
  const next = verifyAuditCheckpointEnvelope({
    envelope: nextEnvelope,
    trustAnchors,
    trustPolicy,
    env,
    expectedPolicyDigest,
    now,
  });

  // Newest-trusted monotonicity requires currently authorized keys.
  // Historical-only next must not displace a current trusted previous.
  if (!prev.signatureValid || !next.signatureValid) {
    return {
      ok: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.UNTRUSTED,
      reason: "checkpoint_pair_not_both_signature_valid",
      previous: prev,
      next,
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      ...inv,
    };
  }
  if (!next.trusted || !next.mayBeNewestTrusted) {
    return {
      ok: false,
      status:
        next.status === M81_AUDIT_CHECKPOINT_COMPARE.SIGNATURE_VALID_REVOKED
          ? M81_AUDIT_CHECKPOINT_COMPARE.SIGNATURE_VALID_REVOKED
          : next.status === M81_AUDIT_CHECKPOINT_COMPARE.SIGNATURE_VALID_HISTORICAL
            ? M81_AUDIT_CHECKPOINT_COMPARE.SIGNATURE_VALID_HISTORICAL
            : M81_AUDIT_CHECKPOINT_COMPARE.UNTRUSTED,
      reason: "next_checkpoint_not_authorized_as_newest_trusted",
      previous: prev,
      next,
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      ...inv,
    };
  }
  if (!prev.trusted && !prev.ok) {
    return {
      ok: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.UNTRUSTED,
      reason: "previous_checkpoint_not_usable",
      previous: prev,
      next,
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED,
      ...inv,
    };
  }

  const a = prev.checkpoint;
  const b = next.checkpoint;

  if (a.slotKey !== b.slotKey || a.environmentIdentity !== b.environmentIdentity) {
    return {
      ok: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.INDETERMINATE,
      reason: "checkpoint_scope_mismatch",
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.INDETERMINATE,
      ...inv,
    };
  }

  if (a.checkpointId === b.checkpointId) {
    if (a.latestRecordDigest !== b.latestRecordDigest) {
      return {
        ok: false,
        status: M81_AUDIT_CHECKPOINT_COMPARE.CONTRADICTION,
        reason: "checkpoint_id_collision_divergent_payload",
        exitCode: M81_AUDIT_CHECKPOINT_EXIT.CONTRADICTION_OR_ROLLBACK,
        ...inv,
      };
    }
    return {
      ok: true,
      status: "same_checkpoint",
      reason: null,
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.OK,
      ...inv,
    };
  }

  const aSeq = Number(a.highestIntegritySequence);
  const bSeq = Number(b.highestIntegritySequence);

  if (bSeq < aSeq) {
    return {
      ok: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.STALE_CHECKPOINT,
      reason: "next_checkpoint_sequence_regressed",
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.STALE,
      note: "Refusing to treat an older checkpoint as replacing a newer independently retained one.",
      ...inv,
    };
  }

  if (bSeq === aSeq && a.latestRecordDigest !== b.latestRecordDigest) {
    return {
      ok: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.CONTRADICTION,
      reason: "same_sequence_divergent_checkpoints",
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.CONTRADICTION_OR_ROLLBACK,
      ...inv,
    };
  }

  const aTime = Date.parse(a.createdAt);
  const bTime = Date.parse(b.createdAt);
  if (bSeq >= aSeq && bTime < aTime - 5 * 60 * 1000 && bSeq === aSeq) {
    // same seq already handled; for higher seq with earlier clock — flag indeterminate clock rollback
  }
  if (bSeq > aSeq && bTime + 5 * 60 * 1000 < aTime) {
    return {
      ok: false,
      status: M81_AUDIT_CHECKPOINT_COMPARE.INDETERMINATE,
      reason: "checkpoint_clock_rollback_suspected",
      exitCode: M81_AUDIT_CHECKPOINT_EXIT.INDETERMINATE,
      ...inv,
    };
  }

  return {
    ok: true,
    status: "monotonic_advance",
    reason: null,
    previousSequence: aSeq,
    nextSequence: bSeq,
    exitCode: M81_AUDIT_CHECKPOINT_EXIT.OK,
    ...inv,
  };
}

/** Redact envelope for diagnostics — strip any accidental secrets. */
export function redactCheckpointEnvelope(envelope) {
  if (!envelope) return null;
  const cp = envelope.checkpoint || envelope;
  return {
    schemaVersion: cp.schemaVersion || envelope.schemaVersion,
    checkpointId: cp.checkpointId,
    createdAt: cp.createdAt,
    environmentIdentity: cp.environmentIdentity,
    databaseScope: cp.databaseScope,
    slotKey: cp.slotKey,
    highestIntegritySequence: cp.highestIntegritySequence,
    latestRecordDigest: cp.latestRecordDigest
      ? `${String(cp.latestRecordDigest).slice(0, 12)}…`
      : null,
    tipSequence: cp.tipSequence,
    signingKeyId: cp.signingKeyId,
    trustClassification: cp.trustClassification,
    signed: envelope.signed === true || Boolean(envelope.signatureBase64),
    signaturePresent: Boolean(envelope.signatureBase64),
    // Never include signature bytes in casual logs? Include presence only.
  };
}

export function mapCompareStatusToExitCode(status) {
  switch (status) {
    case M81_AUDIT_CHECKPOINT_COMPARE.ABSENT:
      return M81_AUDIT_CHECKPOINT_EXIT.MISSING;
    case M81_AUDIT_CHECKPOINT_COMPARE.STALE_CHECKPOINT:
      return M81_AUDIT_CHECKPOINT_EXIT.STALE;
    case M81_AUDIT_CHECKPOINT_COMPARE.ROLLBACK_OR_TRUNCATION:
    case M81_AUDIT_CHECKPOINT_COMPARE.CONTRADICTION:
      return M81_AUDIT_CHECKPOINT_EXIT.CONTRADICTION_OR_ROLLBACK;
    case M81_AUDIT_CHECKPOINT_COMPARE.INDETERMINATE:
    case M81_AUDIT_CHECKPOINT_COMPARE.AHEAD_OF_LOCAL:
      return M81_AUDIT_CHECKPOINT_EXIT.INDETERMINATE;
    case M81_AUDIT_CHECKPOINT_COMPARE.INVALID:
    case M81_AUDIT_CHECKPOINT_COMPARE.UNTRUSTED:
    case M81_AUDIT_CHECKPOINT_COMPARE.SIGNATURE_VALID_REVOKED:
    case M81_AUDIT_CHECKPOINT_COMPARE.SIGNATURE_VALID_EXPIRED:
      return M81_AUDIT_CHECKPOINT_EXIT.INVALID_OR_UNTRUSTED;
    case M81_AUDIT_CHECKPOINT_COMPARE.SIGNATURE_VALID_HISTORICAL:
    case M81_AUDIT_CHECKPOINT_COMPARE.VALID_COVERED:
    case M81_AUDIT_CHECKPOINT_COMPARE.VALID_LOCAL_AHEAD:
      return M81_AUDIT_CHECKPOINT_EXIT.OK;
    default:
      return M81_AUDIT_CHECKPOINT_EXIT.INDETERMINATE;
  }
}
