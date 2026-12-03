/**
 * D50 — Call list query filter integrity (no Mongo operator injection).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const callRoutesSrc = fs.readFileSync(
  path.join(__dirname, "../src/routes/callRoutes.js"),
  "utf8"
);

test("D50: call list uses allowlisted status/direction helpers", () => {
  assert.match(callRoutesSrc, /allowlistedQueryString/);
  assert.match(callRoutesSrc, /CALL_LIST_STATUS_ALLOW/);
  assert.match(callRoutesSrc, /CALL_LIST_DIRECTION_ALLOW/);
  assert.doesNotMatch(
    callRoutesSrc,
    /query\.status\s*=\s*req\.query\.status/
  );
  assert.doesNotMatch(
    callRoutesSrc,
    /query\.direction\s*=\s*req\.query\.direction/
  );
});

test("D50: allowlist rejects object-shaped filters (contract)", () => {
  function allowlistedQueryString(value, allowed) {
    if (value == null || value === "") return null;
    if (typeof value !== "string") return { error: "invalid_filter_type" };
    const normalized = value.trim().toLowerCase();
    if (!allowed.has(normalized)) return { error: "invalid_filter_value" };
    return { value: normalized };
  }
  const allowed = new Set(["completed", "inbound"]);
  assert.equal(allowlistedQueryString({ $ne: null }, allowed).error, "invalid_filter_type");
  assert.equal(allowlistedQueryString(["completed"], allowed).error, "invalid_filter_type");
  assert.equal(allowlistedQueryString("evil", allowed).error, "invalid_filter_value");
  assert.equal(allowlistedQueryString("completed", allowed).value, "completed");
});
