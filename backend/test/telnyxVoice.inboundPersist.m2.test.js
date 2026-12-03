/**
 * M2 corrective: inbound Call persistence failures must not complete webhook claims.
 * Mix of unit (mocked Call / claim APIs) and source-contract assertions.
 * Not a live multi-instance Mongo/Redis integration suite.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, mock, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const VOICE_SRC = join(__dirname, "../src/routes/webhooks/telnyxVoice.js");
const VOICE_HREF = pathToFileURL(VOICE_SRC).href;

const mocks = [];
function track(m) {
  mocks.push(m);
  return m;
}
afterEach(() => {
  while (mocks.length) {
    const m = mocks.pop();
    try {
      m.mock.restore();
    } catch {
      /* already restored */
    }
  }
});

test("M2 source: handleInboundCall no longer swallows Call upsert failures", () => {
  const src = readFileSync(VOICE_SRC, "utf8");
  assert.match(src, /upsertInboundCallRecord/);
  assert.match(src, /InboundCallPersistError/);
  assert.equal(
    /await Call\.findOneAndUpdate\([\s\S]*?\)\.catch\(async \(err\) => \{[\s\S]*?code === 11000[\s\S]*?\}[\s\S]*?catch \(error\) \{[\s\S]*?CALL RECORD CREATE FAILED/.test(
      src
    ),
    false,
    "must not swallow upsert failures then continue to finishOk"
  );
  assert.match(src, /otodialRetryable === true/);
  assert.match(src, /resolveVoiceWebhookCompleteAck/);
  assert.match(
    src,
    /complete claim failed[\s\S]*?resolveVoiceWebhookCompleteAck[\s\S]*?complete_threw/
  );
});

test("M2 A: non-duplicate upsert failure throws InboundCallPersistError (propagates)", async () => {
  const Call = (await import("../src/models/Call.js")).default;
  const voice = await import(VOICE_HREF);

  track(
    mock.method(Call, "findOneAndUpdate", async () => {
      const err = new Error("socket hang up");
      err.code = "ECONNRESET";
      throw err;
    })
  );

  await assert.rejects(
    () =>
      voice.upsertInboundCallRecord({
        callControlId: "cc-fail-1",
        resolvedUserId: "507f1f77bcf86cd799439011",
        from: "+15551110001",
        to: "+15552220002",
        providerEventAt: new Date("2026-01-01T00:00:00.000Z"),
      }),
    (err) => {
      assert.equal(err.name, "InboundCallPersistError");
      assert.equal(err.otodialRetryable, true);
      assert.equal(err.message, "inbound_call_upsert_failed");
      return true;
    }
  );
});

test("M2 B: duplicate-key succeeds only when existing Call identity matches", async () => {
  const Call = (await import("../src/models/Call.js")).default;
  const voice = await import(VOICE_HREF);
  const userId = "507f1f77bcf86cd799439011";
  const otherUser = "507f1f77bcf86cd799439099";

  track(
    mock.method(Call, "findOneAndUpdate", async () => {
      const err = new Error("E11000 duplicate key");
      err.code = 11000;
      throw err;
    })
  );

  // Same identity → success
  track(
    mock.method(Call, "findOne", () => ({
      select() {
        return this;
      },
      lean: async () => ({
        _id: "c1",
        telnyxCallControlId: "cc-dup-ok",
        user: userId,
        status: "ringing",
      }),
    }))
  );

  const ok = await voice.upsertInboundCallRecord({
    callControlId: "cc-dup-ok",
    resolvedUserId: userId,
    from: "+15551110001",
    to: "+15552220002",
    providerEventAt: new Date(),
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.duplicate, true);

  // Restore findOne for mismatch case
  mocks.pop().mock.restore();

  track(
    mock.method(Call, "findOne", () => ({
      select() {
        return this;
      },
      lean: async () => ({
        _id: "c2",
        telnyxCallControlId: "cc-dup-bad",
        user: otherUser,
        status: "ringing",
      }),
    }))
  );

  await assert.rejects(
    () =>
      voice.upsertInboundCallRecord({
        callControlId: "cc-dup-bad",
        resolvedUserId: userId,
        from: "+15551110001",
        to: "+15552220002",
        providerEventAt: new Date(),
      }),
    (err) => {
      assert.equal(err.name, "InboundCallIdentityConflictError");
      assert.equal(err.otodialNeedsOperatorReview, true);
      assert.equal(err.otodialRetryable, false);
      return true;
    }
  );
});

test("M2 B helpers: inboundCallMatchesDuplicateIdentity", async () => {
  const voice = await import(VOICE_HREF);
  assert.equal(
    voice.inboundCallMatchesDuplicateIdentity(
      { telnyxCallControlId: "cc1", user: "u1" },
      { callControlId: "cc1", resolvedUserId: "u1" }
    ),
    true
  );
  assert.equal(
    voice.inboundCallMatchesDuplicateIdentity(
      { telnyxCallControlId: "cc1", user: "u2" },
      { callControlId: "cc1", resolvedUserId: "u1" }
    ),
    false
  );
  assert.equal(
    voice.inboundCallMatchesDuplicateIdentity(
      { telnyxCallControlId: "cc1", user: null },
      { callControlId: "cc1", resolvedUserId: "u1" }
    ),
    true
  );
  assert.equal(
    voice.inboundCallMatchesDuplicateIdentity(null, {
      callControlId: "cc1",
      resolvedUserId: "u1",
    }),
    false
  );
});

test("M2 A/C contract: persist failure forces retryable failWebhookEventClaim path", () => {
  const src = readFileSync(VOICE_SRC, "utf8");
  assert.match(src, /forceRetryable/);
  assert.match(src, /forceReview/);
  assert.match(
    src,
    /forceReview \|\|[\s\S]*!forceRetryable && voiceFailureNeedsOperatorReview/
  );
  // finishOk must not run after thrown persist — await handleInboundCall then finishOk
  // only on success; thrown errors hit outer catch with failWebhookEventClaim.
  assert.match(
    src,
    /await handleInboundCall\(callPayload[\s\S]*?return finishOk\(\)/
  );
  assert.match(
    src,
    /failWebhookEventClaim\(\{[\s\S]*?claimToken,[\s\S]*?retryable: !needsReview/
  );
});

test("M2 C: retryable persist error classification + failure ack is 503", async () => {
  const voice = await import(VOICE_HREF);
  const persistErr = new voice.InboundCallPersistError("inbound_call_upsert_failed");
  assert.equal(persistErr.otodialRetryable, true);

  // Simulate outer-catch policy for this error class.
  const forceRetryable = persistErr.otodialRetryable === true;
  const forceReview = persistErr.otodialNeedsOperatorReview === true;
  const needsReview =
    forceReview || (!forceRetryable && true); /* call.initiated would be review */
  assert.equal(needsReview, false);

  const failResult = {
    ok: true,
    retryEligible: true,
    status: "failed",
    reason: "failed_retryable",
  };
  const ack = voice.resolveVoiceWebhookFailureAck({
    eventClaimed: true,
    failResult,
  });
  assert.equal(ack.status, 503);
  assert.equal(ack.recovery, "failed_retryable");
  assert.equal(ack.retryable, true);
});

test("M2 D: completeWebhookEventClaim failure must not ACK 200", async () => {
  const voice = await import(VOICE_HREF);

  const threw = voice.resolveVoiceWebhookCompleteAck({
    ok: false,
    reason: "complete_threw",
  });
  assert.equal(threw.status, 503);
  assert.equal(threw.retryable, true);

  const notOwner = voice.resolveVoiceWebhookCompleteAck({
    ok: false,
    reason: "not_processing_owner",
  });
  assert.equal(notOwner.status, 503);

  const ok = voice.resolveVoiceWebhookCompleteAck({
    ok: true,
    reason: "completed",
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.recovery, "completed");

  const already = voice.resolveVoiceWebhookCompleteAck({
    ok: true,
    reason: "already_completed",
  });
  assert.equal(already.status, 200);
});

test("M2 D durable recovery evidence (source + semantics): no reclaim worker; 503 + lease", () => {
  const src = readFileSync(VOICE_SRC, "utf8");
  assert.match(src, /no background reclaim worker/i);
  assert.match(src, /Telnyx 503 retry is the durable path/);
  // finishOk must consult complete result — not ignore it.
  assert.match(
    src,
    /completeResult = await completeWebhookEventClaim[\s\S]*resolveVoiceWebhookCompleteAck\(completeResult\)/
  );
  // Non-200 complete acks must be returned (not forced to 200).
  assert.match(
    src,
    /const ack = resolveVoiceWebhookCompleteAck\(completeResult\);[\s\S]*if \(ack\.status !== 200\)/
  );
  assert.match(
    src,
    /reason:\s*["']complete_threw["'][\s\S]*return res\.status\(ack\.status\)|return res\.sendStatus\(ack\.status\)/
  );
});

test("M2 E: ownership_lost on complete cannot false-success ACK; stale fail is fenced", async () => {
  const voice = await import(VOICE_HREF);
  const ack = voice.resolveVoiceWebhookCompleteAck({
    ok: false,
    reason: "ownership_lost",
    status: "processing",
  });
  assert.equal(ack.status, 503);
  assert.equal(ack.recovery, "ownership_lost");

  // Stale worker must not treat ownership_lost complete as 200.
  assert.notEqual(ack.status, 200);

  const failAck = voice.resolveVoiceWebhookFailureAck({
    eventClaimed: true,
    failResult: { ok: false, reason: "ownership_lost" },
  });
  assert.equal(failAck.status, 503);
  assert.equal(failAck.recovery, "ownership_lost");
});

test("M2 F: rejection side effects skipped when routing-error already recorded", async () => {
  const voice = await import(VOICE_HREF);
  assert.equal(
    voice.shouldSkipInboundRejectionSideEffects({
      status: "failed",
      failReason: "routing-error:no_owner",
      hangupCause: "routing-error",
    }),
    true
  );
  assert.equal(
    voice.shouldSkipInboundRejectionSideEffects({
      status: "ringing",
      failReason: null,
    }),
    false
  );

  const src = readFileSync(VOICE_SRC, "utf8");
  assert.match(src, /shouldSkipInboundRejectionSideEffects/);
  assert.match(
    src,
    /if \(!shouldSkipInboundRejectionSideEffects\(existing\)\)/
  );
});

test("M2 C simulated retry sequence: fail then succeed yields one call + completed claim semantics", async () => {
  /**
   * Mocked single-process sequence proving:
   * 1) upsert fails → persist error (claim would be failed_retryable)
   * 2) reclaim-eligible fail → second upsert succeeds
   * 3) complete succeeds
   * Does not hit live Mongo/Redis.
   */
  const Call = (await import("../src/models/Call.js")).default;
  const voice = await import(VOICE_HREF);
  const controlId = "cc-retry-seq-1";
  const userId = "507f1f77bcf86cd799439011";
  let upsertAttempts = 0;
  const calls = new Map();

  track(
    mock.method(Call, "findOneAndUpdate", async (filter, update) => {
      upsertAttempts += 1;
      if (upsertAttempts === 1) {
        const err = new Error("transient write conflict");
        err.code = 112; // non-duplicate
        throw err;
      }
      const ccid = filter.telnyxCallControlId;
      const inserted = {
        _id: "call-retry-1",
        telnyxCallControlId: ccid,
        user: update.$setOnInsert.user,
        status: update.$setOnInsert.status,
        lastProcessedEventAt: update.$setOnInsert.lastProcessedEventAt,
        direction: "inbound",
      };
      calls.set(ccid, inserted);
      return inserted;
    })
  );

  await assert.rejects(
    () =>
      voice.upsertInboundCallRecord({
        callControlId: controlId,
        resolvedUserId: userId,
        from: "+15551110001",
        to: "+15552220002",
        providerEventAt: new Date("2026-01-02T00:00:00.000Z"),
      }),
    (e) => e.name === "InboundCallPersistError"
  );
  assert.equal(calls.size, 0);

  // Simulated claim policy after persist failure:
  const failAck = voice.resolveVoiceWebhookFailureAck({
    eventClaimed: true,
    failResult: { ok: true, retryEligible: true },
  });
  assert.equal(failAck.status, 503);

  const second = await voice.upsertInboundCallRecord({
    callControlId: controlId,
    resolvedUserId: userId,
    from: "+15551110001",
    to: "+15552220002",
    providerEventAt: new Date("2026-01-02T00:00:00.000Z"),
  });
  assert.equal(second.ok, true);
  assert.equal(second.duplicate, false);
  assert.equal(calls.size, 1);

  const completeAck = voice.resolveVoiceWebhookCompleteAck({
    ok: true,
    reason: "completed",
  });
  assert.equal(completeAck.status, 200);
  assert.equal(upsertAttempts, 2);
});

test("M2 isMongoDuplicateKeyError distinguishes 11000 from other codes", async () => {
  const voice = await import(VOICE_HREF);
  assert.equal(voice.isMongoDuplicateKeyError({ code: 11000 }), true);
  assert.equal(voice.isMongoDuplicateKeyError({ code: 112 }), false);
  assert.equal(voice.isMongoDuplicateKeyError({ code: "ECONNRESET" }), false);
  assert.equal(voice.isMongoDuplicateKeyError(null), false);
});

test("M2 A: handleInboundCall propagates upsert failure (finishOk path unreachable)", async () => {
  const Call = (await import("../src/models/Call.js")).default;
  const PhoneNumber = (await import("../src/models/PhoneNumber.js")).default;
  const IsolationSecurityAlert = (
    await import("../src/models/IsolationSecurityAlert.js")
  ).default;
  const voice = await import(VOICE_HREF);

  track(
    mock.method(PhoneNumber, "find", () => ({
      select() {
        return this;
      },
      limit() {
        return this;
      },
      lean: async () => [],
    }))
  );
  track(
    mock.method(IsolationSecurityAlert, "findOneAndUpdate", async () => ({}))
  );
  track(
    mock.method(Call, "findOneAndUpdate", async () => {
      const err = new Error("primary stepped down");
      err.code = 189;
      throw err;
    })
  );

  let finishOkReached = false;
  await assert.rejects(
    async () => {
      await voice.handleInboundCall(
        {
          call_control_id: "cc-propagate-1",
          direction: "inbound",
          from: "+15551110001",
          to: "+15552220002",
        },
        { telnyxEventId: "evt-propagate-1", occurredAtMs: Date.parse("2026-01-03T00:00:00.000Z") }
      );
      finishOkReached = true;
    },
    (err) => {
      assert.equal(err.name, "InboundCallPersistError");
      assert.equal(err.otodialRetryable, true);
      return true;
    }
  );
  assert.equal(finishOkReached, false);
});
