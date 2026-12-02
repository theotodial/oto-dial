/**
 * M8.1-D37/D39 — Mongoose model write gate for reservation / operation documents.
 *
 * D39: mutable globalThis write-depth is NOT authorization. Scope authority is a
 * module-private branded ALS handle minted only when an active mutation
 * security context holds a branded connection lease. Not process isolation —
 * same-process imports of service TX / this mint path remain trusted callers;
 * raw `collection.*` still bypasses hooks.
 *
 * Authority is never a caller-supplied string/boolean/Symbol.for/env alone.
 */

import {
  assertActiveMutationSecurityContext,
  getMutationSecurityHandle,
} from "./m81CanaryReservationAuditIntegrity.js";
import { isBrandedMutationConnectionLease } from "./m81CanaryReservationDeploymentIdentity.js";
import {
  classifyDisposableReservationRuntime,
  isDisposableReservationTestRuntime,
} from "./m81CanaryReservationMutationAuthority.testRuntime.js";
import {
  getActiveBrandedWriteScope,
  isBrandedWriteScopeActive,
  runWithBrandedWriteScope,
} from "./m81CanaryReservationModelWriteScopeState.js";

/**
 * D38/D39: wipe/fixture Model IO requires process-authoritative disposable proof —
 * not WIPE=1 alone. Refuse production-like env, remote Atlas URI, and
 * production-like database names even if the wipe flag is set.
 */
export function assertDisposableTestCollectionWipeAllowed(env = process.env) {
  if (String(process.env.M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE || "") !== "1") {
    return {
      ok: false,
      reason: "test_collection_wipe_flag_unset",
    };
  }
  if (!isDisposableReservationTestRuntime(process.env)) {
    return {
      ok: false,
      reason: "test_collection_wipe_refused_non_disposable_process",
    };
  }
  const cls = classifyDisposableReservationRuntime(process.env);
  if (!cls.ok) {
    return {
      ok: false,
      reason: cls.reason || "test_collection_wipe_runtime_refused",
    };
  }
  const db = cls.dbIdentity || {};
  if (db.configured && db.looksLocal === false) {
    return {
      ok: false,
      reason: "test_collection_wipe_requires_local_disposable_db",
    };
  }
  if (env != null && env !== process.env) {
    if (String(env.M81_PRODUCTION_RUNTIME || "") === "1") {
      return { ok: false, reason: "test_collection_wipe_caller_production_pin" };
    }
  }
  return { ok: true, reason: null, via: "disposable_test_direct_model_io" };
}

function allowDisposableTestDirectModelIo() {
  return assertDisposableTestCollectionWipeAllowed(process.env).ok === true;
}

/**
 * Mint binding for a service write scope. Requires active mutation handle with
 * branded lease — not ALS snapshot alone, not global depth.
 */
export function assertCanMintServiceModelWriteScope() {
  const handle = getMutationSecurityHandle();
  if (!handle || handle.status !== "active") {
    return {
      ok: false,
      reason: handle?.status
        ? `write_scope_mutation_handle_${handle.status}`
        : "write_scope_mutation_handle_missing",
    };
  }
  if (!isBrandedMutationConnectionLease(handle.connectionLease)) {
    return { ok: false, reason: "write_scope_branded_lease_required" };
  }
  const lease = handle.connectionLease;
  return {
    ok: true,
    binding: {
      connectionLease: lease,
      session: handle.session ?? null,
      operationIdentity: handle.operationIdentity || null,
      databaseName: lease.databaseName || null,
      generation: 1,
    },
  };
}

/**
 * Revalidate an active branded write scope against the live mutation handle.
 * Stale / foreign lease / completed handle → refuse.
 */
export function assertActiveServiceModelWriteScopeValid() {
  const scope = getActiveBrandedWriteScope();
  if (!scope) {
    return { ok: false, reason: "service_model_write_scope_inactive" };
  }
  const handle = getMutationSecurityHandle();
  if (!handle || handle.status !== "active") {
    return {
      ok: false,
      reason: handle?.status
        ? `write_scope_mutation_handle_${handle.status}`
        : "write_scope_mutation_handle_missing",
    };
  }
  if (!isBrandedMutationConnectionLease(handle.connectionLease)) {
    return { ok: false, reason: "write_scope_branded_lease_required" };
  }
  if (
    scope.connectionLease &&
    handle.connectionLease &&
    scope.connectionLease !== handle.connectionLease
  ) {
    return { ok: false, reason: "write_scope_lease_mismatch" };
  }
  if (
    scope.session != null &&
    handle.session != null &&
    scope.session !== handle.session
  ) {
    return { ok: false, reason: "write_scope_session_mismatch" };
  }
  const leaseDb = handle.connectionLease.databaseName || null;
  if (
    scope.databaseName &&
    leaseDb &&
    String(scope.databaseName) !== String(leaseDb)
  ) {
    return { ok: false, reason: "write_scope_database_mismatch" };
  }
  if (
    scope.operationIdentity &&
    handle.operationIdentity &&
    scope.operationIdentity !== handle.operationIdentity
  ) {
    // Nested tip-only probes may omit identity; refuse when both bound and diverge.
    const a = scope.operationIdentity;
    const b = handle.operationIdentity;
    if (
      String(a.operationId || "") !== String(b.operationId || "") ||
      String(a.actorAdminId || "") !== String(b.actorAdminId || "")
    ) {
      return { ok: false, reason: "write_scope_operation_identity_mismatch" };
    }
  }
  return { ok: true, via: "service_model_write_scope", scope, handle };
}

/**
 * Enter a branded write scope. Fails closed unless mutation handle + branded
 * lease are active. Nested enters under the same handle reuse parent binding.
 */
export function runWithM81ServiceModelWriteScope(fn) {
  const mint = assertCanMintServiceModelWriteScope();
  if (!mint.ok) {
    const err = new Error(mint.reason || "write_scope_mint_refused");
    err.code = "M81_WRITE_SCOPE_REFUSED";
    err.reason = mint.reason;
    throw err;
  }
  const parent = getActiveBrandedWriteScope();
  const binding = parent
    ? {
        ...mint.binding,
        generation: Number(parent.generation || 1) + 1,
        connectionLease: parent.connectionLease || mint.binding.connectionLease,
        session:
          mint.binding.session != null ? mint.binding.session : parent.session,
        operationIdentity:
          mint.binding.operationIdentity || parent.operationIdentity,
        databaseName: parent.databaseName || mint.binding.databaseName,
      }
    : mint.binding;
  return runWithBrandedWriteScope(binding, fn);
}

export async function runWithM81ServiceModelWriteScopeAsync(fn) {
  return runWithM81ServiceModelWriteScope(fn);
}

export function isM81ServiceModelWriteScopeActive() {
  return assertActiveServiceModelWriteScopeValid().ok === true;
}

/**
 * Bootstrap-only upsert: `$setOnInsert` available empty slot shape.
 * Used by ensureCanaryReservationSlot outside/inside TX.
 *
 * Mongoose `timestamps: true` may also inject `$set.updatedAt` (and
 * `createdAt` on insert into `$setOnInsert`). Those incidental timestamp
 * fields alone must not invalidate an otherwise safe bootstrap upsert —
 * otherwise pre-TX slot ensure fails closed with write-scope inactive.
 */
export function isSafeReservationBootstrapUpdate(update) {
  if (!update || typeof update !== "object" || Array.isArray(update)) {
    return false;
  }
  const keys = Object.keys(update);
  for (const k of keys) {
    if (k !== "$setOnInsert" && k !== "$set") return false;
  }
  if (!Object.prototype.hasOwnProperty.call(update, "$setOnInsert")) {
    return false;
  }
  const soi = update.$setOnInsert;
  if (!soi || typeof soi !== "object" || Array.isArray(soi)) return false;
  if (soi.ownerToken != null && soi.ownerToken !== null) return false;
  if (soi.status != null && String(soi.status) !== "available") return false;
  if (
    soi.fencingGeneration != null &&
    Number(soi.fencingGeneration) !== 0
  ) {
    return false;
  }
  if (soi.lastSuccessfulOperationId != null) return false;
  if (soi.lastSuccessfulRequestFingerprint != null) return false;
  if (soi.leaseExpiresAt != null) return false;

  if (Object.prototype.hasOwnProperty.call(update, "$set")) {
    const setDoc = update.$set;
    if (!setDoc || typeof setDoc !== "object" || Array.isArray(setDoc)) {
      return false;
    }
    for (const k of Object.keys(setDoc)) {
      // Only mongoose timestamp bookkeeping is tolerated beside $setOnInsert.
      if (k !== "updatedAt" && k !== "createdAt") return false;
    }
  }
  return true;
}

/**
 * @param {{ kind?: string, update?: object|null, allowBootstrapUpsert?: boolean }} opts
 */
export function assertM81ReservationModelWriteAllowed(opts = {}) {
  const {
    kind = "mutation",
    update = null,
    allowBootstrapUpsert = false,
  } = opts;

  // Isolation required + ordinary app process: refuse model writes.
  // Privileged mutations belong to the worker process only.
  {
    const env = opts.env || process.env;
    const mode = String(env.M81_MUTATION_ISOLATION_MODE || "off").toLowerCase();
    const required =
      mode === "required" || mode === "on" || mode === "1" || mode === "true";
    const worker =
      String(env.M81_MUTATION_ISOLATION_WORKER || "") === "1" || mode === "worker";
    if (required && !worker) {
      return {
        ok: false,
        reason: "m81_isolation_required_model_write_refused",
        canaryExecutionAllowed: false,
        m81Status: "CRITICAL_OPEN",
      };
    }
  }

  // D39: branded write-scope + live mutation handle/lease — never globalThis depth.
  const scopeOk = assertActiveServiceModelWriteScopeValid();
  if (scopeOk.ok) {
    return { ok: true, via: scopeOk.via, kind };
  }

  // ALS alone is NOT sufficient (D39). Do not authorize on mutation ALS without
  // a branded write scope minted under a branded lease.

  if (
    allowBootstrapUpsert &&
    update &&
    isSafeReservationBootstrapUpdate(update)
  ) {
    return { ok: true, via: "safe_bootstrap_set_on_insert", kind };
  }

  if (allowDisposableTestDirectModelIo()) {
    return { ok: true, via: "disposable_test_direct_model_io", kind };
  }

  const als = assertActiveMutationSecurityContext();
  return {
    ok: false,
    reason: "m81_reservation_model_write_refused",
    detail:
      scopeOk.reason ||
      als.reason ||
      "mutation_security_context_als_missing",
    kind,
  };
}

export function throwIfM81ReservationModelWriteRefused(opts = {}) {
  const gate = assertM81ReservationModelWriteAllowed(opts);
  if (gate.ok) return gate;
  const reason = gate.reason || "m81_reservation_model_write_refused";
  const detail = gate.detail ? String(gate.detail) : "";
  const err = new Error(detail ? `${reason}:${detail}` : reason);
  err.code = "M81_RESERVATION_MODEL_WRITE_REFUSED";
  err.reason = reason;
  err.detail = gate.detail || null;
  throw err;
}

/**
 * D40: refuse aggregation stages that can mutate collections ($merge / $out)
 * via Mongoose Model.aggregate. Does not intercept db.collection().aggregate
 * or raw db.command — those remain Unresolved same-process residuals.
 */
export function pipelineContainsCollectionMutationStage(pipeline) {
  if (!Array.isArray(pipeline)) return false;
  for (const stage of pipeline) {
    if (!stage || typeof stage !== "object") continue;
    if (Object.prototype.hasOwnProperty.call(stage, "$merge")) return true;
    if (Object.prototype.hasOwnProperty.call(stage, "$out")) return true;
  }
  return false;
}

export function assertM81AggregationPipelineMutationAllowed(pipeline) {
  if (pipelineContainsCollectionMutationStage(pipeline)) {
    return {
      ok: false,
      reason: "m81_aggregation_collection_mutation_refused",
      detail: "aggregate_$merge_or_$out_blocked_on_protected_model",
    };
  }
  return { ok: true, reason: null };
}

/** Install standard query middleware that enforces the write gate. */
export function installM81ModelWriteGuardHooks(schema, { allowBootstrapUpsert = false } = {}) {
  function rejectUnauthorized(hookName) {
    return function rejectUnauthorizedHook(next) {
      try {
        let update = null;
        if (typeof this?.getUpdate === "function") {
          try {
            update = this.getUpdate();
          } catch {
            update = null;
          }
        }
        throwIfM81ReservationModelWriteRefused({
          kind: hookName || "query",
          update,
          allowBootstrapUpsert,
        });
        if (typeof next === "function") return next();
      } catch (err) {
        if (typeof next === "function") return next(err);
        throw err;
      }
    };
  }

  for (const hook of [
    "updateOne",
    "updateMany",
    "findOneAndUpdate",
    "replaceOne",
    "deleteOne",
    "deleteMany",
    "findOneAndDelete",
    "findOneAndReplace",
    "findOneAndRemove",
  ]) {
    schema.pre(hook, rejectUnauthorized(hook));
  }

  schema.pre("save", function preSave(next) {
    try {
      throwIfM81ReservationModelWriteRefused({
        kind: "save",
        allowBootstrapUpsert: false,
      });
      if (typeof next === "function") return next();
    } catch (err) {
      if (typeof next === "function") return next(err);
      throw err;
    }
  });

  schema.pre("insertMany", function preInsertMany(next) {
    try {
      throwIfM81ReservationModelWriteRefused({
        kind: "insertMany",
        allowBootstrapUpsert: false,
      });
      if (typeof next === "function") return next();
    } catch (err) {
      if (typeof next === "function") return next(err);
      throw err;
    }
  });

  try {
    schema.pre("bulkWrite", function preBulkWrite(next) {
      try {
        throwIfM81ReservationModelWriteRefused({
          kind: "bulkWrite",
          allowBootstrapUpsert: false,
        });
        if (typeof next === "function") return next();
      } catch (err) {
        if (typeof next === "function") return next(err);
        throw err;
      }
    });
  } catch {
    /* older mongoose without bulkWrite middleware — documented limitation */
  }

  // D40: Model.aggregate $merge/$out refusal (does not cover native collection.aggregate).
  try {
    schema.pre("aggregate", function preAggregate(next) {
      try {
        const pipeline =
          typeof this?.pipeline === "function" ? this.pipeline() : this?._pipeline;
        const gate = assertM81AggregationPipelineMutationAllowed(pipeline);
        if (!gate.ok) {
          const err = new Error(gate.reason);
          err.code = "M81_AGGREGATION_MUTATION_REFUSED";
          err.reason = gate.reason;
          err.detail = gate.detail;
          throw err;
        }
        if (typeof next === "function") return next();
      } catch (err) {
        if (typeof next === "function") return next(err);
        throw err;
      }
    });
  } catch {
    /* aggregate middleware unavailable — residual documented */
  }
}

// Re-export for tip gate / tests without reading globalThis.
export { isBrandedWriteScopeActive };
