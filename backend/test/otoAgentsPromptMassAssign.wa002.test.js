/**
 * WA-002: AIPromptTemplate PUT must not mass-assign req.body.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, "../src/modules/otoAgents/index.js");

test("WA-002 source: prompts PUT uses allowlisted $set (not raw req.body)", () => {
  const src = readFileSync(SRC, "utf8");
  assert.match(src, /WA-002/);
  assert.doesNotMatch(
    src,
    /findByIdAndUpdate\(req\.params\.id,\s*\{\s*\$set:\s*req\.body/
  );
  const start = src.indexOf('router.put("/prompts/:id"');
  assert.ok(start >= 0);
  const putBlock = src.slice(start, start + 900);
  const allowedMatch = putBlock.match(/const allowed = \[([\s\S]*?)\];/);
  assert.ok(allowedMatch, "allowed list missing");
  const allowedBody = allowedMatch[1];
  assert.match(allowedBody, /"template"/);
  assert.doesNotMatch(allowedBody, /createdBy/);
  assert.doesNotMatch(allowedBody, /isDefault/);
  assert.match(putBlock, /\{\s*\$set:\s*patch\s*\}/);
});
