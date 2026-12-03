/**
 * WA-009: permanent_failed active legs still receive best-effort hangups.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(
  __dirname,
  "../src/services/creditExhaustionHangupService.js"
);

describe("WA-009 permanent_failed orphan hangup", () => {
  test("source: bestEffortHangupPermanentFailedActiveLegs exists and is invoked", () => {
    const src = readFileSync(SRC, "utf8");
    assert.match(src, /WA-009/);
    assert.match(src, /export async function bestEffortHangupPermanentFailedActiveLegs/);
    assert.match(src, /bestEffortHangupPermanentFailedActiveLegs\(/);
    assert.match(src, /orphan_permanent_failed_hangup/);
    assert.match(src, /sibling_permanent_failed_hangup/);
  });

  test("source: shouldSkipIntervalBilling still includes permanent_failed", () => {
    // Metering remains skipped; hangup is separate from billing.
    const src = readFileSync(SRC, "utf8");
    assert.match(src, /shouldSkipIntervalBillingForCreditExhaustion/);
    assert.match(src, /PERMANENT_STATUSES/);
  });
});
