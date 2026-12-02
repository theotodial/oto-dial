/**
 * Routes public M8.1 reservation mutations through isolation when required.
 * Never falls back to same-process mutation when mode=required.
 */

import { isIsolationRequired, isIsolationWorkerProcess } from "./constants.js";
import { assertInProcessM81MutationAllowed } from "./processGate.js";
import { assertAppProcessCredentialBoundary } from "./credentials.js";
import { invokeIsolatedMutation } from "./client.js";
import { assertM81PrivilegeGateReady } from "./privilegeGate.js";

export async function routePublicM81Mutation(action, opts, runLocal) {
  const env = opts?.env || process.env;

  if (isIsolationRequired(env) && !isIsolationWorkerProcess(env)) {
    const creds = assertAppProcessCredentialBoundary(env);
    if (!creds.ok) {
      return {
        ok: false,
        reason: creds.reason,
        note: creds.note,
        canaryExecutionAllowed: false,
        canCloseM81: false,
      };
    }
    const priv = assertM81PrivilegeGateReady(env);
    if (!priv.ok) {
      return {
        ok: false,
        reason: priv.reason || "m81_privilege_gate_not_ready",
        note:
          "Ordinary app privilege boundary not verified; refusing M8.1 mutation routing. No same-process fallback.",
        canaryExecutionAllowed: false,
        canCloseM81: false,
      };
    }
    // Fail closed via IPC — no same-process fallback on worker errors.
    return invokeIsolatedMutation(action, opts, env);
  }

  if (isIsolationRequired(env) && isIsolationWorkerProcess(env)) {
    const gate = assertInProcessM81MutationAllowed(env, { action });
    if (!gate.ok) return gate;
    const priv = assertM81PrivilegeGateReady(env);
    if (!priv.ok) {
      return {
        ok: false,
        reason: priv.reason || "m81_privilege_gate_not_ready",
        canaryExecutionAllowed: false,
        canCloseM81: false,
      };
    }
    return runLocal();
  }

  // mode=off: LEGACY insecure same-process path (not a security-safe rollback).
  return runLocal();
}
