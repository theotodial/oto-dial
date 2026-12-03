import { parseCookieHeader } from "../utils/httpCookies.js";
import {
  AUTH_CSRF_COOKIE_NAME,
  AUTH_SESSION_COOKIE_NAME,
  authSessionCookiesEnabled,
  loadAuthSession,
  verifyCsrfDoubleSubmit,
} from "../services/authSessionService.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF for cookie-session mode. Bearer-only requests are skipped.
 * Fail closed on store errors when session cookie is present.
 */
export function csrfProtection(options = {}) {
  const env = options.env || process.env;
  return async function csrfProtectionMiddleware(req, res, next) {
    if (!authSessionCookiesEnabled(env)) return next();
    if (SAFE_METHODS.has(String(req.method || "GET").toUpperCase())) return next();

    const path = String(req.originalUrl || req.url || "");
    if (
      path.startsWith("/api/webhooks") ||
      path.startsWith("/webhooks") ||
      path.startsWith("/api/security/csp-report") ||
      path.includes("/stripe/webhook") ||
      path.includes("/stripe-email-webhook")
    ) {
      return next();
    }

    const cookies = parseCookieHeader(req.headers?.cookie);
    const sid = cookies[AUTH_SESSION_COOKIE_NAME];
    if (!sid) {
      // No session cookie — Bearer path (if allowed) does not need CSRF.
      return next();
    }

    const loaded = await loadAuthSession(sid, env);
    if (!loaded.ok) {
      return res.status(401).json({
        error: "Session invalid",
        reason: loaded.reason,
      });
    }

    const header =
      req.get?.("x-csrf-token") ||
      req.headers?.["x-csrf-token"] ||
      req.body?._csrf ||
      "";
    const check = verifyCsrfDoubleSubmit({
      session: loaded.session,
      csrfHeader: header,
      csrfCookie: cookies[AUTH_CSRF_COOKIE_NAME],
    });
    if (!check.ok) {
      return res.status(403).json({ error: "CSRF validation failed", reason: check.reason });
    }

    req.authSession = loaded.session;
    return next();
  };
}

export default csrfProtection;
