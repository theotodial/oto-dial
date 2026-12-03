/**
 * D65 — Redis client resolution for OAuth exchange (test-overridable).
 */

import { getRedisClient } from "./cache.service.js";

/** @type {undefined|null|{isOpen?: boolean, set?: Function, getDel?: Function, eval?: Function, get?: Function, del?: Function}} */
let testOverride = undefined;

/**
 * @param {null|object|undefined} client
 *   undefined → clear override; null → force no Redis; object → fake client
 */
export function __setOAuthExchangeRedisForTests(client) {
  testOverride = client;
}

export function __clearOAuthExchangeRedisForTests() {
  testOverride = undefined;
}

export async function getOAuthExchangeRedisClient() {
  if (testOverride !== undefined) {
    return testOverride;
  }
  return getRedisClient().catch(() => null);
}
