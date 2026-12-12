import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const src = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/routes/admin/adminAuth.js"),
  "utf8"
);

test("admin auth has no hardcoded primary password literal and reads env", () => {
  assert.doesNotMatch(src, /PRIMARY_ADMIN_PASSWORD\s*=\s*["'][^"']+["']/);
  assert.match(src, /process\.env\.PRIMARY_ADMIN_PASSWORD/);
});

test("admin login route is rate limited", () => {
  assert.match(src, /router\.post\("\/login",\s*adminLoginLimiter/);
});

test("primary login comparison is constant-time and cannot throw on length mismatch", () => {
  assert.match(src, /timingSafeEqual\(sha256\(a\), sha256\(b\)\)/);
});
