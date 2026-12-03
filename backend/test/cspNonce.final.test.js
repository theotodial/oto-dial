import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildCspDirectivesWithNonce,
  CSP_DIRECTIVES_REPORT_ONLY,
  CSP_ENFORCEMENT_BLOCKED,
  resolveCspResponseHeader,
} from "../src/config/cspCandidate.js";

test("CSP enforcement remains blocked", () => {
  assert.equal(CSP_ENFORCEMENT_BLOCKED, true);
  const enforced = resolveCspResponseHeader({ enforceEnv: "1", nonce: "abc" });
  assert.equal(enforced.ok, false);
  assert.equal(enforced.reason, "csp_enforcement_blocked");
});

test("nonce is injected and can drop unsafe-inline", () => {
  const withUnsafe = buildCspDirectivesWithNonce(CSP_DIRECTIVES_REPORT_ONLY, {
    nonce: "n1",
    dropUnsafeInline: false,
  });
  assert.ok(withUnsafe["script-src"].includes("'nonce-n1'"));
  assert.ok(withUnsafe["script-src"].includes("'unsafe-inline'"));

  const strictish = buildCspDirectivesWithNonce(CSP_DIRECTIVES_REPORT_ONLY, {
    nonce: "n2",
    dropUnsafeInline: true,
  });
  assert.ok(strictish["script-src"].includes("'nonce-n2'"));
  assert.ok(!strictish["script-src"].includes("'unsafe-inline'"));
});
