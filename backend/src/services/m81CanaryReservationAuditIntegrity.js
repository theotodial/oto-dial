/**
 * M8.1-D19/D19.1/D20: Reservation audit tamper-evident integrity (database-local).
 *
 * Threat model:
 * - Detects altered, reordered, missing, or fabricated audit rows when the
 *   integrity keys used to seal them remain available and unknown to attackers.
 * - A privileged DB attacker who obtains the keyring (or rewrites the chain + tip
 *   while holding keys) can forge history.
 * - Hash chain stored only in Mongo is NOT independently anchored evidence.
 * - Classification: database-local tamper evidence — not absolute immutability.
 *
 * D20 keyring (env only — never store plaintext keys in Mongo):
 * - M81_RESERVATION_AUDIT_INTEGRITY_KEYRING = JSON array of {id,key,testOnly?}
 * - M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID = id used for new seals
 * - M81_RESERVATION_AUDIT_INTEGRITY_KEY = legacy single key (id =
 *   env:M81_RESERVATION_AUDIT_INTEGRITY_KEY) for D19 compatibility
 *
 * Rotation: add new key to keyring → deploy all instances → set active id →
 * keep old keys until no retained records reference them. Never re-HMAC history.
 */

import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import mongoose from "mongoose";
import {
  isBrandedMutationConnectionLease,
  assertMutationConnectionLease,
} from "./m81CanaryReservationDeploymentIdentity.js";
import { isDisposableReservationTestRuntime } from "./m81CanaryReservationMutationAuthority.testRuntime.js";
import { isBrandedWriteScopeActive } from "./m81CanaryReservationModelWriteScopeState.js";

/** D39: tip live path requires branded write-scope ALS — never globalThis depth. */
function isServiceModelWriteScopeActiveLocal() {
  return isBrandedWriteScopeActive();
}

/**
 * D31.1/D31.2/D31.3: operation-scoped audit/trust context for TX retries.
 *
 * ALS store is a lifecycle handle (not the raw snapshot). Detached work that
 * fires after the owning mutation settles sees status !== active and loses
 * mutation authority even though Node ALS may still propagate the store object.
 */
const mutationSecurityAls = new AsyncLocalStorage();

const M81_ACTIVE_KEY_MATERIAL_FP_DOMAIN =
  "m81.v1.mutation_security.active_key_material";
const M81_KEYRING_MATERIAL_FP_DOMAIN =
  "m81.v1.mutation_security.keyring_material";

/** @internal Domain-separated fingerprint — never log or return to callers. */
export function fingerprintAuditKeyMaterial(keyId, keyMaterial) {
  return crypto
    .createHash("sha256")
    .update(M81_ACTIVE_KEY_MATERIAL_FP_DOMAIN)
    .update("\0")
    .update(String(keyId || ""))
    .update("\0")
    .update(String(keyMaterial || ""))
    .digest("hex");
}

function fingerprintKeyringMaterials(keysById) {
  const h = crypto.createHash("sha256");
  h.update(M81_KEYRING_MATERIAL_FP_DOMAIN);
  const ids = [...(keysById?.keys?.() || [])].map(String).sort();
  for (const id of ids) {
    const entry = keysById.get(id);
    h.update("\0");
    h.update(id);
    h.update("\0");
    h.update(String(entry?.key || ""));
  }
  if (ids.length === 0) h.update("\0empty");
  return h.digest("hex");
}

function securitySnapshotsCompatible(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  return (
    String(a.activeKeyId || "") === String(b.activeKeyId || "") &&
    String(a.keyringIdDigest || "") === String(b.keyringIdDigest || "") &&
    String(a.activeKeyMaterialFingerprint || "") ===
      String(b.activeKeyMaterialFingerprint || "") &&
    String(a.keyringMaterialFingerprint || "") ===
      String(b.keyringMaterialFingerprint || "") &&
    String(a.checkpointTrustPinDigest || "") ===
      String(b.checkpointTrustPinDigest || "") &&
    String(a.evidenceTrustPinDigest || "") ===
      String(b.evidenceTrustPinDigest || "") &&
    Boolean(a.configured) === Boolean(b.configured)
  );
}

function normalizeSecuritySnapshot(ctx) {
  if (!ctx || typeof ctx !== "object") return null;
  // Already a lifecycle handle.
  if (ctx.__m81MutationSecurityHandle === true && ctx.security) {
    return ctx.security;
  }
  return ctx;
}

/**
 * Enter an operation-scoped security snapshot with explicit lifetime.
 * D31.2: nested run() with a divergent snapshot is refused.
 * D31.3: handle.status expires when owning fn settles — detached work cannot
 * retain mutation authority by ALS inheritance alone.
 */
export function runWithMutationSecurityContext(ctx, fn) {
  const security = normalizeSecuritySnapshot(ctx);
  if (!security || typeof security !== "object") {
    const err = new Error("mutation_security_context_missing");
    err.code = "MUTATION_SECURITY_CONTEXT_DRIFT";
    err.reason = "mutation_security_context_missing";
    throw err;
  }
  const parent = mutationSecurityAls.getStore();
  if (parent?.__m81MutationSecurityHandle && parent.status === "active") {
    if (!securitySnapshotsCompatible(parent.security, security)) {
      const err = new Error("mutation_security_context_nested_conflict");
      err.code = "MUTATION_SECURITY_CONTEXT_DRIFT";
      err.reason = "mutation_security_context_nested_conflict";
      throw err;
    }
  } else if (parent && !parent.__m81MutationSecurityHandle) {
    // Legacy raw-store parent (should not occur after D31.3).
    if (!securitySnapshotsCompatible(parent, security)) {
      const err = new Error("mutation_security_context_nested_conflict");
      err.code = "MUTATION_SECURITY_CONTEXT_DRIFT";
      err.reason = "mutation_security_context_nested_conflict";
      throw err;
    }
  }

  const handle = {
    __m81MutationSecurityHandle: true,
    status: "active",
    security,
    connectionLease: ctx?.connectionLease || parent?.connectionLease || null,
    session: null,
    // Operation-scoped env reference for write-boundary revalidation.
    env: ctx?.env || parent?.env || null,
    // D34: operation identity is never inherited across nested ALS scopes.
    // Parent identity stays on the parent handle; nested scopes must re-bind
    // explicitly (or omit identity for disposable tip-only probes).
    operationIdentity: ctx?.operationIdentity || null,
    createdAt: Date.now(),
  };

  return mutationSecurityAls.run(handle, () => {
    let syncErr = null;
    let result;
    try {
      result = fn();
    } catch (err) {
      syncErr = err;
      handle.status = "failed";
      throw err;
    }
    if (result != null && typeof result.then === "function") {
      return Promise.resolve(result).then(
        (v) => {
          if (handle.status === "active") handle.status = "completed";
          return v;
        },
        (err) => {
          if (handle.status === "active") handle.status = "failed";
          throw err;
        }
      );
    }
    if (!syncErr && handle.status === "active") handle.status = "completed";
    return result;
  });
}

/** Active frozen snapshot only — null when missing or expired. */
export function getActiveMutationSecurityContext() {
  const store = mutationSecurityAls.getStore();
  if (!store) return null;
  if (store.__m81MutationSecurityHandle === true) {
    if (store.status !== "active") return null;
    return store.security || null;
  }
  // Pre-D31.3 raw snapshot (tests / transitional).
  return store;
}

/** Internal lifecycle handle (may be expired). */
export function getMutationSecurityHandle() {
  const store = mutationSecurityAls.getStore();
  if (store?.__m81MutationSecurityHandle === true) return store;
  return null;
}

export function bindMutationConnectionLeaseToActiveContext(lease) {
  const handle = getMutationSecurityHandle();
  if (!handle || handle.status !== "active") {
    return { ok: false, reason: "mutation_security_context_als_missing" };
  }
  handle.connectionLease = lease || null;
  return { ok: true, reason: null };
}

export function bindMutationSessionToActiveContext(session) {
  const handle = getMutationSecurityHandle();
  if (!handle || handle.status !== "active") {
    return { ok: false, reason: "mutation_security_context_als_missing" };
  }
  handle.session = session || null;
  return { ok: true, reason: null };
}

export function bindMutationEnvToActiveContext(env) {
  const handle = getMutationSecurityHandle();
  if (!handle || handle.status !== "active") {
    return { ok: false, reason: "mutation_security_context_als_missing" };
  }
  handle.env = env || null;
  return { ok: true, reason: null };
}

/**
 * D34: Freeze actor/deployment/operation identity onto the active mutation handle.
 * Immutable for the ALS lifetime; retries must re-bind identical snapshots.
 */
export function freezeMutationOperationIdentity({
  actorAdminId = null,
  authorizationSource = null,
  deploymentFingerprint = null,
  operationId = null,
  requestFingerprint = null,
  action = null,
} = {}) {
  const actor = String(actorAdminId || "").trim();
  if (!actor) {
    const err = new Error("mutation_operation_identity_actor_required");
    err.code = "MUTATION_OPERATION_IDENTITY";
    err.reason = "mutation_operation_identity_actor_required";
    throw err;
  }
  return Object.freeze({
    v: 1,
    actorAdminId: actor,
    authorizationSource: authorizationSource
      ? String(authorizationSource)
      : null,
    deploymentFingerprint: deploymentFingerprint
      ? String(deploymentFingerprint)
      : null,
    operationId: operationId ? String(operationId) : null,
    requestFingerprint: requestFingerprint
      ? String(requestFingerprint)
      : null,
    action: action ? String(action) : null,
    frozenAt: Date.now(),
  });
}

function operationIdentitiesEqual(a, b) {
  if (!a || !b) return false;
  return (
    String(a.actorAdminId || "") === String(b.actorAdminId || "") &&
    String(a.authorizationSource || "") ===
      String(b.authorizationSource || "") &&
    String(a.deploymentFingerprint || "") ===
      String(b.deploymentFingerprint || "") &&
    String(a.operationId || "") === String(b.operationId || "") &&
    String(a.requestFingerprint || "") === String(b.requestFingerprint || "") &&
    String(a.action || "") === String(b.action || "")
  );
}

export function bindMutationOperationIdentityToActiveContext(identity) {
  const handle = getMutationSecurityHandle();
  if (!handle || handle.status !== "active") {
    return { ok: false, reason: "mutation_security_context_als_missing" };
  }
  const frozen =
    identity && Object.isFrozen(identity)
      ? identity
      : freezeMutationOperationIdentity(identity || {});
  if (handle.operationIdentity) {
    if (!operationIdentitiesEqual(handle.operationIdentity, frozen)) {
      return { ok: false, reason: "mutation_operation_identity_drift" };
    }
    return { ok: true, reason: null, identity: handle.operationIdentity };
  }
  handle.operationIdentity = frozen;
  return { ok: true, reason: null, identity: frozen };
}

export function assertMutationOperationIdentityBound(handle = null) {
  const h = handle || getMutationSecurityHandle();
  if (!h || h.status !== "active") {
    return { ok: false, reason: "mutation_security_context_als_missing" };
  }
  if (!h.operationIdentity?.actorAdminId) {
    return { ok: false, reason: "mutation_operation_identity_missing" };
  }
  if (
    h.operationIdentity.deploymentFingerprint &&
    h.connectionLease?.fingerprint &&
    String(h.operationIdentity.deploymentFingerprint) !==
      String(h.connectionLease.fingerprint)
  ) {
    return {
      ok: false,
      reason: "mutation_operation_deployment_fingerprint_drift",
    };
  }
  return { ok: true, reason: null, identity: h.operationIdentity };
}

/**
 * Fail closed unless ALS handle is active (not completed/failed/abandoned).
 */
export function assertActiveMutationSecurityContext() {
  const handle = getMutationSecurityHandle();
  if (!handle) {
    // Allow transitional raw snapshot only when present.
    const raw = mutationSecurityAls.getStore();
    if (raw && !raw.__m81MutationSecurityHandle) {
      return { ok: true, reason: null, security: raw };
    }
    return { ok: false, reason: "mutation_security_context_als_missing" };
  }
  if (handle.status !== "active") {
    return {
      ok: false,
      reason: "mutation_security_context_expired",
      status: handle.status,
    };
  }
  if (!handle.security) {
    return { ok: false, reason: "mutation_security_context_missing" };
  }
  return { ok: true, reason: null, security: handle.security, handle };
}

export const M81_AUDIT_INTEGRITY_ALG = "hmac-sha256-v1";
export const M81_AUDIT_INTEGRITY_MODE = Object.freeze({
  CONFIGURED: "hmac_chain_v1",
  UNCONFIGURED: "unconfigured",
});

export const M81_AUDIT_LEGACY_KEY_ID = "env:M81_RESERVATION_AUDIT_INTEGRITY_KEY";
export const M81_AUDIT_INTEGRITY_KEY_ENV = "M81_RESERVATION_AUDIT_INTEGRITY_KEY";
export const M81_AUDIT_INTEGRITY_KEYRING_ENV =
  "M81_RESERVATION_AUDIT_INTEGRITY_KEYRING";
export const M81_AUDIT_INTEGRITY_ACTIVE_KEY_ID_ENV =
  "M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID";

const MIN_KEY_LEN = 32;
const AUDIT_CHAIN_TIP_COLLECTION = "m81_canary_reservation_audit_chain_tips";

function isProductionEnv(env = process.env) {
  return String(env?.NODE_ENV || "").trim().toLowerCase() === "production";
}

function isLegacyKeyId(keyId) {
  return (
    keyId == null ||
    keyId === "" ||
    String(keyId) === M81_AUDIT_LEGACY_KEY_ID
  );
}

/** Legacy D19 digests omit integrityKeyId from the HMAC payload. */
export function usesLegacyCanonicalization(keyId) {
  return isLegacyKeyId(keyId);
}

function looksLikeTestOnlyKey({ id, key, testOnly }) {
  if (testOnly === true) return true;
  const idStr = String(id || "");
  const keyStr = String(key || "");
  if (/^test[-_.:]/i.test(idStr) || /test[-_]?only/i.test(idStr)) return true;
  if (/disposable|d19-test|d191-disposable|test-integrity/i.test(keyStr)) {
    return true;
  }
  return false;
}

function validateKeyMaterial(raw, id) {
  const key = String(raw || "");
  if (!key) {
    return { ok: false, reason: "audit_integrity_key_empty", id };
  }
  if (key.length < MIN_KEY_LEN) {
    return { ok: false, reason: "audit_integrity_key_too_short", id };
  }
  return { ok: true, key, id };
}

/**
 * Parse and validate the integrity keyring. Never returns key material in
 * redacted diagnostics helpers — this resolver keeps keys in-process only.
 */
export function resolveAuditIntegrityKeyring(env = process.env) {
  const findings = [];
  const keysById = new Map();
  const production = isProductionEnv(env);
  const allowTestKeys =
    String(env?.M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS || "") === "1";

  const pushKey = (entry) => {
    const id = String(entry?.id || "").trim();
    if (!id) {
      findings.push("audit_integrity_key_id_missing");
      return;
    }
    if (!/^[A-Za-z0-9:_./-]{1,80}$/.test(id)) {
      findings.push(`audit_integrity_key_id_invalid:${id}`);
      return;
    }
    if (keysById.has(id)) {
      findings.push(`audit_integrity_duplicate_key_id:${id}`);
      return;
    }
    const material = validateKeyMaterial(entry.key ?? entry.material, id);
    if (!material.ok) {
      findings.push(`${material.reason}:${id}`);
      return;
    }
    const testOnly = looksLikeTestOnlyKey({
      id,
      key: material.key,
      testOnly: entry.testOnly,
    });
    // D24: production always rejects test-only keys — ALLOW_TEST_KEYS cannot override.
    if (testOnly && production) {
      findings.push(`audit_integrity_test_key_in_production:${id}`);
      return;
    }
    if (testOnly && !allowTestKeys) {
      findings.push(`audit_integrity_test_key_not_permitted:${id}`);
      return;
    }
    keysById.set(id, {
      id,
      key: material.key,
      testOnly,
      keyLength: material.key.length,
    });
  };

  const ringRaw = String(env?.[M81_AUDIT_INTEGRITY_KEYRING_ENV] || "").trim();
  if (ringRaw) {
    let parsed;
    try {
      parsed = JSON.parse(ringRaw);
    } catch {
      return {
        ok: false,
        configured: false,
        reason: "audit_integrity_keyring_malformed_json",
        findings: ["audit_integrity_keyring_malformed_json"],
        activeKeyId: null,
        keysById: new Map(),
        mode: M81_AUDIT_INTEGRITY_MODE.UNCONFIGURED,
      };
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return {
        ok: false,
        configured: false,
        reason: "audit_integrity_keyring_empty",
        findings: ["audit_integrity_keyring_empty"],
        activeKeyId: null,
        keysById: new Map(),
        mode: M81_AUDIT_INTEGRITY_MODE.UNCONFIGURED,
      };
    }
    for (const entry of parsed) pushKey(entry || {});
  }

  const legacyRaw = String(env?.[M81_AUDIT_INTEGRITY_KEY_ENV] || "").trim();
  if (legacyRaw) {
    if (keysById.has(M81_AUDIT_LEGACY_KEY_ID)) {
      // Same id already in ring — material must match; mismatch fails closed.
      const existing = keysById.get(M81_AUDIT_LEGACY_KEY_ID);
      if (existing.key !== legacyRaw) {
        findings.push("audit_integrity_legacy_key_conflict");
      }
    } else {
      pushKey({ id: M81_AUDIT_LEGACY_KEY_ID, key: legacyRaw });
    }
  }

  if (findings.length) {
    return {
      ok: false,
      configured: keysById.size > 0,
      reason: findings[0],
      findings,
      activeKeyId: null,
      keysById,
      mode: M81_AUDIT_INTEGRITY_MODE.UNCONFIGURED,
    };
  }

  if (keysById.size === 0) {
    return {
      ok: false,
      configured: false,
      reason: "audit_integrity_key_unconfigured",
      findings: ["audit_integrity_key_unconfigured"],
      activeKeyId: null,
      keysById,
      mode: M81_AUDIT_INTEGRITY_MODE.UNCONFIGURED,
    };
  }

  let activeKeyId = String(
    env?.[M81_AUDIT_INTEGRITY_ACTIVE_KEY_ID_ENV] || ""
  ).trim();
  if (!activeKeyId) {
    if (!ringRaw && keysById.has(M81_AUDIT_LEGACY_KEY_ID)) {
      activeKeyId = M81_AUDIT_LEGACY_KEY_ID;
    } else if (keysById.size === 1) {
      activeKeyId = [...keysById.keys()][0];
    } else {
      return {
        ok: false,
        configured: true,
        reason: "audit_integrity_active_key_id_missing",
        findings: ["audit_integrity_active_key_id_missing"],
        activeKeyId: null,
        keysById,
        mode: M81_AUDIT_INTEGRITY_MODE.UNCONFIGURED,
      };
    }
  }

  if (!keysById.has(activeKeyId)) {
    return {
      ok: false,
      configured: true,
      reason: "audit_integrity_active_key_id_unknown",
      findings: [`audit_integrity_active_key_id_unknown:${activeKeyId}`],
      activeKeyId: null,
      keysById,
      mode: M81_AUDIT_INTEGRITY_MODE.UNCONFIGURED,
    };
  }

  const active = keysById.get(activeKeyId);
  return {
    ok: true,
    configured: true,
    reason: null,
    findings: [],
    activeKeyId,
    active,
    key: active.key,
    keysById,
    mode: M81_AUDIT_INTEGRITY_MODE.CONFIGURED,
    keyCount: keysById.size,
  };
}

/**
 * Resolve the active seal key (D19-compatible shape).
 */
export function resolveAuditIntegrityKey(env = process.env) {
  const ring = resolveAuditIntegrityKeyring(env);
  if (!ring.ok) {
    return {
      ok: false,
      key: null,
      reason: ring.reason,
      mode: M81_AUDIT_INTEGRITY_MODE.UNCONFIGURED,
      activeKeyId: null,
      keyring: ring,
    };
  }
  return {
    ok: true,
    key: ring.active.key,
    reason: null,
    mode: M81_AUDIT_INTEGRITY_MODE.CONFIGURED,
    activeKeyId: ring.activeKeyId,
    keyId: ring.activeKeyId,
    keyring: ring,
  };
}

/**
 * Look up verification key material for a record's integrityKeyId.
 */
export function resolveVerificationKeyForRecord(doc, env = process.env) {
  const ring = resolveAuditIntegrityKeyring(env);
  const recordedId = doc?.integrityKeyId
    ? String(doc.integrityKeyId)
    : M81_AUDIT_LEGACY_KEY_ID;

  if (!ring.configured && !ring.ok) {
    return {
      ok: false,
      reason: ring.reason || "audit_integrity_key_unconfigured",
      keyId: recordedId,
      keyring: ring,
    };
  }

  // Keyring parse/validation failed hard (duplicate, test-in-prod, etc.)
  if (!ring.ok && ring.findings?.length) {
    return {
      ok: false,
      reason: ring.reason,
      keyId: recordedId,
      keyring: ring,
    };
  }

  if (!ring.keysById.has(recordedId)) {
    // Missing historical key — fail closed (do not fall back to active key).
    return {
      ok: false,
      reason: `audit_integrity_historical_key_missing:${recordedId}`,
      keyId: recordedId,
      keyring: ring,
    };
  }

  const entry = ring.keysById.get(recordedId);
  return {
    ok: true,
    key: entry.key,
    keyId: recordedId,
    testOnly: entry.testOnly,
    useLegacyCanonicalization: usesLegacyCanonicalization(recordedId),
    keyring: ring,
  };
}

/** Redacted startup/diagnostics — never includes key material. */
export function describeAuditIntegrityKeyringRedacted(env = process.env) {
  const ring = resolveAuditIntegrityKeyring(env);
  const keys = [...(ring.keysById?.values?.() || [])].map((k) => ({
    id: k.id,
    keyLength: k.keyLength,
    testOnly: k.testOnly,
    isActive: k.id === ring.activeKeyId,
    isLegacy: k.id === M81_AUDIT_LEGACY_KEY_ID,
  }));
  return {
    ok: ring.ok,
    configured: ring.configured,
    reason: ring.reason,
    findings: ring.findings || [],
    activeKeyId: ring.activeKeyId,
    keyCount: keys.length,
    keys,
    mode: ring.mode,
    classification: "database_local_tamper_evidence",
    canaryExecutionAllowed: false,
    operationallyVerified: false,
    m81Status: "CRITICAL_OPEN",
    note: "Key material never included. Deploy identical keyrings before flipping activeKeyId.",
  };
}

/**
 * D31.1/D31.3: Operation-scoped audit/trust security snapshot.
 * Freezes active key id, id-set digest, domain-separated key *material*
 * fingerprints (never logged), and optional checkpoint/evidence pins.
 * Mid-mutation env/material drift must fail closed; inter-operation rotation OK.
 */
export function snapshotMutationSecurityContext(env = process.env) {
  const ring = resolveAuditIntegrityKeyring(env);
  const keyIds = [...(ring.keysById?.keys?.() || [])].map(String).sort();
  const keyringIdDigest = crypto
    .createHash("sha256")
    .update(keyIds.join("|") || "empty")
    .digest("hex")
    .slice(0, 32);
  const pinRaw = String(
    env?.M81_AUDIT_CHECKPOINT_TRUST_POLICY_DIGEST || ""
  ).trim();
  const checkpointTrustPinDigest =
    pinRaw && /^[a-f0-9]{64}$/i.test(pinRaw) ? pinRaw.toLowerCase() : null;
  const evidencePinRaw = String(env?.M81_TRUST_POLICY_DIGEST || "").trim();
  const evidenceTrustPinDigest =
    evidencePinRaw && /^[a-f0-9]{64}$/i.test(evidencePinRaw)
      ? evidencePinRaw.toLowerCase()
      : null;

  let activeKeyMaterialFingerprint = null;
  let keyringMaterialFingerprint = null;
  if (ring.ok && ring.configured && ring.activeKeyId && ring.active?.key) {
    activeKeyMaterialFingerprint = fingerprintAuditKeyMaterial(
      ring.activeKeyId,
      ring.active.key
    );
    keyringMaterialFingerprint = fingerprintKeyringMaterials(ring.keysById);
  } else if (ring.keysById && ring.keysById.size > 0) {
    // Partial/ambiguous ring — still fingerprint what we have; assert fails closed.
    keyringMaterialFingerprint = fingerprintKeyringMaterials(ring.keysById);
  }

  return Object.freeze({
    v: 2,
    configured: Boolean(ring.ok && ring.configured),
    activeKeyId: ring.ok ? ring.activeKeyId : null,
    keyringIdDigest,
    // Internal-only digests — never copy into audit/HTTP/CLI/error detail.
    activeKeyMaterialFingerprint,
    keyringMaterialFingerprint,
    keyCount: keyIds.length,
    checkpointTrustPinDigest,
    evidenceTrustPinDigest,
    ringOk: Boolean(ring.ok),
    ringReason: ring.ok ? null : ring.reason || "audit_integrity_unconfigured",
    snappedAt: Date.now(),
  });
}

export function assertMutationSecurityContextValid(
  frozen,
  env = process.env
) {
  if (!frozen || typeof frozen !== "object") {
    return { ok: false, reason: "mutation_security_context_missing" };
  }
  const now = snapshotMutationSecurityContext(env);
  if (Boolean(frozen.configured) !== Boolean(now.configured)) {
    return { ok: false, reason: "mutation_security_context_config_drift" };
  }
  if (String(frozen.activeKeyId || "") !== String(now.activeKeyId || "")) {
    return {
      ok: false,
      reason: "mutation_security_context_active_key_drift",
    };
  }
  if (String(frozen.keyringIdDigest) !== String(now.keyringIdDigest)) {
    return {
      ok: false,
      reason: "mutation_security_context_keyring_drift",
    };
  }
  // D31.3: same ID + changed material.
  if (
    String(frozen.activeKeyMaterialFingerprint || "") !==
    String(now.activeKeyMaterialFingerprint || "")
  ) {
    return {
      ok: false,
      reason: "mutation_security_context_active_key_material_drift",
    };
  }
  if (
    String(frozen.keyringMaterialFingerprint || "") !==
    String(now.keyringMaterialFingerprint || "")
  ) {
    return {
      ok: false,
      reason: "mutation_security_context_keyring_material_drift",
    };
  }
  if (
    frozen.configured &&
    (!frozen.activeKeyMaterialFingerprint || !now.activeKeyMaterialFingerprint)
  ) {
    return {
      ok: false,
      reason: "mutation_security_context_key_material_fingerprint_unavailable",
    };
  }
  if (
    String(frozen.checkpointTrustPinDigest || "") !==
    String(now.checkpointTrustPinDigest || "")
  ) {
    return {
      ok: false,
      reason: "mutation_security_context_checkpoint_pin_drift",
    };
  }
  if (
    String(frozen.evidenceTrustPinDigest || "") !==
    String(now.evidenceTrustPinDigest || "")
  ) {
    return {
      ok: false,
      reason: "mutation_security_context_evidence_pin_drift",
    };
  }
  // Never attach fingerprint values to the result (leakage surface).
  return { ok: true, reason: null };
}

/**
 * Whether a key id may be removed from the keyring (no retained audit refs).
 */
export async function assessIntegrityKeyRetirement({
  keyId,
  AuditModel,
  slotKey = "m81-canary",
} = {}) {
  const id = String(keyId || "").trim();
  if (!id) {
    return { ok: false, retireable: false, reason: "key_id_required", count: null };
  }
  if (!AuditModel) {
    return {
      ok: false,
      retireable: false,
      reason: "audit_model_required",
      count: null,
    };
  }

  let count = 0;
  if (typeof AuditModel.countDocuments === "function") {
    count = await AuditModel.countDocuments({
      slotKey,
      integrityKeyId: id,
    });
  } else if (Array.isArray(AuditModel.rows)) {
    count = AuditModel.rows.filter(
      (r) =>
        String(r.slotKey || "m81-canary") === String(slotKey) &&
        String(r.integrityKeyId || M81_AUDIT_LEGACY_KEY_ID) === id
    ).length;
  } else if (typeof AuditModel.find === "function") {
    let q = AuditModel.find({ slotKey, integrityKeyId: id });
    if (typeof q.lean === "function") q = q.lean();
    const rows = await q;
    count = Array.isArray(rows) ? rows.length : 0;
  }

  if (count > 0) {
    return {
      ok: false,
      retireable: false,
      reason: "key_still_referenced_by_audit_records",
      count,
      keyId: id,
    };
  }
  return { ok: true, retireable: true, reason: null, count: 0, keyId: id };
}

/** Stable ISO for dates; null stays null. */
function canonValue(v) {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "boolean") return v;
  return String(v);
}

/**
 * Canonical payload for digest.
 * D19 legacy: omit integrityKeyId. D20 versioned keys: include integrityKeyId.
 */
export function canonicalAuditIntegrityPayload(doc = {}, options = {}) {
  const meta = doc.meta && typeof doc.meta === "object" ? doc.meta : {};
  const includeKeyId =
    options.includeKeyId === true ||
    (!options.includeKeyId &&
      options.includeKeyId !== false &&
      !usesLegacyCanonicalization(doc.integrityKeyId));

  const payload = {
    operationId: canonValue(doc.operationId),
    action: canonValue(doc.action),
    outcome: canonValue(doc.outcome),
    reason: canonValue(doc.reason),
    actorAdminIdRedacted: canonValue(doc.actorAdminIdRedacted),
    applicationPhoneNumberId: canonValue(doc.applicationPhoneNumberId),
    ownerUserIdRedacted: canonValue(doc.ownerUserIdRedacted),
    e164Redacted: canonValue(doc.e164Redacted),
    evidenceFingerprint: canonValue(doc.evidenceFingerprint),
    fencingGeneration:
      doc.fencingGeneration == null ? null : Number(doc.fencingGeneration),
    ownerTokenRedacted: canonValue(doc.ownerTokenRedacted),
    slotKey: canonValue(doc.slotKey || "m81-canary"),
    statusAfter: canonValue(doc.statusAfter),
    leaseExpiresAt: canonValue(doc.leaseExpiresAt),
    authorizationSource: canonValue(meta.authorizationSource || null),
    integritySequence:
      doc.integritySequence == null ? null : Number(doc.integritySequence),
    prevRecordDigest: canonValue(doc.prevRecordDigest),
    integrityAlg: canonValue(doc.integrityAlg || M81_AUDIT_INTEGRITY_ALG),
    integrityMode: canonValue(doc.integrityMode),
  };

  if (includeKeyId) {
    payload.integrityKeyId = canonValue(doc.integrityKeyId);
  }
  return payload;
}

export function serializeCanonicalAuditPayload(payload) {
  return JSON.stringify(payload);
}

export function computeAuditRecordDigest(doc, key, options = {}) {
  const payload = canonicalAuditIntegrityPayload(doc, options);
  const serialized = serializeCanonicalAuditPayload(payload);
  return crypto.createHmac("sha256", key).update(serialized, "utf8").digest("hex");
}

/** Timing-safe hex digest compare; length mismatch → false (no throw). */
export function timingSafeEqualHex(a, b) {
  const left = String(a || "");
  const right = String(b || "");
  if (!left || !right || left.length !== right.length) return false;
  if (!/^[0-9a-fA-F]+$/.test(left) || !/^[0-9a-fA-F]+$/.test(right)) {
    return false;
  }
  try {
    return crypto.timingSafeEqual(
      Buffer.from(left, "hex"),
      Buffer.from(right, "hex")
    );
  } catch {
    return false;
  }
}

/**
 * Prepare integrity fields for a new audit insert.
 * Does not mutate historical records. Never trusts caller-supplied digests/key ids.
 */
export async function sealAuditRecordForInsert(
  entry,
  {
    AuditModel,
    session = null,
    env = process.env,
    slotKey = "m81-canary",
    // D31.1: when frozen mid-mutation, refuse active-key flip between attempts.
    mutationSecurityContext = null,
    // D31.2: in-TX seals must not silently fall back to a looser env read.
    requireMutationSecurityContext = false,
  } = {}
) {
  const mustHaveCtx =
    requireMutationSecurityContext || Boolean(session);
  const alive = assertActiveMutationSecurityContext();
  const alsCtx = alive.ok ? alive.security : getActiveMutationSecurityContext();
  // Expired handle: Node may still propagate store, but authority is gone.
  if (
    (mustHaveCtx || getMutationSecurityHandle()) &&
    getMutationSecurityHandle() &&
    !alive.ok
  ) {
    const err = new Error(alive.reason || "mutation_security_context_expired");
    err.code = "MUTATION_SECURITY_CONTEXT_DRIFT";
    err.reason = alive.reason || "mutation_security_context_expired";
    err.reRunMutationWork = false;
    throw err;
  }
  const frozenCtx = mutationSecurityContext || alsCtx;
  if (mustHaveCtx && !frozenCtx) {
    const err = new Error("mutation_security_context_missing");
    err.code = "MUTATION_SECURITY_CONTEXT_DRIFT";
    err.reason = "mutation_security_context_missing";
    err.reRunMutationWork = false;
    throw err;
  }
  if (frozenCtx) {
    const sec = assertMutationSecurityContextValid(frozenCtx, env);
    if (!sec.ok) {
      const err = new Error(sec.reason || "mutation_security_context_drift");
      err.code = "MUTATION_SECURITY_CONTEXT_DRIFT";
      err.reason = sec.reason;
      err.reRunMutationWork = false;
      throw err;
    }
    if (
      mutationSecurityContext &&
      alsCtx &&
      !securitySnapshotsCompatible(mutationSecurityContext, alsCtx)
    ) {
      const err = new Error("mutation_security_context_als_replaced");
      err.code = "MUTATION_SECURITY_CONTEXT_DRIFT";
      err.reason = "mutation_security_context_als_replaced";
      err.reRunMutationWork = false;
      throw err;
    }
  }
  const keyInfo = resolveAuditIntegrityKey(env);
  if (
    frozenCtx?.activeKeyId &&
    keyInfo.ok &&
    String(keyInfo.activeKeyId) !== String(frozenCtx.activeKeyId)
  ) {
    const err = new Error("mutation_security_context_active_key_drift");
    err.code = "MUTATION_SECURITY_CONTEXT_DRIFT";
    err.reason = "mutation_security_context_active_key_drift";
    err.reRunMutationWork = false;
    throw err;
  }
  // Same-ID material change vs frozen fingerprint (seal-time resolve).
  if (
    frozenCtx?.activeKeyMaterialFingerprint &&
    keyInfo.ok &&
    keyInfo.key
  ) {
    const nowFp = fingerprintAuditKeyMaterial(
      keyInfo.activeKeyId,
      keyInfo.key
    );
    if (nowFp !== frozenCtx.activeKeyMaterialFingerprint) {
      const err = new Error(
        "mutation_security_context_active_key_material_drift"
      );
      err.code = "MUTATION_SECURITY_CONTEXT_DRIFT";
      err.reason = "mutation_security_context_active_key_material_drift";
      err.reRunMutationWork = false;
      throw err;
    }
  }
  const sk = String(entry.slotKey || slotKey || "m81-canary");

  let prev = null;
  if (AuditModel && typeof AuditModel.findOne === "function") {
    let q = AuditModel.findOne({ slotKey: sk }).sort({
      integritySequence: -1,
      createdAt: -1,
    });
    if (session && typeof q.session === "function") q = q.session(session);
    if (typeof q.lean === "function") q = q.lean();
    prev = await q;
  }

  const integritySequence =
    prev && Number.isFinite(Number(prev.integritySequence))
      ? Number(prev.integritySequence) + 1
      : 1;
  const prevRecordDigest =
    prev && prev.recordDigest ? String(prev.recordDigest) : null;

  const integrityKeyId = keyInfo.ok ? keyInfo.activeKeyId : null;
  const includeKeyId = keyInfo.ok && !usesLegacyCanonicalization(integrityKeyId);

  const base = {
    ...entry,
    slotKey: sk,
    // Strip any caller-supplied integrity material.
    recordDigest: undefined,
    prevRecordDigest,
    integritySequence,
    integrityAlg: M81_AUDIT_INTEGRITY_ALG,
    integrityMode: keyInfo.ok
      ? M81_AUDIT_INTEGRITY_MODE.CONFIGURED
      : M81_AUDIT_INTEGRITY_MODE.UNCONFIGURED,
    integrityKeyId,
  };

  let recordDigest = null;
  if (keyInfo.ok) {
    recordDigest = computeAuditRecordDigest(base, keyInfo.key, {
      includeKeyId,
    });
  }

  return {
    doc: {
      ...base,
      recordDigest,
      prevRecordDigest,
      integritySequence,
      integrityAlg: M81_AUDIT_INTEGRITY_ALG,
      integrityMode: base.integrityMode,
      integrityKeyId: base.integrityKeyId,
    },
    keyConfigured: keyInfo.ok,
    keyReason: keyInfo.reason,
    integrityMode: base.integrityMode,
    activeKeyId: keyInfo.activeKeyId || null,
  };
}

/**
 * Verify a single record's digest against its recorded key id (not the active key).
 */
export function verifyAuditRecordDigest(doc, env = process.env) {
  const resolved = resolveVerificationKeyForRecord(doc, env);
  if (!resolved.ok) {
    return {
      ok: false,
      trusted: false,
      reason: resolved.reason,
      integrityConfigured: Boolean(resolved.keyring?.configured),
      keyId: resolved.keyId || null,
    };
  }
  if (!doc || !doc.recordDigest) {
    return {
      ok: false,
      trusted: false,
      reason: "audit_record_digest_missing",
      integrityConfigured: true,
      keyId: resolved.keyId,
    };
  }
  if (doc.integrityMode === M81_AUDIT_INTEGRITY_MODE.UNCONFIGURED) {
    return {
      ok: false,
      trusted: false,
      reason: "audit_record_written_unconfigured",
      integrityConfigured: true,
      keyId: resolved.keyId,
    };
  }

  const expected = computeAuditRecordDigest(doc, resolved.key, {
    includeKeyId: !resolved.useLegacyCanonicalization,
  });
  if (!timingSafeEqualHex(expected, String(doc.recordDigest))) {
    return {
      ok: false,
      trusted: false,
      reason: "audit_record_digest_mismatch",
      integrityConfigured: true,
      keyId: resolved.keyId,
    };
  }
  return {
    ok: true,
    trusted: true,
    reason: null,
    integrityConfigured: true,
    keyId: resolved.keyId,
  };
}

/**
 * Ensure tip collection has a unique slotKey index (idempotent).
 * Prevents duplicate tip docs under concurrent first-writers.
 *
 * Must NOT run inside an open multi-doc transaction (MongoDB rejects DDL
 * alongside transactional writers on the same client). Callers with a session
 * must ensure indexes before beginTransaction.
 *
 * Follow-up N3: refuse DDL against a foreign Db/Connection that is not bound
 * to the M8.1 model connection or the process mongoose.connection. Still not
 * process isolation — same shared credentials remain architectural residual.
 */
const tipIndexEnsured = new WeakMap();

/**
 * True when `candidate` is the same Mongo database authority as `anchor`
 * (mongoose Connection and/or native Db from that connection).
 */
export function isSameMongoDatabaseAuthority(candidate, anchor) {
  if (!candidate || !anchor) return false;
  if (candidate === anchor) return true;
  const anchorDb = anchor.db && typeof anchor.db.collection === "function" ? anchor.db : null;
  const candidateDb =
    candidate.db && typeof candidate.db.collection === "function" ? candidate.db : null;
  if (anchorDb && candidate === anchorDb) return true;
  if (candidateDb && candidateDb === anchor) return true;
  if (anchorDb && candidateDb && anchorDb === candidateDb) return true;
  try {
    const anchorClient =
      typeof anchor.getClient === "function"
        ? anchor.getClient()
        : anchor.client || null;
    const candidateClient =
      typeof candidate.getClient === "function"
        ? candidate.getClient()
        : candidate.client || null;
    if (anchorClient && candidateClient && anchorClient === candidateClient) {
      const anchorName =
        anchor.name ||
        anchor.databaseName ||
        anchorDb?.databaseName ||
        null;
      const candidateName =
        candidate.name ||
        candidate.databaseName ||
        candidateDb?.databaseName ||
        null;
      if (anchorName && candidateName && String(anchorName) === String(candidateName)) {
        return true;
      }
      // Native Db from same client often shares databaseName only.
      if (!anchorName || !candidateName) return true;
    }
  } catch {
    /* fail closed below */
  }
  return false;
}

export function assertTipIndexDatabaseAuthorized(
  db,
  { ReservationModel = null, AuditModel = null } = {}
) {
  if (!db || typeof db.collection !== "function") {
    return { ok: false, reason: "tip_db_unavailable" };
  }
  const anchors = [];
  if (ReservationModel?.db) anchors.push(ReservationModel.db);
  if (AuditModel?.db) anchors.push(AuditModel.db);
  if (mongoose?.connection) anchors.push(mongoose.connection);
  for (const anchor of anchors) {
    if (isSameMongoDatabaseAuthority(db, anchor)) {
      return { ok: true, reason: null };
    }
  }
  return { ok: false, reason: "tip_index_db_not_bound_to_m81_connection" };
}

export async function ensureAuditChainTipIndexes(
  db,
  { ReservationModel = null, AuditModel = null } = {}
) {
  const bound = assertTipIndexDatabaseAuthorized(db, {
    ReservationModel,
    AuditModel,
  });
  if (!bound.ok) return bound;
  const cached = tipIndexEnsured.get(db);
  if (cached) return cached;
  const pending = (async () => {
    await db.collection(AUDIT_CHAIN_TIP_COLLECTION).createIndex(
      { slotKey: 1 },
      { unique: true, name: "slotKey_1_unique" }
    );
    return { ok: true };
  })();
  tipIndexEnsured.set(db, pending);
  try {
    return await pending;
  } catch (err) {
    tipIndexEnsured.delete(db);
    throw err;
  }
}

/**
 * Advance the database-local audit chain tip after a successful audit insert.
 *
 * D25: tip advances are monotonic — a concurrent older writer must never
 * overwrite a newer tip (lost update). Tip already ahead is success with
 * advanced=false (not an error).
 */
/**
 * D32/D38: tip mutations must not bypass the mutation write gate.
 * D38: revalidate branded lease + db identity at the tip write boundary;
 * live Mongo tip advance requires an in-TX session; refuse foreign db/session.
 * Not process isolation — raw db.collection remains reachable same-process.
 */
function assertTipMutationWriteGate(
  session = null,
  { ReservationModel = null, AuditModel = null, db = null } = {}
) {
  const alive = assertActiveMutationSecurityContext();
  if (!alive.ok) {
    return {
      ok: false,
      reason: alive.reason || "mutation_security_context_als_missing",
    };
  }
  const handle = getMutationSecurityHandle();
  if (!handle || handle.status !== "active") {
    return {
      ok: false,
      reason: handle?.status
        ? `mutation_security_context_${handle.status}`
        : "mutation_security_context_als_missing",
    };
  }
  if (handle.session && session && handle.session !== session) {
    return { ok: false, reason: "mutation_write_session_mismatch" };
  }
  // Foreign session when handle bound a different session.
  if (handle.session && !session) {
    return { ok: false, reason: "mutation_write_session_required" };
  }
  if (!isBrandedMutationConnectionLease(handle.connectionLease)) {
    return { ok: false, reason: "tip_advance_authority_missing" };
  }
  // Live connection leases must tip-advance inside the TX session.
  if (
    handle.connectionLease.readyStateAtLease === 1 &&
    !session &&
    !ReservationModel?.__m81d2Injected
  ) {
    return { ok: false, reason: "tip_advance_session_required" };
  }
  const leaseOk = assertMutationConnectionLease(handle.connectionLease, {
    session,
    ReservationModel,
    OperationModel: null,
    AuditModel,
  });
  if (!leaseOk.ok) {
    return { ok: false, reason: leaseOk.reason || "mutation_connection_lease_drift" };
  }
  const tipDb = db || ReservationModel?.db || AuditModel?.db || null;
  const leaseDbName = handle.connectionLease.databaseName || null;
  const liveDbName =
    tipDb?.databaseName || tipDb?.name || tipDb?.dbName || null;
  if (
    leaseDbName &&
    liveDbName &&
    String(leaseDbName) !== String(liveDbName)
  ) {
    return { ok: false, reason: "tip_advance_database_mismatch" };
  }
  // Live tip collection path should run under TX write-scope (atomicity wrapper).
  if (
    !isServiceModelWriteScopeActiveLocal() &&
    !ReservationModel?.__m81d2Injected &&
    handle.connectionLease.readyStateAtLease === 1
  ) {
    return { ok: false, reason: "tip_advance_write_scope_required" };
  }
  return { ok: true, reason: null, handle };
}

/**
 * D38: private native tip collection writer — never exports the collection handle.
 * Callers must pass a gate-validated context; re-checks gate immediately before IO.
 */
async function nativeTipCollectionWrite(op, ctx) {
  const {
    db,
    session = null,
    ReservationModel = null,
    AuditModel = null,
  } = ctx || {};
  if (!db || typeof db.collection !== "function") {
    return { ok: false, reason: "tip_storage_unavailable" };
  }
  const gate = assertTipMutationWriteGate(session, {
    ReservationModel,
    AuditModel,
    db,
  });
  if (!gate.ok) {
    return { ok: false, reason: gate.reason, advanced: false };
  }
  const coll = db.collection(AUDIT_CHAIN_TIP_COLLECTION);
  const sessionOpt = session ? { session } : {};
  if (op.type === "updateOne") {
    const res = await coll.updateOne(op.filter, op.update, {
      ...sessionOpt,
      ...(op.options || {}),
    });
    return { ok: true, result: res };
  }
  if (op.type === "insertOne") {
    try {
      const res = await coll.insertOne(op.doc, sessionOpt);
      return { ok: true, result: res };
    } catch (err) {
      return { ok: false, error: err, reason: "tip_insert_failed" };
    }
  }
  if (op.type === "findOne") {
    const row = await coll.findOne(op.filter, sessionOpt);
    return { ok: true, row };
  }
  return { ok: false, reason: "tip_native_op_unsupported" };
}

export async function advanceAuditChainTip({
  ReservationModel,
  AuditModel = null,
  slotKey = "m81-canary",
  recordDigest,
  integritySequence,
  integrityKeyId = null,
  session = null,
} = {}) {
  if (!recordDigest || !Number.isFinite(Number(integritySequence))) {
    return { ok: false, reason: "tip_fields_required" };
  }
  const tipGate = assertTipMutationWriteGate(session, {
    ReservationModel,
    AuditModel,
    db: ReservationModel?.db || AuditModel?.db || null,
  });
  if (!tipGate.ok) {
    return { ok: false, reason: tipGate.reason, advanced: false };
  }
  const seq = Number(integritySequence);
  const tipFields = {
    auditChainTipDigest: String(recordDigest),
    auditChainTipSequence: seq,
    auditChainTipKeyId: integrityKeyId ? String(integrityKeyId) : null,
  };
  const tipDocSet = {
    tipDigest: tipFields.auditChainTipDigest,
    tipSequence: tipFields.auditChainTipSequence,
    tipKeyId: tipFields.auditChainTipKeyId,
    updatedAt: new Date(),
  };
  const tipCtx = {
    db: ReservationModel?.db || AuditModel?.db || null,
    session,
    ReservationModel,
    AuditModel,
  };

  if (ReservationModel?.__m81d2Injected) {
    if (typeof ReservationModel.updateOne !== "function") {
      return { ok: false, reason: "reservation_model_required" };
    }
    // Monotonic: only advance when missing or strictly behind.
    let tipQ = ReservationModel.findOne({ slotKey });
    if (tipQ && typeof tipQ.lean === "function") tipQ = tipQ.lean();
    const current = await tipQ;
    const curSeq =
      current?.auditChainTipSequence == null
        ? -1
        : Number(current.auditChainTipSequence);
    if (Number.isFinite(curSeq) && curSeq >= seq) {
      return {
        ok: true,
        storage: "injected_reservation_doc",
        advanced: false,
        tipSequence: curSeq,
      };
    }
    await ReservationModel.updateOne({ slotKey }, { $set: tipFields }, {});
    return {
      ok: true,
      storage: "injected_reservation_doc",
      advanced: true,
      tipSequence: seq,
    };
  }

  if (tipCtx.db && typeof tipCtx.db.collection === "function") {
    // Never DDL inside an open multi-doc TX — indexes must already exist.
    if (!session) {
      await ensureAuditChainTipIndexes(tipCtx.db, {
        ReservationModel,
        AuditModel,
      }).catch(() => {});
    }

    // 1) Conditional advance when tip exists and is behind (private native writer).
    const advanced = await nativeTipCollectionWrite(
      {
        type: "updateOne",
        filter: { slotKey, tipSequence: { $lt: seq } },
        update: { $set: tipDocSet },
      },
      tipCtx
    );
    if (!advanced.ok) {
      return { ok: false, reason: advanced.reason, advanced: false };
    }
    if (advanced.result?.matchedCount > 0) {
      return {
        ok: true,
        storage: "tip_collection",
        advanced: advanced.result.modifiedCount > 0,
        tipSequence: seq,
      };
    }

    // Tip already at/ahead of seq — never insert or regress.
    const observedWrap = await nativeTipCollectionWrite(
      { type: "findOne", filter: { slotKey } },
      tipCtx
    );
    if (!observedWrap.ok) {
      return { ok: false, reason: observedWrap.reason, advanced: false };
    }
    const observed = observedWrap.row;
    if (observed) {
      const observedSeq =
        observed.tipSequence == null ? null : Number(observed.tipSequence);
      if (observedSeq != null && observedSeq >= seq) {
        return {
          ok: true,
          storage: "tip_collection",
          advanced: false,
          tipSequence: observedSeq,
        };
      }
      const retryBehind = await nativeTipCollectionWrite(
        {
          type: "updateOne",
          filter: { slotKey, tipSequence: { $lt: seq } },
          update: { $set: tipDocSet },
        },
        tipCtx
      );
      if (!retryBehind.ok) {
        return { ok: false, reason: retryBehind.reason, advanced: false };
      }
      if (retryBehind.result?.matchedCount > 0) {
        return {
          ok: true,
          storage: "tip_collection",
          advanced: retryBehind.result.modifiedCount > 0,
          tipSequence: seq,
          convergedAfterConflict: true,
        };
      }
      const againWrap = await nativeTipCollectionWrite(
        { type: "findOne", filter: { slotKey } },
        tipCtx
      );
      const again = againWrap.row;
      const againSeq =
        again?.tipSequence == null ? null : Number(again.tipSequence);
      if (againSeq != null && againSeq >= seq) {
        return {
          ok: true,
          storage: "tip_collection",
          advanced: false,
          tipSequence: againSeq,
          convergedAfterConflict: true,
        };
      }
      return {
        ok: false,
        reason: "tip_advance_conflict",
        detail: "tip_exists_but_not_advanced",
      };
    }

    // 2) Tip missing — insert. Concurrent first-writers may E11000.
    const inserted = await nativeTipCollectionWrite(
      { type: "insertOne", doc: { slotKey, ...tipDocSet } },
      tipCtx
    );
    if (inserted.ok) {
      return {
        ok: true,
        storage: "tip_collection",
        advanced: true,
        tipSequence: seq,
        created: true,
      };
    }
    const err = inserted.error;
    const duplicate =
      err?.code === 11000 || /E11000/i.test(String(err?.message || ""));
    if (!duplicate) {
      if (err) throw err;
      return { ok: false, reason: inserted.reason || "tip_insert_failed" };
    }
    const retry = await nativeTipCollectionWrite(
      {
        type: "updateOne",
        filter: { slotKey, tipSequence: { $lt: seq } },
        update: { $set: tipDocSet },
      },
      tipCtx
    );
    if (retry.ok && retry.result?.matchedCount > 0) {
      return {
        ok: true,
        storage: "tip_collection",
        advanced: retry.result.modifiedCount > 0,
        tipSequence: seq,
        convergedAfterConflict: true,
      };
    }
    const existingWrap = await nativeTipCollectionWrite(
      { type: "findOne", filter: { slotKey } },
      tipCtx
    );
    const existing = existingWrap.row;
    const existingSeq =
      existing?.tipSequence == null ? null : Number(existing.tipSequence);
    if (existingSeq != null && existingSeq >= seq) {
      return {
        ok: true,
        storage: "tip_collection",
        advanced: false,
        tipSequence: existingSeq,
        convergedAfterConflict: true,
      };
    }
    return {
      ok: false,
      reason: "tip_advance_conflict",
      detail: String(err?.message || err).slice(0, 200),
    };
  }

  if (ReservationModel && typeof ReservationModel.updateOne === "function") {
    const opts = session ? { session } : {};
    // Conditional $lt advance — no read-then-write TOCTOU regress.
    const advanced = await ReservationModel.updateOne(
      {
        slotKey,
        $or: [
          { auditChainTipSequence: { $exists: false } },
          { auditChainTipSequence: null },
          { auditChainTipSequence: { $lt: seq } },
        ],
      },
      { $set: tipFields },
      opts
    );
    if (advanced.matchedCount > 0) {
      return {
        ok: true,
        storage: "reservation_doc_fallback",
        advanced: advanced.modifiedCount > 0,
        tipSequence: seq,
      };
    }
    const current = await ReservationModel.findOne({ slotKey })
      .select({ auditChainTipSequence: 1 })
      .lean();
    const curSeq =
      current?.auditChainTipSequence == null
        ? -1
        : Number(current.auditChainTipSequence);
    if (Number.isFinite(curSeq) && curSeq >= seq) {
      return {
        ok: true,
        storage: "reservation_doc_fallback",
        advanced: false,
        tipSequence: curSeq,
      };
    }
    return {
      ok: false,
      reason: "tip_advance_conflict",
      detail: "reservation_doc_tip_not_advanced",
    };
  }
  return { ok: false, reason: "tip_storage_unavailable" };
}

async function loadPersistedChainTip({
  ReservationModel,
  AuditModel,
  slotKey,
  chainTip,
}) {
  if (chainTip) return chainTip;

  if (ReservationModel?.__m81d2Injected && typeof ReservationModel.findOne === "function") {
    let tq = ReservationModel.findOne({ slotKey }).select({
      auditChainTipDigest: 1,
      auditChainTipSequence: 1,
      auditChainTipKeyId: 1,
    });
    if (typeof tq.lean === "function") tq = tq.lean();
    const slotTip = await tq;
    if (!slotTip) return null;
    return {
      digest: slotTip.auditChainTipDigest || null,
      sequence:
        slotTip.auditChainTipSequence == null
          ? null
          : Number(slotTip.auditChainTipSequence),
      keyId: slotTip.auditChainTipKeyId || null,
    };
  }

  const db = ReservationModel?.db || AuditModel?.db;
  if (db && typeof db.collection === "function") {
    const row = await db.collection(AUDIT_CHAIN_TIP_COLLECTION).findOne({ slotKey });
    if (row) {
      return {
        digest: row.tipDigest || null,
        sequence: row.tipSequence == null ? null : Number(row.tipSequence),
        keyId: row.tipKeyId || null,
      };
    }
  }

  if (ReservationModel && typeof ReservationModel.findOne === "function") {
    let tq = ReservationModel.findOne({ slotKey }).select({
      auditChainTipDigest: 1,
      auditChainTipSequence: 1,
      auditChainTipKeyId: 1,
    });
    if (typeof tq.lean === "function") tq = tq.lean();
    const slotTip = await tq;
    if (!slotTip) return null;
    return {
      digest: slotTip.auditChainTipDigest || null,
      sequence:
        slotTip.auditChainTipSequence == null
          ? null
          : Number(slotTip.auditChainTipSequence),
      keyId: slotTip.auditChainTipKeyId || null,
    };
  }
  return null;
}

/**
 * D40: read-only tip snapshot for checkpoint / verification callers.
 * Never returns a collection handle. Does not mutate tip state.
 * Native findOne remains reachable via mongoose.connection.db same-process —
 * this helper only removes accidental duplicate write-capable patterns from
 * checkpoint modules.
 */
export async function loadPersistedAuditChainTipReadOnly({
  ReservationModel = null,
  AuditModel = null,
  slotKey = "m81-canary",
  chainTip = null,
} = {}) {
  const tip = await loadPersistedChainTip({
    ReservationModel,
    AuditModel,
    slotKey,
    chainTip,
  });
  if (!tip) {
    return { sequence: null, digest: null, keyId: null, present: false };
  }
  return {
    sequence: tip.sequence ?? null,
    digest: tip.digest ?? null,
    keyId: tip.keyId ?? null,
    present:
      (tip.digest != null && String(tip.digest).length > 0) ||
      (tip.sequence != null && Number.isFinite(Number(tip.sequence))),
  };
}

/**
 * Read-only chain verification for a slot. Never mutates or repairs history.
 */
export async function verifyReservationAuditIntegrity({
  AuditModel,
  ReservationModel = null,
  slotKey = "m81-canary",
  env = process.env,
  limit = 10_000,
  chainTip = null,
} = {}) {
  const ring = resolveAuditIntegrityKeyring(env);
  const base = {
    ok: true,
    trusted: false,
    integrityConfigured: ring.configured === true && ring.ok === true,
    integrityMode:
      ring.configured && ring.ok
        ? M81_AUDIT_INTEGRITY_MODE.CONFIGURED
        : M81_AUDIT_INTEGRITY_MODE.UNCONFIGURED,
    keyReason: ring.reason,
    activeKeyId: ring.activeKeyId || null,
    slotKey,
    checked: 0,
    findings: [],
    keyIdsSeen: [],
    canaryExecutionAllowed: false,
    operationallyVerified: false,
    m81Status: "CRITICAL_OPEN",
    classification: "database_local_tamper_evidence",
    note: "Not independently anchored outside MongoDB. Privileged attackers with the keyring can forge chains.",
  };

  if (!AuditModel) {
    return {
      ...base,
      ok: false,
      reason: "audit_model_required",
      findings: ["audit_model_required"],
    };
  }

  // Hard keyring failures (duplicate ids, test-in-prod, malformed) → untrusted.
  if (ring.findings?.length && !ring.ok) {
    base.findings.push(...ring.findings);
  }

  let rows = [];
  if (typeof AuditModel.find === "function") {
    let q = AuditModel.find({ slotKey }).sort({
      integritySequence: 1,
      createdAt: 1,
    });
    if (typeof q.limit === "function") q = q.limit(limit);
    if (typeof q.lean === "function") q = q.lean();
    rows = await q;
  } else if (Array.isArray(AuditModel.rows)) {
    rows = [...AuditModel.rows]
      .filter((r) => String(r.slotKey || "m81-canary") === String(slotKey))
      .sort(
        (a, b) =>
          Number(a.integritySequence || 0) - Number(b.integritySequence || 0) ||
          new Date(a.createdAt || 0) - new Date(b.createdAt || 0)
      );
  }

  base.checked = rows.length;
  const seenOps = new Set();
  const keyIdsSeen = new Set();
  let prevDigest = null;
  let prevSeq = 0;

  async function loadChainTip() {
    return loadPersistedChainTip({
      ReservationModel,
      AuditModel,
      slotKey,
      chainTip,
    });
  }

  const canVerifyDigests = ring.ok === true;

  if (canVerifyDigests && rows.length === 0) {
    base.findings.push("audit_chain_empty");
    const tipEarly = await loadChainTip();
    if (
      tipEarly &&
      tipEarly.sequence != null &&
      Number(tipEarly.sequence) > 0
    ) {
      base.findings.push("audit_chain_tip_present_but_chain_empty");
    }
    base.trusted = false;
    base.ok = true;
    base.reason = "audit_chain_empty";
    return base;
  }

  for (const row of rows) {
    const opId = String(row.operationId || "");
    if (!opId) {
      base.findings.push("audit_missing_operation_id");
      continue;
    }
    if (seenOps.has(opId)) {
      base.findings.push(`duplicate_operation_id:${opId}`);
    }
    seenOps.add(opId);

    const seq = Number(row.integritySequence);
    if (!Number.isFinite(seq) || seq < 1) {
      base.findings.push(`invalid_integrity_sequence:${opId}`);
    } else if (prevSeq === 0 && seq !== 1) {
      base.findings.push(
        `integrity_sequence_gap_or_reorder:${opId}:expected_1_got_${seq}`
      );
    } else if (prevSeq > 0 && seq !== prevSeq + 1) {
      base.findings.push(
        `integrity_sequence_gap_or_reorder:${opId}:expected_${prevSeq + 1}_got_${seq}`
      );
    }
    if (Number.isFinite(seq) && seq >= 1) prevSeq = seq;

    const expectedPrev = prevDigest;
    const actualPrev =
      row.prevRecordDigest == null ? null : String(row.prevRecordDigest);
    if (expectedPrev !== actualPrev) {
      base.findings.push(`broken_prev_record_digest:${opId}`);
    }

    const kid = row.integrityKeyId
      ? String(row.integrityKeyId)
      : M81_AUDIT_LEGACY_KEY_ID;
    keyIdsSeen.add(kid);

    if (canVerifyDigests) {
      const one = verifyAuditRecordDigest(row, env);
      if (!one.ok) {
        base.findings.push(`${one.reason}:${opId}`);
      }
    } else if (row.recordDigest) {
      base.findings.push(`integrity_key_unavailable_with_digest:${opId}`);
    }

    prevDigest = row.recordDigest ? String(row.recordDigest) : null;
  }

  base.keyIdsSeen = [...keyIdsSeen];

  const tip = await loadChainTip();
  // D38: durable audit rows without a matching tip fail closed — never
  // silently trust a headless chain (do not reconstruct tip from records).
  if (rows.length > 0) {
    const tipPresent =
      tip &&
      ((tip.digest != null && String(tip.digest).length > 0) ||
        (tip.sequence != null && Number.isFinite(Number(tip.sequence))));
    if (!tipPresent) {
      base.findings.push("audit_chain_present_but_tip_missing");
    } else {
      const last = rows[rows.length - 1];
      const lastDigest = last.recordDigest ? String(last.recordDigest) : null;
      const lastSeq = Number(last.integritySequence);
      const lastKeyId = last.integrityKeyId
        ? String(last.integrityKeyId)
        : M81_AUDIT_LEGACY_KEY_ID;
      if (tip.digest && tip.digest !== lastDigest) {
        base.findings.push("audit_chain_tip_digest_mismatch");
      }
      if (
        tip.sequence != null &&
        Number.isFinite(Number(tip.sequence)) &&
        Number(tip.sequence) !== lastSeq
      ) {
        base.findings.push(
          `audit_chain_tip_sequence_mismatch:expected_${tip.sequence}_got_${lastSeq}`
        );
      }
      if (tip.keyId && String(tip.keyId) !== lastKeyId) {
        base.findings.push(
          `audit_chain_tip_key_id_mismatch:expected_${tip.keyId}_got_${lastKeyId}`
        );
      }
    }
  }

  if (!canVerifyDigests) {
    if (!base.findings.includes(ring.reason)) {
      base.findings.push(ring.reason || "audit_integrity_key_unconfigured");
    }
    base.trusted = false;
    base.ok = true;
    base.reason = ring.reason;
    return base;
  }

  if (base.findings.length) {
    base.trusted = false;
    base.ok = false;
    base.reason = "audit_integrity_verification_failed";
    return base;
  }

  base.trusted = true;
  base.ok = true;
  base.reason = null;
  return base;
}

/**
 * Classify integrity result for reconcile (fail-closed trusted status).
 */
/**
 * D38: tip collection name for disposable adversarial tests only — never a
 * write capability. Production callers get null.
 */
export function getM81AuditChainTipCollectionNameForTests() {
  if (!isDisposableReservationTestRuntime(process.env)) return null;
  return AUDIT_CHAIN_TIP_COLLECTION;
}

export function classifyAuditIntegrityForReconcile(integrityResult) {
  if (!integrityResult) {
    return {
      auditIntegrityTrusted: false,
      auditIntegrityStatus: "unavailable",
      auditIntegrityFindings: ["integrity_result_missing"],
    };
  }
  if (!integrityResult.integrityConfigured) {
    return {
      auditIntegrityTrusted: false,
      auditIntegrityStatus: "unconfigured",
      auditIntegrityFindings: integrityResult.findings || [
        integrityResult.keyReason || "audit_integrity_key_unconfigured",
      ],
    };
  }
  if (integrityResult.trusted === true && integrityResult.ok === true) {
    return {
      auditIntegrityTrusted: true,
      auditIntegrityStatus: "verified",
      auditIntegrityFindings: [],
      auditIntegrityActiveKeyId: integrityResult.activeKeyId || null,
      auditIntegrityKeyIdsSeen: integrityResult.keyIdsSeen || [],
    };
  }
  return {
    auditIntegrityTrusted: false,
    auditIntegrityStatus: "failed",
    auditIntegrityFindings: integrityResult.findings || [
      integrityResult.reason || "audit_integrity_verification_failed",
    ],
    auditIntegrityActiveKeyId: integrityResult.activeKeyId || null,
    auditIntegrityKeyIdsSeen: integrityResult.keyIdsSeen || [],
  };
}
