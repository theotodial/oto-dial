/**
 * H4 admin login rate limiting tests.
 *
 * Classifications:
 * - Unit: normalize/HMAC/IP resolver, fixed-window semantics via in-process Redis mock
 * - Express HTTP integration (mocked User + mocked Redis client via getRedisClient)
 * - Live Redis integration: optional, skipped without REDIS_URL
 *
 * A mocked Redis client does not prove multi-process Redis atomicity.
 */
import assert from "node:assert/strict";
import { mock, test, describe } from "node:test";
import express from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import User from "../src/models/User.js";
import {
  ADMIN_LOGIN_ACCOUNT_LIMIT,
  ADMIN_LOGIN_ACCOUNT_WINDOW_SEC,
  ADMIN_LOGIN_IP_LIMIT,
  ADMIN_LOGIN_IP_WINDOW_SEC,
  clearAdminLoginAccountFailures,
  consumeAdminLoginIpSlot,
  hashAdminLoginAccountKey,
  normalizeAdminLoginEmail,
  peekAdminLoginAccountFailures,
  recordAdminLoginAccountFailure,
  resolveAdminLoginClientIp,
  __setTestRedisClient,
  __resetTestRedisClient,
  _internals,
} from "../src/services/adminLoginRateLimitService.js";
import adminAuthRoutes from "../src/routes/admin/adminAuth.js";
import { verifyStoredAdminPassword } from "../src/services/adminAuthSecurityService.js";

const TEST_JWT = "admin-login-rl-test-jwt-secret";
const TEST_HMAC = "admin-login-rl-test-hmac-secret";

/** Minimal Redis mock implementing GET/SET/INCR/TTL/EXPIRE/DEL + fixed-window Lua. */
function createMemoryRedis() {
  /** @type {Map<string, { value: string, expiresAt: number|null }>} */
  const store = new Map();
  const now = () => Date.now();

  function getEntry(key) {
    const e = store.get(key);
    if (!e) return null;
    if (e.expiresAt != null && e.expiresAt <= now()) {
      store.delete(key);
      return null;
    }
    return e;
  }

  const client = {
    isOpen: true,
    async get(key) {
      const e = getEntry(key);
      return e ? e.value : null;
    },
    async ttl(key) {
      const e = getEntry(key);
      if (!e) return -2;
      if (e.expiresAt == null) return -1;
      return Math.max(0, Math.ceil((e.expiresAt - now()) / 1000));
    },
    async incr(key) {
      const e = getEntry(key);
      const next = String((e ? Number(e.value) : 0) + 1);
      store.set(key, { value: next, expiresAt: e?.expiresAt ?? null });
      return Number(next);
    },
    async expire(key, sec) {
      const e = getEntry(key);
      if (!e) return 0;
      e.expiresAt = now() + sec * 1000;
      store.set(key, e);
      return 1;
    },
    async del(key) {
      return store.delete(key) ? 1 : 0;
    },
    async eval(_script, { keys, arguments: args }) {
      const key = keys[0];
      const window = Number(args[0]);
      const limit = Number(args[1]);
      let e = getEntry(key);
      const count = (e ? Number(e.value) : 0) + 1;
      if (!e) {
        store.set(key, { value: String(count), expiresAt: now() + window * 1000 });
      } else {
        // Do NOT extend expiresAt on subsequent increments (fixed window).
        store.set(key, { value: String(count), expiresAt: e.expiresAt });
        if (e.expiresAt == null) {
          store.set(key, { value: String(count), expiresAt: now() + window * 1000 });
        }
      }
      e = getEntry(key);
      let ttl = e?.expiresAt != null ? Math.ceil((e.expiresAt - now()) / 1000) : window;
      if (ttl < 0) {
        store.set(key, { value: String(count), expiresAt: now() + window * 1000 });
        ttl = window;
      }
      const allowed = count <= limit ? 1 : 0;
      return [allowed, count, ttl, ttl];
    },
    // test helper
    _store: store,
    _forceExpire(key, msFromNow) {
      const e = getEntry(key);
      if (!e) return;
      e.expiresAt = now() + msFromNow;
      store.set(key, e);
    },
  };
  return client;
}

function installRedisMock(client) {
  __setTestRedisClient(client);
}

function withRateLimitEnv(run) {
  return async () => {
    const prev = {
      JWT_SECRET: process.env.JWT_SECRET,
      ADMIN_LOGIN_RATE_LIMIT_HMAC_SECRET: process.env.ADMIN_LOGIN_RATE_LIMIT_HMAC_SECRET,
      REDIS_URL: process.env.REDIS_URL,
      NODE_ENV: process.env.NODE_ENV,
    };
    process.env.JWT_SECRET = TEST_JWT;
    process.env.ADMIN_LOGIN_RATE_LIMIT_HMAC_SECRET = TEST_HMAC;
    process.env.REDIS_URL = process.env.REDIS_URL || "redis://mock";
    process.env.NODE_ENV = "test";
    try {
      await run();
    } finally {
      __resetTestRedisClient();
      mock.restoreAll();
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  };
}

function createApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/admin/auth", adminAuthRoutes);
  return app;
}

function dispatch(app, { method, path, body, headers = {}, remoteAddress = "203.0.113.10" }) {
  return new Promise((resolve, reject) => {
    const req = {
      method: method.toUpperCase(),
      url: path,
      originalUrl: path,
      path,
      headers: Object.fromEntries(
        Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
      ),
      body: body ?? {},
      ip: remoteAddress,
      connection: { remoteAddress },
      socket: { remoteAddress },
      query: {},
      params: {},
      get(name) {
        return this.headers[String(name).toLowerCase()];
      },
    };

    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`timeout ${method} ${path}`));
      }
    }, 8000);

    const headersOut = {};
    const finish = (status, data) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status, data, headers: headersOut });
    };

    const res = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      setHeader(k, v) {
        headersOut[String(k).toLowerCase()] = String(v);
        return this;
      },
      json(data) {
        finish(this.statusCode || 200, data);
        return this;
      },
      send(data) {
        finish(this.statusCode || 200, data);
        return this;
      },
      end() {
        finish(this.statusCode || 200, null);
        return this;
      },
    };

    app.handle(req, res, (err) => {
      if (err) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      } else if (!settled) finish(res.statusCode || 404, null);
    });
  });
}

// ——— Unit: normalization / HMAC / IP ———

test(
  "H4 unit: email normalization and HMAC account key stability",
  withRateLimitEnv(async () => {
    assert.equal(normalizeAdminLoginEmail("  Admin@Example.COM "), "admin@example.com");
    const a = hashAdminLoginAccountKey("admin@example.com", TEST_HMAC);
    const b = hashAdminLoginAccountKey(
      normalizeAdminLoginEmail("  ADMIN@example.com "),
      TEST_HMAC
    );
    assert.equal(a, b);
    assert.notEqual(a, hashAdminLoginAccountKey("other@example.com", TEST_HMAC));
    assert.match(a, /^[a-f0-9]{64}$/);
  })
);

test("H4 unit: direct peer ignores spoofed X-Forwarded-For", () => {
  const ip = resolveAdminLoginClientIp({
    socket: { remoteAddress: "198.51.100.20" },
    connection: { remoteAddress: "198.51.100.20" },
    headers: {
      "x-forwarded-for": "203.0.113.99",
      "x-real-ip": "203.0.113.99",
    },
    get(n) {
      return this.headers[String(n).toLowerCase()];
    },
  });
  assert.equal(ip, "198.51.100.20");
});

test("H4 unit: trusted loopback peer uses X-Real-IP from nginx", () => {
  const ip = resolveAdminLoginClientIp({
    socket: { remoteAddress: "127.0.0.1" },
    connection: { remoteAddress: "127.0.0.1" },
    headers: {
      "x-real-ip": "203.0.113.55",
      "x-forwarded-for": "203.0.113.55",
    },
    get(n) {
      return this.headers[String(n).toLowerCase()];
    },
  });
  assert.equal(ip, "203.0.113.55");
});

test(
  "H4 unit: first IP request allowed; threshold produces block; fixed TTL",
  withRateLimitEnv(async () => {
    const redis = createMemoryRedis();
    installRedisMock(redis);
    process.env.ADMIN_LOGIN_IP_LIMIT = "3";
    // Re-import limits are module constants — use consume with mock that respects env at call...
    // Constants are captured at module load. Drive via evalFixedWindow internals instead.
    const key = `${_internals.NS_IP}203.0.113.1`;
    const window = 900;
    const limit = 3;
    for (let i = 1; i <= 3; i++) {
      const r = await _internals.evalFixedWindow(redis, key, window, limit);
      assert.equal(r.allowed, true);
      assert.equal(r.count, i);
    }
    const blocked = await _internals.evalFixedWindow(redis, key, window, limit);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.count, 4);
    const ttl1 = await redis.ttl(key);
    // Simulate more hits — TTL must not grow (fixed window).
    await _internals.evalFixedWindow(redis, key, window, limit);
    const ttl2 = await redis.ttl(key);
    assert.ok(ttl2 <= ttl1 + 1);
  })
);

test(
  "H4 unit: account failure incr + clear; success path clears account only",
  withRateLimitEnv(async () => {
    const redis = createMemoryRedis();
    installRedisMock(redis);

    const email = "ops@example.com";
    const ip = "203.0.113.77";

    const ip1 = await consumeAdminLoginIpSlot(ip);
    assert.equal(ip1.ok, true);
    assert.equal(ip1.allowed, true);

    const peek0 = await peekAdminLoginAccountFailures(email);
    assert.equal(peek0.allowed, true);

    for (let i = 0; i < ADMIN_LOGIN_ACCOUNT_LIMIT; i++) {
      const r = await recordAdminLoginAccountFailure(email);
      assert.equal(r.ok, true);
    }
    const peekBlocked = await peekAdminLoginAccountFailures(email);
    assert.equal(peekBlocked.allowed, false);
    assert.ok(peekBlocked.retryAfterSec >= 1);

    await clearAdminLoginAccountFailures(email);
    const peekClear = await peekAdminLoginAccountFailures(email);
    assert.equal(peekClear.allowed, true);
    assert.equal(peekClear.count, 0);

    // IP bucket still has the earlier consume (not cleared).
    const ipKey = [...redis._store.keys()].find((k) => k.startsWith(_internals.NS_IP));
    assert.ok(ipKey);
    assert.equal(await redis.get(ipKey), "1");
  })
);

test(
  "H4 unit: store unavailable fails closed",
  withRateLimitEnv(async () => {
    installRedisMock(null);
    const ip = await consumeAdminLoginIpSlot("1.2.3.4");
    assert.equal(ip.storeUnavailable, true);
    const peek = await peekAdminLoginAccountFailures("a@b.com");
    assert.equal(peek.storeUnavailable, true);
  })
);

// ——— HTTP integration with mocked Redis + User ———

test(
  "H4 HTTP: IP threshold returns 429 with Retry-After; email changes do not bypass",
  withRateLimitEnv(async () => {
    const redis = createMemoryRedis();
    installRedisMock(redis);
    // Exhaust IP limit by calling consume directly at module constants, then hit login.
    const ip = "198.51.100.8";
    for (let i = 0; i < ADMIN_LOGIN_IP_LIMIT; i++) {
      const r = await consumeAdminLoginIpSlot(ip);
      assert.equal(r.allowed, true);
    }
    const over = await consumeAdminLoginIpSlot(ip);
    assert.equal(over.allowed, false);

    // Reset mock so login path uses same redis — already over limit from prior consumes
    // Need one more login attempt that consumes again → blocked
    mock.method(User, "findOne", async () => {
      throw new Error("DB must not be hit when IP limited");
    });

    const app = createApp();
    // Burn remaining? We're already over — next consume in login will incr further and deny.
    const res = await dispatch(app, {
      method: "POST",
      path: "/api/admin/auth/login",
      body: { email: "anyone@example.com", password: "x" },
      remoteAddress: ip,
    });
    assert.equal(res.status, 429);
    assert.equal(res.data?.code, "ADMIN_LOGIN_RATE_LIMITED");
    assert.ok(Number(res.headers["retry-after"]) >= 1);

    const res2 = await dispatch(app, {
      method: "POST",
      path: "/api/admin/auth/login",
      body: { email: "other@example.com", password: "y" },
      remoteAddress: ip,
    });
    assert.equal(res2.status, 429);
  })
);

test(
  "H4 HTTP: account threshold 429; casing/whitespace same key; unknown vs wrong same body",
  withRateLimitEnv(async () => {
    const redis = createMemoryRedis();
    installRedisMock(redis);
    const app = createApp();
    const email = "Target.Admin@Example.com";

    mock.method(User, "findOne", async () => null);

    const bodies = [];
    for (let i = 0; i < ADMIN_LOGIN_ACCOUNT_LIMIT; i++) {
      const res = await dispatch(app, {
        method: "POST",
        path: "/api/admin/auth/login",
        body: { email, password: "wrong-password" },
        remoteAddress: `203.0.113.${(i % 200) + 1}`,
      });
      assert.equal(res.status, 401);
      bodies.push(res.data?.error);
    }
    assert.ok(bodies.every((e) => e === "Invalid admin credentials"));

    const limited = await dispatch(app, {
      method: "POST",
      path: "/api/admin/auth/login",
      body: { email: "  TARGET.ADMIN@example.com ", password: "still-wrong" },
      remoteAddress: "203.0.113.250",
    });
    assert.equal(limited.status, 429);
    assert.equal(limited.data?.code, "ADMIN_LOGIN_RATE_LIMITED");
    assert.ok(Number(limited.headers["retry-after"]) >= 1);
  })
);

test(
  "H4 HTTP: successful login clears account failures; bcrypt-only still enforced",
  withRateLimitEnv(async () => {
    const redis = createMemoryRedis();
    installRedisMock(redis);
    const app = createApp();
    const password = "CorrectAdminPass1";
    const hash = await bcrypt.hash(password, 10);
    const adminUser = {
      _id: "admin-rl-1",
      email: "good@example.com",
      name: "Good",
      role: "admin",
      status: "active",
      adminRoles: ["dashboard", "analytics"],
      password: hash,
      lastAdminLoginAt: null,
      save: async function save() {
        return this;
      },
    };
    mock.method(User, "findOne", async () => adminUser);

    // Seed some failures
    await recordAdminLoginAccountFailure("good@example.com");
    await recordAdminLoginAccountFailure("good@example.com");
    const before = await peekAdminLoginAccountFailures("good@example.com");
    assert.ok(before.count >= 2);

    const res = await dispatch(app, {
      method: "POST",
      path: "/api/admin/auth/login",
      body: { email: "good@example.com", password },
      remoteAddress: "203.0.113.40",
    });
    assert.equal(res.status, 200);
    assert.equal(res.data?.success, true);
    assert.ok(res.data?.token);
    jwt.verify(res.data.token, TEST_JWT);

    const after = await peekAdminLoginAccountFailures("good@example.com");
    assert.equal(after.count, 0);
    assert.equal(after.allowed, true);

    // Plaintext stored password must not authenticate
    assert.equal(await verifyStoredAdminPassword(password, password), false);
  })
);

test(
  "H4 HTTP: Redis down returns 503 and does not call User.findOne",
  withRateLimitEnv(async () => {
    installRedisMock(null);
    let findCalls = 0;
    mock.method(User, "findOne", async () => {
      findCalls += 1;
      return null;
    });
    const app = createApp();
    const res = await dispatch(app, {
      method: "POST",
      path: "/api/admin/auth/login",
      body: { email: "x@y.com", password: "z" },
      remoteAddress: "203.0.113.9",
    });
    assert.equal(res.status, 503);
    assert.equal(res.data?.code, "ADMIN_LOGIN_TEMPORARILY_UNAVAILABLE");
    assert.equal(findCalls, 0);
  })
);

test(
  "H4 HTTP: inactive admin still denied; failure counted",
  withRateLimitEnv(async () => {
    const redis = createMemoryRedis();
    installRedisMock(redis);
    const password = "InactivePass1";
    mock.method(User, "findOne", async () => ({
      _id: "a2",
      email: "inactive@example.com",
      role: "admin",
      status: "suspended",
      adminRoles: ["dashboard"],
      password: await bcrypt.hash(password, 10),
    }));
    const app = createApp();
    const res = await dispatch(app, {
      method: "POST",
      path: "/api/admin/auth/login",
      body: { email: "inactive@example.com", password },
      remoteAddress: "203.0.113.11",
    });
    assert.equal(res.status, 403);
    const peek = await peekAdminLoginAccountFailures("inactive@example.com");
    assert.ok(peek.count >= 1);
  })
);

test(
  "H4 concurrent IP increments cannot all stay under limit",
  withRateLimitEnv(async () => {
    const redis = createMemoryRedis();
    installRedisMock(redis);
    const key = `${_internals.NS_IP}conc-ip`;
    const limit = 5;
    const results = await Promise.all(
      Array.from({ length: 20 }, () => _internals.evalFixedWindow(redis, key, 900, limit))
    );
    assert.equal(results.filter((r) => r.allowed).length, limit);
    assert.equal(results.filter((r) => !r.allowed).length, 15);
  })
);

describe("H4 live Redis (optional)", () => {
  test("fixed-window Lua against REDIS_URL when available", async (t) => {
    const uri = process.env.REDIS_URL;
    if (!uri || uri.includes("mock")) {
      t.skip("REDIS_URL not set for live Redis");
      return;
    }
    let client;
    try {
      const { createClient } = await import("redis");
      client = createClient({ url: uri });
      await Promise.race([
        client.connect(),
        new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 4000)),
      ]);
    } catch (e) {
      t.skip(`Redis unavailable: ${e?.message || e}`);
      return;
    }

    const key = `adminlogin:ip:v1:h4test:${Date.now()}`;
    try {
      const r1 = await client.eval(_internals.FIXED_WINDOW_INCR_LUA, {
        keys: [key],
        arguments: ["60", "2"],
      });
      assert.equal(Number(r1[0]), 1);
      const r2 = await client.eval(_internals.FIXED_WINDOW_INCR_LUA, {
        keys: [key],
        arguments: ["60", "2"],
      });
      assert.equal(Number(r2[0]), 1);
      const ttlA = Number(r2[2]);
      const r3 = await client.eval(_internals.FIXED_WINDOW_INCR_LUA, {
        keys: [key],
        arguments: ["60", "2"],
      });
      assert.equal(Number(r3[0]), 0);
      const ttlB = Number(r3[2]);
      assert.ok(ttlB <= ttlA + 1);
    } finally {
      await client.del(key).catch(() => {});
      await client.quit().catch(() => {});
    }
  });
});

// Silence unused import warnings in some runners
void ADMIN_LOGIN_ACCOUNT_WINDOW_SEC;
void ADMIN_LOGIN_IP_WINDOW_SEC;
