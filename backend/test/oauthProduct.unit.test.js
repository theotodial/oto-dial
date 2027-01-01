import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { normalizeOAuthProduct } from "../src/utils/oauthProduct.js";
import { buildOAuthState, parseOAuthState } from "../src/services/affiliateService.js";
import { sanitizeAcquisition } from "../src/utils/acquisition.js";

describe("product-aware OAuth state", () => {
  it("accepts only the two product ids", () => {
    assert.equal(normalizeOAuthProduct("otovoice"), "otovoice");
    assert.equal(normalizeOAuthProduct("OTODIAL"), "otodial");
    assert.equal(normalizeOAuthProduct("dialer"), "");
    assert.equal(normalizeOAuthProduct(""), "");
  });

  it("round-trips product through OAuth state", () => {
    const state = buildOAuthState({ affiliateCode: "ABC", product: "otovoice" });
    const parsed = parseOAuthState(state);
    assert.equal(parsed.product, "otovoice");
    assert.equal(parsed.affiliateCode, "ABC");
  });

  it("keeps first-touch fields when product intent is otovoice", () => {
    const out = sanitizeAcquisition({
      utm_source: "google",
      utm_medium: "cpc",
      utm_campaign: "voice",
      utm_term: "ai receptionist",
      referrer: "https://www.google.com/",
      landingPath: "/",
      productIntent: "otovoice",
      capturedAt: "2027-01-01T00:00:00.000Z",
    });
    assert.equal(out.productIntent, "otovoice");
    assert.equal(out.utm_term, "ai receptionist");
    assert.equal(out.landingPath, "/");
    assert.equal(out.referrer, "google.com");
  });
});
