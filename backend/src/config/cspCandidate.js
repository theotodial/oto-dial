/**
 * D56 / D64 — Content-Security-Policy candidate (NOT enforced by default).
 *
 * D64: header builders + report-only gate. Enforcement remains blocked unless
 * an explicitly authorized future mission flips CSP_ENFORCEMENT_BLOCKED.
 */

/** Hard block — production enforcement must stay off until staging observation. */
export const CSP_ENFORCEMENT_BLOCKED = true;

/**
 * Staging report-only policy (discovery-oriented).
 * Intentionally documents broad connect/img https: for observation; tighten
 * before enforcement. JSON-LD / Vite inline script will report violations
 * until nonces replace 'unsafe-inline' for script-src.
 */
export const CSP_DIRECTIVES_REPORT_ONLY = Object.freeze({
  "default-src": ["'self'"],
  "script-src": [
    "'self'",
    // Report-only: include unsafe-inline so staging UX stays usable while
    // JSON-LD / residual inline scripts are inventoried. Remove before enforce.
    "'unsafe-inline'",
    "https://js.stripe.com",
    "https://www.googletagmanager.com",
    "https://www.google-analytics.com",
    "https://rtc.telnyx.com",
    "https://pagead2.googlesyndication.com",
  ],
  "script-src-attr": ["'none'"],
  "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
  "font-src": ["'self'", "https://fonts.gstatic.com", "data:"],
  // Broad https: for staging discovery (flagcdn, jsdelivr, user media, og images)
  "img-src": ["'self'", "data:", "blob:", "https:"],
  // Broad https:/wss: for staging WebRTC/API discovery — MUST tighten before enforce
  "connect-src": [
    "'self'",
    "https:",
    "wss:",
    "https://api.stripe.com",
    "https://api.telnyx.com",
    "https://rtc.telnyx.com",
    "https://www.google-analytics.com",
  ],
  "media-src": ["'self'", "blob:", "mediastream:"],
  "frame-src": [
    "'self'",
    "https://js.stripe.com",
    "https://hooks.stripe.com",
    "https://accounts.google.com",
    "https://googleads.g.doubleclick.net",
  ],
  "worker-src": ["'self'", "blob:"],
  "object-src": ["'none'"],
  "base-uri": ["'self'"],
  "form-action": ["'self'", "https://accounts.google.com"],
  "frame-ancestors": ["'none'"],
  "upgrade-insecure-requests": [],
});

/** Stricter candidate for documentation / future enforce (will break without nonces). */
export const CSP_DIRECTIVES_STRICT_CANDIDATE = Object.freeze({
  "default-src": ["'self'"],
  "script-src": [
    "'self'",
    "https://js.stripe.com",
    "https://www.googletagmanager.com",
    "https://www.google-analytics.com",
    "https://rtc.telnyx.com",
    "https://pagead2.googlesyndication.com",
  ],
  "script-src-attr": ["'none'"],
  "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
  "font-src": ["'self'", "https://fonts.gstatic.com", "data:"],
  "img-src": [
    "'self'",
    "data:",
    "blob:",
    "https://flagcdn.com",
    "https://cdn.jsdelivr.net",
  ],
  "connect-src": [
    "'self'",
    "https://api.stripe.com",
    "https://api.telnyx.com",
    "https://rtc.telnyx.com",
    "https://www.google-analytics.com",
    "wss:",
  ],
  "media-src": ["'self'", "blob:", "mediastream:"],
  "frame-src": [
    "'self'",
    "https://js.stripe.com",
    "https://hooks.stripe.com",
    "https://accounts.google.com",
    "https://googleads.g.doubleclick.net",
  ],
  "worker-src": ["'self'", "blob:"],
  "object-src": ["'none'"],
  "base-uri": ["'self'"],
  "form-action": ["'self'", "https://accounts.google.com"],
  "frame-ancestors": ["'none'"],
  "upgrade-insecure-requests": [],
});

export const CSP_KNOWN_GAPS = Object.freeze([
  "script-src report-only still allows 'unsafe-inline' (JSON-LD, Vite residual)",
  "img-src / connect-src use broad https: (and wss:) for staging discovery",
  "Telnyx WebRTC media/ICE host inventory must be confirmed from staging reports",
  "AdSense may require additional googlesyndication / doubleclick hosts",
  "No nonce/hash pipeline yet — required before enforce without unsafe-inline",
  "Strict candidate omits unsafe-inline and will break JSON-LD until nonces",
]);

export function serializeCspDirectives(directives, { reportUri = null } = {}) {
  const parts = [];
  for (const [name, values] of Object.entries(directives || {})) {
    if (!Array.isArray(values) || values.length === 0) {
      parts.push(name);
      continue;
    }
    parts.push(`${name} ${values.join(" ")}`);
  }
  if (reportUri) {
    parts.push(`report-uri ${reportUri}`);
    parts.push(`report-to csp-endpoint`);
  }
  return parts.join("; ");
}

/** Legacy string export for D56 tests / docs. */
export const CSP_REPORT_ONLY_CANDIDATE = serializeCspDirectives(
  CSP_DIRECTIVES_REPORT_ONLY
);

export function buildCspReportOnlyHeaderValue({
  reportUri = "/api/security/csp-report",
  directives = CSP_DIRECTIVES_REPORT_ONLY,
  nonce = null,
  dropUnsafeInline = false,
} = {}) {
  return serializeCspDirectives(
    buildCspDirectivesWithNonce(directives, { nonce, dropUnsafeInline }),
    { reportUri }
  );
}

/**
 * Enforcement is refused while CSP_ENFORCEMENT_BLOCKED is true.
 * @returns {{ ok: boolean, headerName?: string, headerValue?: string, reason?: string }}
 */
/**
 * Build directives with a per-request script nonce.
 * When nonce is present, prefer nonce-'…' and drop 'unsafe-inline' from script-src
 * for the strict/enforce candidates. Report-only may keep unsafe-inline until
 * nonce coverage is complete unless dropUnsafeInline is true.
 */
export function buildCspDirectivesWithNonce(
  baseDirectives,
  { nonce = null, dropUnsafeInline = false } = {}
) {
  const out = { ...(baseDirectives || {}) };
  if (!nonce) return out;
  const script = Array.isArray(out["script-src"]) ? [...out["script-src"]] : [];
  const token = `'nonce-${String(nonce)}'`;
  if (!script.includes(token)) script.unshift(token);
  out["script-src"] = dropUnsafeInline
    ? script.filter((v) => v !== "'unsafe-inline'")
    : script;
  return out;
}

export function resolveCspResponseHeader({
  reportOnlyEnv = process.env.CSP_REPORT_ONLY,
  enforceEnv = process.env.CSP_ENFORCE,
  reportUri = "/api/security/csp-report",
  nonce = null,
  dropUnsafeInline = false,
} = {}) {
  const wantEnforce =
    String(enforceEnv || "").trim() === "1" ||
    String(enforceEnv || "").toLowerCase() === "true";
  if (wantEnforce) {
    if (CSP_ENFORCEMENT_BLOCKED) {
      return {
        ok: false,
        reason: "csp_enforcement_blocked",
        headerName: null,
        headerValue: null,
      };
    }
    return {
      ok: true,
      headerName: "Content-Security-Policy",
      headerValue: serializeCspDirectives(
        buildCspDirectivesWithNonce(CSP_DIRECTIVES_STRICT_CANDIDATE, {
          nonce,
          dropUnsafeInline: true,
        }),
        { reportUri }
      ),
      mode: "enforce",
    };
  }

  const wantReportOnly =
    String(reportOnlyEnv || "").trim() === "1" ||
    String(reportOnlyEnv || "").toLowerCase() === "true";
  if (!wantReportOnly) {
    return {
      ok: false,
      reason: "csp_report_only_disabled",
      headerName: null,
      headerValue: null,
    };
  }

  return {
    ok: true,
    headerName: "Content-Security-Policy-Report-Only",
    headerValue: buildCspReportOnlyHeaderValue({
      reportUri,
      nonce,
      dropUnsafeInline,
    }),
    mode: "report-only",
  };
}

export const CSP_VALIDATION_PLAN = [
  "Set CSP_REPORT_ONLY=1 on staging only (never CSP_ENFORCE while blocked)",
  "Collect reports via /api/security/csp-report for 7+ days: login, OAuth, Stripe, WebRTC, blog, analytics",
  "Tighten img-src/connect-src from observed hosts; introduce script nonces",
  "Remove 'unsafe-inline' from script-src only after nonce coverage",
  "Never enable Content-Security-Policy (enforcing) in production from this mission",
  "Re-test Telnyx WebRTC and Stripe Elements after each tightening",
];
