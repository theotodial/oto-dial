/**
 * D48 — User login / forgot-password rate limiting.
 * Memory Redis mock only — no live Redis required.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import {
  USER_AUTH_ACCOUNT_LIMIT,
  USER_AUTH_IP_LIMIT,
  USER_FORGOT_ACCOUNT_LIMIT,
  __resetTestRedisClient,
  __setTestRedisClient,
  clearUserLoginAccountFailures,
  consumeForgotPasswordAccountSlot,
  consumeForgotPasswordIpSlot,
  consumeUserLoginIpSlot,
  hashUserAuthAccountKey,
  normalizeUserAuthEmail,
  peekUserLoginAccountFailures,
  recordUserLoginAccountFailure,
  resolveUserAuthClientIp,
  userAuthRateLimitedResponseBody,
  userAuthStoreUnavailableResponseBody,
} from "../src/services/userAuthRateLimitService.js";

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
  return {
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
    async eval(script, { keys, arguments: args }) {
      void script;
      const key = keys[0];
      const window = Number(args[0]);
      const limit = Number(args[1]);
      const count = await this.incr(key);
      if (count === 1) await this.expire(key, window);
      let ttl = await this.ttl(key);
      if (ttl < 0) {
        await this.expire(key, window);
        ttl = window;
      }
      return [count <= limit ? 1 : 0, count, ttl, ttl];
    },
  };
}

before(() => {
  process.env.USER_AUTH_RATE_LIMIT_HMAC_SECRET = "d48-test-hmac-secret";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "d48-jwt";
  __setTestRedisClient(createMemoryRedis());
});
after(() => {
  __resetTestRedisClient();
});

test("D48: normalize email + HMAC key stable", () => {
  assert.equal(normalizeUserAuthEmail("  A@B.Com "), "a@b.com");
  const a = hashUserAuthAccountKey("a@b.com");
  const b = hashUserAuthAccountKey("a@b.com");
  assert.equal(a, b);
  assert.notEqual(a, hashUserAuthAccountKey("c@d.com"));
});

test("D48: IP spoofing ignored when peer is not trusted proxy", () => {
  const req = {
    socket: { remoteAddress: "203.0.113.10" },
    headers: { "x-forwarded-for": "198.51.100.1", "x-real-ip": "198.51.100.1" },
    get(name) {
      return this.headers[String(name).toLowerCase()];
    },
  };
  assert.equal(resolveUserAuthClientIp(req), "203.0.113.10");
});

test("D48: trusted loopback peer may use X-Real-IP", () => {
  const req = {
    socket: { remoteAddress: "127.0.0.1" },
    headers: { "x-real-ip": "198.51.100.9" },
    get(name) {
      return this.headers[String(name).toLowerCase()];
    },
  };
  assert.equal(resolveUserAuthClientIp(req), "198.51.100.9");
});

test("D48: login IP limit eventually refuses", async () => {
  const ip = "203.0.113.50";
  let last = null;
  for (let i = 0; i < USER_AUTH_IP_LIMIT + 2; i += 1) {
    last = await consumeUserLoginIpSlot(ip);
    assert.equal(last.ok, true);
  }
  assert.equal(last.allowed, false);
});

test("D48: account failures then clear on success path", async () => {
  const email = "d48-user@example.com";
  for (let i = 0; i < USER_AUTH_ACCOUNT_LIMIT; i += 1) {
    const r = await recordUserLoginAccountFailure(email);
    assert.equal(r.ok, true);
  }
  const peek = await peekUserLoginAccountFailures(email);
  assert.equal(peek.allowed, false);
  await clearUserLoginAccountFailures(email);
  const after = await peekUserLoginAccountFailures(email);
  assert.equal(after.allowed, true);
  assert.equal(after.count, 0);
});

test("D48: forgot-password account slot limits flooding", async () => {
  const email = "d48-forgot@example.com";
  let last = null;
  for (let i = 0; i < USER_FORGOT_ACCOUNT_LIMIT + 1; i += 1) {
    last = await consumeForgotPasswordAccountSlot(email);
    assert.equal(last.ok, true);
  }
  assert.equal(last.allowed, false);
  const ip = await consumeForgotPasswordIpSlot("203.0.113.77");
  assert.equal(ip.ok, true);
});

test("D48: redis unavailable fails closed", async () => {
  __setTestRedisClient({ isOpen: false });
  const r = await consumeUserLoginIpSlot("1.2.3.4");
  assert.equal(r.ok, false);
  assert.equal(r.storeUnavailable, true);
  __setTestRedisClient(createMemoryRedis());
});

test("D48: response bodies do not enumerate accounts", () => {
  const body = userAuthRateLimitedResponseBody();
  assert.equal(body.success, false);
  assert.equal(body.code, "USER_AUTH_RATE_LIMITED");
  assert.ok(!/exist|found|invalid email/i.test(body.message));
  assert.equal(userAuthStoreUnavailableResponseBody().code, "USER_AUTH_TEMPORARILY_UNAVAILABLE");
});
