/**
 * D58 — Server-side CMS HTML sanitization adversarial suite.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import {
  sanitizeAdSenseHtmlServer,
  sanitizeCmsHtmlServer,
  sanitizeCmsPlainText,
  sanitizeSiteBuilderSections,
  safeJsonLdString,
} from "../src/services/cmsHtmlSanitizeService.js";

test("D58: strips script tags and event handlers", () => {
  const dirty =
    `<p>Hello</p><script>alert(1)</script><img src="https://x.test/a.png" onerror="alert(1)">`;
  const clean = sanitizeCmsHtmlServer(dirty);
  assert.match(clean, /Hello/);
  assert.doesNotMatch(clean, /<script/i);
  assert.doesNotMatch(clean, /onerror/i);
  assert.match(clean, /img/i);
});

test("D58: rejects javascript: and data: URLs", () => {
  const dirty = `<a href="javascript:alert(1)">x</a><a href="data:text/html,hi">y</a><a href="/safe">ok</a>`;
  const clean = sanitizeCmsHtmlServer(dirty);
  assert.doesNotMatch(clean, /javascript:/i);
  assert.doesNotMatch(clean, /data:/i);
  assert.match(clean, /\/safe/);
});

test("D58: drops iframe/object/embed/svg", () => {
  const dirty = `<iframe src="https://evil.test"></iframe><object data="x"></object><embed src="x"><svg onload="alert(1)"><script>1</script></svg><p>keep</p>`;
  const clean = sanitizeCmsHtmlServer(dirty);
  assert.doesNotMatch(clean, /iframe|object|embed|svg|script/i);
  assert.match(clean, /keep/);
});

test("D58: preserves Quill-like formatting", () => {
  const dirty = `<h2>Title</h2><p>A <strong>bold</strong> and <em>italic</em> <a href="https://example.com" target="_blank">link</a></p><ul><li>one</li></ul>`;
  const clean = sanitizeCmsHtmlServer(dirty);
  assert.match(clean, /<h2>/);
  assert.match(clean, /<strong>/);
  assert.match(clean, /https:\/\/example\.com/);
  assert.match(clean, /noopener/);
});

test("D58: strips inline style CSS injection", () => {
  const dirty = `<p style="background:url(javascript:alert(1))">x</p>`;
  const clean = sanitizeCmsHtmlServer(dirty);
  assert.doesNotMatch(clean, /style=/i);
  assert.match(clean, />x</);
});

test("D58: AdSense allowlist only googlesyndication scripts", () => {
  const dirty = `<script src="https://evil.test/x.js"></script><script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"></script><ins class="adsbygoogle" data-ad-client="ca-pub-1"></ins>`;
  const clean = sanitizeAdSenseHtmlServer(dirty);
  assert.doesNotMatch(clean, /evil\.test/);
  assert.match(clean, /pagead2\.googlesyndication\.com/);
  assert.match(clean, /adsbygoogle/);
});

test("D58: plain text strips tags", () => {
  assert.equal(sanitizeCmsPlainText(`<img src=x onerror=alert(1)>Hi`), "Hi");
});

test("D58: JSON-LD escapes angle brackets", () => {
  const s = safeJsonLdString({ title: "</script><script>alert(1)</script>" });
  assert.doesNotMatch(s, /</);
  assert.match(s, /\\u003c/);
});

test("D58: site builder sections sanitize nested html", () => {
  const sections = [
    {
      type: "html",
      html: `<p>ok</p><script>bad()</script>`,
      settings: { html: `<img src=x onerror=alert(1)>` },
      children: [{ content: `<a href="javascript:1">z</a>` }],
    },
  ];
  const clean = sanitizeSiteBuilderSections(sections);
  assert.doesNotMatch(JSON.stringify(clean), /script|onerror|javascript:/i);
  assert.match(clean[0].html, /ok/);
});

test("D58: blog and site admin routes wire sanitizer", () => {
  const blog = fs.readFileSync(
    new URL("../src/routes/blogRoutes.js", import.meta.url),
    "utf8"
  );
  assert.match(blog, /sanitizeCmsHtmlServer/);
  assert.match(blog, /sanitizeAdSenseHtmlServer/);
  const site = fs.readFileSync(
    new URL("../src/routes/admin/adminSite.js", import.meta.url),
    "utf8"
  );
  assert.match(site, /sanitizeSiteBuilderSections/);
});
