/**
 * TL-021: successful park bridge must fall through to answered lifecycle.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, "../src/routes/webhooks/telnyxVoice.js");

describe("TL-021 park bridge fallthrough", () => {
  test("source: successful bridge does not early-return finishOk", () => {
    const src = readFileSync(SRC, "utf8");
    assert.match(src, /TL-021/);
    const failReturn = src.indexOf(
      "Bridge failed — do not fall through to answered billing."
    );
    assert.ok(failReturn > 0);
    const afterFail = src.slice(failReturn, failReturn + 500);
    assert.match(afterFail, /return finishOk\(\);/);
    // After the failure return, success path must continue (no immediate finishOk).
    const successMarker = src.indexOf("TL-021: after successful park bridge");
    assert.ok(successMarker > failReturn);
    const successBlock = src.slice(successMarker, successMarker + 400);
    assert.doesNotMatch(successBlock, /return finishOk\(\);/);
  });
});
