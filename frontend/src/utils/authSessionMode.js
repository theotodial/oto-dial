/**
 * Frontend helper for gated cookie-session mode.
 * Production cutover remains OFF unless VITE_AUTH_SESSION_MODE is set at build time.
 */

export function resolveFrontendAuthSessionMode() {
  const mode = String(import.meta.env.VITE_AUTH_SESSION_MODE || "bearer")
    .trim()
    .toLowerCase();
  if (mode === "cookie" || mode === "dual") return mode;
  return "bearer";
}

export function authSessionCredentialsEnabled() {
  const mode = resolveFrontendAuthSessionMode();
  return mode === "cookie" || mode === "dual";
}

/** Axios/fetch credentials flag — only when cookie session mode is explicitly enabled. */
export function apiCredentialsMode() {
  return authSessionCredentialsEnabled() ? "include" : "same-origin";
}
