import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const idx = fs.readFileSync(path.join(root, "index.js"), "utf8");
test("/api/test-email and /api/webhook-info require admin", () => {
  assert.match(idx, /app\.get\("\/api\/test-email",\s*authenticateUser,\s*requireAdmin/);
  assert.match(idx, /app\.get\("\/api\/webhook-info",\s*authenticateUser,\s*requireAdmin/);
});
test("adminAnalyticsTimeSeriesEnhanced imports PhoneNumber (was a ReferenceError crash)", () => {
  const s = fs.readFileSync(path.join(root, "src/routes/admin/adminAnalyticsTimeSeriesEnhanced.js"), "utf8");
  assert.match(s, /import PhoneNumber from "\.\.\/\.\.\/models\/PhoneNumber\.js"/);
});
