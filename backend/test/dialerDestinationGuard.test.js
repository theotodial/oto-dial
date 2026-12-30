
import test from "node:test";
import assert from "node:assert/strict";
import { checkDialerDestination } from "../src/utils/dialerDestinationPolicy.js";
import { inboundSegmentCount } from "../src/services/dialerInboundSmsService.js";

test("destination guard allows US/Canada and blocks Caribbean, premium and special codes", () => {
  for (const ok of ["+12125550100", "+14165550100", "+16045550100", "3105550100", "+19075550100", "+18085550100"]) {
    assert.equal(checkDialerDestination(ok).allowed, true, ok);
  }
  for (const bad of ["+18765550100", "+18095550100", "+12425550100", "+17875550100", "+14415550100", "+19005550100", "+12129765500", "+15005550100", "+448081570000"]) {
    assert.equal(checkDialerDestination(bad).allowed, false, bad);
  }
});

test("inbound segment count prefers carrier parts and counts MMS as at least one", () => {
  assert.equal(inboundSegmentCount({ text: "hi", carrierParts: 2 }), 2);
  assert.equal(inboundSegmentCount({ text: "a".repeat(161) }), 2);
  assert.equal(inboundSegmentCount({ text: "", mediaCount: 1, messageType: "MMS" }), 1);
});
