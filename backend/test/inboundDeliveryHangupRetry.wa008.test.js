/**
 * WA-008: inbound delivery failure must not leave answered legs without hangup retry.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const VOICE_SRC = join(__dirname, "../src/routes/webhooks/telnyxVoice.js");
const DELIVERY_SRC = join(
  __dirname,
  "../src/services/inboundCallControlDeliveryService.js"
);

describe("WA-008 inbound delivery hangup retry", () => {
  test("source: outer webhook always hangs up on delivery failure", () => {
    const src = readFileSync(VOICE_SRC, "utf8");
    assert.match(src, /WA-008: always attempt outer hangup/);
    const idx = src.indexOf("inbound_delivery_failed");
    assert.ok(idx > 0);
    const block = src.slice(idx, idx + 2200);
    const speakGuard = block.indexOf('delivery.reason !== "answer_failed"');
    const hangupIdx = block.indexOf("hangupTelnyxCallLeg");
    assert.ok(speakGuard >= 0, "speak guard missing");
    assert.ok(hangupIdx > speakGuard, "hangup must follow speak guard");
    // Hangup should not sit inside the speak-only if-block closing before WA-008 retry.
    const afterSpeakClose = block.indexOf("}", speakGuard);
    assert.ok(hangupIdx > afterSpeakClose);
  });

  test("source: delivery answer/transfer failure retries hangup", () => {
    const src = readFileSync(DELIVERY_SRC, "utf8");
    assert.match(src, /WA-008/);
    assert.match(src, /answer_failed[\s\S]{0,500}?provider\.hangup[\s\S]{0,200}?provider\.hangup/);
    assert.match(src, /transfer_failed[\s\S]{0,500}?provider\.hangup[\s\S]{0,200}?provider\.hangup/);
  });
});
