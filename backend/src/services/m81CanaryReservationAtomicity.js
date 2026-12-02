/**
 * M8.1-D16/D17/D27: Multi-document transaction gate for canary reservation mutations.
 *
 * Slot + operation journal + mandatory audit are logically inseparable on real Mongo.
 * Unsupported topologies fail closed — never silently fall back to non-transactional writes.
 * Injected fake stores (unit tests) run in-process without Mongo sessions.
 *
 * D17: majority read/write concern.
 * D27 retry ownership (mongodb@6.x ClientSession.withTransaction):
 * - Driver retries ONLY when callback throws `instanceof MongoError` with
 *   TransientTransactionError label (or commit UnknownTransactionCommitResult).
 * - Plain Error with errorLabels is NOT retried by the driver.
 * - Application-owned bounded outer loop covers transient failures the driver
 *   does not absorb (including synthetic/app-labeled conflicts).
 * - UnknownTransactionCommitResult never re-runs mutation work.
 */

import mongoose from "mongoose";
import { MongoError, MongoErrorLabel } from "mongodb";
import { isDisposableReservationTestRuntime } from "./m81CanaryReservationMutationAuthority.testRuntime.js";
import {
  assertReservationDeploymentIdentityValid,
  assertReservationDeploymentIdentityValidAsync,
  assertMutationConnectionIdentity,
  createMutationConnectionLease,
  assertMutationConnectionLease,
  assertReservationTopologySupported,
  M81_DEPLOYMENT_TOPOLOGY_CLASS,
  readLiveTopologySync,
} from "./m81CanaryReservationDeploymentIdentity.js";
import {
  snapshotMutationSecurityContext,
  assertMutationSecurityContextValid,
  runWithMutationSecurityContext,
  getActiveMutationSecurityContext,
  assertActiveMutationSecurityContext,
  bindMutationConnectionLeaseToActiveContext,
  bindMutationSessionToActiveContext,
  bindMutationEnvToActiveContext,
  bindMutationOperationIdentityToActiveContext,
  assertMutationOperationIdentityBound,
  freezeMutationOperationIdentity,
  getMutationSecurityHandle,
} from "./m81CanaryReservationAuditIntegrity.js";
import { runWithM81ServiceModelWriteScopeAsync } from "./m81CanaryReservationModelWriteGuard.js";

/** D27: max application-owned TX restarts when driver does not absorb a transient. */
export const M81_RESERVATION_APP_TX_RETRY_MAX = 16;

/**
 * D33: module-private TX capability. Not Symbol.for — not reconstructible via
 * a well-known global registry key. Never exported. Same-process code that can
 * execute arbitrary imports still shares the process trust boundary; this only
 * blocks accidental/confused-deputy use of the public runner.
 */
const M81_TX_SERVICE_CAPABILITY = Symbol("m81.reservation.tx.service.capability");

/**
 * @deprecated D33: Symbol.for token removed. Kept as undefined export guard so
 * stale imports fail closed in tests that assert absence.
 */
export const M81_RESERVATION_TX_CALLER_TOKEN = undefined;

export const M81_RESERVATION_ATOMICITY_MODE = Object.freeze({
  MONGO_TRANSACTION: "mongo_transaction",
  INJECTED_FAKE_STORE: "injected_fake_store",
  UNSUPPORTED: "unsupported_topology",
});

/**
 * Explicit transaction options for reservation multi-doc mutations.
 * Majority WC/RC — do not weaken for availability.
 */
export const M81_RESERVATION_TRANSACTION_OPTIONS = Object.freeze({
  readConcern: { level: "majority" },
  writeConcern: { w: "majority", j: true },
  readPreference: "primary",
  maxCommitTimeMS: 60_000,
});

/** D31.2: replica-set only — sharded classified but refused (unsupported). */
export const M81_RESERVATION_SUPPORTED_TOPOLOGIES = Object.freeze([
  "replica_set",
]);

export const M81_RESERVATION_UNSUPPORTED_TOPOLOGIES = Object.freeze([
  "standalone",
  "sharded_mongos",
  "sharded",
  "unknown_no_transactions",
]);

let cachedProbe = null;

/** Test-only: runs after a successful withTransaction commit (ack-loss simulation). */
let postCommitAckLossHook = null;

/** Test-only: inject error from inside TX callback (before commit). */
let midTransactionFaultHook = null;

/** D28 test-only: fires before startSession (process crash before TX start). */
let beforeTransactionStartFaultHook = null;

/**
 * Install a hook that fires only after a Mongo transaction has committed.
 * Used by D5/D16/D17 tests to simulate acknowledgement loss — not mid-TX abort.
 */
export function installReservationPostCommitAckLossHookForTests(hook) {
  // D29: refuse to arm process-global TX hooks outside disposable runtime.
  if (!isDisposableReservationTestRuntime(process.env)) {
    return () => {};
  }
  postCommitAckLossHook = typeof hook === "function" ? hook : null;
  return () => {
    postCommitAckLossHook = null;
  };
}

/**
 * Install a hook invoked at the start of each TX callback attempt.
 * Used to simulate stepdown/network faults before commit.
 */
export function installReservationMidTransactionFaultHookForTests(hook) {
  if (!isDisposableReservationTestRuntime(process.env)) {
    return () => {};
  }
  midTransactionFaultHook = typeof hook === "function" ? hook : null;
  return () => {
    midTransactionFaultHook = null;
  };
}

/** D28: process-level fault before Mongo session/TX start (not failover evidence). */
export function installReservationBeforeTransactionStartFaultHookForTests(hook) {
  if (!isDisposableReservationTestRuntime(process.env)) {
    return () => {};
  }
  beforeTransactionStartFaultHook =
    typeof hook === "function" ? hook : null;
  return () => {
    beforeTransactionStartFaultHook = null;
  };
}

/**
 * Topology cannot run multi-document transactions (standalone / etc.).
 * Transient / unknown-commit errors must NOT match.
 */
export function isReservationTransactionUnsupportedError(err) {
  const msg = String(err?.message || err || "").toLowerCase();
  const code = err?.code;
  if (code === 20 && /transaction/i.test(msg)) return true;
  return (
    msg.includes("transaction") &&
    (msg.includes("not supported") ||
      msg.includes("replica set") ||
      msg.includes("mongos") ||
      msg.includes("standalone") ||
      msg.includes("transactions are not supported"))
  );
}

/**
 * Commit outcome unknown — must not report success; reconcile from durable state.
 * Driver may retry commit internally; if it still surfaces, do NOT re-run mutation work.
 */
export function isUnknownTransactionCommitResult(err) {
  const msg = String(err?.message || err || "");
  const name = String(err?.name || "");
  const labels = err?.errorLabels || err?.errorResponse?.errorLabels || [];
  if (
    Array.isArray(labels) &&
    labels.some((l) => /UnknownTransactionCommitResult/i.test(String(l)))
  ) {
    return true;
  }
  return (
    /UnknownTransactionCommitResult/i.test(`${name} ${msg}`) ||
    (/commit/i.test(msg) && /unknown/i.test(msg) && /transaction/i.test(msg))
  );
}

/**
 * Safe for driver withTransaction to re-invoke the callback (writes aborted).
 */
export function isTransientTransactionError(err) {
  if (
    typeof err?.hasErrorLabel === "function" &&
    err.hasErrorLabel(MongoErrorLabel.TransientTransactionError)
  ) {
    return true;
  }
  const labels = err?.errorLabels || err?.errorResponse?.errorLabels || [];
  if (
    Array.isArray(labels) &&
    labels.some((l) => /TransientTransactionError/i.test(String(l)))
  ) {
    return true;
  }
  if (err?.reason === "integrity_sequence_conflict") return true;
  const msg = String(err?.message || err || "");
  const name = String(err?.name || "");
  const code = err?.code;
  // Primary stepped down / not writable / write conflict inside TX.
  if (
    code === 10107 || // NotWritablePrimary
    code === 189 || // PrimarySteppedDown
    code === 91 || // ShutdownInProgress
    code === 112 || // WriteConflict
    code === 11600 || // InterruptedAtShutdown
    code === 11602 // InterruptedDueToReplStateChange
  ) {
    return true;
  }
  return /TransientTransactionError|WriteConflict|NoSuchTransaction|NotWritablePrimary|PrimarySteppedDown|InterruptedDueToReplStateChange|not master|not primary|integrity_sequence_conflict/i.test(
    `${name} ${msg}`
  );
}

/**
 * D27: Build a driver-recognized transient TX error for tests / app reseal signals.
 * mongodb@6 withTransaction only retries `instanceof MongoError` + Transient label.
 */
export function createTransientTransactionErrorForTests(
  message = "transient_transaction_error",
  { code = 112, cause = null } = {}
) {
  const err = new MongoError(message, cause ? { cause } : undefined);
  err.code = code;
  err.addErrorLabel(MongoErrorLabel.TransientTransactionError);
  if (cause) err.cause = cause;
  return err;
}

/**
 * D27: Static retry-ownership matrix for diagnostics (no secrets).
 */
export function describeAuditPersistenceRetryOwnership() {
  return {
    driverVersionNote: "mongodb ClientSession.withTransaction retries only MongoError+TransientTransactionError",
    appOwnedTxRetryMax: M81_RESERVATION_APP_TX_RETRY_MAX,
    classes: {
      TransientTransactionError: {
        retryOwner: "driver_then_app",
        retryScope: "whole_transaction",
        identity: "same_operation_id",
      },
      UnknownTransactionCommitResult: {
        retryOwner: "driver_commit_only_then_reconcile",
        retryScope: "commit_or_reconcile",
        identity: "never_blind_remutate",
      },
      PrimarySteppedDown: {
        retryOwner: "driver_then_app",
        retryScope: "whole_transaction",
        identity: "same_operation_id",
      },
      WriteConflict: {
        retryOwner: "driver_then_app",
        retryScope: "whole_transaction",
        identity: "same_operation_id",
      },
      integritySequenceCollision: {
        retryOwner: "app_via_transient_mongoerror",
        retryScope: "reread_chain_reseal",
        identity: "same_logical_operation",
      },
      operationIdCollision: {
        retryOwner: "none_terminal",
        retryScope: "reconcile_fingerprint",
        identity: "compare_fingerprint",
      },
      tipContention: {
        retryOwner: "driver_then_app",
        retryScope: "atomic_append_tx",
        identity: "same_operation_id",
      },
      retryExhaustion: {
        retryOwner: "fail_closed",
        retryScope: "none",
        identity: "explicit_failure_or_indeterminate",
      },
    },
  };
}

export function isSessionOrTransactionExpiredError(err) {
  const msg = String(err?.message || err || "");
  const code = err?.code;
  return (
    code === 228 || // TransactionTooOld
    code === 251 || // NoSuchTransaction (also transient)
    code === 261 || // TransactionExceededLifetimeLimit
    /TransactionTooOld|transaction.*expired|session.*expired|IdleInTransactionSessionTimeout|TransactionExceededLifetimeLimit/i.test(
      msg
    )
  );
}

/**
 * Classify whether a thrown error permits callback retry vs requires durable reconcile.
 * - retry_callback: TransientTransactionError (driver withTransaction handles this)
 * - retry_commit_only: UnknownTransactionCommitResult (driver retries commit; app must not re-mutate)
 * - fail_closed_unsupported: topology cannot TX
 * - indeterminate: ambiguous / network / session — reconcile from durable state
 * - fail: definite application/store failure
 */
export function classifyReservationTransactionRetrySemantics(err) {
  if (!err) {
    return { action: "fail", reason: "unknown_error", reRunMutationWork: false };
  }
  if (isReservationTransactionUnsupportedError(err)) {
    return {
      action: "fail_closed_unsupported",
      reason: "transactions_required_unsupported_topology",
      reRunMutationWork: false,
    };
  }
  if (isUnknownTransactionCommitResult(err)) {
    return {
      action: "retry_commit_only",
      reason: "reservation_transaction_commit_unknown",
      reRunMutationWork: false,
      indeterminate: true,
      note: "Do not re-execute mutation work; establish outcome from durable slot/journal/audit.",
    };
  }
  if (isTransientTransactionError(err)) {
    return {
      action: "retry_callback",
      reason: "transient_transaction_error",
      reRunMutationWork: true,
      note: "Driver withTransaction may re-invoke callback after abort; operationId/fingerprint must be stable.",
    };
  }
  if (isSessionOrTransactionExpiredError(err)) {
    return {
      action: "indeterminate",
      reason: "reservation_transaction_session_expired",
      reRunMutationWork: false,
      indeterminate: true,
    };
  }
  const msg = String(err?.message || err || "");
  if (/timed?\s*out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|network|MongoNetwork|PoolCleared/i.test(msg)) {
    return {
      action: "indeterminate",
      reason: "reservation_store_uncertain",
      reRunMutationWork: false,
      indeterminate: true,
    };
  }
  return {
    action: "fail",
    reason: "reservation_store_error",
    reRunMutationWork: false,
  };
}

/**
 * Probe whether the current mongoose connection can run multi-doc transactions.
 * Never opens Atlas; uses whatever connection the process already has.
 */
export async function probeReservationTransactionSupport({
  force = false,
  startSession = () => mongoose.startSession(),
} = {}) {
  if (
    !force &&
    cachedProbe &&
    Date.now() - cachedProbe.at < 15_000 &&
    cachedProbe.readyState === mongoose.connection?.readyState
  ) {
    return cachedProbe.result;
  }

  if (mongoose.connection?.readyState !== 1) {
    const result = {
      ok: false,
      reason: "reservation_store_unavailable",
      transactionsSupported: false,
      nonTransactionalFallback: false,
      detail: "mongoose_not_connected",
      supportedTopologies: M81_RESERVATION_SUPPORTED_TOPOLOGIES,
      unsupportedTopologies: M81_RESERVATION_UNSUPPORTED_TOPOLOGIES,
    };
    cachedProbe = {
      at: Date.now(),
      readyState: mongoose.connection?.readyState,
      result,
    };
    return result;
  }

  let session;
  try {
    session = await startSession();
    await session.withTransaction(async () => {
      /* capability probe only */
    }, M81_RESERVATION_TRANSACTION_OPTIONS);
    const result = {
      ok: true,
      reason: null,
      transactionsSupported: true,
      nonTransactionalFallback: false,
      atomicMode: M81_RESERVATION_ATOMICITY_MODE.MONGO_TRANSACTION,
      detail: null,
      transactionOptions: M81_RESERVATION_TRANSACTION_OPTIONS,
      supportedTopologies: M81_RESERVATION_SUPPORTED_TOPOLOGIES,
      unsupportedTopologies: M81_RESERVATION_UNSUPPORTED_TOPOLOGIES,
    };
    cachedProbe = {
      at: Date.now(),
      readyState: mongoose.connection?.readyState,
      result,
    };
    return result;
  } catch (err) {
    const unsupported = isReservationTransactionUnsupportedError(err);
    const result = {
      ok: false,
      reason: unsupported
        ? "transactions_required_unsupported_topology"
        : "transaction_probe_failed",
      transactionsSupported: false,
      nonTransactionalFallback: false,
      atomicMode: M81_RESERVATION_ATOMICITY_MODE.UNSUPPORTED,
      detail: String(err?.message || err).slice(0, 300),
      supportedTopologies: M81_RESERVATION_SUPPORTED_TOPOLOGIES,
      unsupportedTopologies: M81_RESERVATION_UNSUPPORTED_TOPOLOGIES,
    };
    cachedProbe = {
      at: Date.now(),
      readyState: mongoose.connection?.readyState,
      result,
    };
    return result;
  } finally {
    if (session) {
      await session.endSession().catch(() => {});
    }
  }
}

/** Read-only diagnostic — never reveals secrets or enables canary. */
export async function describeReservationAtomicitySupport(opts = {}) {
  const support = await probeReservationTransactionSupport(opts);
  return {
    transactionsRequired: true,
    nonTransactionalFallback: false,
    transactionsSupported: support.transactionsSupported,
    ok: support.ok,
    reason: support.reason,
    detail: support.detail || null,
    atomicMode: support.atomicMode || null,
    transactionOptions: M81_RESERVATION_TRANSACTION_OPTIONS,
    supportedTopologies: M81_RESERVATION_SUPPORTED_TOPOLOGIES,
    unsupportedTopologies: M81_RESERVATION_UNSUPPORTED_TOPOLOGIES,
    canaryExecutionAllowed: false,
    operationallyVerified: false,
    canCloseM81: false,
    m81Status: "CRITICAL_OPEN",
    note: support.ok
      ? "Multi-document transactions available for slot+journal+audit mutations (majority RC/WC)."
      : "Reservation mutations that require atomic multi-document guarantees fail closed until a replica-set (or mongos) topology is available.",
  };
}

export function clearReservationTransactionSupportCache() {
  cachedProbe = null;
}

/**
 * Session options for Mongo writes (authoritative write-boundary entry).
 * D31.3/D32.1: when an active mutation security handle is present, re-validate
 * lease/session/ALS — including injected sessionless writes (`session=null`).
 * Returning `{}` for a null session is only safe when no active mutation handle
 * exists (bootstrap / non-mutation callers).
 */
export function sessionOpts(session) {
  const handle = getMutationSecurityHandle();
  if (handle && handle.status === "active") {
    const gate = assertProtectedMutationWriteBoundary({
      session,
      connectionLease: handle.connectionLease,
      requireSession: false,
    });
    if (!gate.ok) {
      const err = new Error(gate.reason || "mutation_write_boundary_refused");
      err.code =
        String(gate.reason || "").startsWith("mutation_security")
          ? "MUTATION_SECURITY_CONTEXT_DRIFT"
          : "MUTATION_WRITE_BOUNDARY";
      err.reason = gate.reason;
      err.reRunMutationWork = false;
      throw err;
    }
    if (session && handle.session && handle.session !== session) {
      const err = new Error("mutation_write_session_mismatch");
      err.code = "MUTATION_WRITE_BOUNDARY";
      err.reason = "mutation_write_session_mismatch";
      err.reRunMutationWork = false;
      throw err;
    }
  }
  return session ? { session } : {};
}

/**
 * D31.3: Central protected-write boundary for reservation mutations.
 * Call immediately before slot/journal/audit/tip/fencing writes.
 *
 * Enforceable guarantee: active ALS + matching frozen security + lease/session
 * client identity when a lease/session is bound. Does not eliminate a
 * driver-internal race between this check and the wire write; it is the
 * strongest practical app-level gate without a Mongo driver interceptor.
 */
export function assertProtectedMutationWriteBoundary({
  session = null,
  connectionLease = null,
  ReservationModel = null,
  OperationModel = null,
  AuditModel = null,
  requireSession = false,
  env = process.env,
} = {}) {
  const alive = assertActiveMutationSecurityContext();
  if (!alive.ok) {
    return {
      ok: false,
      reason: alive.reason || "mutation_security_context_als_missing",
    };
  }
  const handle = getMutationSecurityHandle();
  const envForAssert = handle?.env || env || process.env;
  const sec = assertMutationSecurityContextValid(
    alive.security,
    envForAssert
  );
  if (!sec.ok) return sec;

  const lease = connectionLease || handle?.connectionLease || null;
  if (requireSession && !session) {
    return { ok: false, reason: "mutation_write_session_required" };
  }
  if (session && handle?.session && handle.session !== session) {
    return { ok: false, reason: "mutation_write_session_mismatch" };
  }
  if (lease) {
    const leaseOk = assertMutationConnectionLease(lease, {
      session,
      ReservationModel,
      OperationModel,
      AuditModel,
    });
    if (!leaseOk.ok) return leaseOk;
  }
  // D34: when operation identity is bound, revalidate at every write boundary.
  // Service mutation paths bind identity; disposable tip-only TX probes may omit it.
  if (handle?.operationIdentity) {
    const idOk = assertMutationOperationIdentityBound(handle);
    if (!idOk.ok) return idOk;
  }
  return { ok: true, reason: null };
}

/**
 * D32.1: Alias of sessionOpts — single authoritative write-boundary implementation.
 * Extra model args are accepted for call-site clarity but gate uses ALS lease/env.
 */
export function protectedMutationSessionOpts(
  session,
  {
    connectionLease = null,
    ReservationModel = null,
    OperationModel = null,
    AuditModel = null,
    requireSession = false,
    env = process.env,
  } = {}
) {
  void ReservationModel;
  void OperationModel;
  void AuditModel;
  void env;
  if (requireSession && !session) {
    const err = new Error("mutation_write_session_required");
    err.code = "MUTATION_WRITE_BOUNDARY";
    err.reason = "mutation_write_session_required";
    err.reRunMutationWork = false;
    throw err;
  }
  if (connectionLease) {
    const handle = getMutationSecurityHandle();
    if (handle && handle.status === "active" && !handle.connectionLease) {
      bindMutationConnectionLeaseToActiveContext(connectionLease);
    }
  }
  return sessionOpts(session);
}

let collectionsReady = false;

/**
 * Ensure reservation collections/indexes exist outside a transaction.
 * First-write catalog changes inside a multi-doc TX fail closed on MongoDB.
 */
export async function ensureReservationTransactionCollections({
  ReservationModel = null,
  OperationModel = null,
  AuditModel = null,
  force = false,
} = {}) {
  if (collectionsReady && !force) return { ok: true, cached: true };
  const models = [ReservationModel, OperationModel, AuditModel].filter(Boolean);
  for (const Model of models) {
    if (!Model || Model.__m81d2Injected) continue;
    if (typeof Model.createCollection === "function") {
      await Model.createCollection().catch(() => {});
    }
    if (typeof Model.syncIndexes === "function") {
      await Model.syncIndexes().catch(() => {});
    } else if (typeof Model.createIndexes === "function") {
      await Model.createIndexes().catch(() => {});
    }
  }
  collectionsReady = true;
  return { ok: true, cached: false };
}

export function clearReservationTransactionCollectionsCache() {
  collectionsReady = false;
}

/**
 * Run logically inseparable reservation writes.
 *
 * - Injected fake store: in-process callback (no Mongo session).
 * - Real Mongo: require transactions; never fall back to non-TX writes.
 * - TransientTransactionError: driver withTransaction may re-run callback when
 *   error is MongoError+label; D27 adds app-owned bounded outer restart.
 * - UnknownTransactionCommitResult: never re-run mutation; throw indeterminate.
 */
async function runReservationMultiDocumentTransactionImpl({
  ReservationModel = null,
  OperationModel = null,
  AuditModel = null,
  injected = Boolean(ReservationModel?.__m81d2Injected),
  work,
  startSession = () => mongoose.startSession(),
  probe = probeReservationTransactionSupport,
  transactionOptions = M81_RESERVATION_TRANSACTION_OPTIONS,
  appRetryMax = M81_RESERVATION_APP_TX_RETRY_MAX,
  deploymentBinding = null,
  mutationSecurityContext = null,
  env = process.env,
  serviceCapability = null,
  // D34: optional frozen actor/deploy/op identity for the TX lifetime.
  operationIdentity = null,
} = {}) {
  if (typeof work !== "function") {
    throw new Error("reservation_atomic_work_required");
  }

  const disposable = isDisposableReservationTestRuntime(env || process.env);
  const serviceAuthorized = serviceCapability === M81_TX_SERVICE_CAPABILITY;

  // D33: ignore any caller-supplied callerToken / forgeable Symbol.for.
  // Production-like path requires the service-bound runner capability.
  // Disposable/injected remain available for adversarial & integration tests.
  if (!injected && !disposable && !serviceAuthorized) {
    const err = new Error("reservation_tx_direct_invoke_refused");
    err.code = "MUTATION_WRITE_BOUNDARY";
    err.reason = "reservation_tx_direct_invoke_refused";
    err.reRunMutationWork = false;
    throw err;
  }

  // Production Mongo TX requires an explicit deployment binding.
  if (!injected && !deploymentBinding && !disposable) {
    const err = new Error("deployment_binding_required_for_reservation_tx");
    err.code = "DEPLOYMENT_BINDING_REQUIRED";
    err.reason = "deployment_binding_required_for_reservation_tx";
    err.reRunMutationWork = false;
    throw err;
  }

  // Freeze security context once per mutation; retries must match.
  // Prefer explicit snapshot; never inherit a foreign ALS parent silently.
  const parentAls = getActiveMutationSecurityContext();
  const frozenSecurity =
    mutationSecurityContext ||
    parentAls ||
    snapshotMutationSecurityContext(env);

  // D31.2: operation-scoped connection lease (same Connection/client for asserts + session).
  const leasedConnection =
    ReservationModel?.db ||
    OperationModel?.db ||
    AuditModel?.db ||
    mongoose.connection;
  const connectionLease = createMutationConnectionLease({
    connection: leasedConnection,
    deploymentBinding,
  });

  let frozenOperationIdentity = null;
  if (operationIdentity) {
    frozenOperationIdentity =
      Object.isFrozen(operationIdentity) && operationIdentity.actorAdminId
        ? operationIdentity
        : freezeMutationOperationIdentity(operationIdentity);
  } else if (serviceAuthorized && !disposable && !injected) {
    const err = new Error("mutation_operation_identity_required");
    err.code = "MUTATION_OPERATION_IDENTITY";
    err.reason = "mutation_operation_identity_required";
    err.reRunMutationWork = false;
    throw err;
  }

  return runWithMutationSecurityContext(frozenSecurity, () => {
    bindMutationConnectionLeaseToActiveContext(connectionLease);
    bindMutationEnvToActiveContext(env);
    if (frozenOperationIdentity) {
      const idBind = bindMutationOperationIdentityToActiveContext(
        frozenOperationIdentity
      );
      if (!idBind.ok) {
        const err = new Error(
          idBind.reason || "mutation_operation_identity_bind_failed"
        );
        err.code = "MUTATION_OPERATION_IDENTITY";
        err.reason = idBind.reason;
        err.reRunMutationWork = false;
        throw err;
      }
    }
    return runReservationMultiDocumentTransactionInner({
      ReservationModel,
      OperationModel,
      AuditModel,
      injected,
      work,
      startSession,
      probe,
      transactionOptions,
      appRetryMax,
      deploymentBinding,
      frozenSecurity,
      connectionLease,
      leasedConnection,
      env,
    });
  });
}

/**
 * Public / test runner. Production-like direct invoke is refused.
 * Disposable and injected paths remain for tests. Does not accept a forgeable
 * caller token — pass-through `callerToken` options are ignored.
 */
export async function runReservationMultiDocumentTransaction(opts = {}) {
  const {
    callerToken: _ignoredCallerToken,
    serviceCapability: _ignoredCap,
    ...rest
  } = opts || {};
  void _ignoredCallerToken;
  void _ignoredCap;
  return runReservationMultiDocumentTransactionImpl(rest);
}

/**
 * D33: service-bound TX entry. Closes over module-private capability so callers
 * cannot impersonate via Symbol.for or options. Still not process isolation —
 * any same-process import of this function can invoke it.
 */
export async function runServiceReservationMultiDocumentTransaction(opts = {}) {
  const {
    callerToken: _ignoredCallerToken,
    serviceCapability: _ignoredCap,
    ...rest
  } = opts || {};
  void _ignoredCallerToken;
  void _ignoredCap;
  return runReservationMultiDocumentTransactionImpl({
    ...rest,
    serviceCapability: M81_TX_SERVICE_CAPABILITY,
  });
}

async function runReservationMultiDocumentTransactionInner({
  ReservationModel,
  OperationModel,
  AuditModel,
  injected,
  work,
  startSession,
  probe,
  transactionOptions,
  appRetryMax,
  deploymentBinding,
  frozenSecurity,
  connectionLease,
  leasedConnection,
  env,
}) {
  const throwIdentity = (ok) => {
    const reason = ok?.reason || "deployment_binding_identity_drift";
    const err = new Error(reason);
    err.code =
      String(reason).startsWith("mutation_security")
        ? "MUTATION_SECURITY_CONTEXT_DRIFT"
        : String(reason).includes("sharded")
          ? "TOPOLOGY_UNSUPPORTED"
          : String(reason).startsWith("mutation_connection") ||
              String(reason).startsWith("mutation_model") ||
              String(reason).startsWith("mutation_session")
            ? "MUTATION_CONNECTION_LEASE_DRIFT"
            : "DEPLOYMENT_IDENTITY_DRIFT";
    err.reason = reason;
    err.reRunMutationWork = false;
    throw err;
  };

  const assertAlsCoherent = () => {
    const alive = assertActiveMutationSecurityContext();
    if (!alive.ok) throwIdentity(alive);
    const active = alive.security;
    if (active !== frozenSecurity) {
      if (
        String(active.activeKeyId || "") !==
          String(frozenSecurity.activeKeyId || "") ||
        String(active.keyringIdDigest || "") !==
          String(frozenSecurity.keyringIdDigest || "") ||
        String(active.activeKeyMaterialFingerprint || "") !==
          String(frozenSecurity.activeKeyMaterialFingerprint || "")
      ) {
        throwIdentity({
          reason: "mutation_security_context_als_replaced",
        });
      }
    }
    const secEnv = assertMutationSecurityContextValid(frozenSecurity, env);
    if (!secEnv.ok) throwIdentity(secEnv);
  };

  const assertDeploymentOrThrow = () => {
    const liveTopo = readLiveTopologySync(leasedConnection || mongoose.connection);
    const topo = assertReservationTopologySupported(
      deploymentBinding || liveTopo
    );
    if (!topo.ok) throwIdentity(topo);
    if (connectionLease) {
      const leaseOk = assertMutationConnectionLease(connectionLease, {
        connection: leasedConnection || mongoose.connection,
        ReservationModel,
        OperationModel,
        AuditModel,
      });
      if (!leaseOk.ok) throwIdentity(leaseOk);
    }
    if (deploymentBinding) {
      const ok = assertReservationDeploymentIdentityValid(deploymentBinding, {
        requireLiveReplicaSet: false,
        connection: leasedConnection || mongoose.connection,
      });
      if (!ok.ok) throwIdentity(ok);
      const modelsOk = assertMutationConnectionIdentity({
        deploymentBinding,
        ReservationModel,
        OperationModel,
        AuditModel,
        connection: leasedConnection || mongoose.connection,
        connectionLease,
      });
      if (!modelsOk.ok) throwIdentity(modelsOk);
    }
    assertAlsCoherent();
  };

  const assertDeploymentOrThrowAsync = async (session = null) => {
    const conn = leasedConnection || mongoose.connection;
    const liveTopo = readLiveTopologySync(conn);
    const topo = assertReservationTopologySupported(
      deploymentBinding || liveTopo
    );
    if (!topo.ok) throwIdentity(topo);
    if (connectionLease) {
      const leaseOk = assertMutationConnectionLease(connectionLease, {
        connection: conn,
        session,
        ReservationModel,
        OperationModel,
        AuditModel,
      });
      if (!leaseOk.ok) throwIdentity(leaseOk);
    }
    if (deploymentBinding) {
      const ok = await assertReservationDeploymentIdentityValidAsync(
        deploymentBinding,
        {
          requireLiveReplicaSet: conn?.readyState === 1,
          models: { ReservationModel, OperationModel, AuditModel },
          session,
          connection: conn,
          connectionLease,
        }
      );
      if (!ok.ok) throwIdentity(ok);
    } else {
      // Still refuse when injected models disagree on database name.
      const dbNames = [];
      for (const model of [ReservationModel, OperationModel, AuditModel]) {
        if (!model) continue;
        try {
          const db =
            model?.db?.databaseName ||
            model?.db?.name ||
            null;
          if (db) dbNames.push(String(db));
        } catch {
          /* ignore */
        }
      }
      if ([...new Set(dbNames)].length > 1) {
        throwIdentity({ reason: "deployment_model_database_mismatch" });
      }
    }
    assertAlsCoherent();
  };

  if (injected) {
    assertDeploymentOrThrow();
    if (typeof midTransactionFaultHook === "function") {
      await midTransactionFaultHook({
        attempt: 1,
        appAttempt: 1,
        atomicMode: M81_RESERVATION_ATOMICITY_MODE.INJECTED_FAKE_STORE,
      });
    }
    // D37: authorize Model hooks via service write scope (ALS may not enter
    // Mongoose query middleware reliably across driver callbacks).
    return runWithM81ServiceModelWriteScopeAsync(() =>
      work({
        session: null,
        atomicMode: M81_RESERVATION_ATOMICITY_MODE.INJECTED_FAKE_STORE,
        attempt: 1,
        appAttempt: 1,
        mutationSecurityContext: frozenSecurity,
        connectionLease,
      })
    );
  }

  await ensureReservationTransactionCollections({
    ReservationModel,
    OperationModel,
    AuditModel,
  });

  // Refuse sharded before probe/writes (classification alone ≠ support).
  {
    const liveTopo = readLiveTopologySync(leasedConnection || mongoose.connection);
    if (
      liveTopo.topologyClass === M81_DEPLOYMENT_TOPOLOGY_CLASS.SHARDED ||
      deploymentBinding?.topologyClass === M81_DEPLOYMENT_TOPOLOGY_CLASS.SHARDED
    ) {
      const err = new Error(
        "Sharded MongoDB topology is not supported for reservation multi-document transactions"
      );
      err.code = "TOPOLOGY_UNSUPPORTED";
      err.reason = "deployment_topology_sharded_unsupported";
      err.nonTransactionalFallback = false;
      throw err;
    }
  }

  const support = await probe({ force: false });
  if (!support.ok || !support.transactionsSupported) {
    const err = new Error(
      support.detail ||
        "MongoDB multi-document transactions are required for reservation mutations"
    );
    err.code = "TRANSACTIONS_REQUIRED";
    err.reason = support.reason || "transactions_required_unsupported_topology";
    err.nonTransactionalFallback = false;
    err.support = support;
    throw err;
  }

  const maxApp = Math.max(1, Number(appRetryMax) || M81_RESERVATION_APP_TX_RETRY_MAX);
  let lastErr = null;
  let totalCallbackAttempts = 0;

  // Prefer session from the leased connection — not a possibly rebound default.
  const startSessionOnLease = async () => {
    const conn = leasedConnection || mongoose.connection;
    if (typeof startSession === "function" && startSession !== mongoose.startSession) {
      return startSession();
    }
    if (conn && typeof conn.startSession === "function") {
      return conn.startSession();
    }
    return mongoose.startSession();
  };

  for (let appAttempt = 1; appAttempt <= maxApp; appAttempt += 1) {
    let session;
    try {
      await assertDeploymentOrThrowAsync(null);
      if (typeof beforeTransactionStartFaultHook === "function") {
        await beforeTransactionStartFaultHook({
          appAttempt,
          phase: "before_transaction_start",
        });
      }
      try {
        session = await startSessionOnLease();
      } catch (err) {
        const wrapped = new Error(
          "Failed to create MongoDB session for reservation transaction"
        );
        wrapped.code = "SESSION_CREATE_FAILED";
        wrapped.reason = "reservation_session_create_failed";
        wrapped.cause = err;
        throw wrapped;
      }
      // Immediate post-create lease check (closes startSession→callback TOCTOU).
      bindMutationSessionToActiveContext(session);
      await assertDeploymentOrThrowAsync(session);

      let attempt = 0;
      const result = await session.withTransaction(async () => {
        attempt += 1;
        totalCallbackAttempts += 1;
        bindMutationSessionToActiveContext(session);
        await assertDeploymentOrThrowAsync(session);
        // Write-boundary gate before callback body (slot/journal/audit).
        const writeGate = assertProtectedMutationWriteBoundary({
          session,
          connectionLease,
          ReservationModel,
          OperationModel,
          AuditModel,
          requireSession: true,
          env,
        });
        if (!writeGate.ok) throwIdentity(writeGate);
        if (typeof midTransactionFaultHook === "function") {
          await midTransactionFaultHook({
            attempt,
            appAttempt,
            session,
            atomicMode: M81_RESERVATION_ATOMICITY_MODE.MONGO_TRANSACTION,
          });
        }
        // D37: service write scope for Model hooks inside withTransaction callback.
        return runWithM81ServiceModelWriteScopeAsync(() =>
          work({
            session,
            atomicMode: M81_RESERVATION_ATOMICITY_MODE.MONGO_TRANSACTION,
            attempt,
            appAttempt,
            mutationSecurityContext: frozenSecurity,
            connectionLease,
          })
        );
      }, transactionOptions);
      if (typeof postCommitAckLossHook === "function") {
        await postCommitAckLossHook(result);
      }
      return result;
    } catch (err) {
      lastErr = err;
      const semantics = classifyReservationTransactionRetrySemantics(err);
      if (semantics.action === "fail_closed_unsupported") {
        clearReservationTransactionSupportCache();
        const wrapped = new Error(
          "MongoDB multi-document transactions are required for reservation mutations; standalone topologies are not permitted"
        );
        wrapped.code = "TRANSACTIONS_REQUIRED";
        wrapped.reason = "transactions_required_unsupported_topology";
        wrapped.nonTransactionalFallback = false;
        wrapped.cause = err;
        throw wrapped;
      }
      if (semantics.action === "retry_commit_only" || semantics.indeterminate) {
        const wrapped = new Error(
          semantics.reason === "reservation_transaction_commit_unknown"
            ? "reservation_transaction_commit_unknown"
            : semantics.reason || "reservation_store_uncertain"
        );
        wrapped.code =
          semantics.reason === "reservation_transaction_commit_unknown"
            ? "UNKNOWN_COMMIT_RESULT"
            : "RESERVATION_OUTCOME_INDETERMINATE";
        wrapped.reason = semantics.reason;
        wrapped.indeterminate = true;
        wrapped.reRunMutationWork = false;
        wrapped.cause = err;
        wrapped.attempts = totalCallbackAttempts;
        wrapped.appAttempts = appAttempt;
        throw wrapped;
      }
      if (isReservationTransactionUnsupportedError(err)) {
        clearReservationTransactionSupportCache();
        const wrapped = new Error(
          "MongoDB multi-document transactions are required for reservation mutations; standalone topologies are not permitted"
        );
        wrapped.code = "TRANSACTIONS_REQUIRED";
        wrapped.reason = "transactions_required_unsupported_topology";
        wrapped.nonTransactionalFallback = false;
        wrapped.cause = err;
        throw wrapped;
      }

      // D27: app-owned restart when driver did not absorb a transient
      // (e.g. plain Error, or MongoError that escaped withTransaction).
      const appRetryable =
        isTransientTransactionError(err) ||
        semantics.action === "retry_callback" ||
        err?.reason === "integrity_sequence_conflict";
      if (appRetryable && appAttempt < maxApp) {
        await new Promise((r) => setImmediate(r));
        continue;
      }

      if (appRetryable && appAttempt >= maxApp) {
        const exhausted = new Error("reservation_transaction_retry_exhausted");
        exhausted.code = "RETRY_EXHAUSTED";
        exhausted.reason = "retry_exhausted";
        exhausted.cause = err;
        exhausted.attempts = totalCallbackAttempts;
        exhausted.appAttempts = appAttempt;
        throw exhausted;
      }
      throw err;
    } finally {
      if (session) {
        await session.endSession().catch(() => {});
      }
    }
  }

  const exhausted = new Error("reservation_transaction_retry_exhausted");
  exhausted.code = "RETRY_EXHAUSTED";
  exhausted.reason = "retry_exhausted";
  exhausted.cause = lastErr;
  exhausted.attempts = totalCallbackAttempts;
  exhausted.appAttempts = maxApp;
  throw exhausted;
}

/**
 * Read-only assessment after uncertain commit / ack loss.
 * Never mutates. Never returns tokens. Never extends leases.
 */
export function assessUncertainCommitFromDurableEvidence({
  operationId,
  slot = null,
  journal = null,
  audit = null,
} = {}) {
  const opId = String(operationId || "").trim();
  if (!opId) {
    return {
      ok: false,
      mutationAssessment: "outcome_indeterminate",
      indeterminate: true,
      reason: "operation_id_required",
      canaryExecutionAllowed: false,
    };
  }
  const slotOp = slot ? String(slot.lastSuccessfulOperationId || "") : "";
  const journalOk =
    journal &&
    (journal.status === "committed_current" ||
      journal.status === "committed_superseded" ||
      journal.status === "compensated" ||
      journal.status === "denied");
  const auditOk = audit && (audit.outcome === "ok" || audit.outcome === "denied");

  if (journal?.status === "committed_current" && slotOp === opId) {
    const auditPresent = journal.auditWritten || audit?.outcome === "ok";
    return {
      ok: true,
      mutationAssessment: auditPresent
        ? "committed_current"
        : "committed_audit_missing",
      indeterminate: !auditPresent,
      durableCommitLikely: true,
      canaryExecutionAllowed: false,
      note: "Slot pointer and journal agree — replay may recover token via slot proof only.",
    };
  }
  if (journal?.status === "committed_current" && slotOp !== opId) {
    return {
      ok: true,
      mutationAssessment: "operation_id_conflict",
      indeterminate: false,
      durableCommitLikely: false,
      journalSlotInconsistency: true,
      canaryExecutionAllowed: false,
      note: "Journal claims current but slot diverged — fail closed; no ownership from journal.",
    };
  }
  if (journal?.status === "committed_superseded" || journal?.status === "compensated") {
    return {
      ok: true,
      mutationAssessment: "committed_superseded",
      indeterminate: false,
      durableCommitLikely: true,
      canaryExecutionAllowed: false,
    };
  }
  if (journal?.status === "denied" || audit?.outcome === "denied") {
    return {
      ok: true,
      mutationAssessment: "confirmed_not_committed",
      indeterminate: false,
      durableCommitLikely: false,
      canaryExecutionAllowed: false,
    };
  }
  if (audit?.outcome === "ok" && slotOp === opId) {
    return {
      ok: true,
      mutationAssessment: "committed_current",
      indeterminate: false,
      durableCommitLikely: true,
      canaryExecutionAllowed: false,
      note: "Audit+slot agree; journal may be healing on replay.",
    };
  }
  if (audit?.outcome === "ok" && slotOp !== opId) {
    return {
      ok: true,
      mutationAssessment: "committed_superseded",
      indeterminate: false,
      durableCommitLikely: true,
      canaryExecutionAllowed: false,
      note: "Historical audit only — cannot restore ownership.",
    };
  }
  if (!journalOk && !auditOk && slotOp === opId) {
    return {
      ok: true,
      mutationAssessment: "committed_audit_missing",
      indeterminate: true,
      durableCommitLikely: true,
      canaryExecutionAllowed: false,
    };
  }
  if (!journal && !audit && slotOp !== opId) {
    return {
      ok: true,
      mutationAssessment: "outcome_indeterminate",
      indeterminate: true,
      durableCommitLikely: false,
      canaryExecutionAllowed: false,
      note: "No durable evidence of this operation — do not invent success or failure.",
    };
  }
  return {
    ok: true,
    mutationAssessment: "outcome_indeterminate",
    indeterminate: true,
    durableCommitLikely: null,
    canaryExecutionAllowed: false,
  };
}

/** Map atomicity errors into reservation mutation failure envelopes. */
export function classifyReservationAtomicityError(err) {
  if (!err) {
    return {
      reason: "reservation_store_error",
      indeterminate: false,
      detail: null,
    };
  }
  if (err.code === "TRANSACTIONS_REQUIRED" || err.reason === "transactions_required_unsupported_topology") {
    return {
      reason: "transactions_required_unsupported_topology",
      indeterminate: false,
      detail: String(err.message || err).slice(0, 300),
      nonTransactionalFallback: false,
      support: err.support || null,
    };
  }
  if (
    err.code === "UNKNOWN_COMMIT_RESULT" ||
    err.code === "RESERVATION_OUTCOME_INDETERMINATE" ||
    err.indeterminate === true ||
    isUnknownTransactionCommitResult(err)
  ) {
    return {
      reason:
        err.reason ||
        (isUnknownTransactionCommitResult(err)
          ? "reservation_transaction_commit_unknown"
          : "reservation_store_uncertain"),
      indeterminate: true,
      detail: String(err.message || err).slice(0, 300),
      reRunMutationWork: false,
    };
  }
  if (err.code === "SESSION_CREATE_FAILED") {
    return {
      reason: "reservation_session_create_failed",
      indeterminate: true,
      detail: String(err.cause?.message || err.message || err).slice(0, 300),
    };
  }
  if (err.code === "RETRY_EXHAUSTED" || err.reason === "retry_exhausted") {
    return {
      reason: "retry_exhausted",
      indeterminate: false,
      detail: String(err.detail || err.message || err).slice(0, 300),
      rolledBack: true,
      attempts: err.attempts ?? null,
      appAttempts: err.appAttempts ?? null,
    };
  }
  if (err.code === "AUDIT_WRITE_FAILED") {
    return {
      reason: "audit_write_failed",
      indeterminate: false,
      detail: String(err.detail || err.message || err).slice(0, 300),
      rolledBack: true,
    };
  }
  if (err.code === "AUDIT_TIP_ADVANCE_FAILED") {
    return {
      reason: "audit_tip_advance_failed",
      indeterminate: false,
      detail: String(err.detail || err.message || err).slice(0, 300),
      rolledBack: true,
    };
  }
  if (err.code === "AUDIT_DUPLICATE_OPERATION_ID") {
    return {
      reason: "audit_duplicate_operation_id",
      indeterminate: false,
      detail: String(err.detail || err.message || err).slice(0, 300),
      rolledBack: true,
    };
  }
  if (err.code === "JOURNAL_WRITE_FAILED") {
    return {
      reason: "operation_journal_write_failed",
      indeterminate: false,
      detail: String(err.detail || err.message || err).slice(0, 300),
      rolledBack: true,
    };
  }
  const semantics = classifyReservationTransactionRetrySemantics(err);
  if (semantics.indeterminate) {
    return {
      reason: semantics.reason,
      indeterminate: true,
      detail: String(err.message || err).slice(0, 300),
      reRunMutationWork: false,
    };
  }
  return null;
}
