/**
 * D67 — Static frontend security boundary checks.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

function read(...parts) {
  return fs.readFileSync(path.join(root, ...parts), "utf8");
}

test("D67: ProtectedRoute gates on auth; AdminProtectedRoute uses /me", () => {
  const user = read("src/components/ProtectedRoute.jsx");
  assert.match(user, /isAuthenticated/);
  assert.match(user, /Navigate/);

  const admin = read("src/components/AdminProtectedRoute.jsx");
  assert.match(admin, /\/api\/admin\/auth\/me/);
  assert.match(admin, /canAccessAdminPath/);
  assert.doesNotMatch(
    admin,
    /setAuthorized\(true\).*localStorage\.getItem\('adminToken'\)/
  );
});

test("D67: OAuthSuccess uses code exchange; no token query", () => {
  const src = read("src/pages/OAuthSuccess.jsx");
  assert.match(src, /oauth\/exchange/);
  assert.match(src, /get\('code'\)/);
  assert.doesNotMatch(src, /get\('token'\)/);
});

test("D67: CMS sinks sanitize before dangerouslySetInnerHTML", () => {
  const home = read("src/components/site/HomepageRenderer.jsx");
  assert.match(home, /sanitizeCmsHtml/);
  assert.match(home, /isSafeCmsUrl/);
  const blog = read("src/pages/BlogPost.jsx");
  assert.match(blog, /sanitizeCmsHtml|sanitizeAdSenseHtml/);
  const adminBlog = read("src/pages/admin/AdminBlog.jsx");
  assert.match(adminBlog, /sanitizeCmsHtml/);
});

test("D67: no eval / new Function in src", () => {
  const walk = (dir, out = []) => {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p, out);
      else if (/\.(js|jsx|ts|tsx)$/.test(name)) out.push(p);
    }
    return out;
  };
  const files = walk(path.join(root, "src"));
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    assert.doesNotMatch(src, /\beval\s*\(/);
    assert.doesNotMatch(src, /new\s+Function\s*\(/);
  }
});
