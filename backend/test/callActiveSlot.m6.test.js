/**
 * M6 unit / source-contract tests for per-user activeSlot protection.
 * Real Mongo concurrency lives in callActiveSlot.m6.integration.test.js (opt-in).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, mock, test } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CALL_SRC = join(__dirname, "../src/routes/callRoutes.js");
const LIFE_SRC = join(__dirname, "../src/utils/callLifecycle.js");
const MODEL_SRC = join(__dirname, "../src/models/Call.js");
const CTX_SRC = join(
  __dirname,
  "../../frontend/src/context/CallContext.jsx"
);

const mocks = [];
function track(m) {
  mocks.push(m);
  return m;
}
afterEach(() => {
  while (mocks.length) {
    try {
      mocks.pop().mock.restore();
    } catch {
      /* ignore */
    }
  }
});

test("M6 source: Call schema declares activeSlot + named unique indexes", () => {
  const src = readFileSync(MODEL_SRC, "utf8");
  assert.match(src, /activeSlot:\s*\{/);
  assert.match(src, /clientRequestId:\s*\{/);
  assert.match(src, /calls_user_activeSlot_unique/);
  assert.match(src, /calls_user_clientRequestId_unique/);
  assert.match(src, /partialFilterExpression:\s*\{\s*activeSlot:\s*true\s*\}/);
});

test("M6 source: POST uses createProtectedActiveCall; maps active_call_conflict to 409", () => {
  const src = readFileSync(CALL_SRC, "utf8");
  assert.match(src, /createProtectedActiveCall/);
  assert.match(src, /active_call_conflict/);
  assert.match(src, /Call already in progress/);
  assert.match(src, /client_request_conflict/);
  assert.match(src, /CLIENT_REQUEST_CONFLICT/);
  assert.match(src, /idempotentReplay/);
  assert.match(src, /clientRequestId/);
});

test("M6 source: clientRequestId index partial filter agrees across schema/lifecycle/migration", () => {
  const model = readFileSync(MODEL_SRC, "utf8");
  const life = readFileSync(LIFE_SRC, "utf8");
  const mig = readFileSync(
    join(__dirname, "../scripts/migrateCallActiveSlot.mjs"),
    "utf8"
  );
  const filterSnippet =
    /clientRequestId:\s*\{\s*\$exists:\s*true,\s*\$type:\s*["']string["'],\s*\$ne:\s*["']["']\s*\}/;
  assert.match(model, filterSnippet);
  assert.match(life, filterSnippet);
  assert.match(mig, filterSnippet);
  assert.match(life, /CLIENT_REQUEST_ID_PARTIAL_FILTER/);
  assert.match(life, /clientRequestPayloadMatches/);
});

test("M6 clientRequestPayloadMatches accepts identical dial; rejects destination/from mismatch", async () => {
  const life = await import("../src/utils/callLifecycle.js");
  const existing = {
    phoneNumber: "+15551110001",
    toNumber: "+15551110001",
    fromNumber: "+15552220002",
    direction: "outbound",
  };
  assert.equal(
    life.clientRequestPayloadMatches(existing, {
      phoneNumber: "+15551110001",
      toNumber: "+15551110001",
      fromNumber: "+15552220002",
      direction: "outbound",
    }),
    true
  );
  assert.equal(
    life.clientRequestPayloadMatches(existing, {
      phoneNumber: "+15553330003",
      toNumber: "+15553330003",
      fromNumber: "+15552220002",
      direction: "outbound",
    }),
    false
  );
  assert.equal(
    life.clientRequestPayloadMatches(existing, {
      phoneNumber: "+15551110001",
      fromNumber: "+15554440004",
      direction: "outbound",
    }),
    false
  );
});

test("M6 createProtectedActiveCall: conflicting clientRequestId payload is rejected", async () => {
  const Call = (await import("../src/models/Call.js")).default;
  const life = await import("../src/utils/callLifecycle.js");
  const userId = "507f1f77bcf86cd799439099";
  const prior = {
    _id: "call-prior",
    user: userId,
    clientRequestId: "req-conflict",
    phoneNumber: "+15551110001",
    toNumber: "+15551110001",
    fromNumber: "+15552220002",
    direction: "outbound",
    status: "initiated",
    activeSlot: true,
  };

  track(mock.method(Call, "updateMany", async () => ({ modifiedCount: 0 })));
  track(
    mock.method(Call, "findOne", () => ({
      exec: async () => prior,
    }))
  );
  let createCalls = 0;
  track(
    mock.method(Call, "create", async () => {
      createCalls += 1;
      throw new Error("should not create");
    })
  );

  const out = await life.createProtectedActiveCall({
    user: userId,
    phoneNumber: "+15553330003",
    toNumber: "+15553330003",
    fromNumber: "+15552220002",
    direction: "outbound",
    status: "initiated",
    clientRequestId: "req-conflict",
  });
  assert.equal(out.ok, false);
  assert.equal(out.reason, "client_request_conflict");
  assert.equal(createCalls, 0);
});

test("M6 source: applyCallTransition clears activeSlot on terminal", () => {
  const src = readFileSync(
    join(__dirname, "../src/services/callTransitionService.js"),
    "utf8"
  );
  assert.match(src, /isTerminalStatus\(to\)[\s\S]*activeSlot\s*=\s*false/);
});

test("M6 source: frontend dial re-entry + stable clientRequestId on retries", () => {
  const src = readFileSync(CTX_SRC, "utf8");
  assert.match(src, /makeCallInFlightRef/);
  assert.match(src, /makeCall re-entry blocked/);
  assert.match(src, /clientRequestId/);
  assert.match(src, /saveCallRecord\([\s\S]*clientRequestId/);
});

test("M6 isActiveSlotDuplicateKeyError distinguishes indexes", async () => {
  const life = await import("../src/utils/callLifecycle.js");
  assert.equal(
    life.isActiveSlotDuplicateKeyError({
      code: 11000,
      message: `E11000 duplicate key error collection: calls index: ${life.CALLS_USER_ACTIVE_SLOT_INDEX} dup key: { user: ObjectId('x') }`,
    }),
    true
  );
  assert.equal(
    life.isClientRequestIdDuplicateKeyError({
      code: 11000,
      message: `E11000 duplicate key error collection: calls index: ${life.CALLS_USER_CLIENT_REQUEST_ID_INDEX} dup key: { user: 1, clientRequestId: \"a\" }`,
    }),
    true
  );
  assert.equal(
    life.isActiveSlotDuplicateKeyError({
      code: 11000,
      message:
        "E11000 duplicate key error collection: calls index: calls_telnyxCallControlId_unique dup key: { telnyxCallControlId: \"cc\" }",
      keyPattern: { telnyxCallControlId: 1 },
    }),
    false
  );
  assert.equal(life.isActiveSlotDuplicateKeyError({ code: 112 }), false);
});

test("M6 createProtectedActiveCall: activeSlot conflict returns active_call_conflict", async () => {
  const Call = (await import("../src/models/Call.js")).default;
  const life = await import("../src/utils/callLifecycle.js");
  const userId = "507f1f77bcf86cd799439011";
  let findOneCalls = 0;

  track(
    mock.method(Call, "updateMany", async () => ({ modifiedCount: 0, matchedCount: 0 }))
  );
  track(
    mock.method(Call, "findOne", () => ({
      sort() {
        return this;
      },
      exec: async () => {
        findOneCalls += 1;
        // After create conflict, findRecentActiveCallForUser loads existing.
        return {
          _id: "existing",
          status: "initiated",
          user: userId,
          updatedAt: new Date(),
        };
      },
    }))
  );
  track(
    mock.method(Call, "create", async () => {
      const err = new Error(
        `E11000 duplicate key error collection: x index: ${life.CALLS_USER_ACTIVE_SLOT_INDEX} dup key: { user: 1 }`
      );
      err.code = 11000;
      err.keyPattern = { user: 1 };
      throw err;
    })
  );

  const out = await life.createProtectedActiveCall({
    user: userId,
    phoneNumber: "+15551234567",
    direction: "outbound",
    status: "initiated",
    source: "webrtc",
  });
  assert.equal(out.ok, false);
  assert.equal(out.reason, "active_call_conflict");
  assert.ok(findOneCalls >= 1);
});

test("M6 createProtectedActiveCall: idempotent replay skips second create", async () => {
  const Call = (await import("../src/models/Call.js")).default;
  const life = await import("../src/utils/callLifecycle.js");
  const userId = "507f1f77bcf86cd799439012";
  const existing = {
    _id: "call-replay-1",
    user: userId,
    clientRequestId: "req-1",
    phoneNumber: "+15551234567",
    toNumber: "+15551234567",
    fromNumber: "+15557654321",
    direction: "outbound",
    status: "initiated",
    activeSlot: true,
  };

  track(
    mock.method(Call, "updateMany", async () => ({ modifiedCount: 0 }))
  );
  track(
    mock.method(Call, "findOne", () => ({
      exec: async () => existing,
    }))
  );
  let createCalls = 0;
  track(
    mock.method(Call, "create", async () => {
      createCalls += 1;
      throw new Error("should not create");
    })
  );

  const out = await life.createProtectedActiveCall({
    user: userId,
    phoneNumber: "+15551234567",
    toNumber: "+15551234567",
    fromNumber: "+15557654321",
    direction: "outbound",
    status: "initiated",
    clientRequestId: "req-1",
  });
  assert.equal(out.ok, true);
  assert.equal(out.replay, true);
  assert.equal(String(out.call._id), "call-replay-1");
  assert.equal(createCalls, 0);
});

test("M6 releaseExpiredActiveSlotsForUser only touches aged activeSlot rows", async () => {
  const Call = (await import("../src/models/Call.js")).default;
  const life = await import("../src/utils/callLifecycle.js");
  let filterSeen = null;
  track(
    mock.method(Call, "updateMany", async (filter) => {
      filterSeen = filter;
      return { modifiedCount: 1, matchedCount: 1 };
    })
  );
  const now = new Date("2026-06-01T12:00:00.000Z");
  await life.releaseExpiredActiveSlotsForUser("507f1f77bcf86cd799439013", now);
  assert.equal(filterSeen.activeSlot, true);
  assert.ok(filterSeen.updatedAt.$lt instanceof Date);
  assert.equal(
    filterSeen.updatedAt.$lt.getTime(),
    now.getTime() - life.ACTIVE_CALL_MAX_AGE_MS
  );
});

test("M6 lifecycle source exports ensureCallActiveSlotIndexes", () => {
  const src = readFileSync(LIFE_SRC, "utf8");
  assert.match(src, /ensureCallActiveSlotIndexes/);
  assert.match(src, /releaseExpiredActiveSlotsForUser/);
  assert.match(src, /createProtectedActiveCall/);
});
