/**
 * PS-036 — signed access for support screenshots (static /uploads is not authz).
 */
import crypto from "crypto";
import path from "path";

const DEFAULT_TTL_SEC = Math.max(
  300,
  Number(process.env.SUPPORT_UPLOAD_URL_TTL_SEC || 86_400)
);

function signingSecret() {
  return String(process.env.JWT_SECRET || "").trim();
}

export function sanitizeSupportFilename(raw) {
  const base = path.basename(String(raw || ""));
  if (!base || base === "." || base === "..") return null;
  if (!/^[a-zA-Z0-9._-]+$/.test(base)) return null;
  return base;
}

export function extractSupportFilenameFromUrl(url) {
  const s = String(url || "");
  const m = s.match(/\/(?:api\/)?uploads\/support\/([^/?#]+)/i);
  if (!m) return null;
  return sanitizeSupportFilename(m[1]);
}

export function signSupportUploadAccess({
  filename,
  userId,
  ttlSec = DEFAULT_TTL_SEC,
  nowSec = Math.floor(Date.now() / 1000),
} = {}) {
  const secret = signingSecret();
  const safeName = sanitizeSupportFilename(filename);
  if (!secret || !safeName || !userId) return null;
  const exp = Number(nowSec) + Math.max(60, Number(ttlSec) || DEFAULT_TTL_SEC);
  const uid = String(userId);
  const payload = `${safeName}:${uid}:${exp}`;
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  return { filename: safeName, userId: uid, exp, sig };
}

export function verifySupportUploadAccess({
  filename,
  userId,
  exp,
  sig,
  nowSec = Math.floor(Date.now() / 1000),
} = {}) {
  const secret = signingSecret();
  const safeName = sanitizeSupportFilename(filename);
  if (!secret || !safeName || !userId || !sig || !exp) {
    return { ok: false, reason: "missing" };
  }
  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum < Number(nowSec)) {
    return { ok: false, reason: "expired" };
  }
  const payload = `${safeName}:${String(userId)}:${expNum}`;
  const expected = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  const a = Buffer.from(String(sig));
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: "bad_sig" };
  }
  return { ok: true, filename: safeName, userId: String(userId) };
}

export function buildSignedSupportUploadUrl({
  filename,
  userId,
  backendUrl = process.env.BACKEND_URL,
  ttlSec = DEFAULT_TTL_SEC,
} = {}) {
  const signed = signSupportUploadAccess({ filename, userId, ttlSec });
  if (!signed) return null;
  const relative = `/uploads/support/${signed.filename}?uid=${encodeURIComponent(
    signed.userId
  )}&exp=${signed.exp}&sig=${signed.sig}`;
  const base = String(backendUrl || "").replace(/\/+$/, "");
  return base ? `${base}${relative}` : relative;
}

export function resignSupportScreenshotUrl(url, userId) {
  const filename = extractSupportFilenameFromUrl(url);
  if (!filename || !userId) return url || null;
  return buildSignedSupportUploadUrl({ filename, userId }) || url;
}
