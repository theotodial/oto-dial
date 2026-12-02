/**
 * Replay protection for isolation RPC nonces.
 * Memory by default; durable file backend for worker restarts when configured.
 *
 * When a durable store path is configured, load/append failures fail closed —
 * memory-only fallback would silently lose restart replay protection.
 */

import fs from "node:fs";
import path from "node:path";

const DEFAULT_TTL_MS = 5 * 60 * 1000;
const MAX_ENTRIES = 20_000;

/** @type {Map<string, number>} */
const seen = new Map();

let durablePath = null;
/** @type {{ ok: boolean, reason?: string } | null} */
let durableStatus = null;

function prune(now) {
  for (const [k, exp] of seen) {
    if (exp <= now) seen.delete(k);
  }
  while (seen.size > MAX_ENTRIES) {
    const first = seen.keys().next().value;
    seen.delete(first);
  }
}

export function getIsolationReplayDurableStatus() {
  return {
    configured: Boolean(durablePath),
    ok: durableStatus?.ok !== false || !durablePath,
    reason: durableStatus?.reason || null,
    pathConfigured: Boolean(durablePath),
  };
}

/**
 * Configure durable replay store. Returns status; callers (worker) must fail
 * closed if durable path was requested but unavailable.
 */
export function configureIsolationReplayDurableStore(filePath) {
  durablePath = filePath ? String(filePath) : null;
  durableStatus = null;
  if (!durablePath) {
    durableStatus = { ok: true, reason: "memory_only" };
    return durableStatus;
  }
  try {
    if (fs.existsSync(durablePath)) {
      const raw = fs.readFileSync(durablePath, "utf8");
      const now = Date.now();
      for (const line of raw.split(/\n+/)) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line);
          if (row?.k && row?.exp && row.exp > now) {
            seen.set(String(row.k), Number(row.exp));
          }
        } catch {
          /* ignore corrupt line; retain other entries */
        }
      }
    } else {
      fs.mkdirSync(path.dirname(durablePath), { recursive: true });
      fs.writeFileSync(durablePath, "", "utf8");
    }
    // Prove appendability
    fs.appendFileSync(durablePath, "", "utf8");
    durableStatus = { ok: true };
    return durableStatus;
  } catch (err) {
    durablePath = null;
    durableStatus = {
      ok: false,
      reason: "isolation_replay_durable_store_unavailable",
      detail: String(err?.message || err).slice(0, 160),
    };
    return durableStatus;
  }
}

function appendDurable(key, exp) {
  if (!durablePath) return { ok: true, skipped: true };
  try {
    fs.appendFileSync(
      durablePath,
      `${JSON.stringify({ k: key, exp })}\n`,
      "utf8"
    );
    return { ok: true };
  } catch (err) {
    durableStatus = {
      ok: false,
      reason: "isolation_replay_durable_append_failed",
      detail: String(err?.message || err).slice(0, 160),
    };
    return { ok: false, reason: durableStatus.reason };
  }
}

export function claimIsolationReplayKey(
  key,
  { ttlMs = DEFAULT_TTL_MS, now = Date.now() } = {}
) {
  // If durable store was required and is broken, fail closed.
  if (durableStatus && durableStatus.ok === false) {
    return {
      ok: false,
      reason: durableStatus.reason || "isolation_replay_durable_store_unavailable",
    };
  }

  const k = String(key || "").trim();
  if (!k || k.length < 8) return { ok: false, reason: "invalid_replay_key" };
  prune(now);
  const exp = seen.get(k);
  if (exp && exp > now) return { ok: false, reason: "replay_detected" };
  const nextExp = now + ttlMs;
  seen.set(k, nextExp);
  const appended = appendDurable(k, nextExp);
  if (!appended.ok) {
    // Roll back memory claim so a later healthy store can accept the key
    seen.delete(k);
    return { ok: false, reason: appended.reason };
  }
  return { ok: true };
}

export function __resetIsolationReplayGuardForTests() {
  seen.clear();
  durablePath = null;
  durableStatus = null;
}
