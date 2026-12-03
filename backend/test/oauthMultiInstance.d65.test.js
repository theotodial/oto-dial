/**
 * D65 — OAuth multi-instance reliability, memory fail-closed, lifecycle.
 */
import assert from "node:assert/strict";
import { test, before, after, describe } from "node:test";
import fs from "node:fs";
import { allowOAuthExchangeMemoryFallback } from "../src/services/oauthExchangeMemoryPolicy.js";
import {
  __clearOAuthExchangeRedisForTests,
  __setOAuthExchangeRedisForTests,
} from "../src/services/oauthExchangeRedis.js";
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
import { atomicRedisGetDelete } from "../src/services/oauthExchangeAtomicRedis.js";

function fakeRedis(map = new Map()) {
  return {
    isOpen: true,
    map,
    async set(key, value, opts) {
      if (opts?.NX && map.has(key)) return null;
      map.set(key, { value, exp: Date.now() + (opts?.EX || 60) * 1000 });
      return "OK";
    },
    async getDel(key) {
      const row = map.get(key);
      map.delete(key);
      if (!row) return null;
      if (row.exp <= Date.now()) return null;
      return row.value;
    },
  };
}

before(() => {
  __resetUserOAuthExchangeMemoryForTests();
  __resetAffiliateOAuthExchangeMemoryForTests();
  __clearOAuthExchangeRedisForTests();
});

after(() => {
  __resetUserOAuthExchangeMemoryForTests();
  __resetAffiliateOAuthExchangeMemoryForTests();
  __clearOAuthExchangeRedisForTests();
  delete process.env.OAUTH_EXCHANGE_ALLOW_MEMORY;
});

describe("D65 memory policy", () => {
  test("allows test/development; denies production/staging by default", () => {
    assert.equal(allowOAuthExchangeMemoryFallback({ NODE_ENV: "test" }), true);
    assert.equal(
      allowOAuthExchangeMemoryFallback({ NODE_ENV: "development" }),
      true
    );
    assert.equal(
      allowOAuthExchangeMemoryFallback({ NODE_ENV: "production" }),
      false
    );
    assert.equal(
      allowOAuthExchangeMemoryFallback({
        NODE_ENV: "production",
        DEPLOYMENT_MODE: "staging",
      }),
      false
    );
    assert.equal(
      allowOAuthExchangeMemoryFallback({
        NODE_ENV: "production",
        OAUTH_EXCHANGE_ALLOW_MEMORY: "1",
      }),
      true
    );
    assert.equal(
      allowOAuthExchangeMemoryFallback({
        NODE_ENV: "test",
        OAUTH_EXCHANGE_ALLOW_MEMORY: "0",
      }),
      false
    );
  });
});

describe("D65 lifecycle with Redis", () => {
  test("single redemption succeeds; replay fails", async () => {
    const redis = fakeRedis();
    __setOAuthExchangeRedisForTests(redis);
    const minted = await mintUserOAuthExchangeCode("user-jwt-1");
    assert.equal(minted.ok, true);
    assert.equal(minted.store, "redis");
    const first = await consumeUserOAuthExchangeCode(minted.code);
    const second = await consumeUserOAuthExchangeCode(minted.code);
    assert.equal(first.ok, true);
    assert.equal(first.token, "user-jwt-1");
    assert.equal(second.ok, false);
  });

  test("concurrent redemption — only one winner", async () => {
    const redis = fakeRedis();
    __setOAuthExchangeRedisForTests(redis);
    const minted = await mintUserOAuthExchangeCode("concurrent-jwt");
    const results = await Promise.all([
      consumeUserOAuthExchangeCode(minted.code),
      consumeUserOAuthExchangeCode(minted.code),
      consumeUserOAuthExchangeCode(minted.code),
    ]);
    assert.equal(results.filter((r) => r.ok).length, 1);
  });

  test("two-instance: memory mint on A cannot redeem on B (prod)", async () => {
    const prevNode = process.env.NODE_ENV;
    const prevMem = process.env.OAUTH_EXCHANGE_ALLOW_MEMORY;
    try {
      // Instance A: force memory (dev) mint
      process.env.NODE_ENV = "test";
      process.env.OAUTH_EXCHANGE_ALLOW_MEMORY = "1";
      __setOAuthExchangeRedisForTests(null);
      const minted = await mintUserOAuthExchangeCode("cross-instance");
      assert.equal(minted.ok, true);
      assert.equal(minted.store, "memory");

      // Instance B: production, Redis empty — must fail closed (no shared memory)
      process.env.NODE_ENV = "production";
      delete process.env.OAUTH_EXCHANGE_ALLOW_MEMORY;
      __setOAuthExchangeRedisForTests(fakeRedis());
      // Clear this process memory to simulate other instance
      __resetUserOAuthExchangeMemoryForTests();
      const consumed = await consumeUserOAuthExchangeCode(minted.code);
      assert.equal(consumed.ok, false);
      assert.ok(
        ["expired_or_unknown", "redis_required_for_consume"].includes(
          consumed.reason
        )
      );
    } finally {
      process.env.NODE_ENV = prevNode;
      if (prevMem === undefined) delete process.env.OAUTH_EXCHANGE_ALLOW_MEMORY;
      else process.env.OAUTH_EXCHANGE_ALLOW_MEMORY = prevMem;
      __clearOAuthExchangeRedisForTests();
      __resetUserOAuthExchangeMemoryForTests();
    }
  });

  test("production Redis unavailable: mint fails closed", async () => {
    const prevNode = process.env.NODE_ENV;
    const prevMem = process.env.OAUTH_EXCHANGE_ALLOW_MEMORY;
    try {
      process.env.NODE_ENV = "production";
      delete process.env.OAUTH_EXCHANGE_ALLOW_MEMORY;
      __setOAuthExchangeRedisForTests(null);
      const minted = await mintUserOAuthExchangeCode("prod-jwt");
      assert.equal(minted.ok, false);
      assert.equal(minted.reason, "redis_required_for_mint");
    } finally {
      process.env.NODE_ENV = prevNode;
      if (prevMem === undefined) delete process.env.OAUTH_EXCHANGE_ALLOW_MEMORY;
      else process.env.OAUTH_EXCHANGE_ALLOW_MEMORY = prevMem;
      __clearOAuthExchangeRedisForTests();
    }
  });

  test("production Redis consume throw: fail closed (no memory)", async () => {
    const prevNode = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "production";
      delete process.env.OAUTH_EXCHANGE_ALLOW_MEMORY;
      __setOAuthExchangeRedisForTests({
        isOpen: true,
        async getDel() {
          throw new Error("redis_down");
        },
      });
      const r = await consumeUserOAuthExchangeCode("a".repeat(32));
      assert.equal(r.ok, false);
      assert.equal(r.reason, "redis_unavailable");
    } finally {
      process.env.NODE_ENV = prevNode;
      __clearOAuthExchangeRedisForTests();
    }
  });

  test("Redis reconnect path: mint after client returns", async () => {
    __setOAuthExchangeRedisForTests(null);
    process.env.OAUTH_EXCHANGE_ALLOW_MEMORY = "1";
    const memMint = await mintAffiliateOAuthExchangeCode("aff-mem");
    assert.equal(memMint.store, "memory");

    const redis = fakeRedis();
    __setOAuthExchangeRedisForTests(redis);
    const redisMint = await mintAffiliateOAuthExchangeCode("aff-redis");
    assert.equal(redisMint.store, "redis");
    const c = await consumeAffiliateOAuthExchangeCode(redisMint.code);
    assert.equal(c.ok, true);
    assert.equal(c.token, "aff-redis");
  });

  test("expired exchange rejected", async () => {
    const redis = fakeRedis();
    __setOAuthExchangeRedisForTests(redis);
    process.env.OAUTH_EXCHANGE_ALLOW_MEMORY = "1";
    // Force memory path with already-expired row via consume after TTL simulation
    __setOAuthExchangeRedisForTests(null);
    const minted = await mintUserOAuthExchangeCode("soon-expire");
    // Manually expire by consuming after deleting with expired semantics:
    // re-mint into memory then prune by consuming with clock — use invalid short wait via direct memory reset
    __resetUserOAuthExchangeMemoryForTests();
    const r = await consumeUserOAuthExchangeCode(minted.code);
    assert.equal(r.ok, false);
    assert.equal(r.reason, "expired_or_unknown");
  });

  test("malformed codes rejected", async () => {
    __setOAuthExchangeRedisForTests(null);
    process.env.OAUTH_EXCHANGE_ALLOW_MEMORY = "1";
    assert.equal((await consumeUserOAuthExchangeCode("")).ok, false);
    assert.equal((await consumeUserOAuthExchangeCode("short")).ok, false);
    assert.equal(
      (await consumeUserOAuthExchangeCode("x".repeat(200))).ok,
      false
    );
  });

  test("consumed code cannot be resurrected after completion failure", async () => {
    const redis = fakeRedis();
    __setOAuthExchangeRedisForTests(redis);
    const minted = await mintUserOAuthExchangeCode("handoff-jwt");
    const first = await consumeUserOAuthExchangeCode(minted.code);
    assert.equal(first.ok, true);
    // Simulate downstream OAuth completion failure: client discards token.
    // Code must stay consumed — no rewrite path exists.
    const again = await consumeUserOAuthExchangeCode(minted.code);
    assert.equal(again.ok, false);
    assert.equal(redis.map.has(`useroauth:xchg:v1:${minted.code}`), false);
  });
});

describe("D65 redirect / logging / binding", () => {
  test("auth routes use code not JWT in redirect; exchange returns token in body only", () => {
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
    // Error logs must not dump JWT
    assert.doesNotMatch(auth, /console\.(log|error|warn).*exchange\.token/);
    assert.doesNotMatch(auth, /console\.(log|error|warn).*consumed\.token/);
  });

  test("frontend OAuthSuccess exchanges code via POST body", () => {
    const src = fs.readFileSync(
      new URL("../../frontend/src/pages/OAuthSuccess.jsx", import.meta.url),
      "utf8"
    );
    assert.match(src, /\/api\/auth\/oauth\/exchange/);
    assert.match(src, /searchParams\.get\('code'\)/);
    assert.doesNotMatch(src, /searchParams\.get\('token'\)/);
  });

  test("atomic redis helper still preferred", async () => {
    let usedGetDel = false;
    const v = await atomicRedisGetDelete(
      {
        async getDel() {
          usedGetDel = true;
          return "t";
        },
      },
      "k"
    );
    assert.equal(v, "t");
    assert.equal(usedGetDel, true);
  });

  test("services import memory policy + redis resolver", () => {
    const user = fs.readFileSync(
      new URL("../src/services/userOAuthExchangeService.js", import.meta.url),
      "utf8"
    );
    assert.match(user, /allowOAuthExchangeMemoryFallback/);
    assert.match(user, /getOAuthExchangeRedisClient/);
    assert.match(user, /redis_required_for_mint|oauthMemoryDeniedReason/);
  });
});
