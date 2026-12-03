/**
 * WA-012: number search/purchase requires spendable subscription.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, "../src/routes/telnyxNumbers.js");

describe("WA-012 number purchase spend gate", () => {
  test("source: requireSpendableSubscription gates purchase paths", () => {
    const src = readFileSync(SRC, "utf8");
    assert.match(src, /WA-012/);
    assert.match(src, /function requireSpendableSubscription/);
    assert.match(src, /isSubscriptionCreditSpendable/);
    assert.equal(
      (src.match(/requireSpendableSubscription\(req, res\)/g) || []).length >= 3,
      true
    );
  });
});
