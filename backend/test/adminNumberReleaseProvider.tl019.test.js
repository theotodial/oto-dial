/**
 * TL-019: admin number release must delete at Telnyx before local release.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, "../src/routes/admin/adminActions.js");

describe("TL-019 admin number release provider delete", () => {
  test("source: release-number deletes Telnyx resource before local released", () => {
    const src = readFileSync(SRC, "utf8");
    const start = src.indexOf('router.post("/telnyx/release-number"');
    assert.ok(start >= 0);
    const block = src.slice(start, start + 2800);
    assert.match(block, /TL-019/);
    assert.match(block, /phoneNumbers\.delete/);
    assert.match(block, /telnyx_delete_failed/);
    assert.match(block, /telnyx_resource_id_missing/);
    assert.doesNotMatch(block, /Optionally release from Telnyx/);
    // Local released must follow provider delete attempt.
    const delIdx = block.indexOf("phoneNumbers.delete");
    const localIdx = block.indexOf('status = "released"');
    assert.ok(delIdx >= 0 && localIdx > delIdx);
  });
});
