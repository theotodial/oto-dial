/**
 * M8.1-D18 / D18.1: Reservation mutation authority — resolve + authorize only.
 *
 * Channel mint APIs are NOT exported from this module:
 *   - .httpMint.js  (HTTP control only)
 *   - .cliMint.js   (CLI script only)
 *   - .internalMint.js (D18.2: refuse-only public surface; JIT mint is service-private)
 *   - .testMint.js  (disposable test runtime only)
 *
 * The general reservation service must not re-export mint functions.
 *
 * Limitation: Node module imports are not a cryptographic boundary. A process
 * that directly imports a channel mint file may call it if that channel's gates
 * pass. D18.1 removes mints from the general service surface and hardens gates.
 */

import {
  resolveReservationMutationAuthority,
  isReservationMutationAuthority,
  isReservedReservationServiceActor,
  M81_RESERVATION_AUTHORITY_SOURCES,
  M81_RESERVATION_MUTATION_AUTHORITY_KIND,
  M81_RESERVATION_MUTATION_ACTIONS,
} from "./m81CanaryReservationMutationAuthority.seal.js";
import { normalizeAdminRoles } from "../constants/adminAccess.js";
import {
  isDisposableReservationTestRuntime,
  assertDisposableRuntimeBindingValid,
} from "./m81CanaryReservationMutationAuthority.testRuntime.js";
import { assertReservationDeploymentIdentityValid } from "./m81CanaryReservationDeploymentIdentity.js";
import { mintTestHarnessMutationAuthority } from "./m81CanaryReservationMutationAuthority.testMint.js";
import {
  validateMutationReason,
  validateActorIdShape,
  validateMutationActorReason,
  detectForgedActorFields,
  M81_CANARY_REASON_MAX_LEN,
  M81_CANARY_ACTOR_MAX_LEN,
  M81_CANARY_RESERVATION_ADMIN_ROLE,
} from "./m81CanaryReservationMutationAuthority.validators.js";

export {
  resolveReservationMutationAuthority,
  isReservationMutationAuthority,
  M81_RESERVATION_AUTHORITY_SOURCES,
  M81_RESERVATION_MUTATION_AUTHORITY_KIND,
  M81_RESERVATION_MUTATION_ACTIONS,
  isDisposableReservationTestRuntime,
  validateMutationReason,
  validateActorIdShape,
  validateMutationActorReason,
  detectForgedActorFields,
  M81_CANARY_REASON_MAX_LEN,
  M81_CANARY_ACTOR_MAX_LEN,
  M81_CANARY_RESERVATION_ADMIN_ROLE,
};

export const M81_RESERVATION_INTERNAL_SERVICE_IDENTITIES = Object.freeze([
  "m81-jit-revalidate",
]);

/**
 * Authorize a mutation from a sealed capability.
 * Bare actorAdminId never authorizes outside disposable test runtime.
 */
export function authorizeReservationMutation({
  mutationAuthority = null,
  actorAdminId = null,
  reason = null,
  env = process.env,
  action = "mutate",
} = {}) {
  const why = validateMutationReason(reason);
  if (!why.ok) {
    return {
      ok: false,
      reason: why.reason,
      adminId: null,
      authorizationSource: null,
      authority: null,
    };
  }

  const actionName = String(action || "mutate");
  let sealed = resolveReservationMutationAuthority(mutationAuthority);
  let authority = mutationAuthority;

  if (!sealed && mutationAuthority != null) {
    return {
      ok: false,
      reason: "forged_or_plain_mutation_authority",
      adminId: null,
      authorizationSource: null,
      authority: null,
    };
  }

  if (!sealed) {
    if (!isDisposableReservationTestRuntime(env)) {
      return {
        ok: false,
        reason: "mutation_authority_required",
        adminId: null,
        authorizationSource: null,
        authority: null,
        note: "Pass a sealed mutationAuthority from the appropriate channel mint module.",
      };
    }
    const minted = mintTestHarnessMutationAuthority({
      env,
      actorAdminId,
      reason: why.reason,
      allowedActions: M81_RESERVATION_MUTATION_ACTIONS,
    });
    if (!minted.ok) {
      return {
        ok: false,
        reason: minted.reason,
        adminId: null,
        authorizationSource: null,
        authority: null,
      };
    }
    authority = minted.authority;
    sealed = resolveReservationMutationAuthority(authority);
  }

  if (!sealed) {
    return {
      ok: false,
      reason: "mutation_authority_required",
      adminId: null,
      authorizationSource: null,
      authority: null,
    };
  }

  // D34: reserved JIT/internal actor IDs require INTERNAL_SERVICE source.
  // Checked before runtime/deployment gates so impersonation cannot be masked.
  if (
    isReservedReservationServiceActor(sealed.actorAdminId) &&
    sealed.authorizationSource !==
      M81_RESERVATION_AUTHORITY_SOURCES.INTERNAL_SERVICE
  ) {
    return {
      ok: false,
      reason: "reserved_service_actor_impersonation",
      adminId: null,
      authorizationSource: sealed.authorizationSource,
      authority: null,
    };
  }

  // D34 follow-up: INTERNAL_SERVICE is allowlisted + invalidate-only at authorize.
  if (
    sealed.authorizationSource ===
    M81_RESERVATION_AUTHORITY_SOURCES.INTERNAL_SERVICE
  ) {
    const internalOk = M81_RESERVATION_INTERNAL_SERVICE_IDENTITIES.includes(
      String(sealed.actorAdminId || "").trim()
    );
    if (!internalOk && !isReservedReservationServiceActor(sealed.actorAdminId)) {
      return {
        ok: false,
        reason: "internal_service_actor_not_allowlisted",
        adminId: null,
        authorizationSource: sealed.authorizationSource,
        authority: null,
      };
    }
    const actions = Array.isArray(sealed.allowedActions)
      ? sealed.allowedActions
      : [];
    if (
      actions.length === 0 ||
      actions.some((a) => String(a) !== "invalidate")
    ) {
      return {
        ok: false,
        reason: "internal_service_actions_invalidate_only",
        adminId: null,
        authorizationSource: sealed.authorizationSource,
        authority: null,
        allowedActions: actions,
      };
    }
    if (actionName !== "mutate" && actionName !== "invalidate") {
      return {
        ok: false,
        reason: "internal_service_action_not_permitted",
        adminId: null,
        authorizationSource: sealed.authorizationSource,
        authority: null,
        action: actionName,
      };
    }
  }

  if (
    actionName !== "mutate" &&
    Array.isArray(sealed.allowedActions) &&
    sealed.allowedActions.length > 0 &&
    !sealed.allowedActions.includes(actionName)
  ) {
    return {
      ok: false,
      reason: "authority_action_not_permitted",
      adminId: null,
      authorizationSource: sealed.authorizationSource,
      authority: null,
      allowedActions: sealed.allowedActions,
      action: actionName,
    };
  }

  // D30: test-harness capabilities are bound to disposable runtime + DB identity.
  if (
    sealed.authorizationSource === M81_RESERVATION_AUTHORITY_SOURCES.TEST_HARNESS
  ) {
    if (!isDisposableReservationTestRuntime(env)) {
      return {
        ok: false,
        reason: "test_authority_runtime_no_longer_disposable",
        adminId: null,
        authorizationSource: sealed.authorizationSource,
        authority: null,
      };
    }
    const bind = assertDisposableRuntimeBindingValid(
      sealed.runtimeBinding,
      env
    );
    if (!bind.ok) {
      return {
        ok: false,
        reason: bind.reason || "test_authority_runtime_binding_invalid",
        adminId: null,
        authorizationSource: sealed.authorizationSource,
        authority: null,
      };
    }
  }

  // D31: all channels must retain deployment/DB identity binding.
  if (!sealed.deploymentBinding) {
    return {
      ok: false,
      reason: "deployment_binding_missing",
      adminId: null,
      authorizationSource: sealed.authorizationSource,
      authority: null,
    };
  }
  const deploy = assertReservationDeploymentIdentityValid(
    sealed.deploymentBinding
  );
  if (!deploy.ok) {
    return {
      ok: false,
      reason: deploy.reason || "deployment_binding_identity_drift",
      adminId: null,
      authorizationSource: sealed.authorizationSource,
      authority: null,
    };
  }

  const claimed = actorAdminId != null ? String(actorAdminId).trim() : "";
  if (claimed && claimed !== sealed.actorAdminId) {
    return {
      ok: false,
      reason: "actor_identity_forged",
      adminId: null,
      authorizationSource: sealed.authorizationSource,
      authority: null,
      sealedActorAdminId: sealed.actorAdminId,
    };
  }

  return {
    ok: true,
    adminId: sealed.actorAdminId,
    reason: why.reason,
    authorizationSource: sealed.authorizationSource,
    authority,
    permission: sealed.permission,
    serviceIdentity: sealed.serviceIdentity,
    allowedActions: sealed.allowedActions,
    action: actionName,
    deploymentBinding: sealed.deploymentBinding,
    canaryExecutionAllowed: false,
    operationallyVerified: false,
    m81Status: "CRITICAL_OPEN",
  };
}

export function assertMutationAuthoritySafe(capability) {
  const sealed = resolveReservationMutationAuthority(capability);
  const dump = JSON.stringify(capability);
  if (/ownerToken|BEGIN PRIVATE KEY|mongodb(\+srv)?:\/\//i.test(dump)) {
    throw new Error("mutation_authority_secret_leak");
  }
  if (
    sealed &&
    /ownerToken|sipPassword|api[_-]?key/i.test(JSON.stringify(sealed))
  ) {
    throw new Error("mutation_authority_secret_leak");
  }
  return true;
}

export function adminHasCanaryReservationPermission(user) {
  const roles = normalizeAdminRoles(user?.adminRoles || []);
  return roles.includes(M81_CANARY_RESERVATION_ADMIN_ROLE);
}

export function normalizeCanaryReservationAdminRoles(roles) {
  return normalizeAdminRoles(roles);
}
