/**
 * M8.1-D2/D4/D16: Distributed canary reservation with Mongo fencing.
 *
 * Reuses the proven StripeInvoice activation-claim pattern:
 * atomic findOneAndUpdate + ownership token + stale reclaim rotates token.
 * Adds monotonic fencingGeneration and evidence-bound bindings.
 *
 * D4 time authority: on real Mongo, lease expiry / reclaim / renew / ownership
 * predicates use Mongo `$$NOW` (server time). Caller-supplied `now` is NOT an
 * authorization clock. Injected fake stores (unit tests) may use `now`.
 *
 * D16 atomicity: on real Mongo, slot + journal + mandatory audit commit inside
 * one multi-document transaction. Unsupported topologies fail closed — never
 * silently fall back to non-transactional multi-doc writes. Injected fake
 * stores keep in-process compensation for acquire audit failure only.
 *
 * Redis callWriteLock is NOT used — it falls back to in-process memory.
 * D1 in-memory tryClaimSingleCanarySlot is NOT authoritative.
 *
 * JIT is validation-only — never a reusable execution capability.
 * No canary executor. No Telnyx mutations. Fail closed on store errors.
 */

import crypto from "node:crypto";
import mongoose from "mongoose";
import M81CanaryReservation, {
  M81_CANARY_SLOT_KEY,
  M81_CANARY_PURPOSE,
} from "../models/M81CanaryReservation.js";
import M81CanaryReservationAudit from "../models/M81CanaryReservationAudit.js";
import M81CanaryReservationOperation, {
  M81_CANARY_OPERATION_TERMINAL,
} from "../models/M81CanaryReservationOperation.js";
import {
  assessProviderInventoryEvidence,
  buildCanaryEvidenceFingerprint,
  resolveInventoryMaxAgeMs,
} from "./m81CanaryGate.js";
import { evaluateCanaryEligibility } from "./m81ProviderDidInventory.js";
import { isInboundCallControlDeliveryEnabled } from "./inboundCallControlDeliveryService.js";
import {
  M81_RESERVATION_ATOMICITY_MODE,
  runServiceReservationMultiDocumentTransaction,
  classifyReservationAtomicityError,
  describeReservationAtomicitySupport,
  sessionOpts,
  isUnknownTransactionCommitResult,
  isTransientTransactionError,
  assessUncertainCommitFromDurableEvidence,
  createTransientTransactionErrorForTests,
  describeAuditPersistenceRetryOwnership,
} from "./m81CanaryReservationAtomicity.js";
import {
  authorizeReservationMutation,
  validateMutationActorReason as validateMutationActorReasonImpl,
  resolveReservationMutationAuthority,
  isReservationMutationAuthority,
  detectForgedActorFields,
  M81_CANARY_REASON_MAX_LEN as AUTH_REASON_MAX,
  M81_CANARY_ACTOR_MAX_LEN as AUTH_ACTOR_MAX,
  M81_RESERVATION_AUTHORITY_SOURCES,
  M81_CANARY_RESERVATION_ADMIN_ROLE,
  M81_RESERVATION_INTERNAL_SERVICE_IDENTITIES,
  isDisposableReservationTestRuntime,
  validateMutationReason,
} from "./m81CanaryReservationMutationAuthority.js";
import {
  sealReservationMutationAuthority,
  M81_RESERVATION_AUTHORITY_SOURCES as AUTH_SOURCES,
} from "./m81CanaryReservationMutationAuthority.seal.js";
import {
  mintReservationDeploymentBinding,
  assertReservationDeploymentIdentityValid,
} from "./m81CanaryReservationDeploymentIdentity.js";
import {
  sealAuditRecordForInsert,
  advanceAuditChainTip,
  ensureAuditChainTipIndexes,
  verifyReservationAuditIntegrity,
  classifyAuditIntegrityForReconcile,
  resolveAuditIntegrityKey,
  resolveAuditIntegrityKeyring,
  describeAuditIntegrityKeyringRedacted,
  assessIntegrityKeyRetirement,
  getActiveMutationSecurityContext,
  freezeMutationOperationIdentity,
  M81_AUDIT_INTEGRITY_MODE,
  M81_AUDIT_LEGACY_KEY_ID,
} from "./m81CanaryReservationAuditIntegrity.js";
import { runWithM81ServiceModelWriteScopeAsync } from "./m81CanaryReservationModelWriteGuard.js";

export {
  verifyReservationAuditIntegrity,
  classifyAuditIntegrityForReconcile,
  resolveAuditIntegrityKey,
  resolveAuditIntegrityKeyring,
  describeAuditIntegrityKeyringRedacted,
  assessIntegrityKeyRetirement,
  M81_AUDIT_INTEGRITY_MODE,
  M81_AUDIT_LEGACY_KEY_ID,
  // D32.1: advanceAuditChainTip is intentionally NOT re-exported — import from
  // m81CanaryReservationAuditIntegrity.js only (fail-closed tip gate).
} from "./m81CanaryReservationAuditIntegrity.js";

export {
  buildAuditCheckpointCandidate,
  signAuditCheckpointForTests,
  verifyAuditCheckpointEnvelope,
  compareAuditCheckpointToLocalChain,
  assessCheckpointMonotonicity,
  generateEphemeralCheckpointTestKeyPair,
  redactCheckpointEnvelope,
  M81_AUDIT_CHECKPOINT_SCHEMA_VERSION,
  M81_AUDIT_CHECKPOINT_COMPARE,
  M81_AUDIT_CHECKPOINT_EXIT,
} from "./m81CanaryReservationAuditCheckpoint.js";

/**
 * D18.2: Module-private JIT invalidate authority.
 * Not exported. Not reachable via enableInternal* bootstrap (removed).
 * Fixed actor m81-jit-revalidate; allowedActions = ["invalidate"] only.
 */
const M81_JIT_SERVICE_IDENTITY = "m81-jit-revalidate";

function mintJitInvalidateAuthorityForWorkflow(reason) {
  const why = validateMutationReason(reason);
  if (!why.ok) {
    return { ok: false, authority: null, reason: why.reason };
  }
  if (why.reason !== "jit_evidence_fingerprint_changed") {
    // Only the documented JIT invalidation reason may mint here.
    return {
      ok: false,
      authority: null,
      reason: "jit_authority_reason_not_permitted",
    };
  }
  // D31: JIT invalidate authority is also bound to deployment/DB identity.
  const deploy = mintReservationDeploymentBinding();
  if (!deploy.ok) {
    return {
      ok: false,
      authority: null,
      reason: deploy.reason || "deployment_binding_failed",
    };
  }
  const authority = sealReservationMutationAuthority({
    actorAdminId: M81_JIT_SERVICE_IDENTITY,
    authorizationSource: AUTH_SOURCES.INTERNAL_SERVICE,
    permission: "internal_service",
    serviceIdentity: M81_JIT_SERVICE_IDENTITY,
    allowedActions: ["invalidate"],
    deploymentBinding: deploy.binding,
  });
  return {
    ok: true,
    authority,
    actorAdminId: M81_JIT_SERVICE_IDENTITY,
    reason: why.reason,
    authorizationSource: AUTH_SOURCES.INTERNAL_SERVICE,
    allowedActions: ["invalidate"],
  };
}

export {
  describeReservationAtomicitySupport,
  M81_RESERVATION_ATOMICITY_MODE,
  M81_RESERVATION_TRANSACTION_OPTIONS,
  M81_RESERVATION_APP_TX_RETRY_MAX,
  assessUncertainCommitFromDurableEvidence,
  classifyReservationTransactionRetrySemantics,
  createTransientTransactionErrorForTests,
  describeAuditPersistenceRetryOwnership,
} from "./m81CanaryReservationAtomicity.js";

// D18.1: resolve/authorize/constants only — NO channel mint re-exports.
export {
  authorizeReservationMutation,
  resolveReservationMutationAuthority,
  isReservationMutationAuthority,
  detectForgedActorFields,
  M81_RESERVATION_AUTHORITY_SOURCES,
  M81_CANARY_RESERVATION_ADMIN_ROLE,
  M81_RESERVATION_INTERNAL_SERVICE_IDENTITIES,
  isDisposableReservationTestRuntime,
} from "./m81CanaryReservationMutationAuthority.js";

export const M81_CANARY_LEASE_MS_DEFAULT = 5 * 60 * 1000; // 5m
export const M81_CANARY_LEASE_MS_MIN = 30 * 1000;
export const M81_CANARY_LEASE_MS_MAX = 30 * 60 * 1000; // 30m
export const M81_CANARY_MAX_LIFETIME_MS_DEFAULT = 2 * 60 * 60 * 1000; // 2h
export const M81_CANARY_MAX_LIFETIME_MS_MIN = 5 * 60 * 1000;
export const M81_CANARY_MAX_LIFETIME_MS_MAX = 8 * 60 * 60 * 1000; // 8h
/**
 * Clock skew is NOT a lease-extension grace.
 * On real Mongo, ownership uses $$NOW — caller skew cannot steal/extend leases.
 * Skew bound still rejects absurd injected clocks for fake-store / evidence paths.
 */
export const M81_CANARY_CLOCK_SKEW_MS = 5 * 60 * 1000;

/** @returns {boolean} true when model is unit-test fake (application clock OK). */
function usesInjectedClock(ReservationModel) {
  return Boolean(ReservationModel?.__m81d2Injected);
}

function inlineMatchOp(row, filter = {}) {
  if (!row) return false;
  if (filter.operationId != null && !filter.operationId.$ne) {
    if (row.operationId !== filter.operationId) return false;
  }
  if (filter.requestFingerprint != null && row.requestFingerprint !== filter.requestFingerprint) {
    return false;
  }
  if (filter.status != null) {
    if (filter.status.$in) {
      if (!filter.status.$in.includes(row.status)) return false;
    } else if (filter.status.$nin) {
      if (filter.status.$nin.includes(row.status)) return false;
    } else if (row.status !== filter.status) {
      return false;
    }
  }
  if (filter.slotKey != null && row.slotKey !== filter.slotKey) return false;
  return true;
}

/** In-process operation journal for unit tests that inject ReservationModel only. */
function createInlineOperationModel() {
  const rows = [];
  return {
    __m81d2Injected: true,
    rows,
    findOne(filter = {}) {
      const run = () => rows.find((r) => inlineMatchOp(r, filter)) || null;
      const q = {
        lean() {
          return q;
        },
        select() {
          return q;
        },
        then(onFulfilled, onRejected) {
          return Promise.resolve()
            .then(() => (run() ? { ...run() } : null))
            .then(onFulfilled, onRejected);
        },
        catch(onRejected) {
          return Promise.resolve()
            .then(() => (run() ? { ...run() } : null))
            .catch(onRejected);
        },
      };
      return q;
    },
    async create(doc) {
      const payload = Array.isArray(doc) ? doc[0] : doc;
      if (rows.some((r) => r.operationId === payload.operationId)) {
        const err = new Error("E11000 duplicate key");
        err.code = 11000;
        throw err;
      }
      rows.push({ ...payload, createdAt: new Date(), updatedAt: new Date() });
      return { ...rows[rows.length - 1] };
    },
    async updateOne(filter, update, opts = {}) {
      let idx = rows.findIndex((r) => inlineMatchOp(r, filter));
      if (idx < 0 && opts.upsert && update.$set) {
        if (
          filter.operationId &&
          rows.some((r) => r.operationId === filter.operationId)
        ) {
          const err = new Error("E11000 duplicate key");
          err.code = 11000;
          throw err;
        }
        rows.push({
          ...(update.$setOnInsert || {}),
          ...update.$set,
          createdAt: new Date(),
        });
        return { acknowledged: true, matchedCount: 0, modifiedCount: 1 };
      }
      if (idx < 0) return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
      if (update.$set) {
        rows[idx] = {
          ...rows[idx],
          ...update.$set,
          ownerTokenCurrent:
            update.$set.ownerTokenCurrent === undefined
              ? rows[idx].ownerTokenCurrent
              : update.$set.ownerTokenCurrent,
        };
        if (update.$unset) {
          for (const k of Object.keys(update.$unset)) delete rows[idx][k];
        }
      }
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
    },
    async updateMany(filter, update) {
      let n = 0;
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i];
        if (filter.slotKey && r.slotKey !== filter.slotKey) continue;
        if (filter.status && r.status !== filter.status) continue;
        if (
          filter.operationId?.$ne &&
          r.operationId === filter.operationId.$ne
        ) {
          continue;
        }
        if (update.$set) {
          rows[i] = { ...r, ...update.$set };
          if (update.$set.ownerTokenCurrent === null) {
            rows[i].ownerTokenCurrent = null;
          }
          n += 1;
        }
        if (update.$unset) {
          for (const k of Object.keys(update.$unset)) delete rows[i][k];
        }
      }
      return { acknowledged: true, modifiedCount: n };
    },
  };
}

function resolveOperationModel(ReservationModel, OperationModel) {
  if (OperationModel && OperationModel !== M81CanaryReservationOperation) {
    return OperationModel;
  }
  if (usesInjectedClock(ReservationModel)) {
    if (!ReservationModel.__m81d6InlineOperations) {
      ReservationModel.__m81d6InlineOperations = createInlineOperationModel();
    }
    return ReservationModel.__m81d6InlineOperations;
  }
  return OperationModel || M81CanaryReservationOperation;
}

function redactId(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (s.length <= 8) return `${s.slice(0, 2)}…`;
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

function redactPhone(raw) {
  const s = String(raw || "");
  if (s.length < 6) return "***";
  return `${s.slice(0, 3)}…${s.slice(-2)}`;
}

export function redactOwnerToken(token) {
  const value = String(token || "");
  if (value.length <= 8) return "[redacted]";
  return `${value.slice(0, 8)}…`;
}

/** D9 shape bounds — re-exported from D18 authority module. */
export const M81_CANARY_REASON_MAX_LEN = AUTH_REASON_MAX;
export const M81_CANARY_ACTOR_MAX_LEN = AUTH_ACTOR_MAX;

/**
 * Validate mutation actor + reason *shape* only. Not authentication (D9/D18).
 * Prefer authorizeReservationMutation + sealed mutationAuthority for mutations.
 */
export function validateMutationActorReason(actorAdminId, reason) {
  return validateMutationActorReasonImpl(actorAdminId, reason);
}

/**
 * Canary execution is never enabled by reservation/JIT/flags in M8.1.
 * Inbound Call Control delivery is a separate product flag and does not authorize canary.
 */
export function isCanaryExecutionEnabled(_env = process.env) {
  return false;
}

function generateCanaryOwnerToken() {
  return crypto.randomBytes(32).toString("hex");
}

export function resolveCanaryLeaseMs(env = process.env) {
  const raw = env.M81_CANARY_RESERVATION_LEASE_MS;
  if (raw == null || String(raw).trim() === "") return M81_CANARY_LEASE_MS_DEFAULT;
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n)) return null;
  if (n < M81_CANARY_LEASE_MS_MIN || n > M81_CANARY_LEASE_MS_MAX) return null;
  return n;
}

export function resolveCanaryMaxLifetimeMs(env = process.env) {
  const raw = env.M81_CANARY_RESERVATION_MAX_LIFETIME_MS;
  if (raw == null || String(raw).trim() === "") return M81_CANARY_MAX_LIFETIME_MS_DEFAULT;
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n)) return null;
  if (n < M81_CANARY_MAX_LIFETIME_MS_MIN || n > M81_CANARY_MAX_LIFETIME_MS_MAX) return null;
  return n;
}

function parseNow(now) {
  if (now instanceof Date && Number.isFinite(now.getTime())) return now;
  const ms = Date.parse(String(now || ""));
  if (!Number.isFinite(ms)) return null;
  return new Date(ms);
}

function parseAllowSharedInbound(env) {
  const raw = String(env.TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND || "")
    .trim()
    .toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

/**
 * Normalize evidence binding for storage. Rejects DID/owner mutation under renew.
 */
export function buildReservationBinding(input = {}) {
  return {
    evidenceFingerprint: input.evidenceFingerprint
      ? String(input.evidenceFingerprint)
      : null,
    providerInventoryFetchedAt: input.providerInventoryFetchedAt
      ? String(input.providerInventoryFetchedAt)
      : null,
    providerAccountScope: input.providerAccountScope
      ? String(input.providerAccountScope)
      : null,
    e164: input.e164 ? String(input.e164) : null,
    providerPhoneNumberId: input.providerPhoneNumberId
      ? String(input.providerPhoneNumberId)
      : null,
    providerClassification: input.providerClassification
      ? String(input.providerClassification)
      : null,
    applicationPhoneNumberId: input.applicationPhoneNumberId
      ? String(input.applicationPhoneNumberId)
      : null,
    ownerUserId: input.ownerUserId ? String(input.ownerUserId) : null,
    ownerStatus: input.ownerStatus != null ? String(input.ownerStatus) : null,
    ownerVoiceEnabled:
      input.ownerVoiceEnabled == null ? null : Boolean(input.ownerVoiceEnabled),
    credentialId: input.credentialId ? String(input.credentialId) : null,
    credentialStatus: input.credentialStatus
      ? String(input.credentialStatus)
      : null,
    credentialConnectionId: input.credentialConnectionId
      ? String(input.credentialConnectionId)
      : null,
    inboundConnectionId: input.inboundConnectionId
      ? String(input.inboundConnectionId)
      : null,
    credentialConnectionEnvId: input.credentialConnectionEnvId
      ? String(input.credentialConnectionEnvId)
      : null,
    deliveryEnabled:
      input.deliveryEnabled == null ? null : Boolean(input.deliveryEnabled),
    sharedInboundBindAllowed:
      input.sharedInboundBindAllowed == null
        ? null
        : Boolean(input.sharedInboundBindAllowed),
  };
}

export function validateBindingForAcquire(binding) {
  const blockers = [];
  if (!binding?.evidenceFingerprint) blockers.push("evidence_fingerprint_required");
  if (!binding?.applicationPhoneNumberId) blockers.push("application_phone_number_id_required");
  if (!binding?.ownerUserId) blockers.push("owner_user_id_required");
  if (!binding?.e164) blockers.push("e164_required");
  if (!binding?.providerPhoneNumberId) blockers.push("provider_phone_number_id_required");
  if (!binding?.providerAccountScope) blockers.push("provider_account_scope_required");
  if (!binding?.providerInventoryFetchedAt) blockers.push("provider_inventory_timestamp_required");
  if (binding?.providerClassification !== "call_control") {
    blockers.push("provider_not_call_control");
  }
  if (binding?.credentialStatus !== "ready") blockers.push("credential_not_ready");
  if (binding?.ownerStatus !== "active") blockers.push("owner_not_active");
  if (binding?.ownerVoiceEnabled !== true) blockers.push("owner_voice_disabled");
  return blockers;
}

function publicReservationView(doc) {
  if (!doc) return null;
  // Prefer toJSON so schema transforms strip ownerToken even if present on the object.
  const o =
    typeof doc.toJSON === "function"
      ? doc.toJSON()
      : typeof doc.toObject === "function"
        ? doc.toObject()
        : { ...doc };
  delete o.ownerToken;
  const b = o.binding || {};
  // Explicit allow-list only — never spread raw binding (leaks e164/owner/credentialId).
  return {
    slotKey: o.slotKey,
    purpose: o.purpose,
    status: o.status,
    fencingGeneration: o.fencingGeneration,
    leaseExpiresAt: o.leaseExpiresAt || null,
    reservedAt: o.reservedAt || null,
    maxLifetimeExpiresAt: o.maxLifetimeExpiresAt || null,
    lastRenewedAt: o.lastRenewedAt || null,
    actorAdminIdRedacted: o.actorAdminIdRedacted || redactId(o.actorAdminId),
    binding: {
      e164Redacted: redactPhone(b.e164),
      ownerUserIdRedacted: redactId(b.ownerUserId),
      evidenceFingerprint: b.evidenceFingerprint || null,
      applicationPhoneNumberId: b.applicationPhoneNumberId || null,
      providerPhoneNumberId: b.providerPhoneNumberId
        ? redactId(b.providerPhoneNumberId)
        : null,
      providerClassification: b.providerClassification || null,
      providerAccountScope: b.providerAccountScope || null,
      providerInventoryFetchedAt: b.providerInventoryFetchedAt || null,
      credentialStatus: b.credentialStatus || null,
      credentialIdRedacted: b.credentialId ? redactId(b.credentialId) : null,
      credentialConnectionId: b.credentialConnectionId
        ? redactId(b.credentialConnectionId)
        : null,
      deliveryEnabled: b.deliveryEnabled,
      ownerStatus: b.ownerStatus || null,
      ownerVoiceEnabled: b.ownerVoiceEnabled,
    },
    ownerTokenRedacted: null,
    hasOwnerToken: false,
    lastSuccessfulOperationId: o.lastSuccessfulOperationId || null,
    lastSuccessfulAction: o.lastSuccessfulAction || null,
    m81Status: "CRITICAL_OPEN",
    canaryExecutionAllowed: false,
    notPermanentAuthorization: true,
  };
}

/** D26: classify unique-index collisions for audit append serialization. */
function isMongoDuplicateKeyError(err) {
  return (
    err?.code === 11000 ||
    /E11000|duplicate key/i.test(String(err?.message || ""))
  );
}

function isIntegritySequenceDuplicateKey(err) {
  if (!isMongoDuplicateKeyError(err)) return false;
  const hay = `${err?.message || ""} ${err?.detail || ""} ${JSON.stringify(err?.keyPattern || {})}`;
  return /integritySequence/i.test(hay);
}

function isOperationIdDuplicateKey(err) {
  if (!isMongoDuplicateKeyError(err)) return false;
  if (isIntegritySequenceDuplicateKey(err)) return false;
  const hay = `${err?.message || ""} ${err?.detail || ""} ${JSON.stringify(err?.keyPattern || {})}`;
  return /operationId/i.test(hay);
}

/**
 * D26/D27: integrity-sequence collisions inside a TX must trigger reseal.
 * Use a real MongoError+Transient label so mongodb@6 withTransaction retries;
 * runReservationMultiDocumentTransaction also app-retries if needed.
 */
function asTransientIntegritySequenceConflict(err) {
  const wrapped = createTransientTransactionErrorForTests(
    "integrity_sequence_conflict_retry_reseal",
    { code: 112, cause: err }
  );
  wrapped.detail = String(err?.message || err || "").slice(0, 200);
  wrapped.reason = "integrity_sequence_conflict";
  return wrapped;
}

/** Test-only: after seal, before insert — proves retry reseals chain state. */
let auditAppendAfterSealHookForTests = null;

export function installAuditAppendAfterSealHookForTests(hook) {
  // D29: refuse to arm process-global mutation hooks outside disposable runtime.
  if (!isDisposableReservationTestRuntime(process.env)) {
    return () => {};
  }
  const previous = auditAppendAfterSealHookForTests;
  auditAppendAfterSealHookForTests =
    typeof hook === "function" ? hook : null;
  return () => {
    auditAppendAfterSealHookForTests = previous;
  };
}

/**
 * D28 test-only: crash/fault barriers at mutation durability phases.
 * Phases: before_journal | after_journal | after_audit_insert | after_tip |
 *         after_mark_audit_written
 * Distinct from Mongo failover evidence — this is process-level simulation.
 */
let mutationPhaseFaultHookForTests = null;

export function installReservationMutationPhaseFaultHookForTests(hook) {
  if (!isDisposableReservationTestRuntime(process.env)) {
    return () => {};
  }
  const previous = mutationPhaseFaultHookForTests;
  mutationPhaseFaultHookForTests =
    typeof hook === "function" ? hook : null;
  return () => {
    mutationPhaseFaultHookForTests = previous;
  };
}

async function invokeMutationPhaseFault(phase, ctx = {}) {
  if (typeof mutationPhaseFaultHookForTests === "function") {
    await mutationPhaseFaultHookForTests({ phase, ...ctx });
  }
}

/**
 * Persist audit row + tip.
 *
 * Serialization (D26): prev max sequence read in seal (session-scoped in TX);
 * unique (slotKey, integritySequence) rejects competing N+1; losers reseal.
 *
 * D27 persistence boundary:
 * - Real Mongo without a session is upgraded to a dedicated multi-doc TX
 *   (record+tip atomic). Standalone non-TX insert+tip is not a durable path.
 * - Injected fake stores may append without a Mongo session.
 * - `recordInserted` without tip is never classified as durable success.
 *
 * @returns {Promise<{ ok: boolean, reason?: string }>}
 */
async function writeAudit(
  entry,
  {
    AuditModel = M81CanaryReservationAudit,
    ReservationModel = M81CanaryReservation,
    OperationModel = null,
    session = null,
    env = process.env,
    // D31.2: dedicated audit TX must inherit the same deployment binding.
    deploymentBinding = null,
    operationIdentity = null,
  } = {}
) {
  const injected = Boolean(ReservationModel?.__m81d2Injected);
  // D27: real Mongo requires TX for append — never leave record without tip.
  if (!session && !injected) {
    return writeAuditInDedicatedTransaction(entry, {
      AuditModel,
      ReservationModel,
      OperationModel,
      env,
      deploymentBinding,
      operationIdentity,
    });
  }
  // D32.1: injected sessionless appends still need an active ALS tip gate.
  // When called outside an existing mutation TX (e.g. independent denial),
  // enter the injected TX wrapper so tip cannot mutate without security context.
  if (!session && injected && !getActiveMutationSecurityContext()) {
    return runServiceReservationMultiDocumentTransaction({
      ReservationModel,
      OperationModel,
      AuditModel,
      injected: true,
      env,
      deploymentBinding,
      operationIdentity,
      work: async () =>
        writeAudit(entry, {
          AuditModel,
          ReservationModel,
          OperationModel,
          session: null,
          env,
          deploymentBinding,
          operationIdentity,
        }),
    });
  }

  const base = {
    operationId: entry.operationId || crypto.randomUUID(),
    action: entry.action,
    outcome: entry.outcome,
    reason: entry.reason ? String(entry.reason).slice(0, 300) : null,
    actorAdminIdRedacted: entry.actorAdminIdRedacted || null,
    applicationPhoneNumberId: entry.applicationPhoneNumberId || null,
    ownerUserIdRedacted: entry.ownerUserIdRedacted || null,
    e164Redacted: entry.e164Redacted || null,
    evidenceFingerprint: entry.evidenceFingerprint || null,
    fencingGeneration: entry.fencingGeneration ?? null,
    ownerTokenRedacted: entry.ownerTokenRedacted || null,
    slotKey: entry.slotKey || M81_CANARY_SLOT_KEY,
    statusAfter: entry.statusAfter || null,
    leaseExpiresAt: entry.leaseExpiresAt || null,
    meta: entry.meta || {},
  };

  // Retry on integritySequence unique collisions under concurrent inserts
  // (success path races with concurrent acquire_denied / compensate audits).
  // D25: tip advance failures are not swallowed — fail closed.
  const maxAttempts = 32;
  const tipMaxAttempts = 8;
  const appendOnce = async () => {
    const sealed = await sealAuditRecordForInsert(base, {
      AuditModel,
      session,
      env,
      slotKey: base.slotKey,
      // D31.2: TX-bound append must not fall back to looser env-only seal.
      requireMutationSecurityContext: Boolean(session),
    });
    if (typeof auditAppendAfterSealHookForTests === "function") {
      await auditAppendAfterSealHookForTests({
        sealed,
        session,
        operationId: base.operationId,
        integritySequence: sealed.doc?.integritySequence ?? null,
        prevRecordDigest: sealed.doc?.prevRecordDigest ?? null,
      });
    }
    // sessionOpts re-validates ALS/lease/session at the write boundary (D31.3).
    await AuditModel.create([sealed.doc], sessionOpts(session));

    const needsTip =
      sealed.doc?.integritySequence != null &&
      (sealed.doc?.recordDigest != null || !sealed.keyConfigured);
    let tipResult = { ok: true, advanced: false, skipped: !needsTip };
    if (needsTip) {
      const digest =
        sealed.doc.recordDigest != null
          ? sealed.doc.recordDigest
          : `unconfigured:${sealed.doc.integritySequence}`;
      let tipErr = null;
      for (let tipAttempt = 1; tipAttempt <= tipMaxAttempts; tipAttempt += 1) {
        try {
          tipResult = await advanceAuditChainTip({
            ReservationModel,
            AuditModel,
            slotKey: base.slotKey,
            recordDigest: digest,
            integritySequence: sealed.doc.integritySequence,
            integrityKeyId: sealed.doc.integrityKeyId || null,
            session,
          });
          if (tipResult?.ok) break;
          tipErr = new Error(tipResult?.reason || "tip_advance_failed");
          tipErr.code = "TIP_ADVANCE_FAILED";
          tipErr.detail = tipResult?.detail || null;
        } catch (err) {
          tipErr = err;
          const transient =
            err?.code === 112 ||
            isTransientTransactionError(err) ||
            /WriteConflict|tip_advance_conflict/i.test(String(err?.message || ""));
          if (session || !transient || tipAttempt >= tipMaxAttempts) {
            throw err;
          }
          await new Promise((r) => setImmediate(r));
          continue;
        }
        if (session) {
          // Inside mutation TX: tip failure aborts the whole TX.
          const abort = new Error(
            tipResult?.reason || tipErr?.message || "audit_tip_advance_failed"
          );
          abort.code = "AUDIT_TIP_ADVANCE_FAILED";
          abort.detail = tipResult?.detail || tipErr?.detail || null;
          throw abort;
        }
        if (tipAttempt >= tipMaxAttempts) break;
        await new Promise((r) => setImmediate(r));
      }
      if (!tipResult?.ok) {
        if (session) {
          const abort = new Error(
            tipResult?.reason || tipErr?.message || "audit_tip_advance_failed"
          );
          abort.code = "AUDIT_TIP_ADVANCE_FAILED";
          throw abort;
        }
        // Injected/non-TX only: never treat partial append as durable success.
        return {
          ok: false,
          reason: "audit_tip_advance_failed",
          detail: String(
            tipResult?.detail || tipErr?.message || tipResult?.reason || ""
          ).slice(0, 200),
          recordInserted: true,
          auditDurable: false,
          durability: "incomplete_record_without_tip",
          integritySequence: sealed.doc?.integritySequence ?? null,
          recordDigest: sealed.doc?.recordDigest ?? null,
        };
      }
    }
    return {
      ok: true,
      integrityMode: sealed.integrityMode,
      keyConfigured: sealed.keyConfigured,
      integritySequence: sealed.doc?.integritySequence ?? null,
      recordDigest: sealed.doc?.recordDigest ?? null,
      tipAdvanced: tipResult?.advanced === true,
      tipSequence: tipResult?.tipSequence ?? null,
      auditDurable: true,
      durability: "record_and_tip",
    };
  };

  // Injected fake stores may serialize seal+create to avoid thundering-herd
  // TOCTOU that real Mongo resolves via unique index + retry below.
  if (typeof AuditModel?.__m81RunExclusiveAppend === "function") {
    try {
      return await AuditModel.__m81RunExclusiveAppend(appendOnce);
    } catch (err) {
      const code = err?.code;
      const msg = String(err?.message || err || "");
      return {
        ok: false,
        reason:
          code === 11000 ? "audit_duplicate_operation_id" : "audit_write_failed",
        detail: msg.slice(0, 200),
      };
    }
  }

  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await appendOnce();
    } catch (err) {
      lastErr = err;
      const code = err?.code;
      const msg = String(err?.message || err || "");
      // Inside a multi-doc TX, rethrow so the driver aborts/retries the callback.
      // D26: integritySequence E11000 → TransientTransactionError (reseal on retry).
      // operationId E11000 → terminal AUDIT_DUPLICATE_OPERATION_ID.
      if (session) {
        if (
          code === "AUDIT_WRITE_FAILED" ||
          code === "AUDIT_TIP_ADVANCE_FAILED" ||
          code === "AUDIT_DUPLICATE_OPERATION_ID"
        ) {
          throw err;
        }
        if (isIntegritySequenceDuplicateKey(err)) {
          throw asTransientIntegritySequenceConflict(err);
        }
        if (isOperationIdDuplicateKey(err)) {
          const wrapped = new Error("audit_duplicate_operation_id");
          wrapped.code = "AUDIT_DUPLICATE_OPERATION_ID";
          wrapped.detail = msg.slice(0, 200);
          wrapped.cause = err;
          throw wrapped;
        }
        const transient =
          code === 112 ||
          isTransientTransactionError(err) ||
          /WriteConflict|TransientTransactionError/i.test(msg);
        if (transient) throw err;
        const wrapped = new Error(
          isMongoDuplicateKeyError(err)
            ? "audit_duplicate_operation_id"
            : "audit_write_failed"
        );
        wrapped.code = isMongoDuplicateKeyError(err)
          ? "AUDIT_DUPLICATE_OPERATION_ID"
          : "AUDIT_WRITE_FAILED";
        wrapped.detail = msg.slice(0, 200);
        wrapped.cause = err;
        throw wrapped;
      }
      const seqCollision = isIntegritySequenceDuplicateKey(err);
      const writeConflict =
        code === 112 ||
        isTransientTransactionError(err) ||
        /WriteConflict/i.test(msg);
      if ((seqCollision || writeConflict) && attempt < maxAttempts) {
        await new Promise((resolve) => setImmediate(resolve));
        continue;
      }
      return {
        ok: false,
        reason: isOperationIdDuplicateKey(err)
          ? "audit_duplicate_operation_id"
          : code === "AUDIT_TIP_ADVANCE_FAILED"
            ? "audit_tip_advance_failed"
            : seqCollision
              ? "audit_integrity_sequence_conflict"
              : "audit_write_failed",
        detail: msg.slice(0, 200),
      };
    }
  }
  return {
    ok: false,
    reason: "audit_write_failed",
    detail: String(lastErr?.message || lastErr || "").slice(0, 200),
  };
}

/**
 * D27: Real-Mongo audit append in a dedicated multi-doc TX (record+tip atomic).
 * Retry ownership lives in runReservationMultiDocumentTransaction (driver + app).
 */
async function writeAuditInDedicatedTransaction(
  entry,
  {
    AuditModel = M81CanaryReservationAudit,
    ReservationModel = M81CanaryReservation,
    OperationModel = null,
    env = process.env,
    deploymentBinding = null,
    operationIdentity = null,
  } = {}
) {
  const tipDb = ReservationModel?.db || AuditModel?.db;
  if (tipDb) {
    await ensureAuditChainTipIndexes(tipDb, {
      ReservationModel,
      AuditModel,
    }).catch(() => {});
  }
  const auditIdentity =
    operationIdentity ||
    freezeMutationOperationIdentity({
      actorAdminId:
        entry.meta?.actorAdminId ||
        entry.operationId ||
        "audit-append",
      authorizationSource:
        entry.meta?.authorizationSource || "audit_append_dedicated_tx",
      deploymentFingerprint: deploymentBinding?.fingerprint || null,
      operationId: entry.operationId || null,
      action: entry.action || null,
    });
  try {
    return await runServiceReservationMultiDocumentTransaction({
      ReservationModel,
      OperationModel,
      AuditModel,
      injected: false,
      env,
      deploymentBinding,
      operationIdentity: auditIdentity,
      work: async ({ session }) => {
        const result = await writeAudit(entry, {
          AuditModel,
          ReservationModel,
          session,
          env,
          deploymentBinding,
          operationIdentity: auditIdentity,
        });
        if (!result.ok) {
          const err = new Error(result.reason || "audit_write_failed");
          err.code =
            result.reason === "audit_duplicate_operation_id"
              ? "AUDIT_DUPLICATE_OPERATION_ID"
              : result.reason === "audit_integrity_sequence_conflict"
                ? "AUDIT_INTEGRITY_SEQUENCE_CONFLICT"
                : result.reason === "audit_tip_advance_failed"
                  ? "AUDIT_TIP_ADVANCE_FAILED"
                  : "AUDIT_WRITE_FAILED";
          err.detail = result.detail || null;
          err.auditResult = result;
          throw err;
        }
        return result;
      },
    });
  } catch (err) {
    if (err?.auditResult) return err.auditResult;
    if (err?.code === "AUDIT_DUPLICATE_OPERATION_ID") {
      return {
        ok: false,
        reason: "audit_duplicate_operation_id",
        detail: String(err?.detail || err?.message || "").slice(0, 200),
        auditDurable: false,
      };
    }
    const msg = String(err?.message || err || "");
    if (isOperationIdDuplicateKey(err)) {
      return {
        ok: false,
        reason: "audit_duplicate_operation_id",
        detail: String(err?.detail || msg).slice(0, 200),
        auditDurable: false,
      };
    }
    const c = classifyReservationStoreError(err);
    return {
      ok: false,
      reason:
        err?.code === "RETRY_EXHAUSTED" || err?.reason === "retry_exhausted"
          ? "retry_exhausted"
          : err?.code === "AUDIT_WRITE_FAILED" ||
              err?.code === "AUDIT_TIP_ADVANCE_FAILED"
            ? err.code === "AUDIT_TIP_ADVANCE_FAILED"
              ? "audit_tip_advance_failed"
              : "audit_write_failed"
            : c.indeterminate
              ? "audit_durability_indeterminate"
              : c.reason || "audit_write_failed",
      detail: c.detail || msg.slice(0, 200),
      indeterminate: Boolean(c.indeterminate),
      auditDurable: false,
      attempts: err?.attempts ?? c.attempts ?? null,
      appAttempts: err?.appAttempts ?? null,
    };
  }
}

/**
 * D25/D27: Independent denied-operation audits (no ownership mutation).
 * Real Mongo: dedicated TX via writeAudit session upgrade. Injected: in-process.
 */
async function writeIndependentDeniedAudit(
  entry,
  {
    AuditModel = M81CanaryReservationAudit,
    ReservationModel = M81CanaryReservation,
    OperationModel = null,
    env = process.env,
    deploymentBinding = null,
    actorAdminId = null,
    authorizationSource = null,
    operationIdentity = null,
  } = {}
) {
  const deniedIdentity =
    operationIdentity ||
    (actorAdminId
      ? freezeMutationOperationIdentity({
          actorAdminId,
          authorizationSource:
            authorizationSource || "independent_denied_audit",
          deploymentFingerprint: deploymentBinding?.fingerprint || null,
          operationId: entry.operationId || null,
          action: entry.action || null,
        })
      : freezeMutationOperationIdentity({
          actorAdminId: entry.operationId || "denied-audit",
          authorizationSource:
            authorizationSource || "independent_denied_audit",
          deploymentFingerprint: deploymentBinding?.fingerprint || null,
          operationId: entry.operationId || null,
          action: entry.action || null,
        }));
  return writeAudit(entry, {
    AuditModel,
    ReservationModel,
    OperationModel,
    env,
    session: null,
    deploymentBinding,
    operationIdentity: deniedIdentity,
  });
}

/** Reject caller clocks that are unreasonably ahead of local process time (injected/tests). */
function assertCallerNowSane(when, processNow = new Date()) {
  if (!(when instanceof Date) || !Number.isFinite(when.getTime())) {
    return { ok: false, reason: "invalid_now_timestamp" };
  }
  if (when.getTime() - processNow.getTime() > M81_CANARY_CLOCK_SKEW_MS) {
    return { ok: false, reason: "caller_now_future_skew" };
  }
  return { ok: true };
}

/**
 * Classify store failures. Timeouts/network → indeterminate (never treat as success).
 */
export function classifyReservationStoreError(err) {
  const atomic = classifyReservationAtomicityError(err);
  if (atomic) {
    return {
      reason: atomic.reason,
      indeterminate: Boolean(atomic.indeterminate),
      detail: atomic.detail || null,
      nonTransactionalFallback: atomic.nonTransactionalFallback,
      support: atomic.support || null,
      rolledBack: atomic.rolledBack || false,
      reRunMutationWork: atomic.reRunMutationWork === true,
    };
  }
  const msg = String(err?.message || err || "");
  const name = String(err?.name || "");
  const code = err?.code;
  // D24.1: slot ensure exhaustion fails closed — never invent ownership.
  if (
    code === "SLOT_ENSURE_EXHAUSTED" ||
    /reservation_slot_ensure_exhausted/i.test(msg)
  ) {
    return {
      reason: "reservation_slot_ensure_exhausted",
      indeterminate: false,
      detail: msg.slice(0, 200),
      attempts: err?.attempts ?? null,
    };
  }
  if (isUnknownTransactionCommitResult(err)) {
    return {
      reason: "reservation_transaction_commit_unknown",
      indeterminate: true,
      detail: msg.slice(0, 200),
    };
  }
  const uncertain =
    code === 50 ||
    code === 91 ||
    /timed?\s*out|timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EPIPE|network|not primary|Interrupted|socket|MongoNetwork|ServerSelection|PoolCleared/i.test(
      `${name} ${msg}`
    );
  // D35: programming defects (ReferenceError/TypeError) are not retryable store faults.
  if (
    name === "ReferenceError" ||
    name === "TypeError" ||
    name === "SyntaxError"
  ) {
    return {
      reason: "reservation_programming_error",
      indeterminate: false,
      detail: msg.slice(0, 200),
      programmingError: true,
    };
  }
  return {
    reason: uncertain ? "reservation_store_uncertain" : "reservation_store_error",
    indeterminate: uncertain,
    detail: msg.slice(0, 200),
  };
}

/** Claimable when free status OR reserved lease expired by Mongo $$NOW. */
function claimableFilterServerTime() {
  return {
    $or: [
      { status: { $in: ["available", "released", "invalidated", "expired"] } },
      {
        status: "reserved",
        $expr: {
          $or: [
            { $eq: [{ $ifNull: ["$leaseExpiresAt", null] }, null] },
            { $lte: ["$leaseExpiresAt", "$$NOW"] },
          ],
        },
      },
    ],
  };
}

/** Injected/unit-test claimable filter using provided Date. */
function claimableFilterInjected(now) {
  return {
    $or: [
      { status: { $in: ["available", "released", "invalidated", "expired"] } },
      { status: "reserved", leaseExpiresAt: { $lte: now } },
      { status: "reserved", leaseExpiresAt: null },
      { status: "reserved", leaseExpiresAt: { $exists: false } },
    ],
  };
}

function ownershipUnexpiredFilterServerTime(token, gen) {
  return {
    slotKey: M81_CANARY_SLOT_KEY,
    ownerToken: token,
    fencingGeneration: gen,
    status: "reserved",
    $expr: {
      $and: [
        { $gt: ["$leaseExpiresAt", "$$NOW"] },
        { $gt: ["$maxLifetimeExpiresAt", "$$NOW"] },
      ],
    },
  };
}

function ownershipUnexpiredFilterInjected(token, gen, when) {
  return {
    slotKey: M81_CANARY_SLOT_KEY,
    ownerToken: token,
    fencingGeneration: gen,
    status: "reserved",
    leaseExpiresAt: { $gt: when },
    maxLifetimeExpiresAt: { $gt: when },
  };
}

function acquireUpdatePipeline({
  token,
  leaseMs,
  maxLifeMs,
  adminId,
  binding,
  operationId,
  actionLabel,
  requestFingerprint = null,
}) {
  return [
    {
      $set: {
        status: "reserved",
        ownerToken: token,
        leaseExpiresAt: { $add: ["$$NOW", leaseMs] },
        maxLifetimeExpiresAt: { $add: ["$$NOW", maxLifeMs] },
        reservedAt: "$$NOW",
        lastRenewedAt: "$$NOW",
        releasedAt: null,
        invalidatedAt: null,
        invalidationReason: null,
        actorAdminId: adminId,
        actorAdminIdRedacted: redactId(adminId),
        binding: { $literal: binding },
        purpose: M81_CANARY_PURPOSE,
        lastError: null,
        lastSuccessfulOperationId: operationId,
        lastSuccessfulAction: actionLabel,
        lastSuccessfulRequestFingerprint: requestFingerprint || null,
        fencingGeneration: {
          $add: [{ $ifNull: ["$fencingGeneration", 0] }, 1],
        },
      },
    },
  ];
}

function renewUpdatePipeline(leaseMs, operationId, requestFingerprint = null) {
  return [
    {
      $set: {
        leaseExpiresAt: {
          $min: [{ $add: ["$$NOW", leaseMs] }, "$maxLifetimeExpiresAt"],
        },
        lastRenewedAt: "$$NOW",
        lastError: null,
        lastSuccessfulOperationId: operationId,
        lastSuccessfulAction: "renew",
        lastSuccessfulRequestFingerprint: requestFingerprint || null,
      },
    },
  ];
}

async function leanFindOne(
  Model,
  filter,
  {
    includeOwnerToken = false,
    session = null,
    readConcern = null,
  } = {}
) {
  let q = Model.findOne(filter);
  if (
    includeOwnerToken &&
    q &&
    typeof q.select === "function" &&
    Model === M81CanaryReservation
  ) {
    q = q.select("+ownerToken");
  }
  if (session && q && typeof q.session === "function") {
    q = q.session(session);
  }
  if (
    readConcern &&
    q &&
    typeof q.readConcern === "function" &&
    !session
  ) {
    // Majority probe outside TX — session inherits TX readConcern.
    q = q.readConcern(readConcern);
  }
  if (q && typeof q.lean === "function") {
    return q.lean();
  }
  return q;
}

/** Status/reconcile projection — never loads ownerToken. */
const SLOT_PUBLIC_PROJECTION = {
  slotKey: 1,
  purpose: 1,
  status: 1,
  fencingGeneration: 1,
  leaseExpiresAt: 1,
  reservedAt: 1,
  maxLifetimeExpiresAt: 1,
  lastRenewedAt: 1,
  releasedAt: 1,
  invalidatedAt: 1,
  invalidationReason: 1,
  actorAdminId: 1,
  actorAdminIdRedacted: 1,
  binding: 1,
  lastError: 1,
  lastSuccessfulOperationId: 1,
  lastSuccessfulAction: 1,
  createdAt: 1,
  updatedAt: 1,
};

export function hashOpaqueValue(raw) {
  return crypto.createHash("sha256").update(String(raw || "")).digest("hex");
}

/**
 * D36: classify slot lastSuccessfulRequestFingerprint for recovery trust.
 * Missing/null/empty/malformed are NOT wildcards — heal must refuse, not invent.
 * Valid fingerprints are sha256 hex from buildReservationRequestFingerprint.
 */
export function classifySlotRequestFingerprintProof(raw) {
  if (raw === undefined) {
    return {
      kind: "missing",
      trustworthy: false,
      reason: "slot_request_fingerprint_missing",
      value: null,
    };
  }
  if (raw === null) {
    return {
      kind: "null",
      trustworthy: false,
      reason: "slot_request_fingerprint_null",
      value: null,
    };
  }
  if (typeof raw !== "string") {
    return {
      kind: "malformed",
      trustworthy: false,
      reason: "slot_request_fingerprint_malformed",
      value: null,
    };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      kind: "empty",
      trustworthy: false,
      reason: "slot_request_fingerprint_empty",
      value: null,
    };
  }
  if (!/^[a-f0-9]{64}$/i.test(trimmed)) {
    return {
      kind: "malformed",
      trustworthy: false,
      reason: "slot_request_fingerprint_malformed",
      value: null,
    };
  }
  return {
    kind: "present",
    trustworthy: true,
    reason: null,
    value: trimmed.toLowerCase(),
  };
}

/**
 * D36: gate heal-from-slot against slot-stored fingerprint.
 * Never treat absent proof as match; never fabricate historical fingerprints.
 */
function assertHealRequestFingerprintAgainstSlot(slot, requestFingerprint) {
  const slotProof = classifySlotRequestFingerprintProof(
    slot?.lastSuccessfulRequestFingerprint
  );
  if (!slotProof.trustworthy) {
    return {
      ok: false,
      kind: "conflict",
      reason: "operation_id_conflict",
      detail: "slot_request_fingerprint_untrusted",
      slotFingerprintClass: slotProof.kind,
      note:
        "Legacy or incomplete slot proof — refuse heal; do not substitute caller fingerprint. Modernize only via authorized lifecycle mutation.",
      operatorReview: true,
    };
  }
  if (requestFingerprint == null || String(requestFingerprint).trim() === "") {
    return {
      ok: false,
      kind: "indeterminate",
      reason: "operation_slot_pointer_without_fingerprint",
      detail: "caller_request_fingerprint_missing",
      indeterminate: true,
      note: "Slot holds trustworthy fingerprint — provide matching request fingerprint; do not blind-retry.",
    };
  }
  if (String(slotProof.value) !== String(requestFingerprint).trim().toLowerCase()) {
    return {
      ok: false,
      kind: "conflict",
      reason: "operation_id_conflict",
      detail: "request_fingerprint_mismatch_slot",
      slotFingerprintClass: slotProof.kind,
    };
  }
  return { ok: true, slotProof };
}

/**
 * Immutable request identity for conflict detection (no raw owner tokens / E.164).
 */
export function buildReservationRequestFingerprint({
  action,
  actorAdminId,
  reason,
  binding,
  fencingGeneration = null,
  leaseMs = null,
  maxLifeMs = null,
  // D34: bind auth channel into idempotency identity (cross-source collision refuse).
  authorizationSource = null,
} = {}) {
  const body = {
    action: String(action || ""),
    actor: String(actorAdminId || ""),
    authorizationSource: authorizationSource
      ? String(authorizationSource)
      : null,
    reason: String(reason || "").slice(0, 300),
    evidenceFingerprint: binding?.evidenceFingerprint || null,
    applicationPhoneNumberId: binding?.applicationPhoneNumberId || null,
    providerPhoneNumberId: binding?.providerPhoneNumberId || null,
    providerAccountScope: binding?.providerAccountScope || null,
    fencingGeneration:
      fencingGeneration == null ? null : Number(fencingGeneration),
    leaseMs: leaseMs == null ? null : Number(leaseMs),
    maxLifeMs: maxLifeMs == null ? null : Number(maxLifeMs),
  };
  return hashOpaqueValue(JSON.stringify(body));
}

/** D34: immutable actor/deploy/op snapshot for TX ALS binding. */
function buildMutationOperationIdentityFromActor(
  actor,
  { operationId = null, requestFingerprint = null, action = null } = {}
) {
  return freezeMutationOperationIdentity({
    actorAdminId: actor?.adminId || actor?.actorAdminId,
    authorizationSource: actor?.authorizationSource || null,
    deploymentFingerprint: actor?.deploymentBinding?.fingerprint || null,
    operationId,
    requestFingerprint,
    action,
  });
}

/**
 * Allow-listed journal metadata for CLI/API — never token material or raw hashes.
 */
export function publicOperationView(op) {
  if (!op) return null;
  return {
    operationId: op.operationId,
    action: op.action,
    status: op.status,
    fencingGeneration: op.fencingGeneration,
    statusAfter: op.statusAfter || null,
    leaseExpiresAt: op.leaseExpiresAt || null,
    requestFingerprint: op.requestFingerprint || null,
    actorAdminIdRedacted: op.actorAdminIdRedacted || null,
    supersededByOperationId: op.supersededByOperationId || null,
    auditWritten: Boolean(op.auditWritten),
    currentOwnership: op.status === "committed_current",
    /** True when a hash exists and status is current — recovery still requires slot proof. */
    hasTokenHash: op.status === "committed_current" && Boolean(op.ownerTokenHash),
  };
}

function operationConflictError(detail, existing = null) {
  const err = new Error("operation_id_conflict");
  err.code = "OPERATION_ID_CONFLICT";
  err.detail = detail;
  err.existing = existing;
  return err;
}

/**
 * Mark other committed_current ops for this slot as superseded and clear secrets.
 * Terminal — cannot return to committed_current.
 */
async function supersedePriorOperations({
  slotKey = M81_CANARY_SLOT_KEY,
  exceptOperationId,
  supersededByOperationId,
  OperationModel = M81CanaryReservationOperation,
  session = null,
} = {}) {
  await OperationModel.updateMany(
    {
      slotKey,
      status: "committed_current",
      operationId: { $ne: exceptOperationId },
    },
    {
      $set: {
        status: "committed_superseded",
        supersededByOperationId,
        supersededAt: new Date(),
        ownerTokenCurrent: null,
      },
    },
    sessionOpts(session)
  );
}

/**
 * D7: Insert pending journal row before mutation (optional crash-window marker).
 * Never stores tokens. Fails closed on fingerprint conflict.
 */
async function beginPendingOperation({
  operationId,
  action,
  requestFingerprint,
  actorAdminId,
  reason,
  fencingGeneration = null,
  OperationModel = M81CanaryReservationOperation,
} = {}) {
  // D32: test-support helper — refuse outside disposable runtime; prefer ALS when present.
  if (!isDisposableReservationTestRuntime(process.env)) {
    const err = new Error("begin_pending_operation_not_permitted");
    err.code = "MUTATION_WRITE_BOUNDARY";
    err.reason = "begin_pending_operation_not_permitted";
    throw err;
  }
  const opId = String(operationId || "").trim();
  if (!opId || !requestFingerprint || !action) {
    throw new Error("pending_operation_requires_identity");
  }
  const existing = await leanFindOne(OperationModel, { operationId: opId });
  if (existing) {
    if (String(existing.requestFingerprint) !== String(requestFingerprint)) {
      throw operationConflictError("request_fingerprint_mismatch", existing);
    }
    if (String(existing.action) !== String(action)) {
      throw operationConflictError("action_mismatch", existing);
    }
    return existing;
  }
  const doc = {
    operationId: opId,
    slotKey: M81_CANARY_SLOT_KEY,
    action,
    status: "pending",
    requestFingerprint,
    actorAdminIdRedacted: redactId(actorAdminId),
    reason: reason ? String(reason).slice(0, 300) : null,
    fencingGeneration: fencingGeneration ?? null,
    ownerTokenHash: null,
    ownerTokenCurrent: null,
    statusAfter: null,
    auditWritten: false,
  };
  try {
    // D39: branded write-scope when inside service TX; disposable wipe for
    // fixture beginPending outside TX. Never authorize via globalThis depth.
    const writePending = async () => {
      if (typeof OperationModel.create === "function") {
        await OperationModel.create(doc);
      } else {
        await OperationModel.updateOne(
          { operationId: opId },
          { $set: doc, $setOnInsert: { createdAt: new Date() } },
          { upsert: true }
        );
      }
    };
    try {
      await runWithM81ServiceModelWriteScopeAsync(writePending);
    } catch (scopeErr) {
      if (scopeErr?.code !== "M81_WRITE_SCOPE_REFUSED") throw scopeErr;
      await writePending();
    }
  } catch (err) {
    if (err?.code === 11000 || /E11000/i.test(String(err?.message || ""))) {
      const again = await leanFindOne(OperationModel, { operationId: opId });
      if (
        again &&
        String(again.requestFingerprint) !== String(requestFingerprint)
      ) {
        throw operationConflictError("request_fingerprint_mismatch", again);
      }
      return again;
    }
    throw err;
  }
  return leanFindOne(OperationModel, { operationId: opId });
}

/**
 * Apply commit fields onto an existing non-terminal journal with matching identity.
 * Never resurrects superseded/denied/compensated. Never rewrites fingerprint/action.
 */
async function promoteOrRefreshCommittedJournal(
  existing,
  {
    operationId,
    action,
    requestFingerprint,
    actorAdminId,
    reason,
    fencingGeneration,
    ownerToken,
    statusAfter,
    leaseExpiresAt,
    maxLifetimeExpiresAt,
    binding,
    OperationModel,
    session = null,
  }
) {
  if (M81_CANARY_OPERATION_TERMINAL.includes(existing.status)) {
    return { journal: existing, resurrected: false, conflict: false };
  }
  if (String(existing.requestFingerprint) !== String(requestFingerprint)) {
    return { journal: existing, conflict: true, detail: "request_fingerprint_mismatch" };
  }
  if (existing.action && String(existing.action) !== String(action)) {
    return { journal: existing, conflict: true, detail: "action_mismatch" };
  }
  if (
    existing.fencingGeneration != null &&
    fencingGeneration != null &&
    Number(existing.fencingGeneration) !== Number(fencingGeneration) &&
    existing.status === "committed_current"
  ) {
    return { journal: existing, conflict: true, detail: "fencing_generation_mismatch" };
  }

  const tokenHash = ownerToken ? hashOpaqueValue(ownerToken) : existing.ownerTokenHash;
  const res = await OperationModel.updateOne(
    {
      operationId,
      requestFingerprint,
      status: { $in: ["pending", "committed_current"] },
    },
    {
      $set: {
        status: "committed_current",
        action,
        actorAdminIdRedacted:
          existing.actorAdminIdRedacted || redactId(actorAdminId),
        reason: reason ? String(reason).slice(0, 300) : existing.reason,
        fencingGeneration:
          fencingGeneration ?? existing.fencingGeneration ?? null,
        ownerTokenHash: tokenHash || null,
        ownerTokenCurrent: null,
        statusAfter: statusAfter || existing.statusAfter || null,
        leaseExpiresAt: leaseExpiresAt || existing.leaseExpiresAt || null,
        maxLifetimeExpiresAt:
          maxLifetimeExpiresAt || existing.maxLifetimeExpiresAt || null,
        bindingFingerprint: binding?.evidenceFingerprint
          ? hashOpaqueValue(binding.evidenceFingerprint)
          : existing.bindingFingerprint || null,
        applicationPhoneNumberId:
          binding?.applicationPhoneNumberId ||
          existing.applicationPhoneNumberId ||
          null,
      },
    },
    sessionOpts(session)
  );
  if (res?.matchedCount === 0 && res?.modifiedCount === 0) {
    const again = await leanFindOne(OperationModel, { operationId }, { session });
    if (again && M81_CANARY_OPERATION_TERMINAL.includes(again.status)) {
      return { journal: again, resurrected: false, conflict: false };
    }
  }
  return {
    journal: await leanFindOne(OperationModel, { operationId }, { session }),
    conflict: false,
  };
}

/**
 * Persist durable operation outcome with the slot mutation.
 * On real Mongo (D16) this runs inside the same multi-doc transaction as the
 * slot write + mandatory audit. D7: hash-only token material; immutable identity.
 */
async function recordCommittedOperation({
  operationId,
  action,
  requestFingerprint,
  actorAdminId,
  reason,
  fencingGeneration,
  ownerToken = null,
  statusAfter,
  leaseExpiresAt = null,
  maxLifetimeExpiresAt = null,
  binding = null,
  OperationModel = M81CanaryReservationOperation,
  session = null,
} = {}) {
  // D32.1 R1: journal promotion is not authorized merely because session is optional.
  // Require an active mutation ALS (TX wrapper) or an explicit session. Direct
  // sessionless calls outside mutation context fail closed.
  if (!session && !getActiveMutationSecurityContext()) {
    const err = new Error("journal_commit_requires_mutation_context");
    err.code = "MUTATION_WRITE_BOUNDARY";
    err.reason = "journal_commit_requires_mutation_context";
    throw err;
  }
  const opId = String(operationId || "").trim();
  if (!opId) throw new Error("operation_id_required");
  if (!requestFingerprint) throw new Error("request_fingerprint_required");

  const existing = await leanFindOne(OperationModel, { operationId: opId }, { session });
  if (existing) {
    const applied = await promoteOrRefreshCommittedJournal(existing, {
      operationId: opId,
      action,
      requestFingerprint,
      actorAdminId,
      reason,
      fencingGeneration,
      ownerToken,
      statusAfter,
      leaseExpiresAt,
      maxLifetimeExpiresAt,
      binding,
      OperationModel,
      session,
    });
    if (applied.conflict) {
      throw operationConflictError(applied.detail, applied.journal);
    }
    if (
      applied.journal &&
      !M81_CANARY_OPERATION_TERMINAL.includes(applied.journal.status)
    ) {
      await supersedePriorOperations({
        exceptOperationId: opId,
        supersededByOperationId: opId,
        OperationModel,
        session,
      });
    }
    return applied.journal;
  }

  const doc = {
    operationId: opId,
    slotKey: M81_CANARY_SLOT_KEY,
    action,
    status: "committed_current",
    requestFingerprint,
    actorAdminIdRedacted: redactId(actorAdminId),
    reason: reason ? String(reason).slice(0, 300) : null,
    fencingGeneration: fencingGeneration ?? null,
    ownerTokenHash: ownerToken ? hashOpaqueValue(ownerToken) : null,
    ownerTokenCurrent: null,
    statusAfter: statusAfter || null,
    leaseExpiresAt: leaseExpiresAt || null,
    maxLifetimeExpiresAt: maxLifetimeExpiresAt || null,
    bindingFingerprint: binding?.evidenceFingerprint
      ? hashOpaqueValue(binding.evidenceFingerprint)
      : null,
    applicationPhoneNumberId: binding?.applicationPhoneNumberId || null,
    supersededByOperationId: null,
    supersededAt: null,
    auditWritten: false,
  };

  try {
    if (typeof OperationModel.create === "function") {
      // Array form required for session-aware create.
      await OperationModel.create([doc], sessionOpts(session));
    } else {
      await OperationModel.updateOne(
        { operationId: opId },
        { $set: doc, $setOnInsert: { createdAt: new Date() } },
        { upsert: true, ...sessionOpts(session) }
      );
    }
  } catch (err) {
    if (err?.code === 11000 || /E11000/i.test(String(err?.message || ""))) {
      const again = await leanFindOne(OperationModel, { operationId: opId }, { session });
      if (!again) throw err;
      const applied = await promoteOrRefreshCommittedJournal(again, {
        operationId: opId,
        action,
        requestFingerprint,
        actorAdminId,
        reason,
        fencingGeneration,
        ownerToken,
        statusAfter,
        leaseExpiresAt,
        maxLifetimeExpiresAt,
        binding,
        OperationModel,
        session,
      });
      if (applied.conflict) {
        throw operationConflictError(applied.detail, applied.journal);
      }
      if (
        applied.journal &&
        !M81_CANARY_OPERATION_TERMINAL.includes(applied.journal.status)
      ) {
        await supersedePriorOperations({
          exceptOperationId: opId,
          supersededByOperationId: opId,
          OperationModel,
          session,
        });
      }
      return applied.journal;
    }
    throw err;
  }

  await supersedePriorOperations({
    exceptOperationId: opId,
    supersededByOperationId: opId,
    OperationModel,
    session,
  });

  return leanFindOne(OperationModel, { operationId: opId }, { session });
}

function isMutationSecurityBoundaryError(err) {
  const code = String(err?.code || "");
  const reason = String(err?.reason || err?.message || "");
  return (
    code === "MUTATION_SECURITY_CONTEXT_DRIFT" ||
    code === "MUTATION_WRITE_BOUNDARY" ||
    code === "MUTATION_CONNECTION_LEASE_DRIFT" ||
    /mutation_security_context|mutation_write_|mutation_connection_lease|mutation_session_/.test(
      reason
    )
  );
}

async function markOperationAuditWritten(
  operationId,
  { OperationModel = M81CanaryReservationOperation, session = null } = {}
) {
  const opId = String(operationId || "").trim();
  if (!opId) return;
  try {
    await OperationModel.updateOne(
      {
        operationId: opId,
        status: { $nin: M81_CANARY_OPERATION_TERMINAL },
      },
      { $set: { auditWritten: true } },
      sessionOpts(session)
    );
  } catch (err) {
    // D32: never swallow write-boundary / ALS refusals.
    if (isMutationSecurityBoundaryError(err)) throw err;
  }
}

async function markOperationCompensated(
  operationId,
  { OperationModel = M81CanaryReservationOperation, session = null } = {}
) {
  const opId = String(operationId || "").trim();
  if (!opId) return;
  try {
    await OperationModel.updateOne(
      {
        operationId: opId,
        status: { $in: ["pending", "committed_current"] },
      },
      {
        $set: {
          status: "compensated",
          ownerTokenCurrent: null,
          statusAfter: "invalidated",
        },
      },
      sessionOpts(session)
    );
  } catch (err) {
    if (isMutationSecurityBoundaryError(err)) throw err;
  }
}

/**
 * Recover ownership token only from authoritative slot when journal hash matches.
 * Never trusts audit rows, journal plaintext, or a newer owner's token.
 * Lease/max-lifetime dates on the loaded slot must still be in the future
 * (mutation paths use $$NOW; recovery uses the persisted expiry fields).
 */
function recoverTokenFromSlotProof(journal, slot, opId, { nowMs = Date.now() } = {}) {
  if (!journal || !slot) return null;
  if (journal.status !== "committed_current") return null;
  if (String(slot.lastSuccessfulOperationId || "") !== String(opId)) return null;
  if (Number(slot.fencingGeneration) !== Number(journal.fencingGeneration)) {
    return null;
  }
  if (slot.status !== "reserved" || !slot.ownerToken) return null;
  if (!journal.ownerTokenHash) return null;
  if (hashOpaqueValue(slot.ownerToken) !== String(journal.ownerTokenHash)) {
    return null;
  }
  const leaseMs = slot.leaseExpiresAt
    ? new Date(slot.leaseExpiresAt).getTime()
    : NaN;
  const maxMs = slot.maxLifetimeExpiresAt
    ? new Date(slot.maxLifetimeExpiresAt).getTime()
    : NaN;
  if (!Number.isFinite(leaseMs) || leaseMs <= nowMs) return null;
  if (!Number.isFinite(maxMs) || maxMs <= nowMs) return null;
  return String(slot.ownerToken);
}

/**
 * D8: Audit is historical evidence only — never ownership authority.
 */
function classifyAuditHistorical(audit, slot, opId, expectedOkActions) {
  if (!audit) return null;
  const slotMatchesOp =
    slot && String(slot.lastSuccessfulOperationId || "") === opId;
  if (audit.outcome === "ok" && expectedOkActions.includes(audit.action)) {
    if (!slotMatchesOp) {
      return {
        kind: "committed_superseded",
        reason: "operation_committed_superseded",
        audit,
        slot,
        currentOwnership: false,
        historicalEvidence: "audit_only",
      };
    }
    if (
      audit.fencingGeneration != null &&
      slot &&
      Number(audit.fencingGeneration) !== Number(slot.fencingGeneration)
    ) {
      return {
        kind: "committed_superseded",
        reason: "fencing_changed_since_operation",
        audit,
        slot,
        currentOwnership: false,
        historicalEvidence: "audit_generation_stale",
      };
    }
    // Slot pointer matches: fall through to slot-authority heal — do not return token here.
    return { kind: "audit_corroborates_slot", audit, slot };
  }
  return null;
}

/**
 * D6: Resolve idempotent replay using durable operation journal (+ audit/slot).
 * Historical success ≠ current ownership. Never return a newer owner's token.
 */
async function healJournalFromSlotProof({
  operationId,
  action,
  requestFingerprint,
  actorAdminId,
  reason,
  fencingGeneration,
  ownerToken,
  statusAfter,
  leaseExpiresAt,
  maxLifetimeExpiresAt,
  binding,
  OperationModel,
  ReservationModel,
  AuditModel,
  env = process.env,
  deploymentBinding = null,
} = {}) {
  // D32.1: journal heal/promote is a durable write — never sessionless outside TX.
  let deploy = deploymentBinding || null;
  if (!deploy) {
    const minted = mintReservationDeploymentBinding();
    deploy = minted.ok ? minted.binding : null;
  }
  return runServiceReservationMultiDocumentTransaction({
    ReservationModel,
    OperationModel,
    AuditModel,
    injected: Boolean(ReservationModel?.__m81d2Injected),
    env,
    deploymentBinding: deploy,
    operationIdentity: freezeMutationOperationIdentity({
      actorAdminId: actorAdminId || "journal-heal",
      authorizationSource: "heal_from_slot_proof",
      deploymentFingerprint: deploy?.fingerprint || null,
      operationId,
      requestFingerprint,
      action,
    }),
    work: async ({ session }) =>
      recordCommittedOperation({
        operationId,
        action,
        requestFingerprint,
        actorAdminId,
        reason,
        fencingGeneration,
        ownerToken,
        statusAfter,
        leaseExpiresAt,
        maxLifetimeExpiresAt,
        binding,
        OperationModel,
        session,
      }),
  });
}

async function resolveMutationIdempotency({
  operationId,
  expectedOkActions,
  expectedDeniedActions = [],
  requestFingerprint = null,
  ownerToken = null,
  fencingGeneration = null,
  ReservationModel = M81CanaryReservation,
  AuditModel = M81CanaryReservationAudit,
  OperationModel = M81CanaryReservationOperation,
  env = process.env,
  deploymentBinding = null,
} = {}) {
  const opId = String(operationId || "").trim();
  if (!opId) return { kind: "proceed" };

  let journal = null;
  let audit = null;
  let slot = null;
  try {
    journal = await leanFindOne(OperationModel, { operationId: opId });
    audit = await leanFindOne(AuditModel, { operationId: opId });
    slot = await leanFindOne(
      ReservationModel,
      { slotKey: M81_CANARY_SLOT_KEY },
      { includeOwnerToken: true }
    );
  } catch (err) {
    const c = classifyReservationStoreError(err);
    return {
      kind: "indeterminate",
      reason: c.reason,
      detail: c.detail,
      indeterminate: true,
    };
  }

  // D37: existing journal always requires trustworthy caller FP — never skip
  // comparison when caller FP is missing/null/empty/malformed (not a wildcard).
  if (journal) {
    const journalFpProof = classifySlotRequestFingerprintProof(
      journal.requestFingerprint
    );
    const callerFpProof = classifySlotRequestFingerprintProof(requestFingerprint);
    if (!callerFpProof.trustworthy) {
      return {
        kind: "conflict",
        reason: "operation_id_conflict",
        detail: "caller_request_fingerprint_untrusted",
        operatorReview: true,
        journal,
        audit,
        slot,
        currentOwnership: false,
        note: "Journal exists — provide matching request fingerprint; falsy FP is not a match.",
      };
    }
    if (!journalFpProof.trustworthy) {
      return {
        kind: "conflict",
        reason: "operation_id_conflict",
        detail: "journal_request_fingerprint_untrusted",
        operatorReview: true,
        journal,
        audit,
        slot,
        currentOwnership: false,
      };
    }
    if (String(journalFpProof.value) !== String(callerFpProof.value)) {
      return {
        kind: "conflict",
        reason: "operation_id_conflict",
        detail: "request_fingerprint_mismatch",
        journal,
        audit,
        slot,
      };
    }
  }

  if (journal) {
    if (!expectedOkActions.includes(journal.action) && journal.status !== "denied") {
      // deny-path journals use denied status with original intended action sometimes absent
      if (journal.status !== "denied") {
        return {
          kind: "conflict",
          reason: "operation_id_conflict",
          detail: "action_mismatch",
          journal,
          audit,
          slot,
        };
      }
    }

    if (journal.status === "denied") {
      return {
        kind: "replay_denied",
        reason: journal.reason || audit?.reason || "denied",
        journal,
        audit,
        slot,
      };
    }

    if (journal.status === "compensated") {
      return {
        kind: "committed_superseded",
        reason: "operation_compensated",
        journal,
        audit,
        slot,
        currentOwnership: false,
      };
    }

    if (journal.status === "committed_superseded") {
      return {
        kind: "committed_superseded",
        reason: "operation_committed_superseded",
        journal,
        audit,
        slot,
        currentOwnership: false,
      };
    }

    if (journal.status === "pending") {
      // Matching pending marker: allow the mutation to proceed (crash-window pre-insert).
      // If slot already committed this opId, promote journal and recover from slot proof.
      if (
        slot &&
        String(slot.lastSuccessfulOperationId || "") === opId &&
        slot.status === "reserved" &&
        slot.ownerToken
      ) {
        // D36: prefer durable journal FP; never invent. Slot FP required if journal FP absent.
        const journalFp = classifySlotRequestFingerprintProof(
          journal.requestFingerprint
        );
        const promoteFp = journalFp.trustworthy
          ? journalFp.value
          : requestFingerprint;
        const promoGate = assertHealRequestFingerprintAgainstSlot(
          {
            ...slot,
            // When journal already sealed a trustworthy FP, treat it as slot proof
            // for promote (journal was written before crash; slot may be pre-D36).
            lastSuccessfulRequestFingerprint: journalFp.trustworthy
              ? journalFp.value
              : slot.lastSuccessfulRequestFingerprint,
          },
          promoteFp
        );
        if (!promoGate.ok) {
          return {
            kind: promoGate.kind,
            reason: promoGate.reason,
            detail: promoGate.detail,
            indeterminate: promoGate.indeterminate === true,
            operatorReview: promoGate.operatorReview === true,
            slotFingerprintClass: promoGate.slotFingerprintClass || null,
            note: promoGate.note || null,
            journal,
            audit,
            slot,
            currentOwnership: false,
          };
        }
        if (
          requestFingerprint &&
          String(requestFingerprint).trim().toLowerCase() !==
            String(promoteFp).toLowerCase()
        ) {
          return {
            kind: "conflict",
            reason: "operation_id_conflict",
            detail: "request_fingerprint_mismatch",
            journal,
            audit,
            slot,
          };
        }
        try {
          await healJournalFromSlotProof({
            operationId: opId,
            action: journal.action,
            requestFingerprint: promoteFp,
            actorAdminId: slot.actorAdminId,
            reason: journal.reason || "pending_promote",
            fencingGeneration: slot.fencingGeneration,
            ownerToken: slot.ownerToken,
            statusAfter: "reserved",
            leaseExpiresAt: slot.leaseExpiresAt,
            maxLifetimeExpiresAt: slot.maxLifetimeExpiresAt,
            binding: slot.binding,
            OperationModel,
            ReservationModel,
            AuditModel,
            env,
            deploymentBinding,
          });
        } catch (promoErr) {
          if (promoErr?.code === "OPERATION_ID_CONFLICT") {
            return {
              kind: "conflict",
              reason: "operation_id_conflict",
              detail: promoErr.detail,
              journal: promoErr.existing || journal,
              audit,
              slot,
            };
          }
          const c = classifyReservationStoreError(promoErr);
          return {
            kind: "indeterminate",
            reason: c.reason || "pending_promote_failed",
            detail: c.detail,
            indeterminate: true,
            slot,
          };
        }
        const promoted = await leanFindOne(OperationModel, {
          operationId: opId,
        });
        return {
          kind: "replay_ok_pending_audit",
          journal: promoted,
          audit,
          slot,
          recoverableToken: recoverTokenFromSlotProof(promoted, slot, opId),
          currentOwnership: true,
          pendingPromoted: true,
        };
      }
      return {
        kind: "proceed",
        journal,
        audit,
        slot,
        pendingJournal: true,
      };
    }

    if (journal.status === "committed_current") {
      const slotMatches =
        slot &&
        String(slot.lastSuccessfulOperationId || "") === opId &&
        Number(slot.fencingGeneration) === Number(journal.fencingGeneration);

      // D7: recover from slot.ownerToken only when hash + pointer + gen match.
      const recoverableToken = recoverTokenFromSlotProof(journal, slot, opId);

      if (
        ownerToken != null &&
        recoverableToken != null &&
        String(ownerToken) !== String(recoverableToken)
      ) {
        return {
          kind: "conflict",
          reason: "operation_id_token_mismatch",
          journal,
          audit,
          slot,
        };
      }

      if (
        fencingGeneration != null &&
        Number(journal.fencingGeneration) !== Number(fencingGeneration)
      ) {
        return {
          kind: "committed_superseded",
          reason: "fencing_changed_since_operation",
          journal,
          audit,
          slot,
          currentOwnership: false,
        };
      }

      if (!slotMatches) {
        // Journal claims current but slot moved — never authorize from journal alone.
        return {
          kind: "committed_superseded",
          reason: "operation_committed_slot_diverged",
          journal,
          audit,
          slot,
          currentOwnership: false,
          journalSlotInconsistency: true,
        };
      }

      return {
        kind: audit?.outcome === "ok" || journal.auditWritten
          ? "replay_ok"
          : "replay_ok_pending_audit",
        journal,
        audit,
        slot,
        recoverableToken,
        currentOwnership: true,
      };
    }
  }

  // No journal: audit is historical only; slot pointer is the sole recovery authority.
  const slotMatchesOp =
    slot && String(slot.lastSuccessfulOperationId || "") === opId;

  if (audit) {
    if (
      audit.outcome === "denied" &&
      expectedDeniedActions.includes(audit.action)
    ) {
      return { kind: "replay_denied", audit, slot, reason: audit.reason || "denied" };
    }
    const hist = classifyAuditHistorical(
      audit,
      slot,
      opId,
      expectedOkActions
    );
    if (hist?.kind === "committed_superseded") {
      return hist;
    }
    if (hist?.kind === "audit_corroborates_slot") {
      // Fall through to slot-authority heal — never return token from audit alone.
    } else if (audit.outcome === "ok") {
      return {
        kind: "conflict",
        reason: "operation_id_conflict",
        detail: "audit_action_mismatch",
        audit,
        slot,
      };
    } else if (!slotMatchesOp) {
      return {
        kind: "conflict",
        reason: "operation_id_conflict",
        audit,
        slot,
      };
    }
  }

  if (slotMatchesOp) {
    // Crash window: slot mutation committed, journal not yet durable.
    // Heal journal FROM SLOT only when pointer still names this operationId.
    // Requires matching request fingerprint — never invent identity from audit.
    if (
      slot.status === "reserved" &&
      slot.ownerToken &&
      expectedOkActions.some((a) => a === "acquire" || a === "reclaim" || a === "renew")
    ) {
      // D36: missing/null/empty/malformed slot FP is fail-closed (not a wildcard).
      const healGate = assertHealRequestFingerprintAgainstSlot(
        slot,
        requestFingerprint
      );
      if (!healGate.ok) {
        return {
          kind: healGate.kind,
          reason: healGate.reason,
          detail: healGate.detail,
          indeterminate: healGate.indeterminate === true,
          operatorReview: healGate.operatorReview === true,
          slotFingerprintClass: healGate.slotFingerprintClass || null,
          note: healGate.note || null,
          slot,
          audit,
          currentOwnership: false,
        };
      }
      try {
        const healedAction = expectedOkActions.includes("renew")
          ? "renew"
          : Number(slot.fencingGeneration) === 1
            ? "acquire"
            : "reclaim";
        await healJournalFromSlotProof({
          operationId: opId,
          action: expectedOkActions.includes("renew") ? "renew" : healedAction,
          requestFingerprint: healGate.slotProof.value,
          actorAdminId: slot.actorAdminId,
          reason: "healed_after_crash",
          fencingGeneration: slot.fencingGeneration,
          ownerToken: slot.ownerToken,
          statusAfter: "reserved",
          leaseExpiresAt: slot.leaseExpiresAt,
          maxLifetimeExpiresAt: slot.maxLifetimeExpiresAt,
          binding: slot.binding,
          OperationModel,
          ReservationModel,
          AuditModel,
          env,
          deploymentBinding,
        });
        const healed = await leanFindOne(OperationModel, { operationId: opId });
        const recoverableToken = recoverTokenFromSlotProof(healed, slot, opId);
        if (!recoverableToken) {
          return {
            kind: "indeterminate",
            reason: "operation_token_unrecoverable_after_heal",
            indeterminate: true,
            journal: healed,
            audit,
            slot,
            currentOwnership: false,
          };
        }
        return {
          kind:
            audit?.outcome === "ok"
              ? "replay_ok"
              : "replay_ok_pending_audit",
          journal: healed,
          audit: audit || null,
          slot,
          recoverableToken,
          currentOwnership: true,
          healedFromSlotPointer: true,
        };
      } catch (healErr) {
        if (healErr?.code === "OPERATION_ID_CONFLICT") {
          return {
            kind: "conflict",
            reason: "operation_id_conflict",
            detail: healErr.detail,
            journal: healErr.existing || null,
            audit,
            slot,
          };
        }
        const c = classifyReservationStoreError(healErr);
        return {
          kind: "indeterminate",
          reason: c.reason || "operation_heal_failed",
          detail: c.detail,
          indeterminate: true,
          slot,
        };
      }
    }
    if (
      (slot.status === "released" || slot.status === "invalidated") &&
      expectedOkActions.includes(slot.status === "released" ? "release" : "invalidate")
    ) {
      // D36: terminal slot pointer still requires trustworthy FP match (no wildcard).
      const terminalGate = assertHealRequestFingerprintAgainstSlot(
        slot,
        requestFingerprint
      );
      if (!terminalGate.ok) {
        return {
          kind: terminalGate.kind,
          reason: terminalGate.reason,
          detail: terminalGate.detail,
          indeterminate: terminalGate.indeterminate === true,
          operatorReview: terminalGate.operatorReview === true,
          slotFingerprintClass: terminalGate.slotFingerprintClass || null,
          note: terminalGate.note || null,
          slot,
          audit,
          currentOwnership: false,
        };
      }
      return {
        kind: "replay_ok_pending_audit",
        journal: null,
        audit: audit || null,
        slot,
        recoverableToken: null,
        currentOwnership: false,
        historicalEvidence: "slot_terminal_pointer",
        healedFromSlotPointer: true,
      };
    }
    return {
      kind: "indeterminate",
      reason: "operation_slot_pointer_without_journal",
      indeterminate: true,
      slot,
      audit,
      currentOwnership: false,
    };
  }

  // Audit exists but slot does not name this op, and no journal — historical only.
  if (audit?.outcome === "ok") {
    return {
      kind: "committed_superseded",
      reason: "operation_committed_superseded",
      audit,
      slot,
      currentOwnership: false,
      historicalEvidence: "audit_only",
    };
  }

  return { kind: "proceed", slot };
}

/**
 * Ensure singleton reservation row exists.
 *
 * D24.1: read-first. Blind upserts of an existing singleton under concurrent
 * multi-doc transactions produce Transient WriteConflicts even when
 * `$setOnInsert` would be a no-op. Never invent success after exhausted retries.
 *
 * D32.1 field-level bootstrap invariant (pre-TX or in-TX):
 * - Write uses `$setOnInsert` ONLY — never `$set` / `$inc` / owner/lease/fence/audit.
 * - Insertable fields: slotKey, purpose, status="available", fencingGeneration=0,
 *   ownerToken=null, binding={}.
 * - If the row already exists, this function is a no-op read.
 * - Pre-TX ensure exists so majority claimability probes and tip index DDL can
 *   run without opening a multi-doc TX that would WriteConflict on catalog ops.
 * - Ownership/fencing/lease mutations remain exclusively in the claim TX.
 */
async function ensureCanaryReservationSlot({
  ReservationModel = M81CanaryReservation,
  slotKey = M81_CANARY_SLOT_KEY,
  session = null,
  deploymentBinding = null,
} = {}) {
  if (deploymentBinding) {
    const idOk = assertReservationDeploymentIdentityValid(deploymentBinding, {
      requireLiveReplicaSet: false,
    });
    if (!idOk.ok) {
      const err = new Error(idOk.reason || "deployment_binding_identity_drift");
      err.code = "DEPLOYMENT_IDENTITY_DRIFT";
      err.reason = idOk.reason;
      throw err;
    }
  }
  // Tip unique index must exist before any session-scoped audit/tip append.
  if (!session && ReservationModel?.db && !ReservationModel?.__m81d2Injected) {
    await ensureAuditChainTipIndexes(ReservationModel.db, {
      ReservationModel,
    }).catch(() => {});
  }
  const existing = await leanFindOne(ReservationModel, { slotKey }, { session });
  if (existing) {
    return { ok: true, created: false, existed: true };
  }

  const maxAttempts = 8;
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      // D39: safe bootstrap $setOnInsert is hook-authorized without write-scope
      // mint (pre-TX probe). When already inside branded TX write-scope, hooks
      // also accept via scope — either path is fine for this shape.
      await ReservationModel.updateOne(
        { slotKey },
        {
          $setOnInsert: {
            slotKey,
            purpose: M81_CANARY_PURPOSE,
            status: "available",
            fencingGeneration: 0,
            ownerToken: null,
            binding: {},
          },
        },
        { upsert: true, ...sessionOpts(session) }
      );
      return { ok: true, created: true, existed: false, attempts: attempt };
    } catch (err) {
      lastErr = err;
      const duplicate =
        err?.code === 11000 || /E11000/i.test(String(err?.message || ""));
      const writeConflict =
        err?.code === 112 ||
        isTransientTransactionError(err) ||
        /WriteConflict/i.test(String(err?.message || ""));

      // Concurrent first-writers: unique slotKey / TX conflict — converge on row.
      if (duplicate || writeConflict) {
        const again = await leanFindOne(
          ReservationModel,
          { slotKey },
          { session }
        );
        if (again) {
          return {
            ok: true,
            created: false,
            existed: true,
            attempts: attempt,
            convergedAfterConflict: true,
          };
        }
        // Inside a multi-doc TX, rethrow WriteConflict so the driver can abort
        // and retry the whole callback with a stable operationId.
        if (session && writeConflict && !duplicate) {
          throw err;
        }
        if (!session && attempt < maxAttempts) {
          // Bounded, deterministic micro-backoff outside TX only.
          const delayMs = Math.min(40, attempt * 5);
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }
        continue;
      }
      throw err;
    }
  }

  const finalRow = await leanFindOne(ReservationModel, { slotKey }, { session });
  if (finalRow) {
    return {
      ok: true,
      created: false,
      existed: true,
      attempts: maxAttempts,
      convergedAfterConflict: true,
    };
  }
  const exhausted = new Error("reservation_slot_ensure_exhausted");
  exhausted.code = "SLOT_ENSURE_EXHAUSTED";
  exhausted.reason = "reservation_slot_ensure_exhausted";
  exhausted.attempts = maxAttempts;
  exhausted.cause = lastErr;
  throw exhausted;
}

/**
 * D16: after a successful slot mutation, journal + mandatory audit must succeed.
 * In mongo_transaction mode, failures abort the TX (no compensate needed).
 * In injected fake-store mode, acquire keeps post-commit compensate semantics.
 */
async function commitJournalAndMandatoryAudit({
  operationId,
  action,
  requestFingerprint,
  actorAdminId,
  reason,
  fencingGeneration,
  ownerToken = null,
  statusAfter,
  leaseExpiresAt = null,
  maxLifetimeExpiresAt = null,
  binding = null,
  auditFields = {},
  OperationModel,
  AuditModel,
  ReservationModel = M81CanaryReservation,
  session = null,
  atomicMode,
  env = process.env,
}) {
  await invokeMutationPhaseFault("before_journal", {
    operationId,
    action,
    session,
    atomicMode,
  });
  try {
    await recordCommittedOperation({
      operationId,
      action,
      requestFingerprint,
      actorAdminId,
      reason,
      fencingGeneration,
      ownerToken,
      statusAfter,
      leaseExpiresAt,
      maxLifetimeExpiresAt,
      binding,
      OperationModel,
      session,
    });
  } catch (journalErr) {
    if (journalErr?.code === "OPERATION_ID_CONFLICT") throw journalErr;
    if (atomicMode === M81_RESERVATION_ATOMICITY_MODE.MONGO_TRANSACTION) {
      const err = new Error("operation_journal_write_failed");
      err.code = "JOURNAL_WRITE_FAILED";
      err.detail = String(journalErr?.message || journalErr).slice(0, 200);
      err.cause = journalErr;
      throw err;
    }
    throw journalErr;
  }

  await invokeMutationPhaseFault("after_journal", {
    operationId,
    action,
    session,
    atomicMode,
  });

  const audit = await writeAudit(
    {
      operationId,
      action,
      outcome: "ok",
      reason: reason ? String(reason).slice(0, 300) : null,
      actorAdminIdRedacted: redactId(actorAdminId),
      fencingGeneration,
      ownerTokenRedacted: ownerToken ? redactOwnerToken(ownerToken) : null,
      statusAfter,
      leaseExpiresAt,
      applicationPhoneNumberId: binding?.applicationPhoneNumberId,
      ownerUserIdRedacted: redactId(binding?.ownerUserId),
      e164Redacted: redactPhone(binding?.e164),
      evidenceFingerprint: binding?.evidenceFingerprint,
      ...auditFields,
    },
    { AuditModel, ReservationModel, session, env }
  );

  await invokeMutationPhaseFault("after_audit_insert", {
    operationId,
    action,
    session,
    atomicMode,
    auditOk: audit?.ok === true,
  });

  if (!audit.ok) {
    if (atomicMode === M81_RESERVATION_ATOMICITY_MODE.MONGO_TRANSACTION) {
      const err = new Error("audit_write_failed");
      err.code = "AUDIT_WRITE_FAILED";
      err.detail = audit.detail || audit.reason;
      throw err;
    }
    return { ok: false, audit };
  }

  await invokeMutationPhaseFault("after_tip", {
    operationId,
    action,
    session,
    atomicMode,
    integritySequence: audit?.integritySequence ?? null,
  });

  await markOperationAuditWritten(operationId, { OperationModel, session });
  await invokeMutationPhaseFault("after_mark_audit_written", {
    operationId,
    action,
    session,
    atomicMode,
  });
  return { ok: true, audit };
}

/**
 * D28: Stabilize end-to-end durability / recovery classification for callers.
 * Never upgrades durability. Never exposes tokens. Does not mutate Mongo state.
 */
export const M81_RESERVATION_OUTCOME_CLASS = Object.freeze({
  CONFIRMED_COMMITTED: "confirmed_committed",
  CONFIRMED_DENIED: "confirmed_denied",
  REPLAY_CONFIRMED: "replay_confirmed",
  INDETERMINATE: "indeterminate",
  AUDIT_DURABILITY_FAILURE: "audit_durability_failure",
  RETRY_EXHAUSTED: "retry_exhausted",
  OPERATION_ID_CONFLICT: "operation_id_conflict",
  RECONCILIATION_REQUIRED: "reconciliation_required",
  AUTHORIZATION_DENIED: "authorization_denied",
  OBSERVED_ONLY: "observed_only",
});


/**
 * D28.1: Recursive diagnostic redaction for HTTP/CLI/service surfaces.
 * Preserves operationId and outcome classification fields.
 * Cycle-safe. Does not mutate the input object graph in place.
 */
const M81_DIAGNOSTIC_SECRET_KEYS = new Set([
  "ownerToken",
  "ownerTokenCurrent",
  "ownerTokenHash",
  "mongoUri",
  "MONGODB_URI",
  "connectionString",
  "uri",
  "apiKey",
  "api_key",
  "sipPassword",
  "sipUsername",
  "sipAuthPassword",
  "signingKey",
  "privateKey",
  "privateKeyPem",
  "secret",
  "password",
  "token",
  "authorization",
  "rawRequest",
  "rawRequestDocument",
  "credentialSecret",
]);

const M81_DIAGNOSTIC_PRESERVE_KEYS = new Set([
  "operationId",
  "outcomeClass",
  "auditDurabilityClass",
  "retryPolicy",
  "mutationAssessment",
  "operatorReviewRequired",
  "httpStatus",
  "httpOutcomeHint",
  "mayRetry",
  "reconcileRequired",
  "retainOperationId",
  "mintNewOperationIdAllowed",
  "fencingGeneration",
  "integritySequence",
  "tipSequence",
  "tipVerification",
  "readOnly",
  "leaseNotExtendedByReconcile",
  "canaryExecutionAllowed",
  "m81Status",
  "reason",
  "detail",
  "ok",
  "indeterminate",
  "indeterminateAudit",
  "auditDurable",
  "auditWriteFailed",
  "idempotentReplay",
  "clientReject",
  "denialRequiresDurableAudit",
]);

function isSecretKeyName(key) {
  const k = String(key || "");
  if (M81_DIAGNOSTIC_SECRET_KEYS.has(k)) return true;
  if (/password|secret|privatekey|signingkey|apikey|ownerToken/i.test(k)) return true;
  if (/mongo.*uri|connectionstring/i.test(k)) return true;
  return false;
}

function looksLikeSecretString(value) {
  if (typeof value !== "string") return false;
  const v = value.trim();
  if (/^mongodb(\+srv)?:\/\//i.test(v)) return true;
  if (/BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY/i.test(v)) return true;
  if (/^sk_(live|test)_/i.test(v)) return true;
  return false;
}

export function sanitizeReservationDiagnosticDeep(
  value,
  { includeOwnerToken = false, _seen = null } = {}
) {
  const seen = _seen || new WeakSet();
  if (value == null) return value;
  if (typeof value !== "object") {
    return looksLikeSecretString(value) ? "[redacted]" : value;
  }
  if (value instanceof Date) return value;
  if (seen.has(value)) return "[cyclic]";
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) =>
      sanitizeReservationDiagnosticDeep(item, { includeOwnerToken, _seen: seen })
    );
  }

  if (value instanceof Error) {
    const errOut = {
      name: value.name,
      message: looksLikeSecretString(value.message)
        ? "[redacted]"
        : String(value.message || "").slice(0, 300),
    };
    if (value.cause != null) {
      errOut.cause = sanitizeReservationDiagnosticDeep(value.cause, {
        includeOwnerToken,
        _seen: seen,
      });
    }
    return errOut;
  }

  const out = {};
  for (const [key, raw] of Object.entries(value)) {
    if (key === "ownerToken" && includeOwnerToken && typeof raw === "string") {
      out.ownerToken = raw;
      continue;
    }
    // Omit secret keys entirely from public diagnostics (do not leave placeholders
    // that still advertise secret field presence on HTTP/CLI surfaces).
    if (isSecretKeyName(key) && !M81_DIAGNOSTIC_PRESERVE_KEYS.has(key)) {
      continue;
    }
    out[key] = sanitizeReservationDiagnosticDeep(raw, {
      includeOwnerToken,
      _seen: seen,
    });
  }
  return out;
}

/**
 * D28.1: Explicit HTTP/CLI retry contract for an outcome class.
 * 409 never means "mint a new operation ID".
 */
export function describeReservationHttpRetryContract(outcomeClass) {
  const oc = String(outcomeClass || "");
  const base = {
    outcomeClass: oc,
    mintNewOperationIdAllowed: false,
    mayRetry: false,
    reconcileRequired: false,
    retainOperationId: true,
  };
  switch (oc) {
    case M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED:
      return {
        ...base,
        mayRetry: false,
        reconcileRequired: false,
        retainOperationId: true,
        note: "confirmed — do not re-execute",
      };
    case M81_RESERVATION_OUTCOME_CLASS.REPLAY_CONFIRMED:
      return {
        ...base,
        mayRetry: true,
        reconcileRequired: false,
        retainOperationId: true,
        note: "safe replay with same operationId + fingerprint only",
      };
    case M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_DENIED:
      return {
        ...base,
        mayRetry: false,
        reconcileRequired: false,
        retainOperationId: true,
        note: "logical denial — do not mint new operationId to bypass",
      };
    case M81_RESERVATION_OUTCOME_CLASS.AUTHORIZATION_DENIED:
      return {
        ...base,
        mayRetry: false,
        reconcileRequired: false,
        retainOperationId: false,
        mintNewOperationIdAllowed: false,
        note: "authorization failure — not a mutation outcome",
      };
    case M81_RESERVATION_OUTCOME_CLASS.OPERATION_ID_CONFLICT:
      return {
        ...base,
        mayRetry: false,
        reconcileRequired: true,
        retainOperationId: true,
        note: "conflict — reconcile; never escape with a new operationId",
      };
    case M81_RESERVATION_OUTCOME_CLASS.INDETERMINATE:
    case M81_RESERVATION_OUTCOME_CLASS.RECONCILIATION_REQUIRED:
    case M81_RESERVATION_OUTCOME_CLASS.AUDIT_DURABILITY_FAILURE:
    case M81_RESERVATION_OUTCOME_CLASS.RETRY_EXHAUSTED:
      return {
        ...base,
        mayRetry: false,
        reconcileRequired: true,
        retainOperationId: true,
        note: "reconcile with same operationId before any retry",
      };
    case M81_RESERVATION_OUTCOME_CLASS.OBSERVED_ONLY:
      return {
        ...base,
        mayRetry: false,
        reconcileRequired: false,
        retainOperationId: true,
        note: "read-only observation",
      };
    default:
      return {
        ...base,
        mayRetry: false,
        reconcileRequired: true,
        retainOperationId: true,
        note: "fail closed — reconcile first",
      };
  }
}


export function finalizeReservationOutcome(result = {}, opts = {}) {
  if (!result || typeof result !== "object") {
    return {
      ok: false,
      reason: "invalid_result",
      outcomeClass: M81_RESERVATION_OUTCOME_CLASS.INDETERMINATE,
      auditDurabilityClass: "not_applicable",
      retryPolicy: "reconcile_first",
      operatorReviewRequired: true,
      canaryExecutionAllowed: false,
      m81Status: "CRITICAL_OPEN",
    };
  }

  // Shallow copy first; deep sanitize at the end (preserves includeOwnerToken path).
  const includeOwnerToken = opts.includeOwnerToken === true;
  const out = { ...result };

  const assessment = String(out.mutationAssessment || "");
  const reason = String(out.reason || "");
  const inconsistent =
    out.inconsistentEvidence === true ||
    out.durableEvidenceInconsistent === true ||
    out.auditTipMismatch === true ||
    assessment === "inconsistent_evidence";

  const clientRejectShape =
    out.ok === false &&
    (/caller_now_|clock_skew|future_skew|invalid_|_required$|binding_invalid|unsupported_|lease_config/i.test(
      reason
    ) ||
      out.clientReject === true);

  const denialRequiresDurableAudit =
    out.denialRequiresDurableAudit === true ||
    (out.ok === false &&
      !clientRejectShape &&
      (/slot_held|acquire_denied|ownership_mismatch|not_reserved|_denied$/i.test(
        reason
      ) ||
        assessment === "confirmed_not_committed"));

  const deniedShape =
    out.ok === false &&
    (/_denied$|slot_held|binding_invalid|ownership_mismatch|not_reserved|authorization|permission|unauthenticated/i.test(
      reason
    ) ||
      assessment === "confirmed_not_committed" ||
      clientRejectShape);

  let outcomeClass = out.outcomeClass || null;
  let auditDurabilityClass =
    out.auditDurabilityClass ||
    (out.auditDurable === true
      ? "durable"
      : out.indeterminateAudit === true
        ? "indeterminate"
        : out.auditWriteFailed === true || out.auditDurable === false
          ? "not_durable"
          : out.ok === true && assessment === "committed_current"
            ? "durable"
            : "not_applicable");

  const jitShape =
    out.decisionKind === "jit_validation_only" || out.notACapability === true;

  if (inconsistent) {
    outcomeClass = M81_RESERVATION_OUTCOME_CLASS.RECONCILIATION_REQUIRED;
    auditDurabilityClass =
      auditDurabilityClass === "durable" ? "indeterminate" : auditDurabilityClass;
  } else if (!outcomeClass) {
    if (reason === "retry_exhausted" || assessment === "retry_exhausted") {
      outcomeClass = M81_RESERVATION_OUTCOME_CLASS.RETRY_EXHAUSTED;
    } else if (
      assessment === "operation_id_conflict" ||
      reason === "operation_id_conflict"
    ) {
      outcomeClass = M81_RESERVATION_OUTCOME_CLASS.OPERATION_ID_CONFLICT;
    } else if (
      out.indeterminate === true ||
      assessment === "outcome_indeterminate" ||
      assessment === "reconcile_store_uncertain" ||
      assessment === "committed_audit_missing"
    ) {
      outcomeClass =
        assessment === "committed_audit_missing"
          ? M81_RESERVATION_OUTCOME_CLASS.RECONCILIATION_REQUIRED
          : M81_RESERVATION_OUTCOME_CLASS.INDETERMINATE;
    } else if (
      out.indeterminateAudit === true ||
      (deniedShape &&
        denialRequiresDurableAudit &&
        out.auditDurable !== true &&
        (out.auditWriteFailed === true ||
          out.auditDurable === false ||
          out.indeterminateAudit === true))
    ) {
      outcomeClass =
        out.indeterminateAudit === true
          ? M81_RESERVATION_OUTCOME_CLASS.INDETERMINATE
          : M81_RESERVATION_OUTCOME_CLASS.AUDIT_DURABILITY_FAILURE;
      auditDurabilityClass =
        out.indeterminateAudit === true ? "indeterminate" : "not_durable";
    } else if (jitShape) {
      if (out.indeterminateAudit === true) {
        outcomeClass = M81_RESERVATION_OUTCOME_CLASS.INDETERMINATE;
        auditDurabilityClass = "indeterminate";
      } else if (out.auditWriteFailed === true || out.auditDurable === false) {
        outcomeClass = M81_RESERVATION_OUTCOME_CLASS.AUDIT_DURABILITY_FAILURE;
        auditDurabilityClass = "not_durable";
      } else if (out.ok === true) {
        outcomeClass = M81_RESERVATION_OUTCOME_CLASS.OBSERVED_ONLY;
        auditDurabilityClass =
          out.auditDurable === true ? "durable" : auditDurabilityClass;
      } else if (out.auditDurable === true) {
        outcomeClass = M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_DENIED;
        auditDurabilityClass = "durable";
      } else {
        outcomeClass = M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_DENIED;
        auditDurabilityClass = "not_applicable";
      }
    } else if (
      out.ok === true &&
      out.idempotentReplay === true &&
      (assessment === "committed_current" ||
        assessment === "confirmed_not_committed" ||
        assessment === "committed_superseded")
    ) {
      outcomeClass = M81_RESERVATION_OUTCOME_CLASS.REPLAY_CONFIRMED;
      auditDurabilityClass =
        assessment === "committed_audit_missing" ? "not_durable" : "durable";
    } else if (out.ok === true && assessment === "committed_current") {
      // D28.1: confirmed_committed requires explicit committed_current assessment.
      outcomeClass = M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED;
      auditDurabilityClass = "durable";
    } else if (
      out.ok === false &&
      (out.idempotentReplay === true || assessment === "confirmed_not_committed")
    ) {
      outcomeClass = out.idempotentReplay
        ? M81_RESERVATION_OUTCOME_CLASS.REPLAY_CONFIRMED
        : M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_DENIED;
    } else if (deniedShape && out.auditDurable === true) {
      outcomeClass = M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_DENIED;
      auditDurabilityClass = "durable";
    } else if (
      /unauthenticated|insufficient|authorization|permission|forged/i.test(
        reason
      )
    ) {
      outcomeClass = M81_RESERVATION_OUTCOME_CLASS.AUTHORIZATION_DENIED;
      auditDurabilityClass = "not_applicable";
    } else if (out.ok === true && assessment === "observed_only") {
      outcomeClass = M81_RESERVATION_OUTCOME_CLASS.OBSERVED_ONLY;
    } else if (out.ok === true) {
      // D28.1: bare ok:true is never promoted to confirmed_committed.
      outcomeClass = M81_RESERVATION_OUTCOME_CLASS.OBSERVED_ONLY;
    } else if (clientRejectShape) {
      outcomeClass = M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_DENIED;
      auditDurabilityClass = "not_applicable";
    } else if (deniedShape && denialRequiresDurableAudit && out.auditDurable !== true) {
      outcomeClass = M81_RESERVATION_OUTCOME_CLASS.AUDIT_DURABILITY_FAILURE;
      auditDurabilityClass = "not_durable";
    } else if (deniedShape) {
      outcomeClass = M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_DENIED;
    } else {
      outcomeClass = M81_RESERVATION_OUTCOME_CLASS.INDETERMINATE;
    }
  }

  if (
    clientRejectShape &&
    (outcomeClass === M81_RESERVATION_OUTCOME_CLASS.INDETERMINATE ||
      !result.outcomeClass)
  ) {
    outcomeClass = M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_DENIED;
    auditDurabilityClass = "not_applicable";
  }

  const operatorReviewRequired =
    !clientRejectShape &&
    (outcomeClass === M81_RESERVATION_OUTCOME_CLASS.INDETERMINATE ||
      outcomeClass === M81_RESERVATION_OUTCOME_CLASS.RECONCILIATION_REQUIRED ||
      outcomeClass === M81_RESERVATION_OUTCOME_CLASS.AUDIT_DURABILITY_FAILURE ||
      outcomeClass === M81_RESERVATION_OUTCOME_CLASS.RETRY_EXHAUSTED ||
      outcomeClass === M81_RESERVATION_OUTCOME_CLASS.OPERATION_ID_CONFLICT ||
      inconsistent ||
      out.operatorReviewRequired === true);

  let retryPolicy = out.retryPolicy || null;
  if (!retryPolicy) {
    if (clientRejectShape) {
      retryPolicy = "fix_request_do_not_reconcile";
    } else if (
      outcomeClass === M81_RESERVATION_OUTCOME_CLASS.INDETERMINATE ||
      outcomeClass === M81_RESERVATION_OUTCOME_CLASS.RECONCILIATION_REQUIRED ||
      outcomeClass === M81_RESERVATION_OUTCOME_CLASS.AUDIT_DURABILITY_FAILURE ||
      outcomeClass === M81_RESERVATION_OUTCOME_CLASS.RETRY_EXHAUSTED ||
      outcomeClass === M81_RESERVATION_OUTCOME_CLASS.OPERATION_ID_CONFLICT
    ) {
      retryPolicy = "reconcile_first_same_operation_id_only";
    } else if (outcomeClass === M81_RESERVATION_OUTCOME_CLASS.REPLAY_CONFIRMED) {
      retryPolicy = "replay_same_operation_id";
    } else if (outcomeClass === M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_DENIED) {
      retryPolicy = "do_not_retry_same_logical_denial";
    } else if (outcomeClass === M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED) {
      retryPolicy = "none_confirmed";
    } else {
      retryPolicy = "do_not_blind_retry_mutation";
    }
  }

  // D28.1: confirmed_committed requires ok + committed_current + no inconsistency.
  if (outcomeClass === M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED) {
    if (out.ok !== true || out.indeterminate === true || inconsistent) {
      outcomeClass = M81_RESERVATION_OUTCOME_CLASS.INDETERMINATE;
    } else if (assessment !== "committed_current") {
      outcomeClass = assessment
        ? M81_RESERVATION_OUTCOME_CLASS.RECONCILIATION_REQUIRED
        : M81_RESERVATION_OUTCOME_CLASS.OBSERVED_ONLY;
    }
  }
  // Never claim durable denial audit when flags say otherwise.
  if (
    outcomeClass === M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_DENIED &&
    denialRequiresDurableAudit &&
    out.auditDurable === false
  ) {
    outcomeClass = M81_RESERVATION_OUTCOME_CLASS.AUDIT_DURABILITY_FAILURE;
    auditDurabilityClass = out.indeterminateAudit
      ? "indeterminate"
      : "not_durable";
  }
  // audit_durability_failure must never imply durable.
  if (
    outcomeClass === M81_RESERVATION_OUTCOME_CLASS.AUDIT_DURABILITY_FAILURE &&
    auditDurabilityClass === "durable"
  ) {
    auditDurabilityClass = "not_durable";
  }

  out.outcomeClass = outcomeClass;
  out.auditDurabilityClass = auditDurabilityClass;
  out.retryPolicy = retryPolicy;
  out.operatorReviewRequired = operatorReviewRequired;
  out.canaryExecutionAllowed = false;
  out.m81Status = out.m81Status || "CRITICAL_OPEN";
  out.clientReject = clientRejectShape === true;
  out.denialRequiresDurableAudit = denialRequiresDurableAudit === true;
  if (!out.mutationAssessment) {
    if (outcomeClass === M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED) {
      out.mutationAssessment = "committed_current";
    } else if (
      outcomeClass === M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_DENIED ||
      outcomeClass === M81_RESERVATION_OUTCOME_CLASS.AUDIT_DURABILITY_FAILURE
    ) {
      out.mutationAssessment = "confirmed_not_committed";
    } else if (
      outcomeClass === M81_RESERVATION_OUTCOME_CLASS.OPERATION_ID_CONFLICT
    ) {
      out.mutationAssessment = "operation_id_conflict";
    } else if (outcomeClass === M81_RESERVATION_OUTCOME_CLASS.RETRY_EXHAUSTED) {
      out.mutationAssessment = "retry_exhausted";
    } else if (outcomeClass === M81_RESERVATION_OUTCOME_CLASS.OBSERVED_ONLY) {
      out.mutationAssessment = "observed_only";
    } else if (operatorReviewRequired) {
      out.mutationAssessment =
        out.mutationAssessment || "outcome_indeterminate";
    }
  }

  const retryContract = describeReservationHttpRetryContract(outcomeClass);
  out.mayRetry = retryContract.mayRetry;
  out.reconcileRequired = retryContract.reconcileRequired;
  out.retainOperationId = retryContract.retainOperationId;
  out.mintNewOperationIdAllowed = false;

  return sanitizeReservationDiagnosticDeep(out, { includeOwnerToken });
}




/**
 * Acquire or reclaim the global canary reservation.
 * Expired reserved rows are reclaimable; reclaim rotates token and increments fencing.
 */
async function acquireCanaryReservationImpl({
  mutationAuthority = null,
  actorAdminId = null,
  reason,
  binding: bindingInput,
  now = undefined,
  env = process.env,
  ReservationModel = M81CanaryReservation,
  AuditModel = M81CanaryReservationAudit,
  OperationModel = M81CanaryReservationOperation,
  operationId = null,
} = {}) {
  const injected = usesInjectedClock(ReservationModel);
  OperationModel = resolveOperationModel(ReservationModel, OperationModel);
  let when = null;
  if (injected) {
    when = parseNow(now ?? new Date());
    if (!when) {
      return { ok: false, reason: "invalid_now_timestamp", reservation: null };
    }
    const skew = assertCallerNowSane(when);
    if (!skew.ok) {
      return { ok: false, reason: skew.reason, reservation: null };
    }
  } else if (now != null && now !== undefined) {
    // Real Mongo: caller now is advisory only — never drives lease authority.
    // Malformed advisory timestamps are ignored (fail open on ignore, not auth).
    when = parseNow(now);
  }

  const actor = authorizeReservationMutation({
    mutationAuthority,
    actorAdminId,
    reason,
    env,
    action: "acquire",
  });
  if (!actor.ok) {
    return {
      ok: false,
      reason: actor.reason,
      reservation: null,
      authorizationSource: actor.authorizationSource || null,
      canaryExecutionAllowed: false,
    };
  }
  const adminId = actor.adminId;
  const why = actor.reason;
  const authorizationSource = actor.authorizationSource;

  const leaseMs = resolveCanaryLeaseMs(env);
  const maxLifeMs = resolveCanaryMaxLifetimeMs(env);
  if (leaseMs == null || maxLifeMs == null) {
    return { ok: false, reason: "lease_config_invalid", reservation: null };
  }

  const binding = buildReservationBinding(bindingInput);
  const bindingBlockers = validateBindingForAcquire(binding);
  if (bindingBlockers.length) {
    const deniedOpId = operationId || crypto.randomUUID();
    const deniedAudit = await writeIndependentDeniedAudit(
      {
        operationId: deniedOpId,
        action: "acquire_denied",
        outcome: "denied",
        reason: bindingBlockers.join(","),
        actorAdminIdRedacted: redactId(adminId),
        applicationPhoneNumberId: binding.applicationPhoneNumberId,
        ownerUserIdRedacted: redactId(binding.ownerUserId),
        e164Redacted: redactPhone(binding.e164),
        evidenceFingerprint: binding.evidenceFingerprint,
      },
      {
            AuditModel,
            ReservationModel,
            OperationModel,
            env,
            actorAdminId: adminId,
            authorizationSource,
            deploymentBinding:
              typeof actor !== "undefined" && actor?.deploymentBinding
                ? actor.deploymentBinding
                : null,
          }
    );
    return {
      ok: false,
      reason: "binding_invalid",
      blockers: bindingBlockers,
      reservation: null,
      operationId: deniedOpId,
      auditDurable: deniedAudit.ok === true,
      auditWriteFailed: deniedAudit.ok !== true,
      auditWriteReason: deniedAudit.ok ? null : deniedAudit.reason || null,
      indeterminateAudit: deniedAudit.indeterminate === true,
    };
  }

  if (mongoose.connection?.readyState !== 1 && ReservationModel === M81CanaryReservation) {
    try {
      if (!ReservationModel.__m81d2Injected) {
        return { ok: false, reason: "reservation_store_unavailable", reservation: null };
      }
    } catch {
      return { ok: false, reason: "reservation_store_unavailable", reservation: null };
    }
  }

  const token = generateCanaryOwnerToken();
  const opId = operationId || crypto.randomUUID();
  const reqFp = buildReservationRequestFingerprint({
    action: "acquire",
    actorAdminId: adminId,
    reason: why,
    binding,
    leaseMs,
    maxLifeMs,
    authorizationSource,
  });

  try {
    const idem = await resolveMutationIdempotency({
      operationId: opId,
      expectedOkActions: ["acquire", "reclaim"],
      expectedDeniedActions: ["acquire_denied"],
      requestFingerprint: reqFp,
      ReservationModel,
      AuditModel,
      OperationModel,
      env,
      deploymentBinding: actor.deploymentBinding || null,
    });
    if (idem.kind === "indeterminate") {
      return {
        ok: false,
        reason: idem.reason,
        detail: idem.detail,
        indeterminate: true,
        reservation: publicReservationView(idem.slot),
        operation: publicOperationView(idem.journal),
        operationId: opId,
        mutationAssessment: "outcome_indeterminate",
      };
    }
    if (idem.kind === "conflict") {
      return {
        ok: false,
        reason: idem.reason || "operation_id_conflict",
        detail: idem.detail || null,
        reservation: publicReservationView(idem.slot),
        operation: publicOperationView(idem.journal),
        operationId: opId,
        mutationAssessment: "operation_id_conflict",
        operatorReviewRequired: idem.operatorReview === true,
        slotFingerprintClass: idem.slotFingerprintClass || null,
        note: idem.note || undefined,
      };
    }
    if (idem.kind === "replay_denied") {
      return {
        ok: false,
        reason: idem.reason || "acquire_denied",
        idempotentReplay: true,
        reservation: publicReservationView(idem.slot),
        operation: publicOperationView(idem.journal),
        operationId: opId,
        mutationAssessment: "confirmed_not_committed",
      };
    }
    if (idem.kind === "committed_superseded") {
      return {
        ok: false,
        reason: idem.reason || "operation_committed_superseded",
        idempotentReplay: true,
        currentOwnership: false,
        canaryExecutionAllowed: false,
        reservation: publicReservationView(idem.slot),
        operation: publicOperationView(idem.journal),
        operationId: opId,
        mutationAssessment: "committed_superseded",
        note: "Historical operation committed but no longer represents current ownership — token not returned.",
      };
    }
    if (idem.kind === "replay_ok" || idem.kind === "replay_ok_pending_audit") {
      const slot = idem.slot;
      const tok = idem.recoverableToken || null;
      if (tok && slot?.status === "reserved" && idem.currentOwnership) {
        return {
          ok: true,
          reason: "reserved",
          ownerToken: tok,
          fencingGeneration: slot.fencingGeneration,
          leaseExpiresAt: slot.leaseExpiresAt,
          maxLifetimeExpiresAt: slot.maxLifetimeExpiresAt,
          reservation: publicReservationView(slot),
          operation: publicOperationView(idem.journal),
          canaryExecutionAllowed: false,
          notPermanentAuthorization: true,
          m81Status: "CRITICAL_OPEN",
          timeAuthority: injected ? "injected_clock" : "mongo_server_now",
          operationId: opId,
          idempotentReplay: true,
          currentOwnership: true,
          auditPending: idem.kind === "replay_ok_pending_audit",
          mutationAssessment: idem.kind === "replay_ok_pending_audit"
            ? "committed_audit_missing"
            : "committed_current",
        };
      }
      return {
        ok: false,
        reason: "operation_committed_token_unrecoverable",
        reservation: publicReservationView(slot),
        operation: publicOperationView(idem.journal),
        operationId: opId,
        idempotentReplay: true,
        currentOwnership: false,
        mutationAssessment: "committed_superseded",
        note: "Operation is current in journal/slot but token cannot be safely recovered — start a new authorized operation.",
      };
    }
    if (idem.kind === "completed_state_changed") {
      return {
        ok: false,
        reason: "operation_already_completed_state_changed",
        reservation: publicReservationView(idem.slot),
        operation: publicOperationView(idem.journal),
        operationId: opId,
        idempotentReplay: true,
        mutationAssessment: "committed_superseded",
      };
    }

    // D24: avoid opening a multi-doc TX when a majority read already shows the
    // slot is not claimable. Concurrent release vs acquire was intermittently
    // WriteConflict-starving release because acquire TX'ed a no-op claim.
    // D24.1: probe is read-only (majority) after ensure; TOCTOU is closed by the
    // in-TX claim predicate — probe never grants ownership and cannot suppress
    // a later legitimate reclaim indefinitely (client retries after slot_held).
    if (!injected) {
      await ensureCanaryReservationSlot({
        ReservationModel,
        session: null,
        deploymentBinding: actor.deploymentBinding || null,
      });
      const claimableProbe = await leanFindOne(
        ReservationModel,
        {
          slotKey: M81_CANARY_SLOT_KEY,
          ...claimableFilterServerTime(),
        },
        { includeOwnerToken: false, readConcern: "majority" }
      );
      if (!claimableProbe) {
        const existingHeld = await leanFindOne(
          ReservationModel,
          { slotKey: M81_CANARY_SLOT_KEY },
          { includeOwnerToken: true, readConcern: "majority" }
        );
        // D25: independent denial — dedicated TX for audit+tip (no ownership mutation).
        const deniedAudit = await writeIndependentDeniedAudit(
          {
            operationId: opId,
            action: "acquire_denied",
            outcome: "denied",
            reason: "slot_held",
            actorAdminIdRedacted: redactId(adminId),
            applicationPhoneNumberId: binding.applicationPhoneNumberId,
            ownerUserIdRedacted: redactId(binding.ownerUserId),
            e164Redacted: redactPhone(binding.e164),
            evidenceFingerprint: binding.evidenceFingerprint,
            fencingGeneration: existingHeld?.fencingGeneration ?? null,
            statusAfter: existingHeld?.status || null,
          },
          {
            AuditModel,
            ReservationModel,
            OperationModel,
            env,
            actorAdminId: adminId,
            authorizationSource,
            deploymentBinding:
              typeof actor !== "undefined" && actor?.deploymentBinding
                ? actor.deploymentBinding
                : null,
          }
        );
        if (
          !deniedAudit.ok &&
          deniedAudit.reason === "audit_duplicate_operation_id"
        ) {
          return {
            ok: false,
            reason: "operation_id_conflict",
            reservation: publicReservationView(existingHeld),
            operationId: opId,
            auditDurable: false,
          };
        }
        return {
          ok: false,
          reason: "slot_held",
          reservation: publicReservationView(existingHeld),
          heldUntil: existingHeld?.leaseExpiresAt || null,
          timeAuthority: "mongo_server_now",
          operationId: opId,
          auditDurable: deniedAudit.ok === true,
          auditWriteFailed: deniedAudit.ok !== true,
          auditWriteReason: deniedAudit.ok ? null : deniedAudit.reason || null,
          indeterminateAudit: deniedAudit.indeterminate === true,
          note: "Pre-TX claimability probe — no reservation mutation TX opened.",
        };
      }
    }

    const atomicResult = await runServiceReservationMultiDocumentTransaction({
      ReservationModel,
      OperationModel,
      AuditModel,
      injected,
      env,
      deploymentBinding: actor.deploymentBinding || null,
      operationIdentity: buildMutationOperationIdentityFromActor(actor, {
        operationId: opId,
        requestFingerprint: reqFp,
        action: "acquire",
      }),
      work: async ({ session, atomicMode }) => {
        await ensureCanaryReservationSlot({
          ReservationModel,
          session,
          deploymentBinding: actor.deploymentBinding || null,
        });

        let claimed;
        if (injected) {
          const leaseExpiresAt = new Date(when.getTime() + leaseMs);
          const maxLifetimeExpiresAt = new Date(when.getTime() + maxLifeMs);
          claimed = await ReservationModel.findOneAndUpdate(
            {
              slotKey: M81_CANARY_SLOT_KEY,
              ...claimableFilterInjected(when),
            },
            {
              $set: {
                status: "reserved",
                ownerToken: token,
                leaseExpiresAt,
                reservedAt: when,
                maxLifetimeExpiresAt,
                lastRenewedAt: when,
                releasedAt: null,
                invalidatedAt: null,
                invalidationReason: null,
                actorAdminId: adminId,
                actorAdminIdRedacted: redactId(adminId),
                binding,
                purpose: M81_CANARY_PURPOSE,
                lastError: null,
                lastSuccessfulOperationId: opId,
                lastSuccessfulAction: "reserve",
                lastSuccessfulRequestFingerprint: reqFp,
              },
              $inc: { fencingGeneration: 1 },
            },
            { new: true, ...sessionOpts(session) }
          );
        } else {
          claimed = await ReservationModel.findOneAndUpdate(
            {
              slotKey: M81_CANARY_SLOT_KEY,
              ...claimableFilterServerTime(),
            },
            acquireUpdatePipeline({
              token,
              leaseMs,
              maxLifeMs,
              adminId,
              binding,
              operationId: opId,
              actionLabel: "reserve",
              requestFingerprint: reqFp,
            }),
            { new: true, ...sessionOpts(session) }
          );
        }

        if (!claimed) {
          return { kind: "slot_held", session, atomicMode };
        }

        const committedAction =
          claimed.fencingGeneration === 1 ? "acquire" : "reclaim";
        const committed = await commitJournalAndMandatoryAudit({
          operationId: opId,
          action: committedAction,
          requestFingerprint: reqFp,
          actorAdminId: adminId,
          reason: why,
          fencingGeneration: claimed.fencingGeneration,
          ownerToken: token,
          statusAfter: "reserved",
          leaseExpiresAt: claimed.leaseExpiresAt,
          maxLifetimeExpiresAt: claimed.maxLifetimeExpiresAt,
          binding,
          auditFields: { meta: { authorizationSource } },
          OperationModel,
          AuditModel,
          ReservationModel,
          session,
          atomicMode,
          env,
        });

        if (!committed.ok) {
          return {
            kind: "audit_failed_injected",
            claimed,
            audit: committed.audit,
            atomicMode,
          };
        }

        return {
          kind: "reserved",
          claimed,
          committedAction,
          atomicMode,
        };
      },
    });

    if (atomicResult.kind === "slot_held") {
      const existing = await leanFindOne(
        ReservationModel,
        { slotKey: M81_CANARY_SLOT_KEY },
        { includeOwnerToken: true }
      );
      if (
        existing &&
        String(existing.lastSuccessfulOperationId || "") === opId &&
        existing.status === "reserved" &&
        existing.ownerToken
      ) {
        return {
          ok: true,
          reason: "reserved",
          ownerToken: existing.ownerToken,
          fencingGeneration: existing.fencingGeneration,
          leaseExpiresAt: existing.leaseExpiresAt,
          maxLifetimeExpiresAt: existing.maxLifetimeExpiresAt,
          reservation: publicReservationView(existing),
          canaryExecutionAllowed: false,
          notPermanentAuthorization: true,
          m81Status: "CRITICAL_OPEN",
          timeAuthority: injected ? "injected_clock" : "mongo_server_now",
          operationId: opId,
          idempotentReplay: true,
        };
      }
      const deniedAudit = await writeIndependentDeniedAudit(
        {
          operationId: opId,
          action: "acquire_denied",
          outcome: "denied",
          reason: "slot_held",
          actorAdminIdRedacted: redactId(adminId),
          applicationPhoneNumberId: binding.applicationPhoneNumberId,
          ownerUserIdRedacted: redactId(binding.ownerUserId),
          e164Redacted: redactPhone(binding.e164),
          evidenceFingerprint: binding.evidenceFingerprint,
          fencingGeneration: existing?.fencingGeneration ?? null,
          statusAfter: existing?.status || null,
        },
        {
            AuditModel,
            ReservationModel,
            OperationModel,
            env,
            actorAdminId: adminId,
            authorizationSource,
            deploymentBinding:
              typeof actor !== "undefined" && actor?.deploymentBinding
                ? actor.deploymentBinding
                : null,
          }
      );
      if (
        !deniedAudit.ok &&
        deniedAudit.reason === "audit_duplicate_operation_id"
      ) {
        const peer = await leanFindOne(
          ReservationModel,
          { slotKey: M81_CANARY_SLOT_KEY },
          { includeOwnerToken: true }
        );
        if (
          peer &&
          String(peer.lastSuccessfulOperationId || "") === opId &&
          peer.status === "reserved" &&
          peer.ownerToken
        ) {
          return {
            ok: true,
            reason: "reserved",
            ownerToken: peer.ownerToken,
            fencingGeneration: peer.fencingGeneration,
            leaseExpiresAt: peer.leaseExpiresAt,
            maxLifetimeExpiresAt: peer.maxLifetimeExpiresAt,
            reservation: publicReservationView(peer),
            canaryExecutionAllowed: false,
            notPermanentAuthorization: true,
            m81Status: "CRITICAL_OPEN",
            timeAuthority: injected ? "injected_clock" : "mongo_server_now",
            operationId: opId,
            idempotentReplay: true,
          };
        }
        return {
          ok: false,
          reason: "operation_id_conflict",
          reservation: publicReservationView(peer || existing),
          operationId: opId,
          auditDurable: false,
        };
      }
      return {
        ok: false,
        reason: "slot_held",
        reservation: publicReservationView(existing),
        heldUntil: existing?.leaseExpiresAt || null,
        timeAuthority: injected ? "injected_clock" : "mongo_server_now",
        operationId: opId,
        auditDurable: deniedAudit.ok === true,
        auditWriteFailed: deniedAudit.ok !== true,
        auditWriteReason: deniedAudit.ok ? null : deniedAudit.reason || null,
        indeterminateAudit: deniedAudit.indeterminate === true,
      };
    }

    if (atomicResult.kind === "audit_failed_injected") {
      const { claimed, audit } = atomicResult;
      let compensateOk = false;
      try {
        // D32: compensation under ALS/write-boundary (injected TX wrapper).
        const comp = await runServiceReservationMultiDocumentTransaction({
          ReservationModel,
          OperationModel,
          AuditModel,
          injected: true,
          env,
          deploymentBinding: actor.deploymentBinding || null,
          operationIdentity: buildMutationOperationIdentityFromActor(actor, {
            operationId: opId,
            requestFingerprint: reqFp,
            action: "compensate_invalidate",
          }),
          work: async () => {
            const invalidated = await ReservationModel.findOneAndUpdate(
              {
                slotKey: M81_CANARY_SLOT_KEY,
                ownerToken: token,
                fencingGeneration: claimed.fencingGeneration,
                status: "reserved",
              },
              {
                $set: {
                  status: "invalidated",
                  invalidatedAt: injected ? when : new Date(),
                  invalidationReason: "audit_write_failed",
                  ownerToken: null,
                  leaseExpiresAt: null,
                  lastError: "audit_write_failed",
                  lastSuccessfulOperationId: null,
                  lastSuccessfulAction: "compensate_invalidate",
                  // D36: clearing op pointer without clearing FP leaves untrusted
                  // legacy proof that could confuse heal/reconcile — clear both.
                  lastSuccessfulRequestFingerprint: null,
                },
              },
              { new: true, ...sessionOpts(null) }
            );
            if (!invalidated) return { ok: false };
            await markOperationCompensated(opId, { OperationModel });
            await writeIndependentDeniedAudit(
              {
                operationId: `${opId}:compensate`,
                action: "compensate_invalidate",
                outcome: "ok",
                reason: "audit_write_failed",
                actorAdminIdRedacted: redactId(adminId),
                fencingGeneration: claimed.fencingGeneration,
                statusAfter: "invalidated",
                meta: { parentOperationId: opId, auditFailure: audit.reason },
              },
              {
                AuditModel,
                ReservationModel,
                OperationModel,
                env,
                actorAdminId: adminId,
                authorizationSource,
                deploymentBinding: actor.deploymentBinding || null,
              }
            ).catch(() => ({ ok: false }));
            return { ok: true };
          },
        });
        compensateOk = Boolean(comp?.ok);
      } catch (compErr) {
        const c = classifyReservationStoreError(compErr);
        return {
          ok: false,
          reason: "audit_compensate_uncertain",
          detail: c.detail,
          indeterminate: true,
          reservation: null,
          invalidateHolder: true,
          operationId: opId,
          mutationAssessment: "outcome_indeterminate",
          note: "Acquire may have committed; audit failed; compensation uncertain — reconcile read-only.",
        };
      }
      return {
        ok: false,
        reason: compensateOk ? "audit_write_failed" : "audit_compensate_failed",
        detail: audit.detail || audit.reason,
        reservation: null,
        invalidateHolder: true,
        indeterminate: !compensateOk,
        operationId: opId,
        mutationAssessment: compensateOk
          ? "confirmed_not_committed"
          : "outcome_indeterminate",
      };
    }

    const claimed = atomicResult.claimed;
    return {
      ok: true,
      reason: "reserved",
      ownerToken: token,
      fencingGeneration: claimed.fencingGeneration,
      leaseExpiresAt: claimed.leaseExpiresAt,
      maxLifetimeExpiresAt: claimed.maxLifetimeExpiresAt,
      reservation: publicReservationView(claimed),
      canaryExecutionAllowed: false,
      notPermanentAuthorization: true,
      m81Status: "CRITICAL_OPEN",
      timeAuthority: injected ? "injected_clock" : "mongo_server_now",
      operationId: opId,
      mutationAssessment: "committed_current",
      currentOwnership: true,
      atomicMode: atomicResult.atomicMode,
    };
  } catch (err) {
    if (err?.code === "OPERATION_ID_CONFLICT") {
      return {
        ok: false,
        reason: "operation_id_conflict",
        detail: err.detail || "journal_identity_conflict",
        mutationAssessment: "operation_id_conflict",
        reservation: publicReservationView(err.existing),
        operation: publicOperationView(err.existing),
        operationId: opId,
        indeterminate: true,
        note: "Reconcile read-only; do not blind-retry with a new operationId.",
      };
    }
    const c = classifyReservationStoreError(err);
    return {
      ok: false,
      reason: c.reason,
      detail: c.detail,
      indeterminate: c.indeterminate,
      reservation: null,
      operationId: opId,
      nonTransactionalFallback: c.nonTransactionalFallback,
      support: c.support || null,
      rolledBack: c.rolledBack || false,
      canaryExecutionAllowed: false,
      note: c.indeterminate
        ? "Mutation outcome uncertain — use reconcileCanaryReservationSlot (read-only); do not blind-retry acquire."
        : c.reason === "transactions_required_unsupported_topology"
          ? "Replica-set (or mongos) transactions required; no non-transactional fallback."
          : undefined,
    };
  }
}

async function finalizePublicReservationCall(work, opts = {}) {
  try {
    return finalizeReservationOutcome(await work(), {
      includeOwnerToken: opts.includeOwnerToken === true,
    });
  } catch (err) {
    return finalizeReservationOutcome({
      ok: false,
      reason: "unexpected_service_exception",
      detail: String(err?.message || err).slice(0, 200),
      indeterminate: true,
      mutationAssessment: "outcome_indeterminate",
      operationId: opts?.operationId || null,
      operatorReviewRequired: true,
    });
  }
}

export async function acquireCanaryReservation(opts = {}) {
  const { routePublicM81Mutation } = await import("./m81MutationIsolation/routePublicMutation.js");
  return routePublicM81Mutation("acquire", opts, () =>
    finalizePublicReservationCall(
      () => acquireCanaryReservationImpl(opts),
      { operationId: opts?.operationId, includeOwnerToken: true }
    )
  );
}

/**
 * Renew lease for current token+fencing owner. Cannot extend past maxLeaseExpiresAt.
 * Failure means holder must drop immediately.
 */
async function renewCanaryReservationImpl({
  ownerToken,
  fencingGeneration,
  now = undefined,
  env = process.env,
  ReservationModel = M81CanaryReservation,
  AuditModel = M81CanaryReservationAudit,
  OperationModel = M81CanaryReservationOperation,
  mutationAuthority = null,
  actorAdminId = null,
  reason = null,
  operationId = null,
} = {}) {
  const injected = usesInjectedClock(ReservationModel);
  OperationModel = resolveOperationModel(ReservationModel, OperationModel);
  let when = null;
  if (injected) {
    when = parseNow(now ?? new Date());
    if (!when) return { ok: false, reason: "invalid_now_timestamp" };
    const skew = assertCallerNowSane(when);
    if (!skew.ok) return { ok: false, reason: skew.reason, invalidateHolder: true };
  }

  const actor = authorizeReservationMutation({
    mutationAuthority,
    actorAdminId,
    reason: reason ?? "renew",
    env,
    action: "renew",
  });
  if (!actor.ok) {
    return {
      ok: false,
      reason: actor.reason,
      authorizationSource: actor.authorizationSource || null,
      canaryExecutionAllowed: false,
    };
  }
  const adminId = actor.adminId;
  const authorizationSource = actor.authorizationSource;

  const token = String(ownerToken || "");
  const gen = Number(fencingGeneration);
  if (!token || !Number.isFinite(gen)) {
    return { ok: false, reason: "ownership_required" };
  }
  const leaseMs = resolveCanaryLeaseMs(env);
  if (leaseMs == null) return { ok: false, reason: "lease_config_invalid" };
  const opId = operationId || crypto.randomUUID();
  const reqFp = buildReservationRequestFingerprint({
    action: "renew",
    actorAdminId: actor.adminId,
    reason: actor.reason,
    binding: null,
    fencingGeneration: gen,
    leaseMs,
    authorizationSource: actor.authorizationSource,
  });

  try {
    const idem = await resolveMutationIdempotency({
      operationId: opId,
      expectedOkActions: ["renew"],
      expectedDeniedActions: ["renew_denied"],
      requestFingerprint: reqFp,
      ownerToken: token,
      fencingGeneration: gen,
      ReservationModel,
      AuditModel,
      OperationModel,
      env,
      deploymentBinding: actor.deploymentBinding || null,
    });
    if (idem.kind === "indeterminate") {
      return {
        ok: false,
        reason: idem.reason,
        detail: idem.detail,
        indeterminate: true,
        invalidateHolder: true,
        operationId: opId,
        mutationAssessment: "outcome_indeterminate",
      };
    }
    if (idem.kind === "conflict") {
      return {
        ok: false,
        reason: idem.reason || "operation_id_conflict",
        detail: idem.detail || null,
        invalidateHolder: true,
        operationId: opId,
        mutationAssessment: "operation_id_conflict",
        operatorReviewRequired: idem.operatorReview === true,
        slotFingerprintClass: idem.slotFingerprintClass || null,
        note: idem.note || undefined,
      };
    }
    if (idem.kind === "replay_denied") {
      return {
        ok: false,
        reason: idem.reason || "renew_denied",
        invalidateHolder: true,
        idempotentReplay: true,
        operationId: opId,
        mutationAssessment: "confirmed_not_committed",
      };
    }
    if (idem.kind === "committed_superseded") {
      return {
        ok: false,
        reason: idem.reason || "operation_committed_superseded",
        invalidateHolder: true,
        idempotentReplay: true,
        currentOwnership: false,
        operation: publicOperationView(idem.journal),
        reservation: publicReservationView(idem.slot),
        operationId: opId,
        mutationAssessment: "committed_superseded",
        note: "Renew historically committed but superseded — lease not extended.",
      };
    }
    if (
      (idem.kind === "replay_ok" || idem.kind === "replay_ok_pending_audit") &&
      idem.currentOwnership &&
      idem.slot?.status === "reserved" &&
      Number(idem.slot.fencingGeneration) === gen
    ) {
      return {
        ok: true,
        leaseExpiresAt: idem.slot.leaseExpiresAt,
        fencingGeneration: gen,
        reservation: publicReservationView(idem.slot),
        operation: publicOperationView(idem.journal),
        invalidateHolder: false,
        timeAuthority: injected ? "injected_clock" : "mongo_server_now",
        operationId: opId,
        idempotentReplay: true,
        currentOwnership: true,
        auditPending: idem.kind === "replay_ok_pending_audit",
        mutationAssessment:
          idem.kind === "replay_ok_pending_audit"
            ? "committed_audit_missing"
            : "committed_current",
      };
    }
    if (idem.kind === "completed_state_changed" || idem.kind === "replay_ok") {
      return {
        ok: false,
        reason: "operation_already_completed_state_changed",
        invalidateHolder: true,
        operationId: opId,
        idempotentReplay: true,
        mutationAssessment: "committed_superseded",
      };
    }

    if (injected) {
      const current = await ReservationModel.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
        ownerToken: token,
        fencingGeneration: gen,
        status: "reserved",
      }).lean();

      if (!current) {
        const deniedAudit = await writeIndependentDeniedAudit(
          {
            operationId: opId,
            action: "renew_denied",
            outcome: "denied",
            reason: "ownership_mismatch",
            actorAdminIdRedacted: redactId(adminId),
            ownerTokenRedacted: redactOwnerToken(token),
            fencingGeneration: gen,
            meta: { authorizationSource },
          },
          {
            AuditModel,
            ReservationModel,
            OperationModel,
            env,
            actorAdminId: adminId,
            authorizationSource,
            deploymentBinding:
              typeof actor !== "undefined" && actor?.deploymentBinding
                ? actor.deploymentBinding
                : null,
          }
        );
        return {
          ok: false,
          reason: "ownership_mismatch",
          invalidateHolder: true,
          operationId: opId,
          auditDurable: deniedAudit.ok === true,
          auditWriteFailed: deniedAudit.ok !== true,
          indeterminateAudit: deniedAudit.indeterminate === true,
        };
      }

      const leaseExp = current.leaseExpiresAt
        ? new Date(current.leaseExpiresAt).getTime()
        : NaN;
      if (!Number.isFinite(leaseExp)) {
        return { ok: false, reason: "lease_timestamp_malformed", invalidateHolder: true };
      }
      // D32: do not mutate slot outside ALS/TX — refuse without side-effect write.
      if (leaseExp <= when.getTime()) {
        return { ok: false, reason: "lease_expired", invalidateHolder: true };
      }

      const maxExp = current.maxLifetimeExpiresAt
        ? new Date(current.maxLifetimeExpiresAt).getTime()
        : NaN;
      if (!Number.isFinite(maxExp)) {
        return { ok: false, reason: "max_lifetime_malformed", invalidateHolder: true };
      }

      const proposed = when.getTime() + leaseMs;
      const nextLease = new Date(Math.min(proposed, maxExp));
      if (nextLease.getTime() <= when.getTime()) {
        return { ok: false, reason: "max_lifetime_reached", invalidateHolder: true };
      }

      // D32: injected renew slot+journal+audit under ALS via injected TX wrapper.
      const atomicInjected = await runServiceReservationMultiDocumentTransaction({
        ReservationModel,
        OperationModel,
        AuditModel,
        injected: true,
        env,
        deploymentBinding: actor.deploymentBinding || null,
        operationIdentity: buildMutationOperationIdentityFromActor(actor, {
          operationId: opId,
          requestFingerprint: reqFp,
          action: "renew",
        }),
        work: async ({ atomicMode }) => {
          const renewed = await ReservationModel.findOneAndUpdate(
            ownershipUnexpiredFilterInjected(token, gen, when),
            {
              $set: {
                leaseExpiresAt: nextLease,
                lastRenewedAt: when,
                lastError: null,
                lastSuccessfulOperationId: opId,
                lastSuccessfulAction: "renew",
                lastSuccessfulRequestFingerprint: reqFp,
              },
            },
            { new: true, ...sessionOpts(null) }
          );
          if (!renewed) {
            return { kind: "ownership_lost" };
          }
          const committed = await commitJournalAndMandatoryAudit({
            operationId: opId,
            action: "renew",
            requestFingerprint: reqFp,
            actorAdminId: adminId,
            reason: actor.reason,
            fencingGeneration: gen,
            ownerToken: token,
            statusAfter: "reserved",
            leaseExpiresAt: nextLease,
            maxLifetimeExpiresAt: renewed.maxLifetimeExpiresAt,
            binding: renewed.binding,
            auditFields: { meta: { authorizationSource } },
            OperationModel,
            AuditModel,
            ReservationModel,
            session: null,
            atomicMode,
            env,
          });
          if (!committed.ok) {
            return {
              kind: "audit_failed",
              detail: committed.audit?.detail || committed.audit?.reason,
            };
          }
          return { kind: "ok", renewed, nextLease };
        },
      });

      if (atomicInjected.kind === "ownership_lost") {
        return {
          ok: false,
          reason: "ownership_lost",
          invalidateHolder: true,
          operationId: opId,
        };
      }
      if (atomicInjected.kind === "audit_failed") {
        return {
          ok: false,
          reason: "audit_write_failed",
          detail: atomicInjected.detail,
          invalidateHolder: true,
          operationId: opId,
          mutationAssessment: "outcome_indeterminate",
          note: "Injected renew mutated slot but mandatory audit failed — treat as indeterminate; reconcile.",
          canaryExecutionAllowed: false,
        };
      }

      return {
        ok: true,
        leaseExpiresAt: atomicInjected.nextLease,
        fencingGeneration: gen,
        reservation: publicReservationView(atomicInjected.renewed),
        invalidateHolder: false,
        timeAuthority: "injected_clock",
        operationId: opId,
        mutationAssessment: "committed_current",
        currentOwnership: true,
        canaryExecutionAllowed: false,
      };
    }

    // Mongo server time: slot + journal + audit in one multi-doc transaction.
    const atomicRenew = await runServiceReservationMultiDocumentTransaction({
      ReservationModel,
      OperationModel,
      AuditModel,
      injected: Boolean(ReservationModel?.__m81d2Injected),
      env,
      deploymentBinding: actor.deploymentBinding || null,
      operationIdentity: buildMutationOperationIdentityFromActor(actor, {
        operationId: opId,
        requestFingerprint: reqFp,
        action: "renew",
      }),
      work: async ({ session, atomicMode }) => {
        const renewed = await ReservationModel.findOneAndUpdate(
          ownershipUnexpiredFilterServerTime(token, gen),
          renewUpdatePipeline(leaseMs, opId, reqFp),
          { new: true, ...sessionOpts(session) }
        );

        if (!renewed) {
          return { kind: "not_renewed" };
        }

        if (
          !renewed.leaseExpiresAt ||
          !renewed.lastRenewedAt ||
          new Date(renewed.leaseExpiresAt).getTime() <=
            new Date(renewed.lastRenewedAt).getTime()
        ) {
          await ReservationModel.findOneAndUpdate(
            {
              slotKey: M81_CANARY_SLOT_KEY,
              ownerToken: token,
              fencingGeneration: gen,
              status: "reserved",
            },
            { $set: { status: "expired", lastError: "max_lifetime_reached" } },
            sessionOpts(session)
          );
          return { kind: "max_lifetime" };
        }

        await commitJournalAndMandatoryAudit({
          operationId: opId,
          action: "renew",
          requestFingerprint: reqFp,
          actorAdminId: adminId,
          reason: actor.reason,
          fencingGeneration: gen,
          ownerToken: token,
          statusAfter: "reserved",
          leaseExpiresAt: renewed.leaseExpiresAt,
          maxLifetimeExpiresAt: renewed.maxLifetimeExpiresAt,
          binding: renewed.binding,
          auditFields: { meta: { authorizationSource } },
          OperationModel,
          AuditModel,
          ReservationModel,
          session,
          atomicMode,
          env,
        });

        return { kind: "ok", renewed, atomicMode };
      },
    });

    if (atomicRenew.kind === "max_lifetime") {
      return {
        ok: false,
        reason: "max_lifetime_reached",
        invalidateHolder: true,
        timeAuthority: "mongo_server_now",
        operationId: opId,
      };
    }

    if (atomicRenew.kind === "not_renewed") {
      const current = await ReservationModel.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
        ownerToken: token,
        fencingGeneration: gen,
      }).lean();
      if (!current || current.status !== "reserved") {
        const deniedAudit = await writeIndependentDeniedAudit(
          {
            operationId: opId,
            action: "renew_denied",
            outcome: "denied",
            reason: "ownership_mismatch",
            actorAdminIdRedacted: redactId(adminId),
            ownerTokenRedacted: redactOwnerToken(token),
            fencingGeneration: gen,
            meta: { authorizationSource },
          },
          {
            AuditModel,
            ReservationModel,
            OperationModel,
            env,
            actorAdminId: adminId,
            authorizationSource,
            deploymentBinding:
              typeof actor !== "undefined" && actor?.deploymentBinding
                ? actor.deploymentBinding
                : null,
          }
        );
        return {
          ok: false,
          reason: "ownership_mismatch",
          invalidateHolder: true,
          operationId: opId,
          auditDurable: deniedAudit.ok === true,
          auditWriteFailed: deniedAudit.ok !== true,
          indeterminateAudit: deniedAudit.indeterminate === true,
        };
      }
      // D32: no out-of-TX expire side-effect; reclaim/ownership filters enforce expiry.
      return {
        ok: false,
        reason: "lease_expired_or_max_lifetime",
        invalidateHolder: true,
        timeAuthority: "mongo_server_now",
        operationId: opId,
      };
    }

    return {
      ok: true,
      leaseExpiresAt: atomicRenew.renewed.leaseExpiresAt,
      fencingGeneration: gen,
      reservation: publicReservationView(atomicRenew.renewed),
      invalidateHolder: false,
      timeAuthority: "mongo_server_now",
      operationId: opId,
      mutationAssessment: "committed_current",
      currentOwnership: true,
      canaryExecutionAllowed: false,
      atomicMode: atomicRenew.atomicMode,
    };
  } catch (err) {
    const c = classifyReservationStoreError(err);
    return {
      ok: false,
      reason: c.reason,
      detail: c.detail,
      indeterminate: c.indeterminate,
      invalidateHolder: true,
      operationId: opId,
      mutationAssessment: c.indeterminate
        ? "outcome_indeterminate"
        : undefined,
      nonTransactionalFallback: c.nonTransactionalFallback,
      rolledBack: c.rolledBack || false,
      note: c.indeterminate
        ? "Renew outcome uncertain — reconcile read-only; do not blind-retry."
        : c.reason === "transactions_required_unsupported_topology"
          ? "Replica-set (or mongos) transactions required; no non-transactional fallback."
          : undefined,
      canaryExecutionAllowed: false,
    };
  }
}

export async function renewCanaryReservation(opts = {}) {
  const { routePublicM81Mutation } = await import("./m81MutationIsolation/routePublicMutation.js");
  return routePublicM81Mutation("renew", opts, () =>
    finalizePublicReservationCall(
      () => renewCanaryReservationImpl(opts),
      { operationId: opts?.operationId }
    )
  );
}

/**
 * Release only if token+fencing match.
 */
async function releaseCanaryReservationImpl({
  ownerToken,
  fencingGeneration,
  mutationAuthority = null,
  actorAdminId = null,
  reason = "released",
  now = new Date(),
  env = process.env,
  ReservationModel = M81CanaryReservation,
  AuditModel = M81CanaryReservationAudit,
  OperationModel = M81CanaryReservationOperation,
  operationId = null,
} = {}) {
  OperationModel = resolveOperationModel(ReservationModel, OperationModel);
  const when = parseNow(now) || new Date();
  const token = String(ownerToken || "");
  const gen = Number(fencingGeneration);
  if (!token || !Number.isFinite(gen)) {
    return { ok: false, reason: "ownership_required" };
  }
  const actor = authorizeReservationMutation({
    mutationAuthority,
    actorAdminId,
    reason,
    env,
    action: "release",
  });
  if (!actor.ok) {
    return {
      ok: false,
      reason: actor.reason,
      authorizationSource: actor.authorizationSource || null,
      canaryExecutionAllowed: false,
    };
  }
  const adminId = actor.adminId;
  const why = actor.reason;
  const authorizationSource = actor.authorizationSource;
  const opId = operationId || crypto.randomUUID();
  const reqFp = buildReservationRequestFingerprint({
    action: "release",
    actorAdminId: adminId,
    reason: why,
    fencingGeneration: gen,
    authorizationSource,
  });

  try {
    const idem = await resolveMutationIdempotency({
      operationId: opId,
      expectedOkActions: ["release"],
      expectedDeniedActions: ["release_denied"],
      requestFingerprint: reqFp,
      ownerToken: token,
      fencingGeneration: gen,
      ReservationModel,
      AuditModel,
      OperationModel,
      env,
      deploymentBinding: actor.deploymentBinding || null,
    });
    if (idem.kind === "indeterminate") {
      return {
        ok: false,
        reason: idem.reason,
        detail: idem.detail,
        indeterminate: true,
        operationId: opId,
        mutationAssessment: "outcome_indeterminate",
      };
    }
    if (idem.kind === "conflict") {
      return {
        ok: false,
        reason: idem.reason || "operation_id_conflict",
        detail: idem.detail || null,
        operationId: opId,
        mutationAssessment: "operation_id_conflict",
        operatorReviewRequired: idem.operatorReview === true,
        slotFingerprintClass: idem.slotFingerprintClass || null,
        note: idem.note || undefined,
      };
    }
    if (idem.kind === "replay_denied") {
      return {
        ok: false,
        reason: idem.reason || "release_denied",
        idempotentReplay: true,
        operationId: opId,
        mutationAssessment: "confirmed_not_committed",
      };
    }
    if (idem.kind === "committed_superseded") {
      return {
        ok: false,
        reason: idem.reason || "operation_committed_superseded",
        idempotentReplay: true,
        currentOwnership: false,
        operation: publicOperationView(idem.journal),
        reservation: publicReservationView(idem.slot),
        operationId: opId,
        mutationAssessment: "committed_superseded",
      };
    }
    if (
      (idem.kind === "replay_ok" || idem.kind === "replay_ok_pending_audit") &&
      idem.currentOwnership &&
      idem.slot?.status === "released" &&
      Number(idem.slot.fencingGeneration) === gen
    ) {
      return {
        ok: true,
        reservation: publicReservationView(idem.slot),
        operation: publicOperationView(idem.journal),
        operationId: opId,
        idempotentReplay: true,
        mutationAssessment:
          idem.kind === "replay_ok_pending_audit"
            ? "committed_audit_missing"
            : "committed_current",
      };
    }
    if (idem.kind === "completed_state_changed" || idem.kind === "replay_ok") {
      return {
        ok: false,
        reason: "operation_already_completed_state_changed",
        operationId: opId,
        idempotentReplay: true,
        mutationAssessment: "committed_superseded",
      };
    }

    const injected = usesInjectedClock(ReservationModel);
    const atomicRelease = await runServiceReservationMultiDocumentTransaction({
      ReservationModel,
      OperationModel,
      AuditModel,
      injected,
      env,
      deploymentBinding: actor.deploymentBinding || null,
      operationIdentity: buildMutationOperationIdentityFromActor(actor, {
        operationId: opId,
        requestFingerprint: reqFp,
        action: "release",
      }),
      work: async ({ session, atomicMode }) => {
        const released = await ReservationModel.findOneAndUpdate(
          {
            slotKey: M81_CANARY_SLOT_KEY,
            ownerToken: token,
            fencingGeneration: gen,
            status: "reserved",
          },
          {
            $set: {
              status: "released",
              releasedAt: when,
              ownerToken: null,
              leaseExpiresAt: null,
              lastError: null,
              lastSuccessfulOperationId: opId,
              lastSuccessfulAction: "release",
              lastSuccessfulRequestFingerprint: reqFp,
            },
          },
          { new: true, ...sessionOpts(session) }
        );

        if (!released) {
          return { kind: "not_released" };
        }

        const committed = await commitJournalAndMandatoryAudit({
          operationId: opId,
          action: "release",
          requestFingerprint: reqFp,
          actorAdminId: adminId,
          reason: why,
          fencingGeneration: gen,
          ownerToken: null,
          statusAfter: "released",
          binding: released.binding,
          auditFields: {
            ownerTokenRedacted: redactOwnerToken(token),
            meta: { authorizationSource },
          },
          OperationModel,
          AuditModel,
          ReservationModel,
          session,
          atomicMode,
          env,
        });

        if (!committed.ok) {
          return {
            kind: "audit_failed_injected",
            released,
            audit: committed.audit,
          };
        }

        return { kind: "ok", released, atomicMode };
      },
    });

    if (atomicRelease.kind === "not_released") {
      const cur = await ReservationModel.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
      }).lean();
      if (
        cur &&
        String(cur.lastSuccessfulOperationId || "") === opId &&
        cur.status === "released"
      ) {
        return {
          ok: true,
          reservation: publicReservationView(cur),
          operationId: opId,
          idempotentReplay: true,
        };
      }
      const deniedAudit = await writeIndependentDeniedAudit(
        {
          operationId: opId,
          action: "release_denied",
          outcome: "denied",
          reason: "ownership_mismatch_or_not_reserved",
          actorAdminIdRedacted: redactId(adminId),
          ownerTokenRedacted: redactOwnerToken(token),
          fencingGeneration: gen,
        },
        { AuditModel, ReservationModel, OperationModel, env, actorAdminId: adminId, authorizationSource, deploymentBinding: typeof actor !== "undefined" && actor?.deploymentBinding ? actor.deploymentBinding : null }
      );
      return {
        ok: false,
        reason: "ownership_mismatch_or_not_reserved",
        operationId: opId,
        auditDurable: deniedAudit.ok === true,
        auditWriteFailed: deniedAudit.ok !== true,
        indeterminateAudit: deniedAudit.indeterminate === true,
      };
    }

    if (atomicRelease.kind === "audit_failed_injected") {
      return {
        ok: false,
        reason: "audit_write_failed",
        detail:
          atomicRelease.audit?.detail || atomicRelease.audit?.reason || null,
        operationId: opId,
        mutationAssessment: "outcome_indeterminate",
        note: "Injected release mutated slot but mandatory audit failed — reconcile read-only.",
        canaryExecutionAllowed: false,
      };
    }

    return {
      ok: true,
      reservation: publicReservationView(atomicRelease.released),
      operationId: opId,
      mutationAssessment: "committed_current",
      canaryExecutionAllowed: false,
      atomicMode: atomicRelease.atomicMode,
    };
  } catch (err) {
    const c = classifyReservationStoreError(err);
    return {
      ok: false,
      reason: c.reason,
      detail: c.detail,
      indeterminate: c.indeterminate,
      operationId: opId,
      mutationAssessment: c.indeterminate
        ? "outcome_indeterminate"
        : undefined,
      nonTransactionalFallback: c.nonTransactionalFallback,
      rolledBack: c.rolledBack || false,
      note: c.indeterminate
        ? "Release outcome uncertain — reconcile read-only; do not blind-retry."
        : c.reason === "transactions_required_unsupported_topology"
          ? "Replica-set (or mongos) transactions required; no non-transactional fallback."
          : undefined,
    };
  }
}

export async function releaseCanaryReservation(opts = {}) {
  const { routePublicM81Mutation } = await import("./m81MutationIsolation/routePublicMutation.js");
  return routePublicM81Mutation("release", opts, () =>
    finalizePublicReservationCall(
      () => releaseCanaryReservationImpl(opts),
      { operationId: opts?.operationId }
    )
  );
}

/**
 * Invalidate current reservation (evidence change). Token+fencing required unless forceExpiredSlot.
 */
async function invalidateCanaryReservationImpl({
  ownerToken,
  fencingGeneration,
  reason = "evidence_changed",
  now = new Date(),
  env = process.env,
  ReservationModel = M81CanaryReservation,
  AuditModel = M81CanaryReservationAudit,
  OperationModel = M81CanaryReservationOperation,
  mutationAuthority = null,
  actorAdminId = null,
  operationId = null,
} = {}) {
  OperationModel = resolveOperationModel(ReservationModel, OperationModel);
  const when = parseNow(now) || new Date();
  const token = String(ownerToken || "");
  const gen = Number(fencingGeneration);
  if (!token || !Number.isFinite(gen)) {
    return { ok: false, reason: "ownership_required" };
  }
  const actor = authorizeReservationMutation({
    mutationAuthority,
    actorAdminId,
    reason,
    env,
    action: "invalidate",
  });
  if (!actor.ok) {
    return {
      ok: false,
      reason: actor.reason,
      authorizationSource: actor.authorizationSource || null,
      canaryExecutionAllowed: false,
    };
  }
  const adminId = actor.adminId;
  const opId = operationId || crypto.randomUUID();
  const why = actor.reason;
  const authorizationSource = actor.authorizationSource;
  const reqFp = buildReservationRequestFingerprint({
    action: "invalidate",
    actorAdminId: adminId,
    reason: why,
    fencingGeneration: gen,
    authorizationSource,
  });

  try {
    const idem = await resolveMutationIdempotency({
      operationId: opId,
      expectedOkActions: ["invalidate", "compensate_invalidate"],
      requestFingerprint: reqFp,
      ownerToken: token,
      fencingGeneration: gen,
      ReservationModel,
      AuditModel,
      OperationModel,
      env,
      deploymentBinding: actor.deploymentBinding || null,
    });
    if (idem.kind === "indeterminate") {
      return {
        ok: false,
        reason: idem.reason,
        detail: idem.detail,
        indeterminate: true,
        operationId: opId,
        mutationAssessment: "outcome_indeterminate",
      };
    }
    if (idem.kind === "conflict") {
      return {
        ok: false,
        reason: idem.reason || "operation_id_conflict",
        detail: idem.detail || null,
        operationId: opId,
        mutationAssessment: "operation_id_conflict",
        operatorReviewRequired: idem.operatorReview === true,
        slotFingerprintClass: idem.slotFingerprintClass || null,
        note: idem.note || undefined,
      };
    }
    if (idem.kind === "committed_superseded") {
      return {
        ok: false,
        reason: idem.reason || "operation_committed_superseded",
        idempotentReplay: true,
        currentOwnership: false,
        operation: publicOperationView(idem.journal),
        reservation: publicReservationView(idem.slot),
        operationId: opId,
        mutationAssessment: "committed_superseded",
      };
    }
    if (
      (idem.kind === "replay_ok" || idem.kind === "replay_ok_pending_audit") &&
      idem.currentOwnership &&
      idem.slot?.status === "invalidated" &&
      Number(idem.slot.fencingGeneration) === gen
    ) {
      return {
        ok: true,
        reservation: publicReservationView(idem.slot),
        operation: publicOperationView(idem.journal),
        operationId: opId,
        idempotentReplay: true,
        mutationAssessment:
          idem.kind === "replay_ok_pending_audit"
            ? "committed_audit_missing"
            : "committed_current",
      };
    }
    if (idem.kind === "completed_state_changed" || idem.kind === "replay_ok") {
      return {
        ok: false,
        reason: "operation_already_completed_state_changed",
        operationId: opId,
        idempotentReplay: true,
        mutationAssessment: "committed_superseded",
      };
    }

    const injected = usesInjectedClock(ReservationModel);
    const atomicInvalidate = await runServiceReservationMultiDocumentTransaction({
      ReservationModel,
      OperationModel,
      AuditModel,
      injected,
      env,
      deploymentBinding: actor.deploymentBinding || null,
      operationIdentity: buildMutationOperationIdentityFromActor(actor, {
        operationId: opId,
        requestFingerprint: reqFp,
        action: "invalidate",
      }),
      work: async ({ session, atomicMode }) => {
        const doc = await ReservationModel.findOneAndUpdate(
          {
            slotKey: M81_CANARY_SLOT_KEY,
            ownerToken: token,
            fencingGeneration: gen,
            status: "reserved",
          },
          {
            $set: {
              status: "invalidated",
              invalidatedAt: when,
              invalidationReason: String(reason).slice(0, 200),
              ownerToken: null,
              leaseExpiresAt: null,
              lastSuccessfulOperationId: opId,
              lastSuccessfulAction: "invalidate",
              lastSuccessfulRequestFingerprint: reqFp,
            },
          },
          { new: true, ...sessionOpts(session) }
        );
        if (!doc) {
          return { kind: "not_invalidated" };
        }

        const committed = await commitJournalAndMandatoryAudit({
          operationId: opId,
          action: "invalidate",
          requestFingerprint: reqFp,
          actorAdminId: adminId,
          reason: why,
          fencingGeneration: gen,
          ownerToken: null,
          statusAfter: "invalidated",
          binding: doc.binding,
          auditFields: {
            ownerTokenRedacted: redactOwnerToken(token),
            meta: { authorizationSource },
          },
          OperationModel,
          AuditModel,
          ReservationModel,
          session,
          atomicMode,
          env,
        });

        if (!committed.ok) {
          return { kind: "audit_failed_injected", doc, audit: committed.audit };
        }

        return { kind: "ok", doc, atomicMode };
      },
    });

    if (atomicInvalidate.kind === "not_invalidated") {
      const cur = await ReservationModel.findOne({
        slotKey: M81_CANARY_SLOT_KEY,
      }).lean();
      if (
        cur &&
        String(cur.lastSuccessfulOperationId || "") === opId &&
        cur.status === "invalidated"
      ) {
        return {
          ok: true,
          reservation: publicReservationView(cur),
          operationId: opId,
          idempotentReplay: true,
        };
      }
      return {
        ok: false,
        reason: "ownership_mismatch_or_not_reserved",
        operationId: opId,
      };
    }

    if (atomicInvalidate.kind === "audit_failed_injected") {
      return {
        ok: false,
        reason: "audit_write_failed",
        detail:
          atomicInvalidate.audit?.detail ||
          atomicInvalidate.audit?.reason ||
          null,
        operationId: opId,
        mutationAssessment: "outcome_indeterminate",
        note: "Injected invalidate mutated slot but mandatory audit failed — reconcile read-only.",
        canaryExecutionAllowed: false,
      };
    }

    return {
      ok: true,
      reservation: publicReservationView(atomicInvalidate.doc),
      operationId: opId,
      mutationAssessment: "committed_current",
      canaryExecutionAllowed: false,
      atomicMode: atomicInvalidate.atomicMode,
    };
  } catch (err) {
    const c = classifyReservationStoreError(err);
    return {
      ok: false,
      reason: c.reason,
      detail: c.detail,
      indeterminate: c.indeterminate,
      operationId: opId,
      mutationAssessment: c.indeterminate
        ? "outcome_indeterminate"
        : undefined,
      nonTransactionalFallback: c.nonTransactionalFallback,
      rolledBack: c.rolledBack || false,
      note:
        c.reason === "transactions_required_unsupported_topology"
          ? "Replica-set (or mongos) transactions required; no non-transactional fallback."
          : undefined,
    };
  }
}

export async function invalidateCanaryReservation(opts = {}) {
  const { routePublicM81Mutation } = await import("./m81MutationIsolation/routePublicMutation.js");
  return routePublicM81Mutation("invalidate", opts, () =>
    finalizePublicReservationCall(
      () => invalidateCanaryReservationImpl(opts),
      { operationId: opts?.operationId }
    )
  );
}

/**
 * D32: ownership check is read-only (no findOneAndUpdate side effects).
 * D28.1: public boundary always finalizes (observed_only — never confirmed_committed).
 */
async function assertCanaryReservationOwnershipImpl({
  ownerToken,
  fencingGeneration,
  now = undefined,
  ReservationModel = M81CanaryReservation,
  AuditModel = M81CanaryReservationAudit,
} = {}) {
  void AuditModel;
  const injected = usesInjectedClock(ReservationModel);
  let when = null;
  if (injected) {
    when = parseNow(now ?? new Date());
    if (!when) return { ok: false, reason: "invalid_now_timestamp" };
    const skew = assertCallerNowSane(when);
    if (!skew.ok) return { ok: false, reason: skew.reason };
  }
  const token = String(ownerToken || "");
  const gen = Number(fencingGeneration);
  if (!token || !Number.isFinite(gen)) {
    return { ok: false, reason: "ownership_required" };
  }

  try {
    const filter = injected
      ? ownershipUnexpiredFilterInjected(token, gen, when)
      : ownershipUnexpiredFilterServerTime(token, gen);
    const doc = await leanFindOne(ReservationModel, filter, {
      includeOwnerToken: true,
    });
    if (!doc) {
      return {
        ok: false,
        reason: "ownership_mismatch_or_expired",
        timeAuthority: injected ? "injected_clock" : "mongo_server_now",
      };
    }
    return {
      ok: true,
      fencingGeneration: doc.fencingGeneration,
      binding: doc.binding,
      leaseExpiresAt: doc.leaseExpiresAt,
      maxLifetimeExpiresAt: doc.maxLifetimeExpiresAt,
      reservation: publicReservationView(doc),
      timeAuthority: injected ? "injected_clock" : "mongo_server_now",
      mutationAssessment: "observed_only",
      outcomeClass: M81_RESERVATION_OUTCOME_CLASS.OBSERVED_ONLY,
      readOnly: true,
    };
  } catch (err) {
    const c = classifyReservationStoreError(err);
    return {
      ok: false,
      reason: c.reason,
      detail: c.detail,
      indeterminate: c.indeterminate,
    };
  }
}

export async function assertCanaryReservationOwnership(opts = {}) {
  return finalizePublicReservationCall(
    () => assertCanaryReservationOwnershipImpl(opts),
    {}
  );
}

/**
 * Read-only reconciliation of the singleton slot after uncertain mutations.
 * Never renews, reclaims, releases, or executes canary.
 */
async function reconcileCanaryReservationSlotImpl({
  ReservationModel = M81CanaryReservation,
  AuditModel = M81CanaryReservationAudit,
  OperationModel = M81CanaryReservationOperation,
  expectedOwnerToken = null,
  expectedFencingGeneration = null,
  operationId = null,
  expectedAction = null,
  env = process.env,
  verifyAuditIntegrity = true,
} = {}) {
  OperationModel = resolveOperationModel(ReservationModel, OperationModel);
  try {
    // D8: never load ownerToken into reconcile results.
    let q = ReservationModel.findOne({ slotKey: M81_CANARY_SLOT_KEY });
    if (q && typeof q.select === "function" && !ReservationModel.__m81d2Injected) {
      q = q.select(SLOT_PUBLIC_PROJECTION);
    }
    const doc = q && typeof q.lean === "function" ? await q.lean() : await q;
    if (!doc) {
      return {
        ok: true,
        outcome: "missing_slot",
        mutationAssessment: "slot_missing",
        reservation: null,
        canaryExecutionAllowed: false,
        m81Status: "CRITICAL_OPEN",
        note: "read-only reconcile — no mutation",
      };
    }

    const view = publicReservationView(doc);
    let ownershipMatch = null;
    if (expectedOwnerToken != null || expectedFencingGeneration != null) {
      // Prove match via filtered query — do not read/return the slot token.
      const matchFilter = {
        slotKey: M81_CANARY_SLOT_KEY,
      };
      if (expectedOwnerToken != null) {
        matchFilter.ownerToken = String(expectedOwnerToken);
      }
      if (expectedFencingGeneration != null) {
        matchFilter.fencingGeneration = Number(expectedFencingGeneration);
      }
      let mq = ReservationModel.findOne(matchFilter);
      if (mq && typeof mq.select === "function" && !ReservationModel.__m81d2Injected) {
        mq = mq.select({ _id: 1, fencingGeneration: 1 });
      }
      const matched =
        mq && typeof mq.lean === "function" ? await mq.lean() : await mq;
      ownershipMatch = Boolean(matched);
    }

    let mutationAssessment = "observed_only";
    let auditRecord = null;
    let journal = null;
    let journalAuditDivergence = null;
    const opId = operationId ? String(operationId).trim() : "";
    if (opId) {
      auditRecord = await leanFindOne(AuditModel, { operationId: opId });
      journal = await leanFindOne(OperationModel, {
        operationId: opId,
      });
      const slotOp = String(doc.lastSuccessfulOperationId || "");
      if (journal?.status === "committed_current" && slotOp === opId) {
        mutationAssessment = journal.auditWritten || auditRecord?.outcome === "ok"
          ? "committed_current"
          : "committed_audit_missing";
      } else if (
        journal?.status === "committed_current" &&
        slotOp !== opId
      ) {
        // Journal claims current ownership but slot disagrees — fail closed.
        mutationAssessment = "operation_id_conflict";
        journalAuditDivergence = "journal_current_slot_diverged";
      } else if (journal?.status === "committed_superseded") {
        mutationAssessment = "committed_superseded";
      } else if (journal?.status === "compensated") {
        mutationAssessment = "committed_superseded";
      } else if (journal?.status === "denied" || auditRecord?.outcome === "denied") {
        mutationAssessment = "confirmed_not_committed";
      } else if (auditRecord?.outcome === "ok" && slotOp === opId) {
        mutationAssessment = "committed_current";
      } else if (auditRecord?.outcome === "ok" && slotOp !== opId) {
        mutationAssessment = "committed_superseded";
      } else if (!auditRecord && !journal && slotOp === opId) {
        mutationAssessment = "committed_audit_missing";
      } else if (!auditRecord && !journal && slotOp !== opId) {
        mutationAssessment =
          ownershipMatch === false
            ? "committed_superseded"
            : "outcome_indeterminate";
      } else if (journal?.status === "pending" && slotOp === opId) {
        mutationAssessment = "committed_audit_missing";
        journalAuditDivergence = "journal_pending_slot_committed";
      } else if (journal?.status === "pending") {
        mutationAssessment = "outcome_indeterminate";
      } else {
        mutationAssessment = "outcome_indeterminate";
      }
      if (
        journal &&
        auditRecord &&
        String(journal.action) !== String(auditRecord.action) &&
        !(
          String(auditRecord.action).endsWith("_denied") &&
          journal.status === "denied"
        )
      ) {
        mutationAssessment = "operation_id_conflict";
        journalAuditDivergence = "audit_action_mismatch";
      }
      if (
        journal &&
        auditRecord &&
        journal.fencingGeneration != null &&
        auditRecord.fencingGeneration != null &&
        Number(journal.fencingGeneration) !== Number(auditRecord.fencingGeneration)
      ) {
        mutationAssessment = "operation_id_conflict";
        journalAuditDivergence = "audit_generation_mismatch";
      }
      if (
        expectedAction &&
        ((auditRecord && String(auditRecord.action) !== String(expectedAction)) ||
          (journal && String(journal.action) !== String(expectedAction)))
      ) {
        mutationAssessment = "operation_id_conflict";
      }

      // D17: cross-check uncertain-commit helper — never invent success without evidence.
      const uncertain = assessUncertainCommitFromDurableEvidence({
        operationId: opId,
        slot: doc,
        journal,
        audit: auditRecord,
      });
      if (
        uncertain.mutationAssessment === "operation_id_conflict" ||
        uncertain.journalSlotInconsistency
      ) {
        mutationAssessment = "operation_id_conflict";
        journalAuditDivergence =
          journalAuditDivergence || "journal_current_slot_diverged";
      }
    }

    let auditIntegrity = null;
    let auditIntegritySummary = {
      auditIntegrityTrusted: false,
      auditIntegrityStatus: "skipped",
      auditIntegrityFindings: [],
    };
    if (verifyAuditIntegrity) {
      // Skip mongoose buffering when callers inject fake ReservationModel but
      // leave the default disconnected AuditModel (unit/fake-store tests).
      const auditStoreUsable =
        Boolean(AuditModel?.__m81d2Injected) ||
        Array.isArray(AuditModel?.rows) ||
        mongoose.connection?.readyState === 1;
      if (auditStoreUsable) {
        auditIntegrity = await verifyReservationAuditIntegrity({
          AuditModel,
          ReservationModel,
          slotKey: M81_CANARY_SLOT_KEY,
          env,
        });
        auditIntegritySummary = classifyAuditIntegrityForReconcile(auditIntegrity);
        // Fail-closed: never report trusted audit history when integrity fails.
        // Does not rewrite mutationAssessment success/failure without durable evidence,
        // but demotes trusted status and surfaces findings.
        if (
          auditIntegritySummary.auditIntegrityStatus === "failed" &&
          mutationAssessment === "committed_current"
        ) {
          journalAuditDivergence =
            journalAuditDivergence || "audit_integrity_verification_failed";
        }
      } else {
        auditIntegritySummary = {
          auditIntegrityTrusted: false,
          auditIntegrityStatus: "skipped",
          auditIntegrityFindings: ["audit_store_unavailable_for_integrity_check"],
        };
      }
    }

    return {
      ok: true,
      outcome: "observed",
      mutationAssessment,
      status: doc.status,
      fencingGeneration: doc.fencingGeneration,
      leaseExpiresAt: doc.leaseExpiresAt || null,
      maxLifetimeExpiresAt: doc.maxLifetimeExpiresAt || null,
      lastSuccessfulOperationId: doc.lastSuccessfulOperationId || null,
      lastSuccessfulAction: doc.lastSuccessfulAction || null,
      ownershipMatch,
      staleOwnership: ownershipMatch === false,
      auditOutcome: auditRecord?.outcome || null,
      auditAction: auditRecord?.action || null,
      journalAuditDivergence,
      ...auditIntegritySummary,
      auditIntegrityClassification: "database_local_tamper_evidence",
      auditIntegrityChecked: Boolean(verifyAuditIntegrity),
      operation: publicOperationView(journal),
      reservation: view,
      canaryExecutionAllowed: false,
      notPermanentAuthorization: true,
      m81Status: "CRITICAL_OPEN",
      leaseNotExtendedByReconcile: true,
      timeAuthorityHint: "compare leaseExpiresAt to Mongo server time via assert/renew",
      note: "read-only reconcile — no renew/reclaim/release/execute; does not extend leases; audit integrity is database-local tamper evidence only",
    };
  } catch (err) {
    const c = classifyReservationStoreError(err);
    return {
      ok: false,
      outcome: "indeterminate",
      mutationAssessment: "reconcile_store_uncertain",
      reason: c.reason,
      detail: c.detail,
      indeterminate: true,
      canaryExecutionAllowed: false,
      m81Status: "CRITICAL_OPEN",
    };
  }
}

export async function reconcileCanaryReservationSlot(opts = {}) {
  return finalizePublicReservationCall(async () => {
    const raw = await reconcileCanaryReservationSlotImpl(opts);
    return {
      ...raw,
      outcomeClass:
        raw?.mutationAssessment === "committed_current"
          ? M81_RESERVATION_OUTCOME_CLASS.OBSERVED_ONLY
          : raw?.mutationAssessment === "confirmed_not_committed"
            ? M81_RESERVATION_OUTCOME_CLASS.OBSERVED_ONLY
            : raw?.indeterminate === true ||
                raw?.mutationAssessment === "outcome_indeterminate" ||
                raw?.mutationAssessment === "reconcile_store_uncertain" ||
                raw?.mutationAssessment === "committed_audit_missing" ||
                raw?.inconsistentEvidence === true
              ? M81_RESERVATION_OUTCOME_CLASS.RECONCILIATION_REQUIRED
              : raw?.mutationAssessment === "operation_id_conflict"
                ? M81_RESERVATION_OUTCOME_CLASS.OPERATION_ID_CONFLICT
                : M81_RESERVATION_OUTCOME_CLASS.OBSERVED_ONLY,
      operatorReviewRequired:
        raw?.indeterminate === true ||
        raw?.mutationAssessment === "outcome_indeterminate" ||
        raw?.mutationAssessment === "reconcile_store_uncertain" ||
        raw?.mutationAssessment === "committed_audit_missing" ||
        raw?.mutationAssessment === "operation_id_conflict" ||
        raw?.inconsistentEvidence === true ||
        raw?.auditIntegrity?.ok === false,
      readOnly: true,
      leaseNotExtendedByReconcile: true,
    };
  }, { operationId: opts?.operationId });
}

/**
 * Read-only JIT revalidation before any hypothetical canary authorization.
 * Does NOT execute canary. Requires fresh provider evidence (injected) + app evidence.
 */
async function revalidateCanaryReservationJustInTimeImpl({
  ownerToken,
  fencingGeneration,
  providerFetch,
  candidate,
  env = process.env,
  now = new Date().toISOString(),
  ReservationModel = M81CanaryReservation,
  AuditModel = M81CanaryReservationAudit,
  deliveryPath = null,
} = {}) {
  const blockers = [];
  const ownership = await assertCanaryReservationOwnership({
    ownerToken,
    fencingGeneration,
    now,
    ReservationModel,
    AuditModel,
  });
  if (!ownership.ok) {
    blockers.push(ownership.reason || "ownership_invalid");
    const jitDeploy = mintReservationDeploymentBinding();
    const deniedAudit = await writeIndependentDeniedAudit(
      {
        operationId: crypto.randomUUID(),
        action: "jit_revalidate",
        outcome: "denied",
        reason: blockers.join(","),
        fencingGeneration: Number(fencingGeneration) || null,
        ownerTokenRedacted: redactOwnerToken(ownerToken),
      },
      {
        AuditModel,
        ReservationModel,
        env,
        actorAdminId: M81_JIT_SERVICE_IDENTITY,
        authorizationSource: AUTH_SOURCES.INTERNAL_SERVICE,
        // D32: JIT denied-audit must bind process deployment identity.
        deploymentBinding: jitDeploy.ok ? jitDeploy.binding : null,
      }
    );
    return {
      ok: false,
      blockers,
      decisionKind: "jit_validation_only",
      reusableAuthorization: false,
      authorizationPermit: null,
      notACapability: true,
      canaryExecutionAllowed: false,
      m81Status: "CRITICAL_OPEN",
      auditDurable: deniedAudit.ok === true,
      auditWriteFailed: deniedAudit.ok !== true,
      indeterminateAudit: deniedAudit.indeterminate === true,
    };
  }

  const inventoryEvidence = assessProviderInventoryEvidence(providerFetch, {
    now,
    env,
  });
  if (!inventoryEvidence.ok) {
    blockers.push(...inventoryEvidence.blockers);
  }

  const binding = ownership.binding || {};
  if (
    candidate?.applicationPhoneNumberId &&
    binding.applicationPhoneNumberId &&
    String(candidate.applicationPhoneNumberId) !== String(binding.applicationPhoneNumberId)
  ) {
    blockers.push("did_changed_under_reservation");
  }
  if (
    candidate?.applicationOwnerId &&
    binding.ownerUserId &&
    String(candidate.applicationOwnerId) !== String(binding.ownerUserId)
  ) {
    blockers.push("owner_changed_under_reservation");
  }

  const eligibility = evaluateCanaryEligibility({
    candidate: candidate || {
      providerInventoryMissing: true,
      telephonyCredentialStatus: "missing",
    },
    env,
    deliveryPath,
    inventoryEvidence,
    now,
  });
  if (!eligibility.eligible) {
    blockers.push(...(eligibility.blockers || ["candidate_ineligible"]));
  }

  const currentFp = buildCanaryEvidenceFingerprint({
    applicationPhoneNumberId: candidate?.applicationPhoneNumberId || binding.applicationPhoneNumberId,
    ownerUserId: candidate?.applicationOwnerId || binding.ownerUserId,
    e164: candidate?.e164 || binding.e164,
    providerPhoneNumberId:
      candidate?.providerPhoneNumberId || binding.providerPhoneNumberId,
    providerConnectionId: candidate?.providerConnectionIdRedacted || null,
    providerClassification:
      candidate?.providerClassification || binding.providerClassification,
    applicationResourceId: candidate?.applicationResourceId || null,
    credentialStatus:
      candidate?.telephonyCredentialStatus || binding.credentialStatus,
    sipUsername: candidate?.telephonySipUsername || null,
    credentialConnectionId:
      candidate?.telephonyCredentialConnectionId || binding.credentialConnectionId,
    inventoryFetchedAt: inventoryEvidence.fetchedAt,
    inventoryEvidenceSource: inventoryEvidence.evidenceSource,
    accountScope: inventoryEvidence.accountScope?.expected || binding.providerAccountScope,
    featureDeliveryEnabled: isInboundCallControlDeliveryEnabled(env),
    inboundConnectionId: env.TELNYX_INBOUND_CONNECTION_ID,
    credentialConnectionEnvId: env.TELNYX_CONNECTION_ID,
  });

  if (
    binding.evidenceFingerprint &&
    currentFp !== binding.evidenceFingerprint
  ) {
    blockers.push("evidence_fingerprint_changed");
  }

  // Config drift vs binding
  if (
    binding.inboundConnectionId &&
    String(env.TELNYX_INBOUND_CONNECTION_ID || "") !== String(binding.inboundConnectionId)
  ) {
    blockers.push("inbound_connection_config_changed");
  }
  if (
    binding.credentialConnectionEnvId &&
    String(env.TELNYX_CONNECTION_ID || "") !== String(binding.credentialConnectionEnvId)
  ) {
    blockers.push("credential_connection_config_changed");
  }
  if (
    binding.deliveryEnabled != null &&
    isInboundCallControlDeliveryEnabled(env) !== Boolean(binding.deliveryEnabled)
  ) {
    blockers.push("delivery_flag_changed");
  }
  if (
    binding.sharedInboundBindAllowed != null &&
    parseAllowSharedInbound(env) !== Boolean(binding.sharedInboundBindAllowed)
  ) {
    blockers.push("shared_inbound_flag_changed");
  }
  if (
    binding.providerAccountScope &&
    String(env.M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE || "") !==
      String(binding.providerAccountScope)
  ) {
    blockers.push("provider_account_scope_changed");
  }

  let uniq = [...new Set(blockers)];

  if (uniq.includes("evidence_fingerprint_changed")) {
    // D18.2: mint only at this JIT mutation point via module-private helper.
    // No public issuer bootstrap; actor fixed; invalidate-only.
    // D31.1: never let invalidate/authority failures erase JIT blockers —
    // revalidation must remain fail-closed with explicit evidence reasons.
    const jitAuth = mintJitInvalidateAuthorityForWorkflow(
      "jit_evidence_fingerprint_changed"
    );
    if (jitAuth.ok) {
      try {
        const inv = await invalidateCanaryReservation({
          ownerToken,
          fencingGeneration,
          mutationAuthority: jitAuth.authority,
          reason: jitAuth.reason,
          now,
          env,
          ReservationModel,
          AuditModel,
        });
        if (inv && inv.ok === false) {
          uniq = [
            ...new Set([
              ...uniq,
              `jit_invalidate_refused:${inv.reason || "unknown"}`,
            ]),
          ];
        }
      } catch (invErr) {
        uniq = [
          ...new Set([
            ...uniq,
            `jit_invalidate_exception:${String(invErr?.reason || invErr?.code || invErr?.message || "error").slice(0, 80)}`,
          ]),
        ];
      }
    } else {
      uniq = [
        ...new Set([
          ...uniq,
          `jit_invalidate_authority_refused:${jitAuth.reason || "unknown"}`,
        ]),
      ];
    }
  }

  // Final fence: re-assert ownership+unexpired lease AFTER evidence work so a
  // reclaim during JIT cannot yield a stale ok decision.
  let finalOwnership = null;
  if (uniq.length === 0) {
    finalOwnership = await assertCanaryReservationOwnership({
      ownerToken,
      fencingGeneration,
      now,
      ReservationModel,
      AuditModel,
    });
    if (!finalOwnership.ok) {
      uniq = [...new Set([...uniq, "ownership_lost_before_jit_decision"])];
    } else if (
      Number(finalOwnership.fencingGeneration) !== Number(ownership.fencingGeneration)
    ) {
      uniq = [...new Set([...uniq, "fencing_generation_changed"])];
    } else if (
      binding.evidenceFingerprint &&
      finalOwnership.binding?.evidenceFingerprint &&
      String(finalOwnership.binding.evidenceFingerprint) !==
        String(binding.evidenceFingerprint)
    ) {
      uniq = [...new Set([...uniq, "binding_changed_under_reservation"])];
    }
  }

  const ok = uniq.length === 0;
  const decisionLease =
    finalOwnership?.leaseExpiresAt || ownership.leaseExpiresAt || null;

  const jitDeployFinal = mintReservationDeploymentBinding();
  const jitAudit = await writeIndependentDeniedAudit(
    {
      operationId: crypto.randomUUID(),
      action: "jit_revalidate",
      outcome: ok ? "ok" : "denied",
      reason: ok ? "jit_ok" : uniq.join(",").slice(0, 300),
      applicationPhoneNumberId: binding.applicationPhoneNumberId,
      ownerUserIdRedacted: redactId(binding.ownerUserId),
      e164Redacted: redactPhone(binding.e164),
      evidenceFingerprint: binding.evidenceFingerprint,
      fencingGeneration: ownership.fencingGeneration,
      ownerTokenRedacted: redactOwnerToken(ownerToken),
      statusAfter: ok ? "reserved" : undefined,
      meta: {
        currentFingerprint: currentFp,
        inventoryMaxAgeMs: resolveInventoryMaxAgeMs(env),
        finalFenceOk: Boolean(finalOwnership?.ok),
      },
    },
    {
      AuditModel,
      ReservationModel,
      env,
      actorAdminId: M81_JIT_SERVICE_IDENTITY,
      authorizationSource: AUTH_SOURCES.INTERNAL_SERVICE,
      // D32: never omit deployment binding on JIT audit TX.
      deploymentBinding: jitDeployFinal.ok ? jitDeployFinal.binding : null,
    }
  );

  return {
    ok,
    blockers: uniq,
    slotKey: M81_CANARY_SLOT_KEY,
    fencingGeneration: ownership.fencingGeneration,
    leaseExpiresAt: decisionLease,
    maxLifetimeExpiresAt:
      finalOwnership?.maxLifetimeExpiresAt ||
      finalOwnership?.reservation?.maxLifetimeExpiresAt ||
      null,
    evidenceFingerprint: binding.evidenceFingerprint,
    currentEvidenceFingerprint: currentFp,
    applicationPhoneNumberId: binding.applicationPhoneNumberId || null,
    providerAccountScope: binding.providerAccountScope || null,
    decisionKind: "jit_validation_only",
    reusableAuthorization: false,
    authorizationPermit: null,
    notACapability: true,
    auditDurable: jitAudit.ok === true,
    auditWriteFailed: jitAudit.ok !== true,
    indeterminateAudit: jitAudit.indeterminate === true,
    canaryExecutionAllowed: false,
    notPermanentAuthorization: true,
    m81Status: "CRITICAL_OPEN",
    timeAuthority: ownership.timeAuthority || null,
    note: ok
      ? "JIT validation-only snapshot — not a reusable permit; not canary execution; M8.1 remains OPEN."
      : "JIT revalidation failed — fail closed.",
    futureExecutorRequirement: ok
      ? "Any future executor must mint a one-shot, lease-bound, generation-bound capability via a new atomic reservation consume step — never reuse this JIT object."
      : undefined,
  };
}

export async function revalidateCanaryReservationJustInTime(opts = {}) {
  return finalizePublicReservationCall(
    () => revalidateCanaryReservationJustInTimeImpl(opts),
    {}
  );
}

/**
 * D9: Internal mutation helpers are not a public control surface.
 * Disposable/unit tests may opt in with M81_RESERVATION_TEST_SUPPORT=1.
 */
export function getM81CanaryReservationTestSupport() {
  if (!isDisposableReservationTestRuntime(process.env)) {
    return null;
  }
  return {
    writeAudit,
    recoverTokenFromSlotProof,
    recordCommittedOperation,
    beginPendingOperation,
    supersedePriorOperations,
    markOperationCompensated,
    markOperationAuditWritten,
    resolveMutationIdempotency,
    classifySlotRequestFingerprintProof,
    ensureCanaryReservationSlot,
    generateCanaryOwnerToken,
    authorizeReservationMutation,
    verifyReservationAuditIntegrity,
    // D29: mintTestHarnessMutationAuthority is NOT exposed here — import
    // m81CanaryReservationMutationAuthority.testMint.js directly in tests.
    // Intentionally no audit update/delete helpers.
  };
}

export {
  publicReservationView,
  M81_CANARY_SLOT_KEY,
  M81_CANARY_PURPOSE,
  M81_CANARY_OPERATION_TERMINAL,
};
