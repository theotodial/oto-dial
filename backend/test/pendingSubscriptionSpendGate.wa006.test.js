/**
 * WA-006: pending_activation / incomplete must not expose spendable credits.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CREDIT_SPENDABLE_STATUSES,
  isSubscriptionCreditSpendable,
} from "../src/constants/subscriptionSpendability.js";
import requireActiveSubscription from "../src/middleware/requireActiveSubscription.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const STRIPE_SRC = join(
  __dirname,
  "../src/services/stripeSubscriptionService.js"
);
const CREDIT_SRC = join(__dirname, "../src/services/creditLedgerService.js");
const GUARD_SRC = join(__dirname, "../src/services/telecomCreditGuard.js");

describe("WA-006 pending subscription spend gate", () => {
  test("only active and past_due are spendable", () => {
    assert.deepEqual([...CREDIT_SPENDABLE_STATUSES], ["active", "past_due"]);
    assert.equal(isSubscriptionCreditSpendable("active"), true);
    assert.equal(isSubscriptionCreditSpendable("past_due"), true);
    assert.equal(isSubscriptionCreditSpendable("pending_activation"), false);
    assert.equal(isSubscriptionCreditSpendable("incomplete"), false);
    assert.equal(isSubscriptionCreditSpendable("cancelled"), false);
    assert.equal(isSubscriptionCreditSpendable(null), false);
  });

  test("requireActiveSubscription blocks pending_activation", () => {
    let statusCode = null;
    let body = null;
    const req = {
      subscription: { _id: "507f1f77bcf86cd799439011", status: "pending_activation" },
      userId: "507f1f77bcf86cd799439012",
      originalUrl: "/api/calls",
      path: "/api/calls",
      method: "POST",
    };
    const res = {
      status(code) {
        statusCode = code;
        return this;
      },
      json(payload) {
        body = payload;
        return this;
      },
    };
    let nextCalled = false;
    requireActiveSubscription(req, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(statusCode, 403);
    assert.equal(body?.code, "subscription_not_spendable");
  });

  test("requireActiveSubscription allows active", () => {
    const req = {
      subscription: { _id: "507f1f77bcf86cd799439011", status: "active" },
      userId: "507f1f77bcf86cd799439012",
      originalUrl: "/api/calls",
      path: "/api/calls",
      method: "POST",
    };
    const res = {
      status() {
        return this;
      },
      json() {
        return this;
      },
    };
    let nextCalled = false;
    requireActiveSubscription(req, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
  });

  test("source: pending checkout seeds zero wallet credits", () => {
    const src = readFileSync(STRIPE_SRC, "utf8");
    assert.match(src, /WA-006/);
    // Pending create must set remainingCredits: 0 (not plan monthlyCreditsLimit seed).
    assert.match(
      src,
      /status:\s*"pending_activation"[\s\S]{0,400}?remainingCredits:\s*0/
    );
    assert.match(
      src,
      /status:\s*"pending_activation"[\s\S]{0,450}?telecomCredits:\s*0/
    );
    // Deferred activation clears seed balances.
    assert.match(
      src,
      /invoice_required_for_credit_activation[\s\S]{0,800}?remainingCredits:\s*0/
    );
  });

  test("source: credit snapshot and dial guard gate on spendability", () => {
    const creditSrc = readFileSync(CREDIT_SRC, "utf8");
    const guardSrc = readFileSync(GUARD_SRC, "utf8");
    assert.match(creditSrc, /isSubscriptionCreditSpendable/);
    assert.match(creditSrc, /WA-006/);
    assert.match(guardSrc, /SUBSCRIPTION_NOT_SPENDABLE/);
    assert.match(guardSrc, /isSubscriptionCreditSpendable/);
  });
});
