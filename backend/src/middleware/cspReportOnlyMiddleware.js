/**
 * D64 — Optional CSP Report-Only header middleware.
 * Never sets enforcing CSP while CSP_ENFORCEMENT_BLOCKED is true.
 */

import { resolveCspResponseHeader } from "../config/cspCandidate.js";

export function cspReportOnlyMiddleware(req, res, next) {
  const resolved = resolveCspResponseHeader();
  if (resolved.ok && resolved.headerName && resolved.headerValue) {
    res.setHeader(resolved.headerName, resolved.headerValue);
    // Reporting API group (optional; browsers that support report-to)
    if (resolved.mode === "report-only") {
      res.setHeader(
        "Report-To",
        JSON.stringify({
          group: "csp-endpoint",
          max_age: 10886400,
          endpoints: [{ url: "/api/security/csp-report" }],
        })
      );
    }
  } else if (resolved.reason === "csp_enforcement_blocked") {
    // Refuse to set enforcing header; do not fall through to enforce.
    console.warn("[csp] enforcement requested but blocked; no CSP enforce header set");
  }
  return next();
}

export default cspReportOnlyMiddleware;
