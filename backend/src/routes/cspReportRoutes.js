/**
 * D64 — CSP violation report collector (staging).
 * Bounded body, redacted fields, no token logging, rate-limited.
 */

import express from "express";

const router = express.Router();

const MAX_BODY_BYTES = 8 * 1024;
const MAX_REPORTS_PER_WINDOW = 60;
const WINDOW_MS = 60_000;

/** @type {Map<string, { count: number, resetAt: number }>} */
const ipWindows = new Map();

function clientIp(req) {
  return String(req.ip || req.socket?.remoteAddress || "unknown").slice(0, 64);
}

function rateLimitOk(ip) {
  const now = Date.now();
  let row = ipWindows.get(ip);
  if (!row || row.resetAt <= now) {
    row = { count: 0, resetAt: now + WINDOW_MS };
    ipWindows.set(ip, row);
  }
  row.count += 1;
  // Bound map growth
  if (ipWindows.size > 5000) {
    for (const [k, v] of ipWindows) {
      if (v.resetAt <= now) ipWindows.delete(k);
    }
  }
  return row.count <= MAX_REPORTS_PER_WINDOW;
}

const SENSITIVE_KEY =
  /token|authorization|cookie|password|secret|jwt|session|code|credit|card/i;

/**
 * Redact CSP reports — drop sensitive keys, truncate URLs/paths.
 */
export function redactCspReport(raw) {
  if (!raw || typeof raw !== "object") return { ignored: true };

  const body = raw["csp-report"] || raw.csp_report || raw;
  if (!body || typeof body !== "object") return { ignored: true };

  const out = {};
  for (const [key, value] of Object.entries(body)) {
    if (SENSITIVE_KEY.test(key)) continue;
    if (typeof value === "string") {
      let v = value.slice(0, 300);
      // Strip query strings (may contain codes/tokens)
      try {
        if (/^https?:\/\//i.test(v)) {
          const u = new URL(v);
          u.search = "";
          u.hash = "";
          v = u.toString().slice(0, 300);
        } else if (v.includes("?")) {
          v = v.split("?")[0].slice(0, 300);
        }
      } catch {
        /* keep truncated */
      }
      out[key] = v;
    } else if (typeof value === "number" || typeof value === "boolean") {
      out[key] = value;
    }
  }
  return out;
}

export function __resetCspReportRateLimitForTests() {
  ipWindows.clear();
}

router.post(
  "/csp-report",
  express.raw({
    type: [
      "application/csp-report",
      "application/reports+json",
      "application/json",
      "application/json; charset=utf-8",
    ],
    limit: MAX_BODY_BYTES,
  }),
  (req, res) => {
    const ip = clientIp(req);
    if (!rateLimitOk(ip)) {
      return res.status(429).json({ ok: false, error: "rate_limited" });
    }

    let parsed = null;
    try {
      const buf = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.from(String(req.body || ""), "utf8");
      if (buf.length > MAX_BODY_BYTES) {
        return res.status(413).json({ ok: false, error: "payload_too_large" });
      }
      if (buf.length === 0) {
        return res.status(400).json({ ok: false, error: "empty_body" });
      }
      parsed = JSON.parse(buf.toString("utf8"));
    } catch {
      return res.status(400).json({ ok: false, error: "malformed_json" });
    }

    // Reporting API may send an array of reports
    const items = Array.isArray(parsed) ? parsed.slice(0, 5) : [parsed];
    for (const item of items) {
      const body = item?.body && typeof item.body === "object" ? item.body : item;
      const redacted = redactCspReport(body);
      // Structured log without sensitive fields / query strings
      console.info(
        "[csp-report]",
        JSON.stringify({
          ipHash: Buffer.from(ip).toString("base64").slice(0, 12),
          report: redacted,
        })
      );
    }

    return res.status(204).end();
  }
);

export default router;
