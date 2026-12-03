/**
 * WA-011: WebRTC token requires spendable subscription status.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, "../src/routes/webrtcRoutes.js");

describe("WA-011 WebRTC token spend gate", () => {
  test("source: /token checks isSubscriptionCreditSpendable", () => {
    const src = readFileSync(SRC, "utf8");
    const start = src.indexOf('router.get("/token"');
    assert.ok(start >= 0);
    const block = src.slice(start, start + 2200);
    assert.match(block, /WA-011/);
    assert.match(block, /isSubscriptionCreditSpendable/);
    assert.match(block, /subscription_not_spendable/);
  });
});
