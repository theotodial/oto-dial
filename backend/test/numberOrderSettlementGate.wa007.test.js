/**
 * WA-007: local number activation requires Telnyx order settlement success.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, "../src/routes/telnyxNumbers.js");

describe("WA-007 number order settlement gate", () => {
  test("source: pending/unknown settlement does not proceed to active upsert", () => {
    const src = readFileSync(SRC, "utf8");
    assert.match(src, /WA-007/);
    assert.match(src, /telnyx_number_order_pending/);
    assert.match(src, /orderSettlement\.state !== "success"/);
    // Must not only warn-and-continue on pending.
    assert.doesNotMatch(
      src,
      /if \(orderSettlement\.state === "pending"\) \{\s*provisioningWarnings\.push/
    );
  });

  test("source: waitForNumberOrderSettlement returns success/failure/pending/unknown", () => {
    const src = readFileSync(SRC, "utf8");
    assert.match(src, /state: "success"/);
    assert.match(src, /state: "failure"/);
    assert.match(src, /state: "pending"/);
    assert.match(src, /state: "unknown"/);
  });
});
