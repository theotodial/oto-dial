/**
 * Final remediation — WebRTC token errors must not leak internals in production.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, "../src/routes/webrtcRoutes.js");

test("webrtc token catch gates detail behind non-production NODE_ENV", () => {
  const src = readFileSync(SRC, "utf8");
  assert.match(src, /NODE_ENV\s*!==\s*["']production["']/);
  assert.match(src, /body\.detail\s*=/);
  assert.ok(
    src.includes('error: "Failed to generate WebRTC credentials"'),
    "generic error retained"
  );
});
