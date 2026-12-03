/**
 * D64 — CSP report-only header construction, gates, report sink safety.
 */
import assert from "node:assert/strict";
import { test, describe } from "node:test";
import fs from "node:fs";
import express from "express";
import http from "node:http";
import {
  CSP_ENFORCEMENT_BLOCKED,
  CSP_DIRECTIVES_REPORT_ONLY,
  CSP_DIRECTIVES_STRICT_CANDIDATE,
  CSP_KNOWN_GAPS,
  CSP_REPORT_ONLY_CANDIDATE,
  buildCspReportOnlyHeaderValue,
  resolveCspResponseHeader,
  serializeCspDirectives,
} from "../src/config/cspCandidate.js";
import {
  redactCspReport,
  __resetCspReportRateLimitForTests,
} from "../src/routes/cspReportRoutes.js";
import cspReportRoutes from "../src/routes/cspReportRoutes.js";
import { cspReportOnlyMiddleware } from "../src/middleware/cspReportOnlyMiddleware.js";

describe("D64 CSP candidate inventory", () => {
  test("enforcement remains hard-blocked", () => {
    assert.equal(CSP_ENFORCEMENT_BLOCKED, true);
  });

  test("report-only candidate includes required third-party hosts", () => {
    const h = CSP_REPORT_ONLY_CANDIDATE;
    assert.match(h, /default-src 'self'/);
    assert.match(h, /js\.stripe\.com/);
    assert.match(h, /api\.stripe\.com/);
    assert.match(h, /accounts\.google\.com/);
    assert.match(h, /pagead2\.googlesyndication\.com/);
    assert.match(h, /googletagmanager\.com/);
    assert.match(h, /rtc\.telnyx\.com/);
    assert.match(h, /object-src 'none'/);
    assert.match(h, /frame-ancestors 'none'/);
    assert.match(h, /script-src-attr 'none'/);
  });

  test("dependencies on unsafe-inline / wildcards are explicit", () => {
    assert.ok(CSP_DIRECTIVES_REPORT_ONLY["script-src"].includes("'unsafe-inline'"));
    assert.ok(CSP_DIRECTIVES_REPORT_ONLY["style-src"].includes("'unsafe-inline'"));
    assert.ok(CSP_DIRECTIVES_REPORT_ONLY["img-src"].includes("https:"));
    assert.ok(CSP_DIRECTIVES_REPORT_ONLY["connect-src"].includes("https:"));
    assert.ok(CSP_DIRECTIVES_REPORT_ONLY["connect-src"].includes("wss:"));
    assert.ok(!CSP_DIRECTIVES_REPORT_ONLY["script-src"].includes("'unsafe-eval'"));
    assert.ok(Array.isArray(CSP_KNOWN_GAPS) && CSP_KNOWN_GAPS.length >= 4);
  });

  test("strict candidate drops script unsafe-inline (nonce prerequisite)", () => {
    assert.ok(
      !CSP_DIRECTIVES_STRICT_CANDIDATE["script-src"].includes("'unsafe-inline'")
    );
  });
});

describe("D64 header construction + no accidental enforcement", () => {
  test("buildCspReportOnlyHeaderValue includes report-uri", () => {
    const v = buildCspReportOnlyHeaderValue({
      reportUri: "/api/security/csp-report",
    });
    assert.match(v, /report-uri \/api\/security\/csp-report/);
    assert.match(v, /report-to csp-endpoint/);
  });

  test("resolve: report-only when CSP_REPORT_ONLY=1", () => {
    const r = resolveCspResponseHeader({
      reportOnlyEnv: "1",
      enforceEnv: "",
    });
    assert.equal(r.ok, true);
    assert.equal(r.mode, "report-only");
    assert.equal(r.headerName, "Content-Security-Policy-Report-Only");
    assert.match(r.headerValue, /default-src 'self'/);
  });

  test("resolve: disabled by default", () => {
    const r = resolveCspResponseHeader({
      reportOnlyEnv: "",
      enforceEnv: "",
    });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "csp_report_only_disabled");
    assert.equal(r.headerName, null);
  });

  test("resolve: enforce refused while blocked", () => {
    const r = resolveCspResponseHeader({
      reportOnlyEnv: "1",
      enforceEnv: "1",
    });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "csp_enforcement_blocked");
    assert.equal(r.headerName, null);
  });

  test("middleware sets Report-Only header only when env enabled", async () => {
    const prev = process.env.CSP_REPORT_ONLY;
    const prevE = process.env.CSP_ENFORCE;
    try {
      process.env.CSP_REPORT_ONLY = "1";
      delete process.env.CSP_ENFORCE;
      const headers = {};
      const res = {
        setHeader(k, v) {
          headers[k] = v;
        },
      };
      await new Promise((resolve) =>
        cspReportOnlyMiddleware({}, res, resolve)
      );
      assert.ok(headers["Content-Security-Policy-Report-Only"]);
      assert.equal(headers["Content-Security-Policy"], undefined);
    } finally {
      if (prev === undefined) delete process.env.CSP_REPORT_ONLY;
      else process.env.CSP_REPORT_ONLY = prev;
      if (prevE === undefined) delete process.env.CSP_ENFORCE;
      else process.env.CSP_ENFORCE = prevE;
    }
  });

  test("middleware does not set enforcing header when CSP_ENFORCE=1", async () => {
    const prev = process.env.CSP_REPORT_ONLY;
    const prevE = process.env.CSP_ENFORCE;
    try {
      process.env.CSP_ENFORCE = "1";
      delete process.env.CSP_REPORT_ONLY;
      const headers = {};
      const res = {
        setHeader(k, v) {
          headers[k] = v;
        },
      };
      await new Promise((resolve) =>
        cspReportOnlyMiddleware({}, res, resolve)
      );
      assert.equal(headers["Content-Security-Policy"], undefined);
      assert.equal(headers["Content-Security-Policy-Report-Only"], undefined);
    } finally {
      if (prev === undefined) delete process.env.CSP_REPORT_ONLY;
      else process.env.CSP_REPORT_ONLY = prev;
      if (prevE === undefined) delete process.env.CSP_ENFORCE;
      else process.env.CSP_ENFORCE = prevE;
    }
  });

  test("index.js never embeds enforcing Content-Security-Policy literal", () => {
    const src = fs.readFileSync(
      new URL("../index.js", import.meta.url),
      "utf8"
    );
    assert.doesNotMatch(src, /Content-Security-Policy(?!-Report-Only)/);
    assert.match(src, /cspReportOnlyMiddleware/);
    assert.match(src, /cspReportRoutes/);
  });
});

describe("D64 report redaction + endpoint", () => {
  test("redact strips query strings and sensitive keys", () => {
    const redacted = redactCspReport({
      "csp-report": {
        "document-uri":
          "https://app.example/oauth-success?code=SECRET&token=JWT",
        "blocked-uri": "https://evil.example/x?session=abc",
        "violated-directive": "script-src",
        cookie: "should-drop",
        authorization: "Bearer x",
        "script-sample": "alert(1)",
      },
    });
    assert.equal(redacted.cookie, undefined);
    assert.equal(redacted.authorization, undefined);
    assert.doesNotMatch(redacted["document-uri"] || "", /SECRET|JWT|code=/);
    assert.doesNotMatch(redacted["blocked-uri"] || "", /session=/);
    assert.equal(redacted["violated-directive"], "script-src");
  });

  test("redact ignores malformed payloads", () => {
    assert.deepEqual(redactCspReport(null), { ignored: true });
    assert.deepEqual(redactCspReport("x"), { ignored: true });
  });

  async function withServer(fn) {
    __resetCspReportRateLimitForTests();
    const app = express();
    app.set("trust proxy", false);
    app.use("/api/security", cspReportRoutes);
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address();
    try {
      await fn(port);
    } finally {
      await new Promise((r) => server.close(r));
      __resetCspReportRateLimitForTests();
    }
  }

  test("accepts valid CSP report JSON", async () => {
    await withServer(async (port) => {
      const body = JSON.stringify({
        "csp-report": {
          "document-uri": "https://app.example/page",
          "violated-directive": "script-src",
          "blocked-uri": "https://cdn.example/x.js",
        },
      });
      const res = await fetch(`http://127.0.0.1:${port}/api/security/csp-report`, {
        method: "POST",
        headers: { "content-type": "application/csp-report" },
        body,
      });
      assert.equal(res.status, 204);
    });
  });

  test("rejects malformed JSON", async () => {
    await withServer(async (port) => {
      const res = await fetch(`http://127.0.0.1:${port}/api/security/csp-report`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-json",
      });
      assert.equal(res.status, 400);
      const j = await res.json();
      assert.equal(j.error, "malformed_json");
    });
  });

  test("rejects oversized body", async () => {
    await withServer(async (port) => {
      const huge = "x".repeat(20 * 1024);
      const res = await fetch(`http://127.0.0.1:${port}/api/security/csp-report`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ "csp-report": { "blocked-uri": huge } }),
      });
      // express.raw limit → 413 from express, or our handler
      assert.ok([413, 400].includes(res.status));
    });
  });

  test("rate-limits abusive reporters", async () => {
    await withServer(async (port) => {
      const body = JSON.stringify({
        "csp-report": { "violated-directive": "script-src" },
      });
      let lastStatus = 0;
      for (let i = 0; i < 65; i++) {
        const res = await fetch(
          `http://127.0.0.1:${port}/api/security/csp-report`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body,
          }
        );
        lastStatus = res.status;
      }
      assert.equal(lastStatus, 429);
    });
  });
});

describe("D64 third-party source inventory (static)", () => {
  test("frontend references known third-party script hosts", () => {
    const ga = fs.readFileSync(
      new URL("../../frontend/src/utils/analyticsClient.js", import.meta.url),
      "utf8"
    );
    assert.match(ga, /googletagmanager\.com/);

    const blog = fs.readFileSync(
      new URL("../../frontend/src/pages/BlogPost.jsx", import.meta.url),
      "utf8"
    );
    assert.match(blog, /sanitizeAdSenseHtml/);
    assert.match(blog, /safeJsonLd|JSON-LD|application\/ld\+json/i);

    // Checkout is server-hosted Stripe Checkout (no @stripe/stripe-js package).
    const billing = fs.readFileSync(
      new URL("../../frontend/src/pages/Billing.jsx", import.meta.url),
      "utf8"
    );
    assert.match(billing, /\/api\/stripe\/checkout/);
  });

  test("serializeCspDirectives validates empty upgrade-insecure-requests", () => {
    const s = serializeCspDirectives({
      "default-src": ["'self'"],
      "upgrade-insecure-requests": [],
    });
    assert.match(s, /upgrade-insecure-requests/);
    assert.match(s, /default-src 'self'/);
  });
});
