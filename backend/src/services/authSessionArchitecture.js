/**
 * D70 — Authentication session architecture (current + cookie-migration design).
 *
 * CURRENT (authoritative): Bearer JWT in SPA localStorage + Authorization header.
 * Credentialed CORS is intentionally OFF (see corsOrigins.CORS_CREDENTIALS_ENABLED).
 *
 * A partial HttpOnly-cookie cutover without CSRF + credentials CORS + Socket.IO
 * auth updates would create dual inconsistent authorities — forbidden here.
 */

import { CORS_CREDENTIALS_ENABLED } from "../utils/corsOrigins.js";

/**
 * Active *production* client auth mode remains Bearer+localStorage until cutover.
 * Cookie/session implementation exists behind AUTH_SESSION_MODE=cookie|dual (gated).
 */
export const AUTH_CLIENT_MODE = "bearer_localstorage";
export const AUTH_SESSION_IMPLEMENTATION = "implemented_gated_not_production_cutover";

export const AUTH_STORAGE_KEYS = Object.freeze({
  user: "token",
  admin: "adminToken",
  adminProfile: "adminProfile",
  affiliate: "affiliateToken",
});

export const AUTH_JWT_TTL = "7d";

/**
 * Cookie-migration design (NOT implemented). Prerequisites before flipping mode:
 * 1) HttpOnly + Secure + SameSite=Lax|Strict session cookies (or split CSRF cookie)
 * 2) CSRF token on all state-mutating routes (or SameSite=Strict + careful UX)
 * 3) CORS credentials: true with exact-origin allowlist (already exact; must stay)
 * 4) axios withCredentials + stop reading JWT from localStorage
 * 5) Socket.IO handshake via cookie session or short-lived WS ticket
 * 6) Server-side session store / refresh rotation / revocation list
 * 7) Single cutover — no Bearer+cookie dual acceptance in production
 */
export const AUTH_COOKIE_MIGRATION_PREREQUISITES = Object.freeze([
  "httpOnly_secure_samesite_cookies",
  "csrf_protection_for_mutations",
  "credentialed_cors_exact_origin_only",
  "spa_stops_localstorage_jwt",
  "socket_io_auth_without_js_readable_jwt",
  "refresh_rotation_or_server_session_store",
  "single_authority_cutover_no_dual_mode",
]);

/**
 * Fail closed if operators enable credentialed CORS while still on Bearer-localStorage
 * without an explicit override (misconfiguration that invites CSRF confusion).
 */
export function assertAuthTransportConsistency({
  credentialsEnabled = CORS_CREDENTIALS_ENABLED,
  clientMode = AUTH_CLIENT_MODE,
  allowCredentialedBearer = process.env.AUTH_ALLOW_CREDENTIALED_BEARER === "1",
} = {}) {
  if (clientMode === "bearer_localstorage" && credentialsEnabled && !allowCredentialedBearer) {
    return {
      ok: false,
      reason: "credentialed_cors_with_bearer_localstorage_forbidden",
      detail:
        "CORS credentials must stay false while JWTs live in localStorage; enable cookie session mission first",
    };
  }
  if (clientMode === "httpOnly_cookie" && !credentialsEnabled) {
    return {
      ok: false,
      reason: "cookie_mode_requires_credentialed_cors",
    };
  }
  return { ok: true, clientMode, credentialsEnabled: Boolean(credentialsEnabled) };
}

export function describeCurrentAuthArchitecture() {
  return {
    clientMode: AUTH_CLIENT_MODE,
    storageKeys: AUTH_STORAGE_KEYS,
    jwtTtl: AUTH_JWT_TTL,
    corsCredentialsEnabled: CORS_CREDENTIALS_ENABLED,
    refreshTokens: false,
    serverSideSessionStore: false,
    csrfForApiMutations: false,
    xssTokenExposure: "HIGH — any XSS can read localStorage JWTs",
    cookieMigrationPrerequisites: AUTH_COOKIE_MIGRATION_PREREQUISITES,
    transportCheck: assertAuthTransportConsistency(),
  };
}
