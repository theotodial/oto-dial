import crypto from "node:crypto";
import { M81_ISOLATION_SECRET_ENV } from "./constants.js";

const MIN_SECRET_LEN = 32;

export function resolveIsolationHmacSecret(env = process.env) {
  const secret = String(env?.[M81_ISOLATION_SECRET_ENV] || "").trim();
  if (secret.length < MIN_SECRET_LEN) return null;
  // Reject trivially low-entropy placeholders.
  if (/^(.)\1+$/.test(secret) || secret === "0".repeat(secret.length)) {
    return null;
  }
  return secret;
}

export function mintIsolationNonce() {
  return crypto.randomBytes(24).toString("base64url");
}

/** Stable deep canonical JSON for signatures (sorted object keys). */
export function stableStringify(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
    .join(",")}}`;
}

export function canonicalIsolationPayload(body) {
  return stableStringify(body);
}

export function signIsolationRequest(body, secret) {
  const payload = canonicalIsolationPayload(body);
  return crypto.createHmac("sha256", secret).update(payload).digest("base64url");
}

export function verifyIsolationRequest(
  body,
  signature,
  secret,
  { maxSkewMs = 60_000 } = {}
) {
  if (!secret || !signature) {
    return { ok: false, reason: "missing_signature_or_secret" };
  }
  const expected = signIsolationRequest(body, secret);
  const a = Buffer.from(String(signature));
  const b = Buffer.from(String(expected));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: "signature_mismatch" };
  }
  const ts = Number(body?.ts);
  if (!Number.isFinite(ts)) return { ok: false, reason: "missing_ts" };
  const skew = Math.abs(Date.now() - ts);
  if (skew > maxSkewMs) return { ok: false, reason: "timestamp_skew" };
  return { ok: true };
}
