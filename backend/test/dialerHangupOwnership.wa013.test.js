/**
 * WA-013: dialer hangup must prove Call ownership for raw callControlId.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, "../src/routes/dialerRoutes.js");

describe("WA-013 dialer hangup ownership", () => {
  test("source: raw callControlId path requires owned Call lookup", () => {
    const src = readFileSync(SRC, "utf8");
    const start = src.indexOf('router.post("/hangup"');
    assert.ok(start >= 0);
    const block = src.slice(start, start + 3500);
    assert.match(block, /WA-013/);
    assert.match(block, /dialer_hangup_not_owned/);
    assert.match(block, /telnyxCallControlId:\s*callControlId/);
    assert.match(block, /user:\s*req\.userId/);
    // Must not POST Telnyx hangup without ownership resolution.
    assert.doesNotMatch(
      block,
      /api\.telnyx\.com\/v2\/calls\/\$\{encodeURIComponent\(callControlId\)\}/
    );
  });
});
