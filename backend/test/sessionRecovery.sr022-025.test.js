/**
 * SR-022…SR-025 — session/auth + Redis/worker recovery regression suite.
 * Source + behavioral contracts; no Atlas / live Stripe / live Telnyx.
 */
import assert from "node:assert/strict";
import { describe, test, mock, afterEach } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import {
  withEconomicCallLock,
} from "../src/services/economicSerializationService.js";
import { withCallWriteLock } from "../src/services/callWriteLockService.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = (...parts) => join(__dirname, ...parts);

describe("SR-022 SMS queued idempotency (never delete in-flight)", () => {
  test("source: queued existing returns 409 sms_send_in_flight (no deleteOne)", () => {
    const src = readFileSync(
      root("../src/services/smsOutboundService.js"),
      "utf8"
    );
    assert.match(src, /sms_send_in_flight/);
    assert.match(src, /SR-022/);
    assert.match(src, /never delete an in-flight queued row/);
    // Failed rows may still be deleted; queued path must return before deleteOne.
    const queuedBlock = src.slice(
      src.indexOf('existing?.status === "queued"'),
      src.indexOf('existing?.status === "failed"')
    );
    assert.match(queuedBlock, /sms_send_in_flight/);
    assert.doesNotMatch(queuedBlock, /deleteOne/);
  });
});

describe("SR-023 auth cache mode/features revalidation", () => {
  test("source: authenticateUser revalidates mode/features", () => {
    const src = readFileSync(
      root("../src/middleware/authenticateUser.js"),
      "utf8"
    );
    assert.match(src, /SR-023/);
    // PS-035 follow-up also revalidates authTokenVersion alongside mode/features.
    assert.match(src, /\.select\("status role mode features authTokenVersion"\)/);
    assert.match(src, /authority\.mode/);
    assert.match(src, /features: authority\.features/);
    assert.match(src, /authTokenVersion/);
  });

  test("source: plan entitlement apply invalidates userProfile cache", () => {
    const src = readFileSync(
      root("../src/services/userPlanEntitlementsService.js"),
      "utf8"
    );
    assert.match(src, /SR-023/);
    assert.match(src, /deleteCachedKey\(cacheKeys\.userProfile/);
  });
});

describe("SR-024 Redis lock fail-closed + compare-and-del", () => {
  afterEach(() => {
    mock.restoreAll();
  });

  test("source: economic + call write locks require allowMemoryFallback", () => {
    const econ = readFileSync(
      root("../src/services/economicSerializationService.js"),
      "utf8"
    );
    const call = readFileSync(
      root("../src/services/callWriteLockService.js"),
      "utf8"
    );
    assert.match(econ, /allowMemoryFallback === true/);
    assert.match(econ, /economic_lock_redis_unavailable/);
    assert.match(call, /allowMemoryFallback === true/);
    assert.match(call, /call_write_lock_redis_unavailable/);
    assert.match(econ, /redis\.call\("get", KEYS\[1\]\) == ARGV\[1\]/);
    assert.match(call, /redis\.call\("get", KEYS\[1\]\) == ARGV\[1\]/);
  });

  test("behavioral: withCallWriteLock fails closed without Redis/memory opt-in", async () => {
    const id = new mongoose.Types.ObjectId();
    const result = await withCallWriteLock(
      id,
      async () => "should-not-run",
      { leaseMs: 500, timeoutMs: 200, allowMemoryFallback: false }
    );
    assert.equal(result.ok, false);
    assert.equal(result.reason, "call_write_lock_redis_unavailable");
  });

  test("behavioral: withEconomicCallLock fails closed without Redis/memory opt-in", async () => {
    const id = new mongoose.Types.ObjectId();
    const result = await withEconomicCallLock(
      id,
      async () => "should-not-run",
      { leaseMs: 500, timeoutMs: 200, allowMemoryFallback: false }
    );
    assert.equal(result.ok, false);
    assert.equal(result.reason, "economic_lock_redis_unavailable");
  });

  test("behavioral: memory fallback serializes when explicitly enabled", async () => {
    const id = new mongoose.Types.ObjectId();
    let depth = 0;
    let maxDepth = 0;
    const opts = { leaseMs: 5000, timeoutMs: 8000, allowMemoryFallback: true };
    const slow = async () => {
      depth += 1;
      maxDepth = Math.max(maxDepth, depth);
      await new Promise((r) => setTimeout(r, 40));
      depth -= 1;
      return "a";
    };
    const fast = async () => {
      depth += 1;
      maxDepth = Math.max(maxDepth, depth);
      depth -= 1;
      return "b";
    };
    const [r1, r2] = await Promise.all([
      withCallWriteLock(id, slow, opts),
      withCallWriteLock(id, fast, opts),
    ]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.equal(maxDepth, 1);
  });
});

describe("SR-025 campaign send idempotency + queued≠sent", () => {
  test("source: campaign worker passes stable idempotencyKey", () => {
    const src = readFileSync(
      root("../src/services/campaignSendWorker.js"),
      "utf8"
    );
    assert.match(src, /SR-025/);
    assert.match(
      src,
      /idempotencyKey:\s*`campaign:\$\{String\(campaignId\)\}:\$\{String\(rec\._id\)\}`/
    );
  });

  test("source: queued result does not mark recipient sent", () => {
    const src = readFileSync(
      root("../src/services/campaignSendWorker.js"),
      "utf8"
    );
    assert.match(src, /result\.ok && result\.queued/);
    const queuedBranch = src.slice(
      src.indexOf("result.ok && result.queued"),
      src.indexOf("} else if (result.ok)")
    );
    assert.doesNotMatch(queuedBranch, /status:\s*"sent"/);
    assert.match(queuedBranch, /nextRetryAt/);
  });
});

describe("Auth architecture contracts (documented, not cutover)", () => {
  test("refresh tokens are not implemented", async () => {
    const { describeCurrentAuthArchitecture } = await import(
      "../src/services/authSessionArchitecture.js"
    );
    const arch = describeCurrentAuthArchitecture();
    assert.equal(arch.refreshTokens, false);
    assert.equal(arch.clientMode, "bearer_localstorage");
    assert.equal(arch.serverSideSessionStore, false);
  });
});
