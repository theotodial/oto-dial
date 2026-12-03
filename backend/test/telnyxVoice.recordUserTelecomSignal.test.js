/**
 * C4 regression: telnyxVoice must import recordUserTelecomSignal so
 * trackVoiceWebhookUserSignals does not throw ReferenceError on lifecycle events.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const VOICE_SRC_PATH = join(__dirname, "../src/routes/webhooks/telnyxVoice.js");
const HOT_USER_MODULE = join(
  __dirname,
  "../src/services/hotUserIsolationService.js"
);
const BURST_MODULE = join(
  __dirname,
  "../src/services/webhookBurstProtectionService.js"
);

const IMPORT_RE =
  /import\s*\{\s*recordUserTelecomSignal\s*\}\s*from\s*["']\.\.\/\.\.\/services\/hotUserIsolationService\.js["']\s*;/;

const HELPER_RE =
  /function trackVoiceWebhookUserSignals\(call, callControlId, callSessionId\) \{[\s\S]*?\n\}/;

test("C4: telnyxVoice.js imports named recordUserTelecomSignal from hotUserIsolationService", () => {
  const src = readFileSync(VOICE_SRC_PATH, "utf8");
  assert.match(src, IMPORT_RE);
  assert.ok(
    src.includes("recordUserTelecomSignal(call.user, { webhookHits: 1 })"),
    "helper must still invoke recordUserTelecomSignal with webhookHits: 1"
  );
});

test("C4: telnyxVoice module loads with resolved recordUserTelecomSignal binding", async () => {
  const voiceUrl = pathToFileURL(VOICE_SRC_PATH).href;
  const hotUrl = pathToFileURL(HOT_USER_MODULE).href;

  // ESM link step resolves the import; a bad relative path fails here.
  const voiceMod = await import(voiceUrl);
  assert.equal(typeof voiceMod.default, "function");

  const hotMod = await import(hotUrl);
  assert.equal(typeof hotMod.recordUserTelecomSignal, "function");
});

test("C4: trackVoiceWebhookUserSignals path invokes signal without ReferenceError", async () => {
  const src = readFileSync(VOICE_SRC_PATH, "utf8");
  const helperMatch = src.match(HELPER_RE);
  assert.ok(helperMatch, "trackVoiceWebhookUserSignals helper must exist in source");

  const { recordUserTelecomSignal, getHotUserIds } = await import(
    pathToFileURL(HOT_USER_MODULE).href
  );
  const { recordWebhookBurstSample } = await import(
    pathToFileURL(BURST_MODULE).href
  );

  // Bind the production helper body to the same named exports the fixed
  // import provides. Proves the call shape and that the symbol is defined.
  const trackVoiceWebhookUserSignals = new Function(
    "recordUserTelecomSignal",
    "recordWebhookBurstSample",
    `${helperMatch[0]}\nreturn trackVoiceWebhookUserSignals;`
  )(recordUserTelecomSignal, recordWebhookBurstSample);

  const userId = "507f1f77bcf86cd799439099";
  assert.doesNotThrow(() => {
    trackVoiceWebhookUserSignals({ user: userId }, "cc-c4-test", "sess-c4-test");
  });

  const ranked = getHotUserIds(20);
  const hit = ranked.find((row) => row.userId === userId);
  assert.ok(hit, "expected in-memory telecom signal for the call user");
  assert.ok(
    hit.webhookHits >= 1,
    "expected webhookHits incremented by { webhookHits: 1 }"
  );
});
