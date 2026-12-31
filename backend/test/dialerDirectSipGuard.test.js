
import test from "node:test";
import assert from "node:assert/strict";
import { isDialerCredentialConnection } from "../src/services/outboundCallerIdGuard.js";
import { checkDialerDestination } from "../src/utils/dialerDestinationPolicy.js";
import { evaluateNanpDestination } from "../src/utils/nanpDestinationPolicy.js";

test("direct SIP credential connections are recognized (per-user and legacy shared)", () => {
  const env = { TELNYX_PER_USER_CREDENTIAL_CONNECTION_ID: "111", TELNYX_CONNECTION_ID: "222" };
  assert.equal(isDialerCredentialConnection("111", env), true);
  assert.equal(isDialerCredentialConnection("222", env), true);
  assert.equal(isDialerCredentialConnection("333", env), false);
  assert.equal(isDialerCredentialConnection("", env), false);
  assert.equal(isDialerCredentialConnection(null, {}), false);
});

test("destination guards block Caribbean +1, premium 900/976 and allow US/Canada incl. toll-free", () => {
  for (const ok of ["+12125550100", "+14165550100", "+18005550100", "+18335550100", "+19075550100", "+18085550100"]) {
    assert.equal(checkDialerDestination(ok).allowed, true, ok);
    assert.equal(evaluateNanpDestination(ok).ok, true, ok);
  }
  for (const bad of ["+18765550100", "+18095550100", "+19005550100", "+12129765500"]) {
    assert.equal(checkDialerDestination(bad).allowed, false, bad);
  }
});
