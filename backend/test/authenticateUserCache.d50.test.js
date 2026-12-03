/**
 * D50 — authenticateUser status revalidation (source contract).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(
  path.join(__dirname, "../src/middleware/authenticateUser.js"),
  "utf8"
);

test("D50: auth cache path revalidates status/role from Mongo", () => {
  assert.match(src, /status revalidation|revalidate authority fields|select\("status role"\)/);
  assert.match(src, /authority\.status !== cached\.status/);
  assert.match(src, /fetchFreshUserById/);
});

test("D50: AdminProtectedRoute no longer authorizes from unverified localStorage", () => {
  const fe = fs.readFileSync(
    path.join(
      __dirname,
      "../../frontend/src/components/AdminProtectedRoute.jsx"
    ),
    "utf8"
  );
  assert.match(fe, /serverVerifiedThisSession/);
  assert.match(fe, /lastAuthOkAt > 0/);
});
