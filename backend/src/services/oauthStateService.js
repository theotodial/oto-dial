/**
 * PS-040 — sealed OAuth `state` (HMAC + expiry + single-use nonce).
 * Replaces unsigned base64url JSON for Google user/affiliate flows.
 */
import crypto from "crypto";

const DEFAULT_TTL_MS = Math.max(
  60_000,
  Number(process.env.OAUTH_STATE_TTL_MS || 600_000)
);
const CONSUMED = new Map(); // nonce -> expiresAtMs
const MAX_CONSUMED = 20_000;

function secret() {
  return String(process.env.JWT_SECRET || "").trim();
}

function pruneConsumed(now = Date.now()) {
  if (CONSUMED.size < MAX_CONSUMED) {
    for (const [k, exp] of CONSUMED) {
      if (exp <= now) CONSUMED.delete(k);
    }
    return;
  }
  for (const [k, exp] of CONSUMED) {
    if (exp <= now) CONSUMED.delete(k);
  }
  while (CONSUMED.size > MAX_CONSUMED) {
    const first = CONSUMED.keys().next().value;
    if (first == null) break;
    CONSUMED.delete(first);
  }
}

function b64urlJson(obj) {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
}

function fromB64urlJson(raw) {
  return JSON.parse(Buffer.from(String(raw), "base64url").toString("utf8"));
}

/**
 * @param {Record<string, unknown>} payload
 * @returns {string|null}
 */
export function sealOAuthState(payload = {}, { ttlMs = DEFAULT_TTL_MS } = {}) {
  const sec = secret();
  if (!sec) return null;
  const now = Date.now();
  const ttl = Number(ttlMs);
  const body = {
    ...(payload && typeof payload === "object" ? payload : {}),
    n: crypto.randomBytes(16).toString("base64url"),
    // Allow short TTL in tests; production callers use DEFAULT_TTL_MS (≥60s).
    e: now + (Number.isFinite(ttl) && ttl > 0 ? ttl : DEFAULT_TTL_MS),
  };
  const bodyPart = b64urlJson(body);
  const sig = crypto.createHmac("sha256", sec).update(bodyPart).digest("base64url");
  return `${bodyPart}.${sig}`;
}

/**
 * Verify signature + expiry. Does not consume nonce.
 * @returns {{ ok: true, payload: object } | { ok: false, reason: string }}
 */
export function verifyOAuthState(rawState = "") {
  const sec = secret();
  if (!sec) return { ok: false, reason: "oauth_state_secret_missing" };
  const raw = String(rawState || "").trim();
  if (!raw || !raw.includes(".")) {
    return { ok: false, reason: "oauth_state_missing" };
  }
  const idx = raw.lastIndexOf(".");
  const bodyPart = raw.slice(0, idx);
  const sig = raw.slice(idx + 1);
  if (!bodyPart || !sig) return { ok: false, reason: "oauth_state_malformed" };

  const expected = crypto.createHmac("sha256", sec).update(bodyPart).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: "oauth_state_bad_sig" };
  }

  let body;
  try {
    body = fromB64urlJson(bodyPart);
  } catch {
    return { ok: false, reason: "oauth_state_bad_json" };
  }
  if (!body || typeof body !== "object") {
    return { ok: false, reason: "oauth_state_bad_payload" };
  }
  const exp = Number(body.e);
  if (!Number.isFinite(exp) || exp < Date.now()) {
    return { ok: false, reason: "oauth_state_expired" };
  }
  if (!body.n || typeof body.n !== "string") {
    return { ok: false, reason: "oauth_state_nonce_missing" };
  }
  return { ok: true, payload: body };
}

/**
 * Verify and single-use consume nonce.
 */
export function consumeOAuthState(rawState = "") {
  const verified = verifyOAuthState(rawState);
  if (!verified.ok) return verified;
  const nonce = verified.payload.n;
  pruneConsumed();
  if (CONSUMED.has(nonce)) {
    return { ok: false, reason: "oauth_state_replay" };
  }
  CONSUMED.set(nonce, Number(verified.payload.e) || Date.now() + DEFAULT_TTL_MS);
  const { n: _n, e: _e, ...rest } = verified.payload;
  return { ok: true, payload: rest };
}

/** Test helper */
export function __resetOAuthStateConsumedForTests() {
  CONSUMED.clear();
}
