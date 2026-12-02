/**
 * M8.1-D18.1: HTTP admin mutation authority mint.
 * Import only from HTTP control surfaces — not from the general reservation service.
 *
 * Requires WeakMap-sealed authoritative admin principal from requireAdmin.
 * Fabricated req with plain user fields / Symbol flags alone cannot mint.
 */

import {
  sealReservationMutationAuthority,
  isReservedReservationServiceActor,
  M81_RESERVATION_AUTHORITY_SOURCES,
} from "./m81CanaryReservationMutationAuthority.seal.js";
import {
  validateMutationReason,
  detectForgedActorFields,
  M81_CANARY_RESERVATION_ADMIN_ROLE,
} from "./m81CanaryReservationMutationAuthority.validators.js";
import { resolveAuthoritativeAdminPrincipal } from "./m81AdminRequestPrincipal.js";
import { mintReservationDeploymentBinding } from "./m81CanaryReservationDeploymentIdentity.js";

export function mintHttpAdminMutationAuthority({
  req,
  reason,
  action = "mutate",
  allowedActions = null,
} = {}) {
  const why = validateMutationReason(reason);
  if (!why.ok) {
    return { ok: false, authority: null, reason: why.reason };
  }

  const principal = resolveAuthoritativeAdminPrincipal(req);
  if (!principal) {
    return {
      ok: false,
      authority: null,
      reason: "admin_authz_principal_required",
      note: "HTTP mutation authority requires requireAdmin to attach an authoritative principal. Fabricated req objects are rejected.",
    };
  }

  if (!principal.adminRoles.includes(M81_CANARY_RESERVATION_ADMIN_ROLE)) {
    return {
      ok: false,
      authority: null,
      reason: "insufficient_admin_permission",
      requiredRole: M81_CANARY_RESERVATION_ADMIN_ROLE,
      grantedRoles: principal.adminRoles,
    };
  }

  const forged = detectForgedActorFields(req, principal.userId);
  if (forged.length) {
    return {
      ok: false,
      authority: null,
      reason: "forged_actor_identity_rejected",
      blockers: forged,
    };
  }

  if (isReservedReservationServiceActor(principal.userId)) {
    return {
      ok: false,
      authority: null,
      reason: "reserved_service_actor_not_mintable",
    };
  }

  const deploy = mintReservationDeploymentBinding();
  if (!deploy.ok) {
    return {
      ok: false,
      authority: null,
      reason: deploy.reason || "deployment_binding_failed",
    };
  }

  const actions =
    allowedActions ||
    (action && action !== "mutate" ? [String(action)] : undefined);

  const authority = sealReservationMutationAuthority({
    actorAdminId: principal.userId,
    authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.HTTP_ADMIN,
    permission: M81_CANARY_RESERVATION_ADMIN_ROLE,
    adminRoles: principal.adminRoles,
    allowedActions: actions,
    deploymentBinding: deploy.binding,
  });

  return {
    ok: true,
    authority,
    actorAdminId: principal.userId,
    reason: why.reason,
    action: String(action || "mutate"),
    authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.HTTP_ADMIN,
    allowedActions: actions || undefined,
    deploymentBinding: {
      fingerprint: deploy.binding.fingerprint,
      unbound: deploy.binding.unbound,
      uriReplicaSet: deploy.binding.uriReplicaSet,
      effectiveDatabaseName: deploy.binding.effectiveDatabaseName,
    },
    canaryExecutionAllowed: false,
    operationallyVerified: false,
    m81Status: "CRITICAL_OPEN",
  };
}
