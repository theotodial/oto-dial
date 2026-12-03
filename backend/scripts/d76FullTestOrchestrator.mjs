#!/usr/bin/env node
/**
 * D76/D77 — Full backend test inventory + safe local orchestrator.
 *
 * Modes:
 *   node scripts/d76FullTestOrchestrator.mjs inventory
 *   node scripts/d76FullTestOrchestrator.mjs run-unit
 *   node scripts/d76FullTestOrchestrator.mjs run-unit --chunk N
 *   node scripts/d76FullTestOrchestrator.mjs run-safe   # unit + opt-in local-mongo files if MONGODB_URI local
 *
 * Never connects to Atlas/production. Does not hide failures (no silent retries).
 */
import {
  readdirSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
} from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const backendRoot = join(__dirname, "..");
const testDir = join(backendRoot, "test");
const outDir = join(backendRoot, "test-results", "d76");
mkdirSync(outDir, { recursive: true });
mkdirSync(join(backendRoot, "test-results", "d77"), { recursive: true });

function walk(dir, acc = []) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) walk(p, acc);
    else if (ent.name.endsWith(".test.js")) acc.push(p);
  }
  return acc.sort();
}

function rel(p) {
  return relative(backendRoot, p).replace(/\\/g, "/");
}

/**
 * @param {string} absPath
 */
function classify(absPath) {
  const base = absPath.split(/[/\\]/).pop();
  const src = readFileSync(absPath, "utf8");
  const tags = new Set();

  const isIntegrationName =
    /\.integration\.test\.js$/i.test(base) ||
    /durability\.integration|adversarial\.integration|timeAuthority\.integration|operationIdentity\.integration|journalIntegrity\.integration/i.test(
      base
    );
  const requiresLiveMongoEnv =
    /MONGODB_URI|M81_D\d+_MONGODB_URI|M81_D2_RESERVATION_INTEGRATION|describeMongoUriIdentity/i.test(
      src
    ) &&
    (/t\.skip\([\s\S]*MONGODB|if\s*\(\s*!.*MONGODB|looksLocal/i.test(src) ||
      isIntegrationName);

  const redisDependent =
    /getRedisClient|REDIS_URL|redis/i.test(src) &&
    /fail closed|redis unavailable|getRedisClient/i.test(src);

  const externalRequired =
    /TELNYX_API_KEY|STRIPE_SECRET|live provider|Atlas|production URI/i.test(src) &&
    /process\.env\.(TELNYX|STRIPE)|validateBillingMatrix.*--live/i.test(src);

  const usesMocks = /node:test.*mock|mock\.method|sinon|nock/i.test(src);
  const longRunning =
    /stress|burst|concurrency|Promise\.all\(\s*Array\.from/i.test(src) ||
    /test-timeout=120000|120_000|timeoutMs:\s*9?0{3,}/i.test(src);

  const disposableRunnerOwned =
    /m81CanaryReservation\.m81d[2-7]\./i.test(base) && isIntegrationName;

  let lane = "unit";
  let reason = "default_unit";

  if (/webhookClaimOwnership/i.test(base)) {
    lane = "local-mongo-opt-in";
    reason = "optional_live_mongo_ownership";
  } else if (/telnyxPurchaseResourceIdIndex/i.test(base)) {
    lane = "local-mongo-opt-in";
    reason = "optional_local_mongo_index";
  } else if (disposableRunnerOwned || isIntegrationName) {
    lane = "replica-set-runner";
    reason = "integration_requires_disposable_rs";
  } else if (
    /billingEnforcementGateway\.integration/i.test(base) ||
    (/M81_.*_INTEGRATION/.test(src) && /t\.skip/.test(src))
  ) {
    lane = "replica-set-runner";
    reason = "opt_in_integration_gate";
  } else if (externalRequired) {
    lane = "blocked-external";
    reason = "external_service_required";
  } else if (requiresLiveMongoEnv && isIntegrationName) {
    lane = "replica-set-runner";
    reason = "mongo_integration";
  }

  // Heuristic flaky markers in filename only (content hang history)
  if (/flaky/i.test(base)) tags.add("flaky-name");
  if (/billingEnforcementGateway\.m3/i.test(base)) tags.add("was-hang-risk-fixed-d72");
  if (usesMocks) tags.add("mock-heavy");
  if (redisDependent) tags.add("redis-fail-closed-paths");
  if (longRunning) tags.add("long-running");
  if (/m81/i.test(base)) tags.add("m81");
  if (/frontend|BlogPost|sanitizeCms/i.test(base) || /frontend\//i.test(src)) {
    tags.add("frontend-related");
  }

  return {
    file: rel(absPath),
    lane,
    reason,
    tags: [...tags],
    bytes: Buffer.byteLength(src),
  };
}

function buildManifest() {
  const files = walk(testDir);
  const entries = files.map(classify);
  const byLane = {};
  for (const e of entries) {
    byLane[e.lane] = byLane[e.lane] || [];
    byLane[e.lane].push(e.file);
  }
  const manifest = {
    generatedAt: new Date().toISOString(),
    runner: "node --test",
    packageTestScript: "node --test --test-timeout=60000",
    note:
      "Bare npm test discovers all *.test.js under cwd patterns; integration files may skip or hang without disposable RS. Prefer this orchestrator.",
    totalFiles: entries.length,
    lanes: Object.fromEntries(
      Object.entries(byLane).map(([k, v]) => [k, { count: v.length, files: v }])
    ),
    entries,
  };
  writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  writeFileSync(
    join(outDir, "lanes-summary.json"),
    JSON.stringify(
      {
        generatedAt: manifest.generatedAt,
        totalFiles: manifest.totalFiles,
        counts: Object.fromEntries(
          Object.entries(byLane).map(([k, v]) => [k, v.length])
        ),
      },
      null,
      2
    )
  );
  return manifest;
}

function parseTapSummary(out) {
  const tests = out.match(/ℹ tests (\d+)/);
  const pass = out.match(/ℹ pass (\d+)/);
  const fail = out.match(/ℹ fail (\d+)/);
  const skipped = out.match(/ℹ skipped (\d+)/);
  const cancelled = out.match(/ℹ cancelled (\d+)/);
  return {
    tests: tests ? Number(tests[1]) : null,
    pass: pass ? Number(pass[1]) : null,
    fail: fail ? Number(fail[1]) : null,
    skipped: skipped ? Number(skipped[1]) : null,
    cancelled: cancelled ? Number(cancelled[1]) : null,
  };
}

function runChunk(files, { timeoutMs = 60_000, label = "chunk" } = {}) {
  const abs = files.map((f) => join(backendRoot, f));
  const started = Date.now();
  const r = spawnSync(
    process.execPath,
    ["--test", `--test-timeout=${timeoutMs}`, "--test-concurrency=1", ...abs],
    {
      cwd: backendRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_ENV: "test",
        // Never inherit production Atlas URI into unit batches
        ...(process.env.D76_ALLOW_MONGODB_URI === "1"
          ? {}
          : { MONGODB_URI: "", M81_D2_MONGODB_URI: "", M81_D7_MONGODB_URI: "" }),
      },
      timeout: Math.max(timeoutMs * abs.length + 120_000, 600_000),
      maxBuffer: 20 * 1024 * 1024,
    }
  );
  const out = `${r.stdout || ""}\n${r.stderr || ""}`;
  const summary = parseTapSummary(out);
  // Capture failing test names
  const failing = [];
  for (const m of out.matchAll(/✖ (.+?) \(/g)) failing.push(m[1]);
  return {
    label,
    files: files.length,
    fileList: files,
    exitCode: r.status == null ? 1 : r.status,
    signal: r.signal || null,
    durationMs: Date.now() - started,
    ...summary,
    failing: [...new Set(failing)].slice(0, 50),
    timedOut: r.signal === "SIGTERM" || /timed out/i.test(out),
  };
}

function runUnitBatches(manifest, { chunkSize = 25, onlyChunk = null } = {}) {
  const unit = manifest.lanes.unit?.files || [];
  const results = [];
  const chunks = [];
  for (let i = 0; i < unit.length; i += chunkSize) {
    chunks.push(unit.slice(i, i + chunkSize));
  }
  const indices =
    onlyChunk == null
      ? chunks.map((_, i) => i)
      : [Number(onlyChunk)].filter((i) => i >= 0 && i < chunks.length);

  for (const i of indices) {
    console.log(`[d76] running unit chunk ${i}/${chunks.length - 1} files=${chunks[i].length}`);
    const row = runChunk(chunks[i], {
      timeoutMs: 60_000,
      label: `unit-${i}`,
    });
    results.push(row);
    console.log(
      JSON.stringify({
        chunk: i,
        exitCode: row.exitCode,
        tests: row.tests,
        pass: row.pass,
        fail: row.fail,
        skipped: row.skipped,
        failing: row.failing,
      })
    );
  }

  const aggregate = {
    generatedAt: new Date().toISOString(),
    mode: "run-unit",
    chunkSize,
    chunks: results,
    totals: {
      filesPlanned: unit.length,
      filesExecuted: results.reduce((a, r) => a + r.files, 0),
      tests: results.reduce((a, r) => a + (r.tests || 0), 0),
      pass: results.reduce((a, r) => a + (r.pass || 0), 0),
      fail: results.reduce((a, r) => a + (r.fail || 0), 0),
      skipped: results.reduce((a, r) => a + (r.skipped || 0), 0),
      chunksFailed: results.filter((r) => r.exitCode !== 0).length,
    },
  };
  writeFileSync(join(outDir, "unit-run.json"), JSON.stringify(aggregate, null, 2));
  writeFileSync(
    join(backendRoot, "test-results", "d77", "unit-run-initial.json"),
    JSON.stringify(aggregate, null, 2)
  );
  return aggregate;
}

function runSafeOptInLocalMongo(manifest) {
  const uri = String(process.env.MONGODB_URI || "").trim();
  const identity = describeMongoUriIdentity(uri, "D76_SAFE");
  const files = manifest.lanes["local-mongo-opt-in"]?.files || [];
  if (!files.length) {
    return { skipped: true, reason: "no_opt_in_files" };
  }
  if (!uri || !identity.looksLocal) {
    return {
      skipped: true,
      reason: "mongodb_uri_missing_or_non_local",
      identity,
      filesNotRun: files,
    };
  }
  console.log(`[d76] running local-mongo-opt-in files=${files.length}`);
  const row = runChunk(files, { timeoutMs: 120_000, label: "local-mongo-opt-in" });
  writeFileSync(join(outDir, "local-mongo-opt-in-run.json"), JSON.stringify(row, null, 2));
  return row;
}

const args = process.argv.slice(2);
const cmd = args[0] || "inventory";
const manifest = buildManifest();
console.log(
  JSON.stringify(
    {
      cmd,
      totalFiles: manifest.totalFiles,
      counts: Object.fromEntries(
        Object.entries(manifest.lanes).map(([k, v]) => [k, v.count])
      ),
    },
    null,
    2
  )
);

if (cmd === "inventory") {
  process.exit(0);
}

if (cmd === "run-unit" || cmd === "run-safe") {
  const chunkArg = args.indexOf("--chunk");
  const onlyChunk = chunkArg >= 0 ? args[chunkArg + 1] : null;
  const agg = runUnitBatches(manifest, {
    chunkSize: 25,
    onlyChunk: onlyChunk != null ? onlyChunk : null,
  });
  let optIn = null;
  if (cmd === "run-safe") {
    optIn = runSafeOptInLocalMongo(manifest);
    writeFileSync(
      join(outDir, "safe-run-extra.json"),
      JSON.stringify(optIn, null, 2)
    );
  }
  const failed = agg.totals.chunksFailed > 0 || (optIn && optIn.exitCode && optIn.exitCode !== 0);
  // replica-set-runner files are NOT executed here — must use disposable scripts
  const notRun = {
    "replica-set-runner": manifest.lanes["replica-set-runner"]?.count || 0,
    "blocked-external": manifest.lanes["blocked-external"]?.count || 0,
    "local-mongo-opt-in":
      optIn?.skipped || !optIn
        ? manifest.lanes["local-mongo-opt-in"]?.count || 0
        : 0,
  };
  writeFileSync(
    join(outDir, "execution-accounting.json"),
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        unitTotals: agg.totals,
        optIn,
        notRunInThisCommand: notRun,
        note:
          "replica-set-runner lane executed only via scripts/m81d*RunDisposable*.mjs or d73RunWebhookOwnershipDisposable.mjs",
      },
      null,
      2
    )
  );
  process.exit(failed ? 1 : 0);
}

console.error(`Unknown command: ${cmd}`);
process.exit(2);
