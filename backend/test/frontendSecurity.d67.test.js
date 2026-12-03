/**
 * D67 — Cross-repo frontend security audit (static) + sanitizer authority.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";

test("D67: server CMS sanitizer remains authoritative import in blog routes", () => {
  const blog = fs.readFileSync(
    new URL("../src/routes/blogRoutes.js", import.meta.url),
    "utf8"
  );
  assert.match(blog, /sanitizeCmsHtmlServer/);
  const svc = fs.readFileSync(
    new URL("../src/services/cmsHtmlSanitizeService.js", import.meta.url),
    "utf8"
  );
  assert.match(svc, /sanitize-html/);
  assert.match(svc, /defense-in-depth|Client sanitizers/i);
});

test("D67: frontend package exposes test script without heavy framework", () => {
  const pkg = JSON.parse(
    fs.readFileSync(
      new URL("../../frontend/package.json", import.meta.url),
      "utf8"
    )
  );
  assert.match(pkg.scripts.test, /node --test/);
  assert.equal(pkg.devDependencies?.jest, undefined);
  assert.equal(pkg.devDependencies?.vitest, undefined);
});

test("D67: HomepageRenderer gates imageUrl with isSafeCmsUrl", () => {
  const src = fs.readFileSync(
    new URL("../../frontend/src/components/site/HomepageRenderer.jsx", import.meta.url),
    "utf8"
  );
  assert.match(src, /isSafeCmsUrl/);
  assert.match(src, /sanitizeCmsHtml/);
});
