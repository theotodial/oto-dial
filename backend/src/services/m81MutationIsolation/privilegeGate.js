/**
 * M8.1 MongoDB privilege boundary gate — startup + reconnect lifecycle.
 *
 * When M81_MUTATION_ISOLATION_MODE=required (app) or worker process:
 *   - verify effective privileges before becoming operational
 *   - revalidate on mongoose reconnect / credential change signals
 *   - fail closed; never fall back to legacy same-process mutation
 *
 * Health/readiness surfaces only safe reason codes (no privilege dumps).
 */

import mongoose from "mongoose";
import {
  isIsolationRequired,
  isIsolationWorkerProcess,
  resolveIsolationMode,
} from "./constants.js";
import { assertAppProcessCredentialBoundary } from "./credentials.js";
import { verifyM81MongoPrivileges } from "./privilegeVerifier.js";

/** @type {{
 *   ok: boolean,
 *   reason?: string,
 *   profile?: string,
 *   verifiedAt?: string,
 *   generation: number,
 *   lastError?: string,
 * }} */
let gateState = {
  ok: false,
  reason: "privilege_gate_not_verified",
  generation: 0,
};

let hooksInstalled = false;
let verifyInFlight = null;

function resolveProfile(env = process.env) {
  if (isIsolationWorkerProcess(env)) return "worker";
  if (isIsolationRequired(env)) return "application";
  return null;
}

export function getM81PrivilegeGateState() {
  return {
    ok: gateState.ok === true,
    reason: gateState.reason || null,
    profile: gateState.profile || null,
    verifiedAt: gateState.verifiedAt || null,
    generation: gateState.generation || 0,
    mode: resolveIsolationMode(process.env),
    canCloseM81: false,
    canaryExecutionAllowed: false,
    operationallyVerified: false,
  };
}

export function __resetM81PrivilegeGateForTests() {
  gateState = {
    ok: false,
    reason: "privilege_gate_not_verified",
    generation: 0,
  };
  verifyInFlight = null;
}

/**
 * Test-only: mark gate verified so IPC/HMAC suites can exercise layers above
 * the privilege boundary without a live authenticated Mongo. Never used in prod.
 */
export function __forceM81PrivilegeGateForTests( partial = { ok: true } ) {
  gateState = {
    ok: partial.ok === true,
    reason:
      partial.ok === true
        ? "privilege_boundary_verified"
        : partial.reason || "privilege_gate_forced_fail",
    profile: partial.profile || "application",
    verifiedAt: new Date().toISOString(),
    generation: (gateState.generation || 0) + 1,
  };
  return getM81PrivilegeGateState();
}

/**
 * Safe readiness projection — no credentials, no privilege documents.
 */
export function describeM81PrivilegeBoundaryForHealth(env = process.env) {
  const mode = resolveIsolationMode(env);
  if (mode === "off") {
    return {
      enforced: false,
      mode: "off",
      ok: false,
      reason: "isolation_mode_off_privilege_boundary_not_enforced",
      canCloseM81: false,
      note: "MODE=off is not a safe rollback for privilege isolation.",
    };
  }
  const state = getM81PrivilegeGateState();
  return {
    enforced: true,
    mode,
    ok: state.ok === true,
    reason: state.ok ? "privilege_boundary_verified" : state.reason,
    verifiedAt: state.verifiedAt || null,
    generation: state.generation,
    canCloseM81: false,
    canaryExecutionAllowed: false,
    operationallyVerified: false,
  };
}

export function assertM81PrivilegeGateReady(env = process.env) {
  const profile = resolveProfile(env);
  if (!profile) {
    return {
      ok: true,
      skipped: true,
      reason: "privilege_gate_not_required_in_mode_off",
      warning: "Legacy same-process mode — privilege boundary not enforced.",
      canCloseM81: false,
    };
  }
  if (gateState.ok !== true) {
    return {
      ok: false,
      reason: gateState.reason || "privilege_gate_not_verified",
      profile,
      note:
        "M8.1 privilege boundary verification has not succeeded; process must not accept M8.1-dependent traffic.",
      canCloseM81: false,
      canaryExecutionAllowed: false,
    };
  }
  return {
    ok: true,
    profile,
    generation: gateState.generation,
    canCloseM81: false,
  };
}

/**
 * Run verification against a db handle (or mongoose.connection.db).
 */
export async function runM81PrivilegeVerification({
  db = null,
  env = process.env,
  connection = mongoose.connection,
  profile: profileOverride = null,
} = {}) {
  const profile = profileOverride || resolveProfile(env);
  if (!profile) {
    gateState = {
      ok: false,
      reason: "privilege_gate_not_required_in_mode_off",
      generation: gateState.generation + 1,
      profile: null,
      verifiedAt: new Date().toISOString(),
    };
    return {
      ok: false,
      skipped: true,
      reason: gateState.reason,
      canCloseM81: false,
    };
  }

  if (profile === "application") {
    const creds = assertAppProcessCredentialBoundary(env);
    if (!creds.ok) {
      gateState = {
        ok: false,
        reason: creds.reason,
        generation: gateState.generation + 1,
        profile,
        verifiedAt: new Date().toISOString(),
      };
      return { ...creds, profile };
    }
  }

  const handle =
    db ||
    connection?.db ||
    (typeof connection?.getClient === "function"
      ? connection.getClient()?.db?.()
      : null);

  if (!handle) {
    gateState = {
      ok: false,
      reason: "privilege_db_handle_unavailable",
      generation: gateState.generation + 1,
      profile,
      verifiedAt: new Date().toISOString(),
    };
    return {
      ok: false,
      reason: gateState.reason,
      profile,
      canCloseM81: false,
    };
  }

  const result = await verifyM81MongoPrivileges(handle, profile, {
    dbName:
      handle.databaseName ||
      connection?.name ||
      connection?.db?.databaseName ||
      undefined,
  });

  gateState = {
    ok: result.ok === true,
    reason: result.ok ? "privilege_boundary_verified" : result.reason,
    generation: gateState.generation + 1,
    profile,
    verifiedAt: new Date().toISOString(),
    lastError: result.ok ? undefined : result.reason,
  };

  return {
    ...result,
    profile,
    generation: gateState.generation,
    verifiedAt: gateState.verifiedAt,
  };
}

/**
 * Serialize concurrent verify requests (reconnect storms).
 */
export async function runM81PrivilegeVerificationSerialized(opts = {}) {
  if (verifyInFlight) {
    try {
      await verifyInFlight;
    } catch {
      /* prior failure recorded in gateState */
    }
  }
  verifyInFlight = runM81PrivilegeVerification(opts);
  try {
    return await verifyInFlight;
  } finally {
    verifyInFlight = null;
  }
}

/**
 * Install mongoose connection hooks for revalidation.
 * Idempotent.
 */
export function installM81PrivilegeReconnectHooks({
  connection = mongoose.connection,
  env = process.env,
} = {}) {
  if (hooksInstalled) return { ok: true, alreadyInstalled: true };
  if (!connection || typeof connection.on !== "function") {
    return { ok: false, reason: "connection_hooks_unavailable" };
  }

  const revalidate = (signal) => {
    const profile = resolveProfile(env);
    if (!profile) return;
    // Mark stale immediately (TOCTOU reduction): do not stay "ok" across reconnect
    // until verification completes again.
    gateState = {
      ...gateState,
      ok: false,
      reason: `privilege_gate_stale_after_${signal}`,
      generation: gateState.generation + 1,
    };
    runM81PrivilegeVerificationSerialized({ connection, env }).catch(() => {
      /* gateState already updated inside runner */
    });
  };

  connection.on("connected", () => revalidate("connected"));
  connection.on("reconnected", () => revalidate("reconnected"));
  // Some driver versions emit these:
  if (typeof connection.on === "function") {
    connection.on("disconnected", () => {
      if (!resolveProfile(env)) return;
      gateState = {
        ...gateState,
        ok: false,
        reason: "privilege_gate_stale_after_disconnected",
        generation: gateState.generation + 1,
      };
    });
  }

  hooksInstalled = true;
  return { ok: true, alreadyInstalled: false };
}

export function __resetM81PrivilegeHooksForTests() {
  hooksInstalled = false;
}

/**
 * Combined readiness assertion for required-mode app.
 */
export async function assertM81PrivilegeBoundaryReadyForApp(opts = {}) {
  const env = opts.env || process.env;
  if (!isIsolationRequired(env) || isIsolationWorkerProcess(env)) {
    return { ok: true, skipped: true };
  }
  const verified = await runM81PrivilegeVerificationSerialized({
    env,
    db: opts.db,
    connection: opts.connection || mongoose.connection,
    profile: "application",
  });
  if (!verified.ok) return verified;
  return assertM81PrivilegeGateReady(env);
}

/**
 * Worker startup gate — must succeed before accepting mutation IPC.
 */
export async function assertM81PrivilegeBoundaryReadyForWorker(opts = {}) {
  const env = opts.env || process.env;
  if (!isIsolationWorkerProcess(env)) {
    return {
      ok: false,
      reason: "worker_privilege_gate_requires_worker_process",
      canCloseM81: false,
    };
  }
  const verified = await runM81PrivilegeVerificationSerialized({
    env,
    db: opts.db,
    connection: opts.connection || mongoose.connection,
    profile: "worker",
  });
  if (!verified.ok) return verified;
  return assertM81PrivilegeGateReady(env);
}
