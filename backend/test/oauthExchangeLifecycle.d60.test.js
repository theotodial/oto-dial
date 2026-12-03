/**
 * D60 — OAuth exchange lifecycle, atomic Redis consume, no JWT in URL.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import fs from "node:fs";
import { atomicRedisGetDelete } from "../src/services/oauthExchangeAtomicRedis.js";
import {
  __resetUserOAuthExchangeMemoryForTests,
  consumeUserOAuthExchangeCode,
  mintUserOAuthExchangeCode,
} from "../src/services/userOAuthExchangeService.js";
import {
  __resetAffiliateOAuthExchangeMemoryForTests,
  consumeAffiliateOAuthExchangeCode,
  mintAffiliateOAuthExchangeCode,
} from "../src/services/affiliateOAuthExchangeService.js";

before(() => {
  __resetUserOAuthExchangeMemoryForTests();
  __resetAffiliateOAuthExchangeMemoryForTests();
});
after(() => {
  __resetUserOAuthExchangeMemoryForTests();
  __resetAffiliateOAuthExchangeMemoryForTests();
});

test("D60: atomicRedisGetDelete prefers getDel", async () => {
  let deleted = false;
  const client = {
    async getDel(key) {
      assert.equal(key, "k");
      deleted = true;
      return "jwt";
    },
    async get() {
      throw new Error("should_not_get");
    },
    async del() {
      throw new Error("should_not_del");
    },
  };
  const v = await atomicRedisGetDelete(client, "k");
  assert.equal(v, "jwt");
  assert.equal(deleted, true);
});

test("D60: atomicRedisGetDelete uses Lua when getDel missing", async () => {
  const client = {
    async eval(script, opts) {
      assert.match(script, /GET/);
      assert.deepEqual(opts.keys, ["rk"]);
      return "tok";
    },
  };
  assert.equal(await atomicRedisGetDelete(client, "rk"), "tok");
});

test("D60: user exchange replay fails; concurrent memory only one winner", async () => {
  const minted = await mintUserOAuthExchangeCode("user-jwt");
  assert.equal(minted.ok, true);
  const results = await Promise.all([
    consumeUserOAuthExchangeCode(minted.code),
    consumeUserOAuthExchangeCode(minted.code),
  ]);
  assert.equal(results.filter((r) => r.ok).length, 1);
});

test("D60: affiliate exchange same guarantees", async () => {
  const minted = await mintAffiliateOAuthExchangeCode("aff-jwt");
  assert.equal(minted.ok, true);
  const first = await consumeAffiliateOAuthExchangeCode(minted.code);
  const second = await consumeAffiliateOAuthExchangeCode(minted.code);
  assert.equal(first.ok, true);
  assert.equal(second.ok, false);
});

test("D60: routes do not put JWT in oauth-success query", () => {
  const auth = fs.readFileSync(
    new URL("../src/routes/auth.js", import.meta.url),
    "utf8"
  );
  const aff = fs.readFileSync(
    new URL("../src/routes/affiliateAuth.js", import.meta.url),
    "utf8"
  );
  assert.match(auth, /oauth-success\?code=/);
  assert.doesNotMatch(auth, /oauth-success\?token=/);
  assert.match(aff, /oauth-success\?code=/);
  assert.doesNotMatch(aff, /oauth-success\?token=/);
  assert.match(auth, /atomicRedisGetDelete|consumeUserOAuthExchangeCode/);
  assert.match(aff, /consumeAffiliateOAuthExchangeCode/);
});

test("D60: exchange services use atomic Redis helper", () => {
  const user = fs.readFileSync(
    new URL("../src/services/userOAuthExchangeService.js", import.meta.url),
    "utf8"
  );
  const aff = fs.readFileSync(
    new URL("../src/services/affiliateOAuthExchangeService.js", import.meta.url),
    "utf8"
  );
  assert.match(user, /atomicRedisGetDelete/);
  assert.match(aff, /atomicRedisGetDelete/);
  assert.doesNotMatch(user, /await client\.get\(key\)[\s\S]*await client\.del\(key\)/);
  assert.doesNotMatch(aff, /await client\.get\(key\)[\s\S]*await client\.del\(key\)/);
});

test("D60: password-reset and email-verify tokens remain separate flows", () => {
  const auth = fs.readFileSync(
    new URL("../src/routes/auth.js", import.meta.url),
    "utf8"
  );
  assert.match(auth, /verify-email\?token=/);
  assert.match(auth, /reset_link.*\?token=/);
  // Those are hashed one-time tokens, not session JWTs in OAuth success.
  assert.match(auth, /sha256Hex|emailVerificationToken|passwordReset/);
});
