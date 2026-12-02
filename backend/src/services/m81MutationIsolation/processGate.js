/**
 * Fail-closed gate: when isolation is required, the ordinary app process must not
 * execute privileged M8.1 reservation mutations in-process.
 */

import {
  isIsolationRequired,
  isIsolationWorkerProcess,
  resolveIsolationMode,
} from "./constants.js";
import { assertAppProcessCredentialBoundary } from "./credentials.js";
import { assertM81PrivilegeGateReady } from "./privilegeGate.js";

export function assertInProcessM81MutationAllowed(
  env = process.env,
  { action = "mutate" } = {}
) {
  if (!isIsolationRequired(env)) {
    return {
      ok: true,
      mode: "off",
      legacyInsecureSameProcess: true,
      warning:
        "M81_MUTATION_ISOLATION_MODE=off uses legacy same-process mutations (CRITICAL residual).",
    };
  }
  if (isIsolationWorkerProcess(env)) {
    return { ok: true, mode: "worker" };
  }
  return {
    ok: false,
    reason: "m81_isolation_required_in_process_mutation_refused",
    action: String(action || "mutate"),
    note:
      "Privileged M8.1 mutations must go through the isolation worker IPC boundary when M81_MUTATION_ISOLATION_MODE=required. There is no same-process fallback.",
    canaryExecutionAllowed: false,
    m81Status: "CRITICAL_OPEN",
  };
}

/**
 * Production deployment guard — does not change live defaults unless enabled.
 * When M81_ISOLATION_ENFORCE_PRODUCTION_GUARD=1 and NODE_ENV=production,
 * mode=off is refused unless M81_ISOLATION_ALLOW_LEGACY_OFF=1 (explicit emergency).
 */
export function assertProductionIsolationDeploymentGuard(env = process.env) {
  const isProd = String(env.NODE_ENV || "").toLowerCase() === "production";
  const enforceFlag = String(env.M81_ISOLATION_ENFORCE_PRODUCTION_GUARD || "")
    .trim()
    .toLowerCase();
  // Production enforces by default. Opt out only with explicit "0"/"false".
  // Non-production requires explicit "1"/"true" to enforce (tests/dev).
  const enforce = isProd
    ? !(enforceFlag === "0" || enforceFlag === "false")
    : enforceFlag === "1" || enforceFlag === "true";
  if (!enforce) return { ok: true, enforced: false };
  if (!isProd) {
    return { ok: true, enforced: true, reason: "not_production_but_flag_set" };
  }
  const mode = resolveIsolationMode(env);
  if (mode === "required" || mode === "worker") {
    return { ok: true, enforced: true, mode };
  }
  if (String(env.M81_ISOLATION_ALLOW_LEGACY_OFF || "") === "1") {
    return {
      ok: true,
      enforced: true,
      mode: "off",
      emergencyLegacyOff: true,
      warning: "Explicit emergency legacy-off authorized — not security-safe.",
    };
  }
  return {
    ok: false,
    reason: "production_isolation_mode_off_forbidden",
    note:
      "Production defaults forbid MODE=off. Set M81_MUTATION_ISOLATION_MODE=required (preferred) or M81_ISOLATION_ALLOW_LEGACY_OFF=1 for explicit emergency only. Set M81_ISOLATION_ENFORCE_PRODUCTION_GUARD=0 only as a documented temporary opt-out.",
  };
}

export function describeSameProcessRawMongoResidual() {
  return {
    residual: "same_process_native_mongodb_access",
    mitigatedByIsolationMode:
      "service_entrypoints_fail_closed_when_required_no_fallback",
    mitigatedByPrivilegeBoundaryWhenProvisioned:
      "verifyM81MongoPrivileges_application_rejects_insert_update_remove_ddl_on_protected",
    notMitigatedUntilOpsProvisionsDistinctRoles: [
      "shared_write_capable_MONGODB_URI_without_role_separation",
    ],
    notMitigated: [
      "compromised_dependency_with_db_handle_if_credentials_still_write_capable",
      "os_level_compromise",
    ],
    credentialBoundaryCheck: "assertAppProcessCredentialBoundary",
    privilegeBoundaryCheck: "assertM81PrivilegeGateReady",
    canCloseM81: false,
  };
}

export function assertIsolationReadyForAppMutation(env = process.env) {
  const gate = assertInProcessM81MutationAllowed(env);
  if (!gate.ok) return gate;
  const creds = assertAppProcessCredentialBoundary(env);
  if (!creds.ok) return creds;
  const priv = assertM81PrivilegeGateReady(env);
  if (!priv.ok) return priv;
  return {
    ok: true,
    mode: resolveIsolationMode(env),
    residual: creds.residual,
    privilegeGeneration: priv.generation,
    canCloseM81: false,
  };
}
