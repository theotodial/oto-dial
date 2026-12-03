import User from "../models/User.js";
import { parseCookieHeader } from "../utils/httpCookies.js";
import {
  AUTH_SESSION_COOKIE_NAME,
  authSessionCookiesEnabled,
  loadAuthSession,
} from "../services/authSessionService.js";

/**
 * Attempt cookie-session authentication. Returns null if not applicable.
 * Does not call next — used by authenticateUser composition.
 */
export async function tryAuthenticateSessionCookie(req, { env = process.env } = {}) {
  if (!authSessionCookiesEnabled(env)) return null;

  const cookies = parseCookieHeader(req.headers?.cookie);
  const sid = cookies[AUTH_SESSION_COOKIE_NAME];
  if (!sid) return null;

  const loaded = await loadAuthSession(sid, env);
  if (!loaded.ok) {
    return { ok: false, reason: loaded.reason, status: 401 };
  }

  const session = loaded.session;
  if (session.roleFamily === "affiliate") {
    // Affiliate uses dedicated cookie family — do not treat as user API principal here.
    return { ok: false, reason: "affiliate_session_not_valid_for_user_api", status: 403 };
  }

  let user;
  try {
    user = await User.findById(session.userId).select("status role adminRoles email name");
  } catch (err) {
    return {
      ok: false,
      reason: "user_lookup_failed",
      status: 503,
      detail: String(err?.message || err),
    };
  }
  if (!user) return { ok: false, reason: "user_not_found", status: 401 };
  if (user.status !== "active") {
    return { ok: false, reason: `user_status_${user.status || "unknown"}`, status: 403 };
  }

  if (session.roleFamily === "admin") {
    // Admin session must still satisfy admin role checks downstream.
    req.user = user;
    req.userId = user._id;
    req.authSession = session;
    req.authMethod = "session_cookie";
    return { ok: true, user, session };
  }

  req.user = user;
  req.userId = user._id;
  req.authSession = session;
  req.authMethod = "session_cookie";
  return { ok: true, user, session };
}
