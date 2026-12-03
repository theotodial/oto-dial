/**
 * TL-020: expired activeSlot release must terminalize non-terminal calls.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, "../src/utils/callLifecycle.js");

describe("TL-020 activeSlot expiry terminalize", () => {
  test("source: releaseExpiredActiveSlotsForUser terminalizes active statuses", () => {
    const src = readFileSync(SRC, "utf8");
    assert.match(src, /TL-020/);
    assert.match(src, /active_slot_expiry_terminalize/);
    assert.match(src, /active_slot_expired/);
    assert.match(src, /ACTIVE_CALL_STATUSES\.includes/);
    assert.doesNotMatch(
      src,
      /Release activeSlot on Calls outside the two-hour recency window without\s+forcing terminal status/
    );
  });
});
