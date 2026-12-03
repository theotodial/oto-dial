/**
 * Gated session cookie login/logout helpers.
 * Mount only when AUTH_SESSION_MODE is cookie|dual — not a production cutover.
 */
import express from "express";
import {
  authSessionCookiesEnabled,
  buildSessionCookieHeaders,
  clearSessionCookieHeaders,
  createAuthSession,
  revokeAuthSession,
  AUTH_SESSION_COOKIE_NAME,
} from "../services/authSessionService.js";
import { parseCookieHeader } from "../utils/httpCookies.js";
import authenticateUser from "../middleware/authenticateUser.js";

const router = express.Router();

function wantsSecure(req) {
  return (
    process.env.NODE_ENV === "production" ||
    req.secure === true ||
    String(req.headers["x-forwarded-proto"] || "") === "https"
  );
}

/**
 * POST /api/auth/session/upgrade
 * Bearer-authenticated client exchanges for HttpOnly session cookies (gated).
 */
router.post("/session/upgrade", authenticateUser, async (req, res) => {
  if (!authSessionCookiesEnabled(process.env)) {
    return res.status(404).json({ error: "session_mode_disabled" });
  }
  const created = await createAuthSession({
    userId: req.userId,
    roleFamily: "user",
    ip: req.ip,
    userAgent: req.get?.("user-agent"),
    env: process.env,
  });
  if (!created.ok) {
    return res.status(503).json({ error: "session_create_failed", reason: created.reason });
  }
  const cookies = buildSessionCookieHeaders(created.session, {
    secure: wantsSecure(req),
    env: process.env,
  });
  res.setHeader("Set-Cookie", [cookies.sid, cookies.csrf]);
  return res.json({
    ok: true,
    csrfToken: cookies.csrfToken,
    expiresAt: created.session.expiresAt,
    authMethod: "session_cookie",
  });
});

/**
 * POST /api/auth/session/logout
 * Revokes server session and clears cookies.
 */
router.post("/session/logout", async (req, res) => {
  if (!authSessionCookiesEnabled(process.env)) {
    return res.status(404).json({ error: "session_mode_disabled" });
  }
  const cookies = parseCookieHeader(req.headers?.cookie);
  const sid = cookies[AUTH_SESSION_COOKIE_NAME];
  if (sid) {
    await revokeAuthSession(sid, { reason: "logout", env: process.env });
  }
  const cleared = clearSessionCookieHeaders({
    secure: wantsSecure(req),
    env: process.env,
  });
  res.setHeader("Set-Cookie", [cleared.sid, cleared.csrf]);
  return res.json({ ok: true, revoked: Boolean(sid) });
});

export default router;
