/**
 * D60 — Atomic Redis GET+DELETE for OAuth exchange codes.
 * Prevents concurrent redeemers from both reading the same JWT.
 */

/**
 * @param {import('redis').RedisClientType|object} client
 * @param {string} key
 * @returns {Promise<string|null>}
 */
export async function atomicRedisGetDelete(client, key) {
  if (!client || !key) return null;

  // redis v4+/v5: getDel is atomic
  if (typeof client.getDel === "function") {
    const value = await client.getDel(key);
    return value == null ? null : String(value);
  }

  // Fallback Lua (GET then DEL) for older clients
  if (typeof client.eval === "function") {
    const value = await client.eval(
      "local v = redis.call('GET', KEYS[1]); if v then redis.call('DEL', KEYS[1]); end; return v",
      {
        keys: [key],
      }
    );
    return value == null ? null : String(value);
  }

  // Last resort — non-atomic (should not be used in production Redis clients)
  const value = await client.get(key);
  if (value == null) return null;
  await client.del(key);
  return String(value);
}
