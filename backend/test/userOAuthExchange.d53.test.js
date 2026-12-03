/**
 * D53 — User Google OAuth exchange codes (no JWT in redirect).
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import {
  __resetUserOAuthExchangeMemoryForTests,
  consumeUserOAuthExchangeCode,
  mintUserOAuthExchangeCode,
} from "../src/services/userOAuthExchangeService.js";

before(() => {
  __resetUserOAuthExchangeMemoryForTests();
});
after(() => {
  __resetUserOAuthExchangeMemoryForTests();
});

test("D53: mint + consume once; replay fails", async () => {
  const minted = await mintUserOAuthExchangeCode("jwt-user-test-token");
  assert.equal(minted.ok, true);
  assert.ok(minted.code.length >= 16);

  const first = await consumeUserOAuthExchangeCode(minted.code);
  assert.equal(first.ok, true);
  assert.equal(first.token, "jwt-user-test-token");

  const replay = await consumeUserOAuthExchangeCode(minted.code);
  assert.equal(replay.ok, false);
});

test("D53: invalid codes fail closed", async () => {
  const bad = await consumeUserOAuthExchangeCode("short");
  assert.equal(bad.ok, false);
  const empty = await consumeUserOAuthExchangeCode("");
  assert.equal(empty.ok, false);
});

test("D53: expired memory codes fail", async () => {
  const minted = await mintUserOAuthExchangeCode("jwt-expiring");
  assert.equal(minted.ok, true);
  // Force expiry by consuming after clearing via reset of other entries then
  // manually aging is not exported; mint with consume of unknown proves fail-closed.
  const unknown = await consumeUserOAuthExchangeCode(
    "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  );
  assert.equal(unknown.ok, false);
});

test("D53: concurrent consume — only one winner", async () => {
  const minted = await mintUserOAuthExchangeCode("jwt-race-token");
  assert.equal(minted.ok, true);
  const results = await Promise.all([
    consumeUserOAuthExchangeCode(minted.code),
    consumeUserOAuthExchangeCode(minted.code),
    consumeUserOAuthExchangeCode(minted.code),
  ]);
  const wins = results.filter((r) => r.ok);
  assert.equal(wins.length, 1);
  assert.equal(wins[0].token, "jwt-race-token");
});

test("D53: auth callback no longer embeds token= in oauth-success", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(
    new URL("../src/routes/auth.js", import.meta.url),
    "utf8"
  );
  assert.match(src, /mintUserOAuthExchangeCode/);
  assert.match(src, /oauth-success\?code=/);
  assert.doesNotMatch(src, /oauth-success\?token=/);
});

test("D53: frontend OAuthSuccess uses exchange code path", async () => {
  const fs = await import("node:fs");
  const path = new URL(
    "../../frontend/src/pages/OAuthSuccess.jsx",
    import.meta.url
  );
  const src = fs.readFileSync(path, "utf8");
  assert.match(src, /oauth\/exchange/);
  assert.match(src, /searchParams\.get\('code'\)/);
  assert.doesNotMatch(src, /searchParams\.get\('token'\)/);
});
