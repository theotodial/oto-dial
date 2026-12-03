/**
 * M5 final verification — inbound call.initiated must claim before ACK.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const VOICE_SRC = join(__dirname, "../src/routes/webhooks/telnyxVoice.js");

test("M5 inbound call.initiated does not ACK 200 before shared claim path", () => {
  const src = readFileSync(VOICE_SRC, "utf8");
  // Old defect: early inbound return before claimWebhookEvent.
  assert.equal(
    /if \(eventType === ["']call\.initiated["']\) \{[\s\S]*?isInbound[\s\S]*?handleInboundCall[\s\S]*?return res\.sendStatus\(200\);[\s\S]*?\}[\s\S]*?claimWebhookEvent/.test(
      src
    ),
    false,
    "must not handle inbound + sendStatus(200) before claimWebhookEvent"
  );
  const claimIdx = src.indexOf("claimWebhookEvent({");
  const inboundHandlerIdx = src.indexOf("await handleInboundCall(callPayload");
  assert.ok(claimIdx > 0, "claimWebhookEvent present");
  assert.ok(inboundHandlerIdx > claimIdx, "handleInboundCall after claim");
  assert.match(src, /occurredAtMs/);
  assert.match(src, /failWebhookEventClaim/);
});

test("M5 hangup non-terminal failure uses failWebhookEventClaim not finishOk", () => {
  const src = readFileSync(VOICE_SRC, "utf8");
  assert.match(src, /provider_hangup_transition_failed|hangup_transition_failed/);
  assert.match(src, /stillNonTerminal/);
  assert.match(src, /failWebhookEventClaim\(\{[\s\S]*?hangup_transition_failed/);
});

test("M5 inbound upsert seeds provider ordering from occurred_at on insert only", () => {
  const src = readFileSync(VOICE_SRC, "utf8");
  assert.match(src, /providerEventAt/);
  // Ordering fields live on insert-only payload (setOnInsertBase → $setOnInsert).
  assert.match(
    src,
    /setOnInsertBase\s*=\s*\{[\s\S]*lastProcessedEventAt:\s*eventAt[\s\S]*lastEventType:\s*["']call\.initiated["']/
  );
  assert.match(src, /\$setOnInsert:[\s\S]*\.\.\.setOnInsertBase/);
  // Must not $set lastProcessedEventAt on every upsert (overwrite risk).
  const setBlocks = src.match(/\$set:\s*\{[^}]+\}/g) || [];
  const orderingOverwrite = setBlocks.some(
    (b) =>
      b.includes("lastProcessedEventAt") &&
      !b.includes("$setOnInsert") &&
      b.includes("fromNumber")
  );
  assert.equal(orderingOverwrite, false);
});
