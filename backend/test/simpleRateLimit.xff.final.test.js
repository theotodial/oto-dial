/**
 * Final remediation — rate-limit keys must not be spoofable via raw XFF.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  createRateLimiter,
  defaultRateLimitKey,
} from "../src/middleware/simpleRateLimit.js";

describe("simpleRateLimit XFF hardening", () => {
  test("defaultRateLimitKey prefers req.ip over client X-Forwarded-For", () => {
    const key = defaultRateLimitKey({
      ip: "10.0.0.5",
      headers: { "x-forwarded-for": "1.2.3.4, 10.0.0.5" },
      socket: { remoteAddress: "127.0.0.1" },
    });
    assert.equal(key, "10.0.0.5");
  });

  test("spoofed X-Forwarded-For alone does not create a separate bucket", async () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 2 });
    const responses = [];

    function run(xff) {
      return new Promise((resolve) => {
        const req = {
          ip: "203.0.113.10",
          headers: xff ? { "x-forwarded-for": xff } : {},
          socket: { remoteAddress: "127.0.0.1" },
        };
        const res = {
          headers: {},
          setHeader(k, v) {
            this.headers[k] = v;
          },
          status(code) {
            this.statusCode = code;
            return this;
          },
          json(body) {
            this.body = body;
            responses.push({ statusCode: this.statusCode, body, xff });
            resolve();
            return this;
          },
        };
        limiter(req, res, () => {
          responses.push({ statusCode: 200, xff });
          resolve();
        });
      });
    }

    await run("8.8.8.8");
    await run("9.9.9.9");
    await run("1.1.1.1"); // third hit with same req.ip → 429

    assert.equal(responses[0].statusCode, 200);
    assert.equal(responses[1].statusCode, 200);
    assert.equal(responses[2].statusCode, 429);
  });
});
