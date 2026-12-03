/**
 * Telnyx webhook Ed25519 signature verification (C3).
 *
 * Protocol (developers.telnyx.com + telnyx Node SDK TelnyxWebhook):
 * - Headers: telnyx-signature-ed25519 (base64), telnyx-timestamp (unix seconds)
 * - Signed message: `${timestamp}|${rawBodyUtf8}`
 * - Public key: base64-encoded 32-byte Ed25519 key (Mission Control → TELNYX_PUBLIC_KEY)
 * - Timestamp tolerance: ±300 seconds (matches Telnyx SDK)
 *
 * Verification uses Node crypto Ed25519 (same algorithm as the SDK). The installed
 * SDK's tweetnacl ESM interop is unreliable in this runtime, so we do not call it.
 *
 * Expects express.raw() Buffer on req.body; replaces req.body with parsed JSON on success.
 */
import crypto from "crypto";

export const TELNYX_WEBHOOK_TIMESTAMP_TOLERANCE_SEC = 300;

/** ASN.1 DER SPKI prefix for a raw 32-byte Ed25519 public key. */
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

const GENERIC_REJECT = {
  success: false,
  error: "Webhook authentication failed",
};

function isProductionEnv() {
  return String(process.env.NODE_ENV || "").trim().toLowerCase() === "production";
}

function decodePublicKeyBytes(base64Key) {
  const keyBytes = Buffer.from(String(base64Key || "").trim(), "base64");
  if (keyBytes.length !== 32) {
    throw new Error(`invalid_public_key_length_${keyBytes.length}`);
  }
  return keyBytes;
}

function createEd25519PublicKey(keyBytes) {
  return crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, keyBytes]),
    format: "der",
    type: "spki",
  });
}

/**
 * @returns {{ ok: true, key: string, keyBytes: Buffer } | { ok: false, reason: string }}
 */
export function resolveTelnyxWebhookPublicKey(env = process.env) {
  const raw = String(env.TELNYX_PUBLIC_KEY || "").trim();
  if (!raw) {
    return { ok: false, reason: "missing_public_key" };
  }
  try {
    const keyBytes = decodePublicKeyBytes(raw);
    createEd25519PublicKey(keyBytes);
    return { ok: true, key: raw, keyBytes };
  } catch {
    return { ok: false, reason: "invalid_public_key" };
  }
}

/** Startup diagnostics — never logs key material. */
export function logTelnyxWebhookAuthStartup(env = process.env) {
  const resolved = resolveTelnyxWebhookPublicKey(env);
  if (resolved.ok) {
    console.log("[telnyx-webhook-auth] TELNYX_PUBLIC_KEY configured (Ed25519 verification enabled)");
    return;
  }
  const prod = String(env.NODE_ENV || "").trim().toLowerCase() === "production";
  const msg = `[telnyx-webhook-auth] TELNYX_PUBLIC_KEY ${resolved.reason} — Telnyx webhooks will fail closed`;
  if (prod) {
    console.error(`❌ ${msg}`);
  } else {
    console.warn(`⚠️ ${msg}`);
  }
}

function getHeader(headers, name) {
  const lower = String(name).toLowerCase();
  for (const [key, value] of Object.entries(headers || {})) {
    if (String(key).toLowerCase() === lower) {
      return Array.isArray(value) ? value[0] : value;
    }
  }
  return undefined;
}

function rawBodyToUtf8(body) {
  if (Buffer.isBuffer(body)) {
    return body.toString("utf8");
  }
  if (typeof body === "string") {
    return body;
  }
  return null;
}

/**
 * Verify Telnyx Ed25519 signature over timestamp|payload.
 * @throws {Error} with code-like message on failure
 */
export function verifyTelnyxWebhookSignaturePayload({
  rawBody,
  signatureHeader,
  timestampHeader,
  publicKeyB64,
  nowSec = Math.floor(Date.now() / 1000),
  toleranceSec = TELNYX_WEBHOOK_TIMESTAMP_TOLERANCE_SEC,
}) {
  if (!signatureHeader) {
    throw new Error("missing_signature");
  }
  if (!timestampHeader) {
    throw new Error("missing_timestamp");
  }

  const webhookTime = Number.parseInt(String(timestampHeader), 10);
  if (!Number.isFinite(webhookTime)) {
    throw new Error("invalid_timestamp");
  }
  if (Math.abs(nowSec - webhookTime) > toleranceSec) {
    throw new Error("timestamp_out_of_tolerance");
  }

  let signature;
  try {
    signature = Buffer.from(String(signatureHeader), "base64");
  } catch {
    throw new Error("invalid_signature_encoding");
  }
  if (signature.length !== 64) {
    throw new Error("invalid_signature_length");
  }

  const keyBytes = decodePublicKeyBytes(publicKeyB64);
  const publicKey = createEd25519PublicKey(keyBytes);
  const signedPayload = Buffer.from(`${timestampHeader}|${rawBody}`, "utf8");
  const ok = crypto.verify(null, signedPayload, publicKey, signature);
  if (!ok) {
    throw new Error("signature_mismatch");
  }
}

/**
 * Express middleware: verify Telnyx Ed25519 signature, then parse JSON onto req.body.
 */
export function verifyTelnyxWebhookSignature(req, res, next) {
  const resolved = resolveTelnyxWebhookPublicKey();
  if (!resolved.ok) {
    console.error("[telnyx-webhook-auth] reject", {
      reason: resolved.reason,
      path: req.originalUrl || req.path,
      production: isProductionEnv(),
    });
    return res.status(503).json({
      ...GENERIC_REJECT,
      code: "TELNYX_WEBHOOK_AUTH_NOT_CONFIGURED",
    });
  }

  const payload = rawBodyToUtf8(req.body);
  if (payload == null) {
    console.error("[telnyx-webhook-auth] reject", {
      reason: "missing_raw_body",
      path: req.originalUrl || req.path,
    });
    return res.status(400).json({
      ...GENERIC_REJECT,
      code: "TELNYX_WEBHOOK_INVALID_BODY",
    });
  }

  const signatureHeader = getHeader(req.headers, "telnyx-signature-ed25519");
  const timestampHeader = getHeader(req.headers, "telnyx-timestamp");

  try {
    verifyTelnyxWebhookSignaturePayload({
      rawBody: payload,
      signatureHeader,
      timestampHeader,
      publicKeyB64: resolved.key,
    });
  } catch (err) {
    console.error("[telnyx-webhook-auth] reject", {
      reason: err?.message || "verification_failed",
      path: req.originalUrl || req.path,
    });
    return res.status(403).json({
      ...GENERIC_REJECT,
      code: "TELNYX_WEBHOOK_SIGNATURE_INVALID",
    });
  }

  try {
    req.body = payload.length ? JSON.parse(payload) : {};
  } catch {
    console.error("[telnyx-webhook-auth] reject", {
      reason: "malformed_json",
      path: req.originalUrl || req.path,
    });
    return res.status(400).json({
      ...GENERIC_REJECT,
      code: "TELNYX_WEBHOOK_MALFORMED_JSON",
    });
  }

  req.telnyxWebhookVerified = true;
  return next();
}

export default verifyTelnyxWebhookSignature;
