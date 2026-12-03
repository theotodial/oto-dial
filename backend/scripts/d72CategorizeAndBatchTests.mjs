#!/usr/bin/env node
/**
 * D72 — Categorize backend test files and optionally run unit/static batches.
 * Usage:
 *   node scripts/d72CategorizeAndBatchTests.mjs              # inventory only
 *   node scripts/d72CategorizeAndBatchTests.mjs --run-unit   # run unit/static batch
 */
import { readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const __dirname = dirname(fileURLToPath(import.meta.url));
const backendRoot = join(__dirname, "..");
const testDir = join(backendRoot, "test");
const outDir = join(backendRoot, "test-results", "d72");
mkdirSync(outDir, { recursive: true });

function walk(dir, acc = []) {
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, name.name);
    if (name.isDirectory()) walk(p, acc);
    else if (name.name.endsWith(".test.js")) acc.push(p);
  }
  return acc;
}

const files = walk(testDir).map((p) => p.replace(/\\/g, "/"));

function cat(path) {
  const base = path.split("/").pop();
  if (/m81d(7|8|9|16|17|19|21|23|24)|Disposable|replicaSet|ReplicaSet|integration\.test/i.test(base) ||
      /m81d\d+\..*integration/i.test(base)) {
    return "replica-set-or-integration";
  }
  if (/m81d(7|17|23|24)/i.test(base)) return "replica-set-or-integration";
  if (/billingEnforcementGateway\.integration/i.test(base)) return "replica-set-or-integration";
  if (/telnyxPurchaseResourceIdIndex|webhookClaimOwnership/i.test(base)) {
    return "external-or-live-mongo";
  }
  if (/m81c64|m81d\d+/i.test(base) && /integration|durability|stress/i.test(base)) {
    return "replica-set-or-integration";
  }
  if (/flaky|skip|hang/i.test(base)) return "known-flaky";
  // Broad M8.1 unit still unit unless integration marker
  if (/m81/i.test(base) && /integration|Disposable|replica/i.test(path)) {
    return "replica-set-or-integration";
  }
  return "unit-or-static";
}

const buckets = {
  "unit-or-static": [],
  "replica-set-or-integration": [],
  "external-or-live-mongo": [],
  "known-flaky": [],
  legacy: [],
};

for (const f of files) {
  const c = cat(f);
  (buckets[c] || buckets.legacy).push(f.replace(backendRoot.replace(/\\/g, "/") + "/", ""));
}

const summary = {
  totalFiles: files.length,
  buckets: Object.fromEntries(
    Object.entries(buckets).map(([k, v]) => [k, { count: v.length, files: v }])
  ),
};

writeFileSync(join(outDir, "categorization.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({
  totalFiles: summary.totalFiles,
  counts: Object.fromEntries(
    Object.entries(buckets).map(([k, v]) => [k, v.length])
  ),
}, null, 2));

if (process.argv.includes("--run-unit")) {
  const unit = buckets["unit-or-static"].map((rel) => join(backendRoot, rel));
  // Cap batch size for reliability accounting — run in chunks of 40
  const chunkSize = 40;
  let passFiles = 0;
  let failFiles = 0;
  const results = [];
  for (let i = 0; i < unit.length; i += chunkSize) {
    const chunk = unit.slice(i, i + chunkSize);
    const r = spawnSync(
      process.execPath,
      ["--test", "--test-timeout=60000", ...chunk],
      {
        cwd: backendRoot,
        encoding: "utf8",
        env: { ...process.env, NODE_ENV: "test" },
        timeout: 15 * 60 * 1000,
      }
    );
    const out = `${r.stdout || ""}\n${r.stderr || ""}`;
    const passM = out.match(/ℹ pass (\d+)/);
    const failM = out.match(/ℹ fail (\d+)/);
    const testsM = out.match(/ℹ tests (\d+)/);
    const skipM = out.match(/ℹ skipped (\d+)/);
    results.push({
      chunk: i / chunkSize,
      files: chunk.length,
      exitCode: r.status,
      tests: testsM ? Number(testsM[1]) : null,
      pass: passM ? Number(passM[1]) : null,
      fail: failM ? Number(failM[1]) : null,
      skipped: skipM ? Number(skipM[1]) : null,
      signal: r.signal || null,
    });
    if (r.status === 0) passFiles += chunk.length;
    else failFiles += chunk.length;
    console.log(
      `chunk ${i / chunkSize}: exit=${r.status} tests=${results.at(-1).tests} pass=${results.at(-1).pass} fail=${results.at(-1).fail}`
    );
  }
  writeFileSync(
    join(outDir, "unit-batch-results.json"),
    JSON.stringify({ results, passFiles, failFiles }, null, 2)
  );
}
