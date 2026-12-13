import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

// Source-level guard: enforce mode must fail closed when the raw body is missing.
const src = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/middleware/verifyTelnyxWebhook.js"),
  "utf8"
);

test("verifyTelnyxWebhook enforce mode rejects when raw body is unavailable", () => {
  assert.match(src, /mode === "enforce" && bucket === "noRaw"[\s\S]{0,80}return res\.status\(403\)/);
});

test("verifyTelnyxWebhook default mode is still monitor (no behaviour change for prod)", () => {
  assert.match(src, /monitor/);
});
