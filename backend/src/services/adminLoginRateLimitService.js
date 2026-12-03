/**
 * H4: Distributed admin-login rate limiting (Redis fixed windows).
 *
 * Dimensions:
 *   A) Per source-IP request quota (all validated login posts)
 *   B) Per normalized-email failure quota (auth failures only)
 *
 * Fixed window: EXPIRE is set only when the counter is created (count == 1).
 * Repeated increments do NOT refresh TTL — no sliding lockout extension.
 *
 * Redis unavailable → caller must fail closed (503), never unlimited auth.
 * Process-local memory is NOT used as a protection fallback.
 */

import crypto from "node:crypto";
import { getRedisClient } from "./cache.service.js";

export const ADMIN_LOGIN_IP_LIMIT = Math.max(
  1,
  Number.isFinite(Number(process.env.ADMIN_LOGIN_IP_LIMIT))
    ? Math.floor(Number(process.env.ADMIN_LOGIN_IP_LIMIT))
    : 20
);
export const ADMIN_LOGIN_IP_WINDOW_SEC = Math.max(
  60,
  Number.isFinite(Number(process.env.ADMIN_LOGIN_IP_WINDOW_SEC))
    ? Math.floor(Number(process.env.ADMIN_LOGIN_IP_WINDOW_SEC))
    : 15 * 60
);
export const ADMIN_LOGIN_ACCOUNT_LIMIT = Math.max(
  1,
  Number.isFinite(Number(process.env.ADMIN_LOGIN_ACCOUNT_LIMIT))
    ? Math.floor(Number(process.env.ADMIN_LOGIN_ACCOUNT_LIMIT))
    : 10
);
export const ADMIN_LOGIN_ACCOUNT_WINDOW_SEC = Math.max(
  60,
  Number.isFinite(Number(process.env.ADMIN_LOGIN_ACCOUNT_WINDOW_SEC))
    ? Math.floor(Number(process.env.ADMIN_LOGIN_ACCOUNT_WINDOW_SEC))
    : 15 * 60
);

const NS_IP = "adminlogin:ip:v1:";
const NS_ACCT = "adminlogin:acct:v1:";

/**
 * Fixed-window INCR: set EXPIRE only on first hit (count==1).
 * Never extends TTL on subsequent increments.
 * Returns: [allowed(0|1), count, ttlSec, retryAfterSec]
 */
const FIXED_WINDOW_INCR_LUA = `
local key = KEYS[1]
local window = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local count = redis.call('INCR', key)
if count == 1 then
  redis.call('EXPIRE', key, window)
end
local ttl = redis.call('TTL', key)
if ttl < 0 then
  redis.call('EXPIRE', key, window)
  ttl = window
end
local allowed = 0
if count <= limit then
  allowed = 1
end
return { allowed, count, ttl, ttl }
`;

/**
 * Normalize email identically to adminAuth login.
 */
export function normalizeAdminLoginEmail(email) {
  return String(email || "")
    .toLowerCase()
    .trim();
}

/**
 * HMAC secret for account counter keys. Production requires a dedicated secret.
 * Development may derive from JWT_SECRET when the dedicated secret is unset.
 */
export function getAdminLoginRateLimitHmacSecret() {
  const dedicated = String(process.env.ADMIN_LOGIN_RATE_LIMIT_HMAC_SECRET || "").trim();
  if (dedicated) return dedicated;
  if (process.env.NODE_ENV === "production") {
    return null;
  }
  const jwt = String(process.env.JWT_SECRET || "").trim();
  if (jwt) return `admin-login-rl-dev:${jwt}`;
  return null;
}

export function hashAdminLoginAccountKey(normalizedEmail, secret = getAdminLoginRateLimitHmacSecret()) {
  if (!secret || !normalizedEmail) return null;
  return crypto.createHmac("sha256", secret).update(normalizedEmail, "utf8").digest("hex");
}

function isLoopbackOrUnspecified(ip) {
  const v = String(ip || "").replace(/^::ffff:/i, "");
  if (!v) return false;
  return (
    v === "127.0.0.1" ||
    v === "::1" ||
    v === "0:0:0:0:0:0:0:1" ||
    v === "localhost" ||
    v === "::"
  );
}

function parseTrustedProxyPeers() {
  const raw = String(process.env.ADMIN_LOGIN_TRUSTED_PROXY_IPS || "127.0.0.1,::1").trim();
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim().replace(/^::ffff:/i, ""))
      .filter(Boolean)
  );
}

function looksLikeIp(value) {
  const v = String(value || "").trim();
  if (!v || v.length > 45) return false;
  // Basic IPv4 / IPv6 shape check — reject header injection junk.
  if (/^[0-9.]+$/.test(v)) {
    const parts = v.split(".");
    return (
      parts.length === 4 &&
      parts.every((p) => {
        const n = Number(p);
        return Number.isInteger(n) && n >= 0 && n <= 255 && String(n) === p;
      })
    );
  }
  if (/^[0-9a-fA-F:]+$/.test(v)) return true;
  return false;
}

/**
 * Resolve client IP for admin login rate limiting.
 *
 * Deployment evidence (`deploy/otodial-nginx-site.conf`): single nginx hop sets
 * X-Real-IP / X-Forwarded-For. Only trust those headers when the TCP peer is in
 * ADMIN_LOGIN_TRUSTED_PROXY_IPS (default loopback). Direct connections ignore
 * client-supplied forwarded headers so spoofing cannot rotate identity.
 */
export function resolveAdminLoginClientIp(req) {
  const peerRaw =
    req?.socket?.remoteAddress ||
    req?.connection?.remoteAddress ||
    req?.ip ||
    "";
  const peer = String(peerRaw).replace(/^::ffff:/i, "");
  const trusted = parseTrustedProxyPeers();
  const peerTrusted = trusted.has(peer) || (trusted.has("127.0.0.1") && isLoopbackOrUnspecified(peer));

  if (!peerTrusted) {
    return peer || "unknown";
  }

  const realIp = String(req?.get?.("x-real-ip") || req?.headers?.["x-real-ip"] || "")
    .trim()
    .replace(/^::ffff:/i, "");
  if (looksLikeIp(realIp)) return realIp;

  const xff = String(
    req?.get?.("x-forwarded-for") || req?.headers?.["x-forwarded-for"] || ""
  );
  if (xff) {
    // nginx $proxy_add_x_forwarded_for: original client is the first hop.
    const first = xff.split(",")[0].trim().replace(/^::ffff:/i, "");
    if (looksLikeIp(first)) return first;
  }

  return peer || "unknown";
}

/** Test-only injection — undefined means use real getRedisClient(). */
let testRedisClientOverride;

export function __setTestRedisClient(client) {
  testRedisClientOverride = client;
}

export function __resetTestRedisClient() {
  testRedisClientOverride = undefined;
}

async function requireRedis() {
  if (testRedisClientOverride !== undefined) {
    if (!testRedisClientOverride?.isOpen) {
      return { ok: false, reason: "redis_unavailable" };
    }
    return { ok: true, client: testRedisClientOverride };
  }
  const client = await getRedisClient();
  if (!client?.isOpen) {
    return { ok: false, reason: "redis_unavailable" };
  }
  return { ok: true, client };
}

async function evalFixedWindow(client, key, windowSec, limit) {
  const result = await client.eval(FIXED_WINDOW_INCR_LUA, {
    keys: [key],
    arguments: [String(windowSec), String(limit)],
  });
  const allowed = Number(result?.[0]) === 1;
  const count = Number(result?.[1]) || 0;
  const ttl = Math.max(1, Number(result?.[2]) || windowSec);
  return {
    allowed,
    count,
    retryAfterSec: ttl,
    windowSec,
    limit,
  };
}

/**
 * Consume one IP request slot (atomic). Call before DB/bcrypt.
 */
export async function consumeAdminLoginIpSlot(ip) {
  const redis = await requireRedis();
  if (!redis.ok) return { ok: false, storeUnavailable: true, reason: redis.reason };

  const safeIp = String(ip || "unknown").slice(0, 64);
  const key = `${NS_IP}${safeIp}`;
  try {
    const outcome = await evalFixedWindow(
      redis.client,
      key,
      ADMIN_LOGIN_IP_WINDOW_SEC,
      ADMIN_LOGIN_IP_LIMIT
    );
    return {
      ok: true,
      allowed: outcome.allowed,
      retryAfterSec: outcome.retryAfterSec,
      count: outcome.count,
      dimension: "ip",
    };
  } catch (err) {
    console.error("[admin-login-rl] ip_consume_failed", err?.message || err);
    return { ok: false, storeUnavailable: true, reason: "redis_eval_failed" };
  }
}

/**
 * Peek account failure counter without incrementing.
 */
export async function peekAdminLoginAccountFailures(normalizedEmail) {
  const secret = getAdminLoginRateLimitHmacSecret();
  if (!secret) {
    return { ok: false, storeUnavailable: true, reason: "hmac_secret_missing" };
  }
  const hash = hashAdminLoginAccountKey(normalizedEmail, secret);
  if (!hash) {
    return { ok: false, storeUnavailable: true, reason: "hmac_failed" };
  }

  const redis = await requireRedis();
  if (!redis.ok) return { ok: false, storeUnavailable: true, reason: redis.reason };

  const key = `${NS_ACCT}${hash}`;
  try {
    const [countRaw, ttlRaw] = await Promise.all([
      redis.client.get(key),
      redis.client.ttl(key),
    ]);
    const count = Number(countRaw) || 0;
    const ttl = Number(ttlRaw);
    const retryAfterSec = ttl > 0 ? ttl : ADMIN_LOGIN_ACCOUNT_WINDOW_SEC;
    const allowed = count < ADMIN_LOGIN_ACCOUNT_LIMIT;
    return {
      ok: true,
      allowed,
      count,
      retryAfterSec,
      dimension: "account",
    };
  } catch (err) {
    console.error("[admin-login-rl] account_peek_failed", err?.message || err);
    return { ok: false, storeUnavailable: true, reason: "redis_get_failed" };
  }
}

/**
 * Record an authentication failure against the normalized email (atomic incr).
 */
export async function recordAdminLoginAccountFailure(normalizedEmail) {
  const secret = getAdminLoginRateLimitHmacSecret();
  if (!secret) {
    return { ok: false, storeUnavailable: true, reason: "hmac_secret_missing" };
  }
  const hash = hashAdminLoginAccountKey(normalizedEmail, secret);
  if (!hash) {
    return { ok: false, storeUnavailable: true, reason: "hmac_failed" };
  }

  const redis = await requireRedis();
  if (!redis.ok) return { ok: false, storeUnavailable: true, reason: redis.reason };

  const key = `${NS_ACCT}${hash}`;
  try {
    const outcome = await evalFixedWindow(
      redis.client,
      key,
      ADMIN_LOGIN_ACCOUNT_WINDOW_SEC,
      ADMIN_LOGIN_ACCOUNT_LIMIT
    );
    return {
      ok: true,
      allowed: outcome.allowed,
      retryAfterSec: outcome.retryAfterSec,
      count: outcome.count,
      dimension: "account",
    };
  } catch (err) {
    console.error("[admin-login-rl] account_incr_failed", err?.message || err);
    return { ok: false, storeUnavailable: true, reason: "redis_eval_failed" };
  }
}

/**
 * Clear account failure bucket after successful password authentication.
 * Does not clear the IP request bucket.
 */
export async function clearAdminLoginAccountFailures(normalizedEmail) {
  const secret = getAdminLoginRateLimitHmacSecret();
  if (!secret) {
    return { ok: false, storeUnavailable: true, reason: "hmac_secret_missing" };
  }
  const hash = hashAdminLoginAccountKey(normalizedEmail, secret);
  if (!hash) {
    return { ok: false, storeUnavailable: true, reason: "hmac_failed" };
  }

  const redis = await requireRedis();
  if (!redis.ok) return { ok: false, storeUnavailable: true, reason: redis.reason };

  const key = `${NS_ACCT}${hash}`;
  try {
    await redis.client.del(key);
    return { ok: true };
  } catch (err) {
    console.error("[admin-login-rl] account_clear_failed", err?.message || err);
    return { ok: false, storeUnavailable: true, reason: "redis_del_failed" };
  }
}

export function rateLimitedResponseBody() {
  return {
    success: false,
    code: "ADMIN_LOGIN_RATE_LIMITED",
    message: "Too many login attempts. Please try again later.",
  };
}

export function storeUnavailableResponseBody() {
  return {
    success: false,
    code: "ADMIN_LOGIN_TEMPORARILY_UNAVAILABLE",
    message: "Admin login is temporarily unavailable. Please try again shortly.",
  };
}

/** Test / ops helpers — do not log raw keys in production paths. */
export const _internals = {
  NS_IP,
  NS_ACCT,
  FIXED_WINDOW_INCR_LUA,
  evalFixedWindow,
  parseTrustedProxyPeers,
  looksLikeIp,
};
