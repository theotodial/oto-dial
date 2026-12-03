/**
 * D67 — Frontend CMS sanitizer unit tests (node --test; no heavy framework).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isSafeCmsUrl,
  sanitizeCmsHtml,
} from "../src/utils/sanitizeCmsHtml.js";

test("D67: strips script/handlers/javascript URLs (SSR fallback)", () => {
  const dirty =
    `<p>Hi</p><script>alert(1)</script><img src=x onerror=alert(1)>` +
    `<a href="javascript:alert(1)">x</a><a href="/ok">ok</a>`;
  const clean = sanitizeCmsHtml(dirty);
  assert.doesNotMatch(clean, /<script/i);
  assert.doesNotMatch(clean, /onerror/i);
  assert.doesNotMatch(clean, /javascript:/i);
  assert.match(clean, /\/ok/);
});

test("D67: isSafeCmsUrl rejects dangerous schemes", () => {
  assert.equal(isSafeCmsUrl("javascript:alert(1)"), false);
  assert.equal(isSafeCmsUrl("data:text/html,x"), false);
  assert.equal(isSafeCmsUrl("https://cdn.example/a.png"), true);
  assert.equal(isSafeCmsUrl("/uploads/a.png"), true);
  assert.equal(isSafeCmsUrl(""), false);
});
