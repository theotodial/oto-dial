/**
 * D70 — Central client auth storage keys (Bearer JWT in localStorage).
 *
 * HttpOnly-cookie migration is NOT active. All SPA auth authorities remain
 * Bearer tokens readable by JS (XSS → session theft residual). Keep a single
 * clear path so logout does not leave orphan tokens.
 */

export const USER_TOKEN_KEY = "token";
export const ADMIN_TOKEN_KEY = "adminToken";
export const ADMIN_PROFILE_KEY = "adminProfile";
export const AFFILIATE_TOKEN_KEY = "affiliateToken";

/** All JWT / session-adjacent keys the SPA may persist. */
export const ALL_AUTH_STORAGE_KEYS = Object.freeze([
  USER_TOKEN_KEY,
  ADMIN_TOKEN_KEY,
  ADMIN_PROFILE_KEY,
  AFFILIATE_TOKEN_KEY,
]);

export function getUserToken() {
  try {
    return localStorage.getItem(USER_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function getAdminToken() {
  try {
    return localStorage.getItem(ADMIN_TOKEN_KEY);
  } catch {
    return null;
  }
}

/**
 * Remove every known client auth token/profile key.
 * Does not touch non-auth keys (e.g. chunk-reload markers).
 */
export function clearAllClientAuthStorage() {
  try {
    for (const key of ALL_AUTH_STORAGE_KEYS) {
      localStorage.removeItem(key);
    }
  } catch {
    /* private mode / disabled storage */
  }
}

export function clearUserAuthStorage() {
  try {
    localStorage.removeItem(USER_TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

export function clearAdminAuthStorage() {
  try {
    localStorage.removeItem(ADMIN_TOKEN_KEY);
    localStorage.removeItem(ADMIN_PROFILE_KEY);
  } catch {
    /* ignore */
  }
}
