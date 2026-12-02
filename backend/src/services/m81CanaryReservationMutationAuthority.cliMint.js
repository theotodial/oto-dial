/**
 * M8.1-D18.1: Trusted-local CLI mutation authority mint.
 * Import only from scripts/m81CanaryReservation.mjs — not from the general service API.
 *
 * --admin-id remains operator attestation, not authentication.
 */

import {
  sealReservationMutationAuthority,
  isReservedReservationServiceActor,
  M81_RESERVATION_AUTHORITY_SOURCES,
} from "./m81CanaryReservationMutationAuthority.seal.js";
import {
  validateActorIdShape,
  validateMutationReason,
} from "./m81CanaryReservationMutationAuthority.validators.js";
import { mintReservationDeploymentBinding } from "./m81CanaryReservationDeploymentIdentity.js";

export function mintTrustedLocalCliMutationAuthority({
  env = process.env,
  operatorAttestedAdminId,
  reason,
  allowedActions = null,
  action = null,
} = {}) {
  // D30: process env gate is authoritative — caller env alone cannot enable CLI mint.
  if (String(process.env.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI || "") !== "1") {
    return {
      ok: false,
      authority: null,
      reason: "trusted_local_cli_gate_required",
      note: "Set M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI=1 only on operator workstations. --admin-id is not authentication.",
    };
  }
  if (String(env?.M81_CANARY_RESERVATION_TRUSTED_LOCAL_CLI || "") !== "1") {
    return {
      ok: false,
      authority: null,
      reason: "trusted_local_cli_gate_required",
      note: "Caller env must also carry the trusted-local CLI gate when overriding process env.",
    };
  }
  // Refuse elevating remote/Atlas CLI mint without explicit nonlocal allow on process.
  const uri = String(
    env?.MONGODB_URI ||
      env?.M81_FORCE_MONGODB_URI ||
      process.env.MONGODB_URI ||
      ""
  );
  if (
    uri &&
    (/mongodb\.net|\.mongodb\.net|mongodb\+srv:\/\//i.test(uri) &&
      !/127\.0\.0\.1|localhost/i.test(uri)) &&
    String(process.env.M81_ALLOW_NONLOCAL_CANARY_RESERVATION || "") !== "1"
  ) {
    return {
      ok: false,
      authority: null,
      reason: "cli_mint_refused_nonlocal_mongo",
    };
  }

  const actor = validateActorIdShape(operatorAttestedAdminId);
  if (!actor.ok) return { ok: false, authority: null, reason: actor.reason };
  if (isReservedReservationServiceActor(actor.adminId)) {
    return {
      ok: false,
      authority: null,
      reason: "reserved_service_actor_not_mintable",
    };
  }
  const why = validateMutationReason(reason);
  if (!why.ok) return { ok: false, authority: null, reason: why.reason };

  const actions =
    allowedActions ||
    (action ? [String(action)] : undefined);

  const deploy = mintReservationDeploymentBinding();
  if (!deploy.ok) {
    return {
      ok: false,
      authority: null,
      reason: deploy.reason || "deployment_binding_failed",
    };
  }

  const authority = sealReservationMutationAuthority({
    actorAdminId: actor.adminId,
    authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.TRUSTED_LOCAL_CLI,
    permission: "trusted_local_cli",
    allowedActions: actions,
    deploymentBinding: deploy.binding,
  });

  return {
    ok: true,
    authority,
    actorAdminId: actor.adminId,
    reason: why.reason,
    authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.TRUSTED_LOCAL_CLI,
    securityClassification: "trusted_local_administrative_tool",
    allowedActions: actions || undefined,
    deploymentBinding: {
      fingerprint: deploy.binding.fingerprint,
      unbound: deploy.binding.unbound,
      uriReplicaSet: deploy.binding.uriReplicaSet,
      effectiveDatabaseName: deploy.binding.effectiveDatabaseName,
    },
    note: "Operator-attested admin id is not proof of identity. Protect host access, env gate, and local Mongo URI.",
    canaryExecutionAllowed: false,
    operationallyVerified: false,
    m81Status: "CRITICAL_OPEN",
  };
}
