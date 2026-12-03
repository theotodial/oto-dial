/**
 * M7: Shared exact-origin CORS policy for Express and Socket.IO.
 *
 * - Exact origin match only (scheme + host + port).
 * - Never reflects unknown origins.
 * - Origin-less requests are allowed (webhooks, curl, server-to-server).
 * - Development localhost Vite origins are not enabled in production.
 */

export const CORS_DEV_DEFAULT_ORIGINS = Object.freeze([
  "http://localhost:3000",
  "http://127.0.0.1:3000",
]);

export function isProductionNodeEnv(env = process.env) {
  return String(env.NODE_ENV || "").toLowerCase() === "production";
}

/**
 * Normalize a configured origin entry to `url.origin`.
 * Rejects non-http(s), paths (other than `/`), query, and hash.
 * @returns {string|null}
 */
export function normalizeConfiguredOrigin(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  let url;
  try {
    url = new URL(s);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const path = url.pathname || "/";
  if (path !== "/" && path !== "") return null;
  if (url.search || url.hash) return null;
  if (!url.hostname) return null;
  return url.origin;
}

/**
 * Normalize a browser Origin request header for allowlist comparison.
 * @returns {string|null}
 */
export function normalizeRequestOrigin(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  let url;
  try {
    url = new URL(s);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  // Origin headers must not carry path/query/hash beyond what URL.origin encodes.
  if (s !== url.origin) return null;
  return url.origin;
}

export function parseCorsAllowedOriginsCsv(raw) {
  if (raw == null || String(raw).trim() === "") return [];
  const out = [];
  for (const part of String(raw).split(",")) {
    const origin = normalizeConfiguredOrigin(part);
    if (origin) out.push(origin);
  }
  return out;
}

/**
 * Build the effective allowlist from env.
 * Sources (deduped):
 * 1) CORS_ALLOWED_ORIGINS (comma-separated)
 * 2) FRONTEND_URL / APP_URL when they normalize to a bare origin
 * 3) Dev Vite defaults when not production
 */
export function resolveCorsAllowedOrigins(env = process.env) {
  /** @type {Set<string>} */
  const set = new Set();

  for (const o of parseCorsAllowedOriginsCsv(env.CORS_ALLOWED_ORIGINS)) {
    set.add(o);
  }

  for (const key of ["FRONTEND_URL", "APP_URL"]) {
    const origin = normalizeConfiguredOrigin(env[key]);
    if (origin) set.add(origin);
  }

  if (!isProductionNodeEnv(env)) {
    for (const o of CORS_DEV_DEFAULT_ORIGINS) {
      set.add(o);
    }
  }

  return [...set];
}

export function isOriginAllowed(requestOrigin, env = process.env) {
  const normalized = normalizeRequestOrigin(requestOrigin);
  if (!normalized) return false;
  const allowed = new Set(resolveCorsAllowedOrigins(env));
  return allowed.has(normalized);
}

/**
 * `cors` / Socket.IO compatible origin callback.
 * Missing Origin → allow (no reflection). Unknown Origin → deny (no reflection).
 */
export function createCorsOriginDelegate(env = process.env) {
  const allowed = new Set(resolveCorsAllowedOrigins(env));
  return function corsOriginDelegate(origin, callback) {
    if (origin == null || origin === "") {
      return callback(null, true);
    }
    const normalized = normalizeRequestOrigin(origin);
    if (normalized && allowed.has(normalized)) {
      return callback(null, true);
    }
    return callback(null, false);
  };
}

/**
 * Credentialed CORS is disabled: API auth is Bearer JWT in localStorage,
 * axios does not use withCredentials, and no auth cookies are issued.
 */
export const CORS_CREDENTIALS_ENABLED = false;

export function getSharedCorsOptions(env = process.env) {
  return {
    origin: createCorsOriginDelegate(env),
    credentials: CORS_CREDENTIALS_ENABLED,
  };
}

/**
 * Production must have at least one HTTPS allowlisted origin.
 * Throws Error with actionable message (caller may exit).
 */
export function assertCorsConfigForEnvironment(env = process.env) {
  const allowed = resolveCorsAllowedOrigins(env);
  if (!isProductionNodeEnv(env)) {
    return { ok: true, allowed, production: false };
  }

  if (allowed.length === 0) {
    throw new Error(
      "CORS: production requires at least one allowed origin via CORS_ALLOWED_ORIGINS and/or FRONTEND_URL / APP_URL"
    );
  }

  const httpsOrigins = allowed.filter((o) => o.startsWith("https://"));
  if (httpsOrigins.length === 0) {
    throw new Error(
      "CORS: production allowlist must include at least one https:// origin (got: " +
        allowed.join(", ") +
        ")"
    );
  }

  for (const o of allowed) {
    if (o.startsWith("http://localhost") || o.startsWith("http://127.0.0.1")) {
      throw new Error(
        "CORS: localhost origins must not be enabled in production (found " + o + ")"
      );
    }
  }

  return { ok: true, allowed, production: true };
}
