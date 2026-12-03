/**
 * D51 — Affiliate OAuth exchange codes (no JWT in redirect).
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import {
  __resetAffiliateOAuthExchangeMemoryForTests,
  consumeAffiliateOAuthExchangeCode,
  mintAffiliateOAuthExchangeCode,
} from "../src/services/affiliateOAuthExchangeService.js";

before(() => {
  __resetAffiliateOAuthExchangeMemoryForTests();
});
after(() => {
  __resetAffiliateOAuthExchangeMemoryForTests();
});

test("D51: mint + consume once; replay fails", async () => {
  const minted = await mintAffiliateOAuthExchangeCode("jwt-affiliate-test-token");
  assert.equal(minted.ok, true);
  assert.ok(minted.code.length >= 16);

  const first = await consumeAffiliateOAuthExchangeCode(minted.code);
  assert.equal(first.ok, true);
  assert.equal(first.token, "jwt-affiliate-test-token");

  const replay = await consumeAffiliateOAuthExchangeCode(minted.code);
  assert.equal(replay.ok, false);
});

test("D51: invalid codes fail closed", async () => {
  const bad = await consumeAffiliateOAuthExchangeCode("short");
  assert.equal(bad.ok, false);
  const empty = await consumeAffiliateOAuthExchangeCode("");
  assert.equal(empty.ok, false);
});

test("D51: affiliate callback no longer embeds token= in source", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(
    new URL("../src/routes/affiliateAuth.js", import.meta.url),
    "utf8"
  );
  assert.match(src, /mintAffiliateOAuthExchangeCode/);
  assert.match(src, /oauth-success\?code=/);
  assert.doesNotMatch(src, /oauth-success\?token=/);
});
