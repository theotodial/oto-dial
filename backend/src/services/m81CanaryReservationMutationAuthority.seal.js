/**
 * M8.1-D18.1: Private seal/resolve for reservation mutation authority.
 * Channel mint modules import this; the general reservation service must not
 * re-export channel mint APIs.
 */

import crypto from "node:crypto";

const authorityRegistry = new WeakMap();

export const M81_RESERVATION_MUTATION_AUTHORITY_KIND =
  "m81-d18-reservation-mutation-authority";

export const M81_RESERVATION_AUTHORITY_SOURCES = Object.freeze({
  HTTP_ADMIN: "http_admin_authenticated",
  TRUSTED_LOCAL_CLI: "trusted_local_cli_operator_attested",
  INTERNAL_SERVICE: "internal_service",
  TEST_HARNESS: "test_harness",
});

/**
 * D34: Reserved internal service actor IDs — not mintable via HTTP/CLI/test harness.
 * Only INTERNAL_SERVICE-sourced seals may use these identities.
 */
export const M81_RESERVATION_RESERVED_SERVICE_ACTORS = Object.freeze([
  "m81-jit-revalidate",
]);

export function isReservedReservationServiceActor(actorAdminId) {
  return M81_RESERVATION_RESERVED_SERVICE_ACTORS.includes(
    String(actorAdminId || "").trim()
  );
}

export const M81_RESERVATION_MUTATION_ACTIONS = Object.freeze([
  "acquire",
  "renew",
  "release",
  "invalidate",
  "reclaim",
]);

export function resolveReservationMutationAuthority(capability) {
  if (!capability || typeof capability !== "object") return null;
  const material = authorityRegistry.get(capability);
  if (!material) return null;
  if (material.kind !== M81_RESERVATION_MUTATION_AUTHORITY_KIND) return null;
  if (!material.actorAdminId) return null;
  return {
    actorAdminId: material.actorAdminId,
    authorizationSource: material.authorizationSource,
    permission: material.permission,
    serviceIdentity: material.serviceIdentity || null,
    allowedActions: [...(material.allowedActions || [])],
    mintedAt: material.mintedAt,
    nonce: material.nonce,
    adminRoles: material.adminRoles || [],
    runtimeBinding: material.runtimeBinding || null,
    deploymentBinding: material.deploymentBinding || null,
  };
}

export function isReservationMutationAuthority(capability) {
  return resolveReservationMutationAuthority(capability) != null;
}

export function sealReservationMutationAuthority(material) {
  const actorAdminId = String(material.actorAdminId || "").trim();
  if (!actorAdminId) {
    const err = new Error("reservation_mutation_authority_actor_required");
    err.code = "MUTATION_AUTHORITY_SEAL";
    err.reason = "reservation_mutation_authority_actor_required";
    throw err;
  }
  // D34: reserved service actors may only be sealed under INTERNAL_SERVICE.
  if (
    isReservedReservationServiceActor(actorAdminId) &&
    material.authorizationSource !==
      M81_RESERVATION_AUTHORITY_SOURCES.INTERNAL_SERVICE
  ) {
    const err = new Error("reserved_service_actor_impersonation");
    err.code = "MUTATION_AUTHORITY_SEAL";
    err.reason = "reserved_service_actor_impersonation";
    throw err;
  }
  // D34 follow-up: INTERNAL_SERVICE seals are reserved-actor + invalidate-only.
  if (
    material.authorizationSource ===
    M81_RESERVATION_AUTHORITY_SOURCES.INTERNAL_SERVICE
  ) {
    if (!isReservedReservationServiceActor(actorAdminId)) {
      const err = new Error("internal_service_actor_not_allowlisted");
      err.code = "MUTATION_AUTHORITY_SEAL";
      err.reason = "internal_service_actor_not_allowlisted";
      throw err;
    }
    const proposed = Array.isArray(material.allowedActions)
      ? material.allowedActions.map((a) => String(a))
      : ["invalidate"];
    if (proposed.length === 0 || proposed.some((a) => a !== "invalidate")) {
      const err = new Error("internal_service_actions_invalidate_only");
      err.code = "MUTATION_AUTHORITY_SEAL";
      err.reason = "internal_service_actions_invalidate_only";
      throw err;
    }
  }
  const allowed = Array.isArray(material.allowedActions)
    ? material.allowedActions.map((a) => String(a))
    : material.authorizationSource ===
        M81_RESERVATION_AUTHORITY_SOURCES.INTERNAL_SERVICE
      ? ["invalidate"]
      : [...M81_RESERVATION_MUTATION_ACTIONS];
  const capability = Object.freeze({
    kind: M81_RESERVATION_MUTATION_AUTHORITY_KIND,
    v: 1,
  });
  authorityRegistry.set(capability, {
    kind: M81_RESERVATION_MUTATION_AUTHORITY_KIND,
    actorAdminId,
    authorizationSource: material.authorizationSource,
    permission: material.permission || null,
    serviceIdentity: material.serviceIdentity || null,
    allowedActions: allowed,
    adminRoles: Array.isArray(material.adminRoles) ? [...material.adminRoles] : [],
    // D30: optional disposable-runtime binding (test harness); never put secrets here.
    runtimeBinding: material.runtimeBinding
      ? Object.freeze({ ...material.runtimeBinding })
      : null,
    // D31: deployment/DB identity binding for all channels.
    deploymentBinding: material.deploymentBinding
      ? Object.freeze({ ...material.deploymentBinding })
      : null,
    mintedAt: Date.now(),
    nonce: crypto.randomBytes(16).toString("hex"),
  });
  return capability;
}
