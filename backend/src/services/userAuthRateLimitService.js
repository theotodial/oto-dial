/**
 * D48 — User login / forgot-password rate limiting (Redis fixed windows).
 *
 * Dimensions:
 *   A) Per source-IP request quota
 *   B) Per normalized-email failure (login) or request (forgot-password) quota
 *
 * Redis unavailable → fail closed (503). No process-local unlimited fallback.
 * IP resolution trusts X-Forwarded-For / X-Real-IP only from trusted peers.
 */

import crypto from "node:crypto";
import { getRedisClient } from "./cache.service.js";

export const USER_AUTH_IP_LIMIT = Math.max(
  1,
  Number.isFinite(Number(process.env.USER_AUTH_IP_LIMIT))
    ? Math.floor(Number(process.env.USER_AUTH_IP_LIMIT))
    : 30
);
export const USER_AUTH_IP_WINDOW_SEC = Math.max(
  60,
  Number.isFinite(Number(process.env.USER_AUTH_IP_WINDOW_SEC))
    ? Math.floor(Number(process.env.USER_AUTH_IP_WINDOW_SEC))
    : 15 * 60
);
export const USER_AUTH_ACCOUNT_LIMIT = Math.max(
  1,
  Number.isFinite(Number(process.env.USER_AUTH_ACCOUNT_LIMIT))
    ? Math.floor(Number(process.env.USER_AUTH_ACCOUNT_LIMIT))
    : 10
);
export const USER_AUTH_ACCOUNT_WINDOW_SEC = Math.max(
  60,
  Number.isFinite(Number(process.env.USER_AUTH_ACCOUNT_WINDOW_SEC))
    ? Math.floor(Number(process.env.USER_AUTH_ACCOUNT_WINDOW_SEC))
    : 15 * 60
);
export const USER_FORGOT_IP_LIMIT = Math.max(
  1,
  Number.isFinite(Number(process.env.USER_FORGOT_IP_LIMIT))
    ? Math.floor(Number(process.env.USER_FORGOT_IP_LIMIT))
    : 20
);
export const USER_FORGOT_ACCOUNT_LIMIT = Math.max(
  1,
  Number.isFinite(Number(process.env.USER_FORGOT_ACCOUNT_LIMIT))
    ? Math.floor(Number(process.env.USER_FORGOT_ACCOUNT_LIMIT))
    : 5
);

const NS_IP = "userauth:login:ip:v1:";
const NS_ACCT = "userauth:login:acct:v1:";
const NS_FORGOT_IP = "userauth:forgot:ip:v1:";
const NS_FORGOT_ACCT = "userauth:forgot:acct:v1:";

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

export function normalizeUserAuthEmail(email) {
  return String(email || "")
    .toLowerCase()
    .trim();
}

export function getUserAuthRateLimitHmacSecret() {
  const dedicated = String(process.env.USER_AUTH_RATE_LIMIT_HMAC_SECRET || "").trim();
  if (dedicated) return dedicated;
  if (process.env.NODE_ENV === "production") {
    return null;
  }
  const jwt = String(process.env.JWT_SECRET || "").trim();
  if (jwt) return `user-auth-rl-dev:${jwt}`;
  return null;
}

export function hashUserAuthAccountKey(normalizedEmail, secret = getUserAuthRateLimitHmacSecret()) {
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
  const raw = String(
    process.env.USER_AUTH_TRUSTED_PROXY_IPS ||
      process.env.ADMIN_LOGIN_TRUSTED_PROXY_IPS ||
      "127.0.0.1,::1"
  ).trim();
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

export function resolveUserAuthClientIp(req) {
  const peerRaw =
    req?.socket?.remoteAddress ||
    req?.connection?.remoteAddress ||
    req?.ip ||
    "";
  const peer = String(peerRaw).replace(/^::ffff:/i, "");
  const trusted = parseTrustedProxyPeers();
  const peerTrusted =
    trusted.has(peer) || (trusted.has("127.0.0.1") && isLoopbackOrUnspecified(peer));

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
    const first = xff.split(",")[0].trim().replace(/^::ffff:/i, "");
    if (looksLikeIp(first)) return first;
  }

  return peer || "unknown";
}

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
  return { allowed, count, retryAfterSec: ttl, windowSec, limit };
}

export async function consumeUserLoginIpSlot(ip) {
  const redis = await requireRedis();
  if (!redis.ok) return { ok: false, storeUnavailable: true, reason: redis.reason };
  const safeIp = String(ip || "unknown").slice(0, 64);
  try {
    const outcome = await evalFixedWindow(
      redis.client,
      `${NS_IP}${safeIp}`,
      USER_AUTH_IP_WINDOW_SEC,
      USER_AUTH_IP_LIMIT
    );
    return {
      ok: true,
      allowed: outcome.allowed,
      retryAfterSec: outcome.retryAfterSec,
      count: outcome.count,
      dimension: "ip",
    };
  } catch (err) {
    console.error("[user-auth-rl] login_ip_consume_failed", err?.message || err);
    return { ok: false, storeUnavailable: true, reason: "redis_eval_failed" };
  }
}

export async function peekUserLoginAccountFailures(normalizedEmail) {
  const secret = getUserAuthRateLimitHmacSecret();
  if (!secret) {
    return { ok: false, storeUnavailable: true, reason: "hmac_secret_missing" };
  }
  const hash = hashUserAuthAccountKey(normalizedEmail, secret);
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
    const retryAfterSec = ttl > 0 ? ttl : USER_AUTH_ACCOUNT_WINDOW_SEC;
    return {
      ok: true,
      allowed: count < USER_AUTH_ACCOUNT_LIMIT,
      count,
      retryAfterSec,
      dimension: "account",
    };
  } catch (err) {
    console.error("[user-auth-rl] login_account_peek_failed", err?.message || err);
    return { ok: false, storeUnavailable: true, reason: "redis_get_failed" };
  }
}

export async function recordUserLoginAccountFailure(normalizedEmail) {
  const secret = getUserAuthRateLimitHmacSecret();
  if (!secret) {
    return { ok: false, storeUnavailable: true, reason: "hmac_secret_missing" };
  }
  const hash = hashUserAuthAccountKey(normalizedEmail, secret);
  if (!hash) {
    return { ok: false, storeUnavailable: true, reason: "hmac_failed" };
  }
  const redis = await requireRedis();
  if (!redis.ok) return { ok: false, storeUnavailable: true, reason: redis.reason };
  try {
    const outcome = await evalFixedWindow(
      redis.client,
      `${NS_ACCT}${hash}`,
      USER_AUTH_ACCOUNT_WINDOW_SEC,
      USER_AUTH_ACCOUNT_LIMIT
    );
    return {
      ok: true,
      allowed: outcome.allowed,
      retryAfterSec: outcome.retryAfterSec,
      count: outcome.count,
      dimension: "account",
    };
  } catch (err) {
    console.error("[user-auth-rl] login_account_incr_failed", err?.message || err);
    return { ok: false, storeUnavailable: true, reason: "redis_eval_failed" };
  }
}

export async function clearUserLoginAccountFailures(normalizedEmail) {
  const secret = getUserAuthRateLimitHmacSecret();
  if (!secret) {
    return { ok: false, storeUnavailable: true, reason: "hmac_secret_missing" };
  }
  const hash = hashUserAuthAccountKey(normalizedEmail, secret);
  if (!hash) {
    return { ok: false, storeUnavailable: true, reason: "hmac_failed" };
  }
  const redis = await requireRedis();
  if (!redis.ok) return { ok: false, storeUnavailable: true, reason: redis.reason };
  try {
    await redis.client.del(`${NS_ACCT}${hash}`);
    return { ok: true };
  } catch (err) {
    console.error("[user-auth-rl] login_account_clear_failed", err?.message || err);
    return { ok: false, storeUnavailable: true, reason: "redis_del_failed" };
  }
}

export async function consumeForgotPasswordIpSlot(ip) {
  const redis = await requireRedis();
  if (!redis.ok) return { ok: false, storeUnavailable: true, reason: redis.reason };
  const safeIp = String(ip || "unknown").slice(0, 64);
  try {
    const outcome = await evalFixedWindow(
      redis.client,
      `${NS_FORGOT_IP}${safeIp}`,
      USER_AUTH_IP_WINDOW_SEC,
      USER_FORGOT_IP_LIMIT
    );
    return {
      ok: true,
      allowed: outcome.allowed,
      retryAfterSec: outcome.retryAfterSec,
      count: outcome.count,
      dimension: "forgot_ip",
    };
  } catch (err) {
    console.error("[user-auth-rl] forgot_ip_consume_failed", err?.message || err);
    return { ok: false, storeUnavailable: true, reason: "redis_eval_failed" };
  }
}

export async function consumeForgotPasswordAccountSlot(normalizedEmail) {
  const secret = getUserAuthRateLimitHmacSecret();
  if (!secret) {
    return { ok: false, storeUnavailable: true, reason: "hmac_secret_missing" };
  }
  const hash = hashUserAuthAccountKey(normalizedEmail, secret);
  if (!hash) {
    return { ok: false, storeUnavailable: true, reason: "hmac_failed" };
  }
  const redis = await requireRedis();
  if (!redis.ok) return { ok: false, storeUnavailable: true, reason: redis.reason };
  try {
    const outcome = await evalFixedWindow(
      redis.client,
      `${NS_FORGOT_ACCT}${hash}`,
      USER_AUTH_ACCOUNT_WINDOW_SEC,
      USER_FORGOT_ACCOUNT_LIMIT
    );
    return {
      ok: true,
      allowed: outcome.allowed,
      retryAfterSec: outcome.retryAfterSec,
      count: outcome.count,
      dimension: "forgot_account",
    };
  } catch (err) {
    console.error("[user-auth-rl] forgot_account_consume_failed", err?.message || err);
    return { ok: false, storeUnavailable: true, reason: "redis_eval_failed" };
  }
}

export function userAuthRateLimitedResponseBody() {
  return {
    success: false,
    code: "USER_AUTH_RATE_LIMITED",
    message: "Too many attempts. Please try again later.",
  };
}

export function userAuthStoreUnavailableResponseBody() {
  return {
    success: false,
    code: "USER_AUTH_TEMPORARILY_UNAVAILABLE",
    message: "Authentication is temporarily unavailable. Please try again shortly.",
  };
}

export const _internals = {
  NS_IP,
  NS_ACCT,
  NS_FORGOT_IP,
  NS_FORGOT_ACCT,
  FIXED_WINDOW_INCR_LUA,
  looksLikeIp,
  parseTrustedProxyPeers,
};
