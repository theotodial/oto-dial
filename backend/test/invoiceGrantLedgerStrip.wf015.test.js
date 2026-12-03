/**
 * WF-015: invoice activation strip goes through CreditLedger; reservations preserved.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import {
  applyInvoiceScopedSubscriptionCreditGrant,
} from "../src/services/stripeSubscriptionService.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, "../src/services/stripeSubscriptionService.js");

describe("WF-015 invoice grant ledger strip", () => {
  test("source: strip uses subscription_pregrant_strip; reservedCredits not cleared", () => {
    const src = readFileSync(SRC, "utf8");
    assert.match(src, /WF-015/);
    assert.match(src, /subscription_pregrant_strip/);
    assert.match(src, /substrip:/);
    assert.match(src, /never clear reservedCredits|do not (zero|clear) reservedCredits/i);
    assert.doesNotMatch(
      src,
      /target\.reservedCredits = 0;\s*await target\.save/
    );
  });

  test("strip + grant leaves reservedCredits intact", async () => {
    const target = {
      _id: new mongoose.Types.ObjectId("507f1f77bcf86cd7994390bb"),
      remainingCredits: 800,
      telecomCredits: 800,
      reservedCredits: 40,
      addons: { credits: 0, minutes: 0, sms: 0 },
      totalCreditsUsed: 0,
      lifetimeCreditsPurchased: 0,
      stripeSubscriptionId: "sub_x",
      async save() {
        return this;
      },
    };
    const calls = [];
    await applyInvoiceScopedSubscriptionCreditGrant({
      userId: "507f1f77bcf86cd7994390aa",
      target,
      planCredits: 1000,
      invoiceId: "in_wf015",
      isRenewal: false,
      billingApply: async (params) => {
        calls.push(params);
        target.remainingCredits =
          Number(target.remainingCredits || 0) + Number(params.amount);
        target.telecomCredits =
          Number(target.telecomCredits || 0) + Number(params.amount);
        return { ok: true, duplicate: false, ledger: { amount: params.amount } };
      },
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].type, "subscription_pregrant_strip");
    assert.equal(calls[0].amount, -800);
    assert.equal(calls[1].type, "subscription_credit_grant");
    assert.equal(calls[1].amount, 1000);
    assert.equal(Number(target.reservedCredits), 40);
    assert.equal(Number(target.remainingCredits), 1000);
  });
});
