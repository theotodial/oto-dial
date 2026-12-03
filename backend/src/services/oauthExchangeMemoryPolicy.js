/**
 * D65 — When process-local memory may back OAuth one-time exchange codes.
 *
 * Memory is safe only for single-instance local/dev/test. Multi-instance
 * production/staging must fail closed if Redis cannot mint/consume.
 */

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {boolean}
 */
export function allowOAuthExchangeMemoryFallback(env = process.env) {
  const explicit = String(env.OAUTH_EXCHANGE_ALLOW_MEMORY || "")
    .trim()
    .toLowerCase();
  if (explicit === "1" || explicit === "true" || explicit === "yes") {
    return true;
  }
  if (explicit === "0" || explicit === "false" || explicit === "no") {
    return false;
  }

  const nodeEnv = String(env.NODE_ENV || "")
    .trim()
    .toLowerCase();
  if (nodeEnv === "test" || nodeEnv === "development") {
    return true;
  }

  // Empty NODE_ENV: treat as local single-instance unless deployment says otherwise.
  const deploy = String(env.DEPLOYMENT_MODE || "")
    .trim()
    .toLowerCase();
  if (!nodeEnv && (!deploy || deploy === "safe")) {
    return true;
  }

  // production / staging / named deploy modes: Redis required
  return false;
}

/**
 * @param {'mint'|'consume'} op
 * @param {string} storeHint
 */
export function oauthMemoryDeniedReason(op) {
  return op === "mint" ? "redis_required_for_mint" : "redis_required_for_consume";
}
