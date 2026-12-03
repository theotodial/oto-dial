/**
 * H2 regression: voice webhook outer-catch acknowledgement and claim fencing.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const VOICE_SRC = join(__dirname, "../src/routes/webhooks/telnyxVoice.js");

test("H2: outer catch no longer returns fake answer/speak System error JSON", () => {
  const src = readFileSync(VOICE_SRC, "utf8");
  assert.equal(src.includes('command: "answer"'), false);
  assert.equal(src.includes('command: "speak"'), false);
  assert.equal(src.includes('"System error"'), false);
  assert.match(src, /failWebhookEventClaim/);
  assert.match(src, /completeWebhookEventClaim/);
  assert.match(src, /mode:\s*["']lease["']/);
  assert.equal(src.includes("Best-effort clear of a partial Redis"), false);
});

test("H2: failure before claim resolves to retryable 503", async () => {
  const { resolveVoiceWebhookFailureAck } = await import(
    pathToFileURL(VOICE_SRC).href
  );
  const ack = resolveVoiceWebhookFailureAck({ eventClaimed: false });
  assert.equal(ack.status, 503);
  assert.equal(ack.retryable, true);
  assert.equal(ack.recovery, "pre_claim_retry");
});

test("H2: durable retryable failure resolves to 503", async () => {
  const { resolveVoiceWebhookFailureAck } = await import(
    pathToFileURL(VOICE_SRC).href
  );
  const ack = resolveVoiceWebhookFailureAck({
    eventClaimed: true,
    failResult: { ok: true, retryEligible: true, status: "failed" },
  });
  assert.equal(ack.status, 503);
  assert.equal(ack.recovery, "failed_retryable");
});

test("H2: operator-review failure acks 200 without pretending Telnyx retry will help", async () => {
  const { resolveVoiceWebhookFailureAck } = await import(
    pathToFileURL(VOICE_SRC).href
  );
  const ack = resolveVoiceWebhookFailureAck({
    eventClaimed: true,
    failResult: {
      ok: true,
      retryEligible: false,
      requiresOperatorReview: true,
    },
  });
  assert.equal(ack.status, 200);
  assert.equal(ack.recovery, "failed_needs_operator_review");
});

test("H2: fail persist unavailable returns retryable 503 without claim deletion", async () => {
  const { resolveVoiceWebhookFailureAck } = await import(
    pathToFileURL(VOICE_SRC).href
  );
  const ack = resolveVoiceWebhookFailureAck({
    eventClaimed: true,
    failResult: { ok: false, reason: "mongo_fail_transition_failed" },
  });
  assert.equal(ack.status, 503);
  assert.equal(ack.recovery, "fail_persist_unavailable");
});

test("H2: completed duplicate path remains 200 (source contract)", () => {
  const src = readFileSync(VOICE_SRC, "utf8");
  assert.match(src, /claim\.reason === ["']completed["']/);
  assert.match(src, /return finishOk\(\)/);
});

test("H2: C4 recordUserTelecomSignal import remains present", () => {
  const src = readFileSync(VOICE_SRC, "utf8");
  assert.match(
    src,
    /import\s*\{\s*recordUserTelecomSignal\s*\}\s*from\s*["']\.\.\/\.\.\/services\/hotUserIsolationService\.js["']/
  );
});
