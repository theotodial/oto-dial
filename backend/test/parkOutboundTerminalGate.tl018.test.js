/**
 * TL-018: park outbound must not dial PSTN when Call is already terminal.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, "../src/routes/webhooks/telnyxVoice.js");

describe("TL-018 park outbound terminal gate", () => {
  test("source: park dial claim excludes terminal statuses", () => {
    const src = readFileSync(SRC, "utf8");
    assert.match(src, /TL-018/);
    assert.match(src, /TERMINAL_STATUSES/);
    assert.match(src, /webrtcParkDialAttempted: \{ \$ne: true \}/);
    assert.match(src, /status: \{ \$nin: \[\.\.\.TERMINAL_STATUSES/);
    assert.match(src, /Call already terminal; hanging up parked leg/);
  });
});
