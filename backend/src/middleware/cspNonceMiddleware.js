import crypto from "node:crypto";
import { resolveCspResponseHeader } from "../config/cspCandidate.js";

/**
 * Request-scoped CSP nonce (cryptographically random).
 * Does not enable production enforcement while CSP_ENFORCEMENT_BLOCKED is true.
 */
export function cspNonceMiddleware(req, res, next) {
  const nonce = crypto.randomBytes(16).toString("base64url");
  res.locals.cspNonce = nonce;
  req.cspNonce = nonce;

  const resolved = resolveCspResponseHeader({
    mode: process.env.CSP_HEADER_MODE || "report-only",
    nonce,
  });
  if (resolved.ok && resolved.headerName && resolved.headerValue) {
    res.setHeader(resolved.headerName, resolved.headerValue);
  }
  return next();
}

export default cspNonceMiddleware;
