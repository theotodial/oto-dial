/**
 * Worker-side actor attestation verification.
 *
 * HMAC proves channel integrity between app and worker — NOT that the actor
 * identity is independently authorized. This module strips client-supplied
 * privilege expansions and re-derives authority from source + proof.
 */

import jwt from "jsonwebtoken";
import {
  M81_RESERVATION_AUTHORITY_SOURCES,
  M81_RESERVATION_MUTATION_ACTIONS,
  isReservedReservationServiceActor,
} from "../m81CanaryReservationMutationAuthority.seal.js";
import { M81_CANARY_RESERVATION_ADMIN_ROLE } from "../m81CanaryReservationMutationAuthority.validators.js";
import { isDisposableReservationTestRuntime } from "../m81CanaryReservationMutationAuthority.testRuntime.js";

const ALLOWED_IPC_SOURCES = new Set([
  M81_RESERVATION_AUTHORITY_SOURCES.HTTP_ADMIN,
  M81_RESERVATION_AUTHORITY_SOURCES.TRUSTED_LOCAL_CLI,
  M81_RESERVATION_AUTHORITY_SOURCES.TEST_HARNESS,
]);

function rolesFromJwt(decoded) {
  const raw = decoded?.adminRoles || decoded?.roles || [];
  return Array.isArray(raw) ? raw.map(String) : [];
}

/**
 * @returns {{ ok: true, material: object } | { ok: false, reason: string }}
 */
export function verifyAndNormalizeIsolationAttestation({
  attestation,
  actorProofJwt = null,
  env = process.env,
} = {}) {
  if (!attestation || typeof attestation !== "object") {
    return { ok: false, reason: "attestation_missing" };
  }

  const actorAdminId = String(attestation.actorAdminId || "").trim();
  const authorizationSource = String(attestation.authorizationSource || "").trim();
  if (!actorAdminId || !authorizationSource) {
    return { ok: false, reason: "attestation_incomplete" };
  }

  if (isReservedReservationServiceActor(actorAdminId)) {
    return { ok: false, reason: "reserved_service_actor_not_attestable_over_ipc" };
  }

  if (
    authorizationSource === M81_RESERVATION_AUTHORITY_SOURCES.INTERNAL_SERVICE
  ) {
    return { ok: false, reason: "internal_service_attestation_forbidden_over_ipc" };
  }

  if (!ALLOWED_IPC_SOURCES.has(authorizationSource)) {
    return { ok: false, reason: "attestation_source_not_allowed" };
  }

  // Never trust client-supplied allowedActions / adminRoles expansions.
  let adminRoles = [];
  let allowedActions = [...M81_RESERVATION_MUTATION_ACTIONS];

  if (authorizationSource === M81_RESERVATION_AUTHORITY_SOURCES.HTTP_ADMIN) {
    const secret = String(env.JWT_SECRET || "").trim();
    if (!secret) {
      return { ok: false, reason: "jwt_secret_missing_for_http_attestation" };
    }
    if (!actorProofJwt) {
      return { ok: false, reason: "actor_proof_jwt_required" };
    }
    let decoded;
    try {
      decoded = jwt.verify(String(actorProofJwt), secret);
    } catch {
      return { ok: false, reason: "actor_proof_jwt_invalid" };
    }
    const proofUserId = String(decoded?.userId || decoded?.sub || "").trim();
    if (!proofUserId || proofUserId !== actorAdminId) {
      return { ok: false, reason: "actor_proof_subject_mismatch" };
    }
    adminRoles = rolesFromJwt(decoded);
    // Require the specific reservation admin role — do not widen generic "admin"
    // into m81_canary_reservation (would exceed HTTP mint policy).
    if (!adminRoles.includes(M81_CANARY_RESERVATION_ADMIN_ROLE)) {
      return { ok: false, reason: "actor_proof_missing_reservation_admin_role" };
    }
  } else if (
    authorizationSource === M81_RESERVATION_AUTHORITY_SOURCES.TEST_HARNESS
  ) {
    if (!isDisposableReservationTestRuntime(env)) {
      return { ok: false, reason: "test_harness_attestation_requires_disposable_runtime" };
    }
    adminRoles = [M81_CANARY_RESERVATION_ADMIN_ROLE];
  } else if (
    authorizationSource === M81_RESERVATION_AUTHORITY_SOURCES.TRUSTED_LOCAL_CLI
  ) {
    if (String(env.M81_ISOLATION_ALLOW_CLI_ATTESTATION || "") !== "1") {
      return { ok: false, reason: "cli_attestation_not_enabled_on_worker" };
    }
    adminRoles = [M81_CANARY_RESERVATION_ADMIN_ROLE];
  }

  return {
    ok: true,
    material: {
      actorAdminId,
      authorizationSource,
      permission: "reservation_mutate",
      allowedActions,
      adminRoles,
    },
  };
}
