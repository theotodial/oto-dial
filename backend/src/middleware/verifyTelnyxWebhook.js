/**
 * Telnyx webhook authenticity (Ed25519). Telnyx signs `${telnyx-timestamp}|${rawBody}` with the
 * account key published at GET /v2/public_key (env TELNYX_PUBLIC_KEY, base64 raw 32 bytes).
 *
 * TELNYX_WEBHOOK_SIGNATURE_MODE:
 *   - "enforce": reject (401) unsigned / invalid / stale webhooks
 *   - "monitor" (default): verify and log, never reject
 *   - "off": skip
 */
import crypto from "node:crypto";

const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const DEFAULT_TOLERANCE_SEC = 300;
const stats = { ok: 0, invalid: 0, missing: 0, stale: 0, noKey: 0, noRaw: 0 };

function cleanEnvStr(value) {
  if (value == null) return "";
  let s = String(value).trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

let cachedKey = { raw: null, key: null };
function publicKeyFromEnv(env) {
  const raw = cleanEnvStr(env.TELNYX_WEBHOOK_PUBLIC_KEY || env.TELNYX_PUBLIC_KEY);
  if (!raw) return null;
  if (cachedKey.raw === raw) return cachedKey.key;
  let key = null;
  try {
    const bytes = Buffer.from(raw, "base64");
    if (bytes.length === 32) {
      key = crypto.createPublicKey({
        key: Buffer.concat([SPKI_ED25519_PREFIX, bytes]),
        format: "der",
        type: "spki",
      });
    }
  } catch {
    key = null;
  }
  cachedKey = { raw, key };
  return key;
}

export function getTelnyxSignatureMode(env = process.env) {
  const m = cleanEnvStr(env.TELNYX_WEBHOOK_SIGNATURE_MODE).toLowerCase();
  return m === "enforce" || m === "off" ? m : "monitor";
}

export function getTelnyxSignatureStats() {
  return { ...stats };
}

/**
 * @returns {{ ok: boolean, reason?: string }}
 */
export function verifyTelnyxSignature({ rawBody, signature, timestamp, env = process.env, nowMs = Date.now() }) {
  const key = publicKeyFromEnv(env);
  if (!key) return { ok: false, reason: "no_public_key" };
  if (rawBody == null) return { ok: false, reason: "no_raw_body" };
  if (!signature || !timestamp) return { ok: false, reason: "missing_signature" };
  const ts = Number(timestamp);
  const tol = Number(env.TELNYX_WEBHOOK_TOLERANCE_SEC || DEFAULT_TOLERANCE_SEC);
  if (!Number.isFinite(ts) || Math.abs(nowMs / 1000 - ts) > tol) {
    return { ok: false, reason: "stale_timestamp" };
  }
  let sig;
  try {
    sig = Buffer.from(String(signature), "base64");
  } catch {
    return { ok: false, reason: "invalid_signature" };
  }
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), "utf8");
  const msg = Buffer.concat([Buffer.from(`${timestamp}|`, "utf8"), body]);
  let valid = false;
  try {
    valid = crypto.verify(null, msg, key, sig);
  } catch {
    valid = false;
  }
  return valid ? { ok: true } : { ok: false, reason: "invalid_signature" };
}

export function createTelnyxWebhookVerifier({ env = process.env, label = "telnyx" } = {}) {
  return function verifyTelnyxWebhook(req, res, next) {
    const mode = getTelnyxSignatureMode(env);
    if (mode === "off" || req.method !== "POST") return next();
    const result = verifyTelnyxSignature({
      rawBody: req.rawBody,
      signature: req.get("telnyx-signature-ed25519"),
      timestamp: req.get("telnyx-timestamp"),
      env,
    });
    if (result.ok) {
      stats.ok += 1;
      if (stats.ok === 1 || stats.ok % 200 === 0) {
        console.log("[WEBHOOK SIGNATURE] verified", { label, mode, stats: { ...stats } });
      }
      req.telnyxSignatureVerified = true;
      return next();
    }
    const bucket =
      result.reason === "missing_signature"
        ? "missing"
        : result.reason === "stale_timestamp"
          ? "stale"
          : result.reason === "no_public_key"
            ? "noKey"
            : result.reason === "no_raw_body"
              ? "noRaw"
              : "invalid";
    stats[bucket] += 1;
    console.warn("[WEBHOOK SIGNATURE]", {
      label,
      mode,
      reason: result.reason,
      path: req.originalUrl,
      ip: req.headers["x-forwarded-for"] || req.ip || null,
      stats: { ...stats },
    });
    // Enforce mode: reject anything we cannot positively verify, including a missing raw body
    // (cannot verify => fail closed). A missing PUBLIC KEY is a deployment misconfiguration, not
    // attacker-controlled, so it still fails open (loudly) to avoid locking ourselves out of calls/SMS.
    if (mode === "enforce" && bucket === "noKey") {
      console.error("[WEBHOOK SIGNATURE] enforce mode but no Telnyx public key configured - NOT verifying; set TELNYX_PUBLIC_KEY");
    }
    if (mode === "enforce" && bucket === "noRaw") {
      return res.status(403).json({ error: "webhook verification failed" });
    }
    if (mode === "enforce" && (bucket === "missing" || bucket === "stale" || bucket === "invalid")) {
      return res.status(401).json({ error: "invalid webhook signature" });
    }
    req.telnyxSignatureVerified = false;
    return next();
  };
}
