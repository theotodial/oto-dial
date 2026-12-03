/**
 * D56 — CMS sanitizer contract + CSP candidate (not enforced).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import {
  CSP_ENFORCEMENT_BLOCKED,
  CSP_REPORT_ONLY_CANDIDATE,
  CSP_VALIDATION_PLAN,
} from "../src/config/cspCandidate.js";

test("D56: CSP candidate exists and enforcement remains blocked", () => {
  assert.equal(CSP_ENFORCEMENT_BLOCKED, true);
  assert.match(CSP_REPORT_ONLY_CANDIDATE, /default-src 'self'/);
  assert.match(CSP_REPORT_ONLY_CANDIDATE, /js\.stripe\.com/);
  assert.match(CSP_REPORT_ONLY_CANDIDATE, /object-src 'none'/);
  assert.ok(Array.isArray(CSP_VALIDATION_PLAN) && CSP_VALIDATION_PLAN.length >= 3);
});

test("D56: backend does not mount enforcing CSP header", () => {
  const src = fs.readFileSync(
    new URL("../index.js", import.meta.url),
    "utf8"
  );
  assert.doesNotMatch(src, /Content-Security-Policy(?!-Report-Only)/);
  assert.doesNotMatch(src, /CSP_REPORT_ONLY_CANDIDATE/);
});

test("D56: CMS sanitizer strips scripts/handlers in SSR fallback", async () => {
  // Import frontend util — uses Node fallback (no DOMParser).
  const { sanitizeCmsHtml } = await import(
    "../../frontend/src/utils/sanitizeCmsHtml.js"
  );
  const dirty =
    `<p>Hi</p><script>alert(1)</script><img src=x onerror=alert(1)>` +
    `<a href="javascript:alert(1)">x</a><a href="/ok">ok</a>`;
  const clean = sanitizeCmsHtml(dirty);
  assert.doesNotMatch(clean, /<script/i);
  assert.doesNotMatch(clean, /onerror/i);
  assert.doesNotMatch(clean, /javascript:/i);
  assert.match(clean, /\/ok/);
});

test("D56: BlogPost uses AdSense sanitizer and JSON-LD escape", () => {
  const src = fs.readFileSync(
    new URL("../../frontend/src/pages/BlogPost.jsx", import.meta.url),
    "utf8"
  );
  assert.match(src, /sanitizeAdSenseHtml/);
  assert.match(src, /safeJsonLd/);
  assert.doesNotMatch(src, /__html:\s*blog\.adsenseCode/);
  assert.doesNotMatch(src, /__html:\s*JSON\.stringify\(/);
});

test("D56: cross-stage — D52/D53/D55 key protections still present", () => {
  const addon = fs.readFileSync(
    new URL("../src/services/stripeSubscriptionService.js", import.meta.url),
    "utf8"
  );
  assert.match(addon, /AddonPurchaseGrant/);
  assert.match(addon, /getAuthoritativeSubscription/);

  const auth = fs.readFileSync(
    new URL("../src/routes/auth.js", import.meta.url),
    "utf8"
  );
  assert.match(auth, /oauth-success\?code=/);
  assert.doesNotMatch(auth, /oauth-success\?token=/);

  const email = fs.readFileSync(
    new URL("../src/routes/stripe-email-webhook.js", import.meta.url),
    "utf8"
  );
  assert.match(email, /claimStripeWebhookEvent/);
  assert.match(email, /email:\$\{/);
});
