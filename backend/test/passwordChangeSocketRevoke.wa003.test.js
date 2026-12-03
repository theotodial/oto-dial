/**
 * WA-003: password rotation must invoke socket revocation helpers.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

test("WA-003 admin reset/generate password revoke sockets", () => {
  const src = readFileSync(
    join(__dirname, "../src/routes/admin/adminActions.js"),
    "utf8"
  );
  assert.match(src, /WA-003/);
  assert.match(src, /admin_password_reset/);
  assert.match(src, /admin_password_generated/);
  assert.match(src, /revokeUserSocketsForUser/);
  assert.match(src, /revokeAdminSocketsForUser/);
});

test("WA-003 user change-password revoke sockets", () => {
  const src = readFileSync(join(__dirname, "../src/routes/userRoutes.js"), "utf8");
  const start = src.indexOf('router.post("/change-password"');
  assert.ok(start >= 0);
  const block = src.slice(start, start + 1800);
  assert.match(block, /WA-003/);
  assert.match(block, /user_password_changed/);
  assert.match(block, /revokeUserSocketsForUser/);
});
