/**
 * Gated HttpOnly cookie session + CSRF + revocation authority.
 *
 * Activation: AUTH_SESSION_MODE=cookie|dual (default bearer = legacy localStorage JWT).
 * Production cutover is NOT enabled by this module alone.
 */

import crypto from "node:crypto";
import AuthSession from "../models/AuthSession.js";
import { serializeCookie } from "../utils/httpCookies.js";

export const AUTH_SESSION_MODE_ENV = "AUTH_SESSION_MODE";
export const AUTH_SESSION_COOKIE_NAME = "otodial_sid";
export const AUTH_CSRF_COOKIE_NAME = "otodial_csrf";
export const AUTH_SESSION_TTL_SEC = Math.max(
  300,
  Number(process.env.AUTH_SESSION_TTL_SEC || 60 * 60 * 24 * 7)
);

/** @type {Map<string, object>|null} */
let memoryStore = null;

function useMemory(env = process.env) {
  return (
    String(env.AUTH_SESSION_STORE || "").toLowerCase() === "memory" ||
    String(env.NODE_ENV || "") === "test"
  );
}

function ensureMemory() {
  if (!memoryStore) memoryStore = new Map();
  return memoryStore;
}

export function resolveAuthSessionMode(env = process.env) {
  const mode = String(env[AUTH_SESSION_MODE_ENV] || "bearer").trim().toLowerCase();
  if (mode === "cookie" || mode === "dual") return mode;
  return "bearer";
}

export function authSessionCookiesEnabled(env = process.env) {
  const mode = resolveAuthSessionMode(env);
  return mode === "cookie" || mode === "dual";
}

export function bearerCompatAllowed(env = process.env) {
  const mode = resolveAuthSessionMode(env);
  if (mode === "bearer") return true;
  if (mode === "dual") return String(env.AUTH_ALLOW_BEARER_COMPAT || "1") === "1";
  // cookie-only: bearer rejected unless explicit emergency override
  return String(env.AUTH_ALLOW_BEARER_COMPAT || "") === "1";
}

function hashIp(ip) {
  return crypto.createHash("sha256").update(String(ip || "")).digest("hex").slice(0, 32);
}

function hashUa(ua) {
  return crypto.createHash("sha256").update(String(ua || "")).digest("hex").slice(0, 32);
}

export function __resetAuthSessionMemoryForTests() {
  memoryStore = new Map();
}

export async function createAuthSession({
  userId,
  roleFamily = "user",
  ttlSec = AUTH_SESSION_TTL_SEC,
  ip = null,
  userAgent = null,
  env = process.env,
} = {}) {
  const sessionId = crypto.randomBytes(32).toString("base64url");
  const csrfSecret = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + ttlSec * 1000);
  const doc = {
    sessionId,
    userId: String(userId),
    roleFamily,
    csrfSecret,
    expiresAt,
    revokedAt: null,
    revokeReason: null,
    rotatedFrom: null,
    userAgentHash: hashUa(userAgent),
    ipHash: hashIp(ip),
  };

  if (useMemory(env)) {
    ensureMemory().set(sessionId, { ...doc });
    return { ok: true, session: doc, store: "memory" };
  }

  try {
    await AuthSession.create(doc);
    return { ok: true, session: doc, store: "mongo" };
  } catch (err) {
    return { ok: false, reason: "session_persist_failed", detail: String(err?.message || err) };
  }
}

export async function loadAuthSession(sessionId, env = process.env) {
  const id = String(sessionId || "").trim();
  if (!id) return { ok: false, reason: "missing_session_id" };

  let doc = null;
  if (useMemory(env)) {
    doc = ensureMemory().get(id) || null;
  } else {
    try {
      doc = await AuthSession.findOne({ sessionId: id }).lean();
    } catch (err) {
      return { ok: false, reason: "session_store_unavailable", detail: String(err?.message || err) };
    }
  }

  if (!doc) return { ok: false, reason: "session_not_found" };
  if (doc.revokedAt) return { ok: false, reason: "session_revoked", session: doc };
  if (new Date(doc.expiresAt).getTime() <= Date.now()) {
    return { ok: false, reason: "session_expired", session: doc };
  }
  return { ok: true, session: doc };
}

export async function revokeAuthSession(sessionId, { reason = "logout", env = process.env } = {}) {
  const id = String(sessionId || "").trim();
  if (!id) return { ok: false, reason: "missing_session_id" };
  const now = new Date();

  if (useMemory(env)) {
    const row = ensureMemory().get(id);
    if (!row) return { ok: false, reason: "session_not_found" };
    row.revokedAt = now;
    row.revokeReason = reason;
    ensureMemory().set(id, row);
    return { ok: true, sessionId: id };
  }

  try {
    const updated = await AuthSession.findOneAndUpdate(
      { sessionId: id, revokedAt: null },
      { $set: { revokedAt: now, revokeReason: reason } },
      { new: true }
    ).lean();
    if (!updated) return { ok: false, reason: "session_not_found_or_already_revoked" };
    return { ok: true, sessionId: id };
  } catch (err) {
    return { ok: false, reason: "session_store_unavailable", detail: String(err?.message || err) };
  }
}

export async function revokeAllSessionsForUser(
  userId,
  { roleFamily = null, reason = "security_event", env = process.env } = {}
) {
  const uid = String(userId || "").trim();
  if (!uid) return { ok: false, reason: "missing_user_id" };
  const now = new Date();

  if (useMemory(env)) {
    let n = 0;
    for (const [k, row] of ensureMemory()) {
      if (String(row.userId) !== uid) continue;
      if (roleFamily && row.roleFamily !== roleFamily) continue;
      if (row.revokedAt) continue;
      row.revokedAt = now;
      row.revokeReason = reason;
      ensureMemory().set(k, row);
      n += 1;
    }
    return { ok: true, revoked: n };
  }

  try {
    const filter = { userId: uid, revokedAt: null };
    if (roleFamily) filter.roleFamily = roleFamily;
    const res = await AuthSession.updateMany(filter, {
      $set: { revokedAt: now, revokeReason: reason },
    });
    return { ok: true, revoked: res.modifiedCount || 0 };
  } catch (err) {
    return { ok: false, reason: "session_store_unavailable", detail: String(err?.message || err) };
  }
}

export async function rotateAuthSession(sessionId, env = process.env) {
  const loaded = await loadAuthSession(sessionId, env);
  if (!loaded.ok) return loaded;
  const prev = loaded.session;
  await revokeAuthSession(sessionId, { reason: "rotated", env });
  const created = await createAuthSession({
    userId: prev.userId,
    roleFamily: prev.roleFamily,
    env,
  });
  if (!created.ok) return created;
  created.session.rotatedFrom = sessionId;
  if (useMemory(env)) {
    ensureMemory().set(created.session.sessionId, { ...created.session });
  }
  return created;
}

export function buildSessionCookieHeaders(session, { secure = false, env = process.env } = {}) {
  const maxAge = Math.max(
    1,
    Math.floor((new Date(session.expiresAt).getTime() - Date.now()) / 1000)
  );
  const sameSite = String(env.AUTH_COOKIE_SAMESITE || "Lax");
  const sid = serializeCookie(AUTH_SESSION_COOKIE_NAME, session.sessionId, {
    httpOnly: true,
    secure: Boolean(secure),
    sameSite,
    path: "/",
    maxAge,
  });
  // CSRF cookie is readable by JS (double-submit) — secret stays server-side in session.
  const csrfToken = crypto
    .createHmac("sha256", session.csrfSecret)
    .update(session.sessionId)
    .digest("base64url");
  const csrf = serializeCookie(AUTH_CSRF_COOKIE_NAME, csrfToken, {
    httpOnly: false,
    secure: Boolean(secure),
    sameSite,
    path: "/",
    maxAge,
  });
  return { sid, csrf, csrfToken };
}

export function clearSessionCookieHeaders({ secure = false, env = process.env } = {}) {
  const sameSite = String(env.AUTH_COOKIE_SAMESITE || "Lax");
  return {
    sid: serializeCookie(AUTH_SESSION_COOKIE_NAME, "", {
      httpOnly: true,
      secure: Boolean(secure),
      sameSite,
      path: "/",
      maxAge: 0,
    }),
    csrf: serializeCookie(AUTH_CSRF_COOKIE_NAME, "", {
      httpOnly: false,
      secure: Boolean(secure),
      sameSite,
      path: "/",
      maxAge: 0,
    }),
  };
}

export function verifyCsrfDoubleSubmit({ session, csrfHeader, csrfCookie }) {
  if (!session?.csrfSecret || !session?.sessionId) {
    return { ok: false, reason: "missing_session_csrf_material" };
  }
  const expected = crypto
    .createHmac("sha256", session.csrfSecret)
    .update(session.sessionId)
    .digest("base64url");
  const header = String(csrfHeader || "");
  const cookie = String(csrfCookie || "");
  if (!header || !cookie) return { ok: false, reason: "csrf_token_missing" };
  if (header !== cookie) return { ok: false, reason: "csrf_header_cookie_mismatch" };
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: "csrf_invalid" };
  }
  return { ok: true };
}
