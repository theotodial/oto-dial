/**
 * M8.1-D18.2: Internal JIT authority — public surface is refuse-only.
 *
 * D18.1 residual: `enableInternalReservationAuthorityIssuer()` was a general
 * export any importer could call, then mint internal invalidate authority.
 *
 * D18.2: This module no longer enables or mints. Legitimate JIT invalidate
 * authority is created only inside m81CanaryReservationService via a
 * module-private helper at the evidence-fingerprint invalidation point.
 *
 * Residual (Node): a process that imports seal.js directly can still seal
 * arbitrary capabilities. This module removes the convenience bootstrap API.
 */

/**
 * @deprecated D18.2 — always refused. No public issuer bootstrap.
 */
export function enableInternalReservationAuthorityIssuer() {
  return {
    ok: false,
    reason: "internal_issuer_bootstrap_removed",
    note: "D18.2: issuer enable is not a public API. JIT authority is minted only inside the reservation service JIT workflow.",
  };
}

/**
 * Always false after D18.2 — there is no public issuer flag.
 */
export function isInternalReservationAuthorityIssuerEnabled() {
  return false;
}

/**
 * @deprecated D18.2 — always refused. Use is not supported from outside JIT.
 */
export function mintInternalServiceMutationAuthority(_args = {}) {
  return {
    ok: false,
    authority: null,
    reason: "internal_authority_mint_not_public",
    note: "D18.2: internal JIT invalidate authority cannot be minted through this module. Unrelated importers cannot bootstrap it.",
    canaryExecutionAllowed: false,
    operationallyVerified: false,
    m81Status: "CRITICAL_OPEN",
  };
}
