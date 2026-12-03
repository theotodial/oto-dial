/**
 * WA-010: affiliate resume must not force active without Stripe verification
 * when a Stripe subscription id is present.
 * AC-026: local-only (no Stripe id) grants may resume in Mongo; Stripe-linked
 * path still verifies remote status and clears pause_collection.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, "../src/routes/affiliateRoutes.js");

describe("WA-010 affiliate resume Stripe gate", () => {
  test("source: Stripe-linked resume verifies retrieve + spendable status", () => {
    const src = readFileSync(SRC, "utf8");
    const start = src.indexOf('router.post("/users/:userId/subscription/resume"');
    assert.ok(start >= 0);
    const block = src.slice(start, start + 4200);
    assert.match(block, /WA-010/);
    assert.match(block, /affiliate_resume_stripe_not_active/);
    assert.match(block, /subscriptions\.retrieve/);
    assert.match(block, /spendableRemote|past_due/);
    // Stripe-linked path must still retrieve before activating.
    assert.match(block, /stripeSubscriptionId/);
    assert.doesNotMatch(block, /markAffiliateReferralPaid/);
  });

  test("AC-026: pause syncs Stripe pause_collection when stripe id present", () => {
    const src = readFileSync(SRC, "utf8");
    const start = src.indexOf('router.post("/users/:userId/subscription/pause"');
    assert.ok(start >= 0);
    const block = src.slice(start, start + 2800);
    assert.match(block, /AC-026/);
    assert.match(block, /pause_collection/);
    assert.match(block, /affiliate_pause_stripe_failed/);
  });
});
