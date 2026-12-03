/**
 * D51 / D65 — Short-lived single-use affiliate OAuth exchange codes.
 * Avoids putting long-lived JWTs in redirect query strings.
 * D65: memory fallback fail-closed outside single-instance local/dev/test.
 */

import crypto from "node:crypto";
import { atomicRedisGetDelete } from "./oauthExchangeAtomicRedis.js";
import {
  allowOAuthExchangeMemoryFallback,
  oauthMemoryDeniedReason,
} from "./oauthExchangeMemoryPolicy.js";
import { getOAuthExchangeRedisClient } from "./oauthExchangeRedis.js";

export const AFFILIATE_OAUTH_EXCHANGE_TTL_SEC = Math.max(
  15,
  Number(process.env.AFFILIATE_OAUTH_EXCHANGE_TTL_SEC || 60)
);

const MEMORY_MAX = 5000;
/** @type {Map<string, { token: string, exp: number }>} */
const memoryStore = new Map();

function pruneMemory(now = Date.now()) {
  for (const [k, v] of memoryStore) {
    if (!v || v.exp <= now) memoryStore.delete(k);
  }
  while (memoryStore.size > MEMORY_MAX) {
    const first = memoryStore.keys().next().value;
    memoryStore.delete(first);
  }
}

function redisKey(code) {
  return `affoauth:xchg:v1:${code}`;
}

function memoryAllowed() {
  return allowOAuthExchangeMemoryFallback();
}

export async function mintAffiliateOAuthExchangeCode(jwtToken) {
  const token = String(jwtToken || "");
  if (!token) {
    return { ok: false, reason: "missing_token" };
  }
  const code = crypto.randomBytes(32).toString("base64url");
  const ttl = AFFILIATE_OAUTH_EXCHANGE_TTL_SEC;
  const exp = Date.now() + ttl * 1000;

  const client = await getOAuthExchangeRedisClient();
  if (client?.isOpen) {
    try {
      await client.set(redisKey(code), token, { EX: ttl, NX: true });
      return { ok: true, code, ttlSec: ttl, store: "redis" };
    } catch (err) {
      console.warn(
        "[affiliate-oauth-exchange] redis_set_failed",
        err?.message || err
      );
      if (!memoryAllowed()) {
        return { ok: false, reason: oauthMemoryDeniedReason("mint") };
      }
    }
  } else if (!memoryAllowed()) {
    return { ok: false, reason: oauthMemoryDeniedReason("mint") };
  }

  pruneMemory();
  memoryStore.set(code, { token, exp });
  return { ok: true, code, ttlSec: ttl, store: "memory" };
}

/**
 * Atomically consume a one-time code. Replay returns failure.
 * Consumed codes are never rewritten to storage (no silent resurrection).
 */
export async function consumeAffiliateOAuthExchangeCode(rawCode) {
  const code = String(rawCode || "").trim();
  if (!code || code.length < 16 || code.length > 128) {
    return { ok: false, reason: "invalid_code" };
  }

  const client = await getOAuthExchangeRedisClient();
  if (client?.isOpen) {
    try {
      const token = await atomicRedisGetDelete(client, redisKey(code));
      if (token) {
        return { ok: true, token: String(token), store: "redis" };
      }
      if (!memoryAllowed()) {
        return { ok: false, reason: "expired_or_unknown" };
      }
    } catch (err) {
      console.warn(
        "[affiliate-oauth-exchange] redis_consume_failed",
        err?.message || err
      );
      if (!memoryAllowed()) {
        return { ok: false, reason: "redis_unavailable" };
      }
    }
  } else if (!memoryAllowed()) {
    return { ok: false, reason: oauthMemoryDeniedReason("consume") };
  }

  pruneMemory();
  const row = memoryStore.get(code);
  memoryStore.delete(code);
  if (!row || row.exp <= Date.now()) {
    return { ok: false, reason: "expired_or_unknown" };
  }
  return { ok: true, token: row.token, store: "memory" };
}

export function __resetAffiliateOAuthExchangeMemoryForTests() {
  memoryStore.clear();
}
