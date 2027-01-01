import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { includedLinesForWallet, maxConcurrentLines, recentsEligible, acquireSlot, releaseSlot, PLAN_INCLUDED_LINES } from "../src/services/otovoice/billing/concurrency.js";
import { renderTemplate, isMobileE164 } from "../src/services/otovoice/followups/messaging.js";
import { isTransferTarget, transferEnabledFor } from "../src/services/otovoice/phone/telnyxPhone.js";
import { calendarProviderOf } from "../src/services/otovoice/followups/calendarBooking.js";

describe("OTO Voice concurrent lines", () => {
  it("maps plans to included lines and adds extras", () => {
    assert.equal(PLAN_INCLUDED_LINES.payg, 1);
    assert.equal(includedLinesForWallet({ plan: "none" }), 1);
    assert.equal(includedLinesForWallet({ plan: "starter", subscriptionStatus: "active" }), 3);
    assert.equal(includedLinesForWallet({ plan: "pro", subscriptionStatus: "active" }), 10);
    assert.equal(includedLinesForWallet({ plan: "elite", subscriptionStatus: "active" }), 25);
    assert.equal(maxConcurrentLines({ plan: "starter", subscriptionStatus: "active", extraConcurrentLines: 2 }), 5);
  });

  it("reserves and releases in-memory slots", () => {
    const uid = "user-conc-test";
    assert.equal(acquireSlot(uid, "c1", 1).ok, true);
    assert.equal(acquireSlot(uid, "c2", 1).ok, false);
    releaseSlot(uid, "c1");
    assert.equal(acquireSlot(uid, "c2", 1).ok, true);
    releaseSlot(uid, "c2");
  });
});

describe("OTO Voice recents gate", () => {
  it("allows Pro, Elite, or $100+ deposits", () => {
    assert.equal(recentsEligible({ plan: "pro", subscriptionStatus: "active" }), true);
    assert.equal(recentsEligible({ plan: "elite", subscriptionStatus: "active" }), true);
    assert.equal(recentsEligible({ plan: "starter", subscriptionStatus: "active", totalDepositedUsd: 100 }), true);
    assert.equal(recentsEligible({ plan: "starter", subscriptionStatus: "active", totalDepositedUsd: 40 }), false);
    assert.equal(recentsEligible({ plan: "none", totalDepositedUsd: 99.99 }), false);
  });
});

describe("OTO Voice transfer and follow-up helpers", () => {
  it("accepts US/Canada transfer numbers only (cost guard)", () => {
    assert.equal(isTransferTarget("+14155550123"), true);
    assert.equal(isTransferTarget("+442071838750"), false);
    assert.equal(isTransferTarget("+923001234567"), false);
    assert.equal(isTransferTarget("123"), false);
  });

  it("keeps transfer backward compatible when a number is saved", () => {
    assert.equal(transferEnabledFor({ transferNumber: "+14155550123" }), true);
    assert.equal(transferEnabledFor({ transferEnabled: true, transferNumber: "+14155550123" }), true);
    assert.equal(transferEnabledFor({ transferEnabled: false, transferNumber: "+14155550123" }), false);
  });

  it("renders SMS templates and detects calendar providers", () => {
    assert.equal(renderTemplate("Hi {{caller_name}}", { caller_name: "Ada" }), "Hi Ada");
    assert.equal(isMobileE164("+14155550123"), true);
    assert.equal(calendarProviderOf({ calendarProvider: "calcom" }), "calcom");
    assert.equal(calendarProviderOf({}), "none");
  });
});
