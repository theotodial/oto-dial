#!/usr/bin/env node
/**
 * M8.1-D24: disposable local single-node replica set + concurrency stress +
 * D4/D5 regression + environment isolation suite.
 * Never Atlas/production. Stops mongod and removes dbpath on exit.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createConnection } from "node:net";
import { MongoClient } from "mongodb";
import {
  assertLocalDisposableMongoUri,
  buildDisposableChildProcessEnv,
  snapshotEnvKeys,
} from "../src/services/m81DisposableTestEnv.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const backendRoot = join(__dirname, "..");
const PORT = 27043;
const REPL_SET = "rsD24";
const DB_NAME = "otodial-m81d24";
const URI = `mongodb://127.0.0.1:${PORT}/${DB_NAME}?replicaSet=${REPL_SET}`;
const DIRECT_URI = `mongodb://127.0.0.1:${PORT}/admin`;
const INTEGRITY_KEY = "d24-disposable-integrity-key-32ch!";
const WORKERS = Number(process.env.M81_D24_WORKER_COUNT || 8) || 8;
const STRESS_ITERS = Number(process.env.M81_D24_STRESS_ITERS || 25) || 25;
const parentEnvSnapshot = snapshotEnvKeys(process.env);

function findMongodRecursive(root) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries = [];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      const full = join(dir, name);
      if (name.toLowerCase() === "mongod.exe" || name === "mongod") return full;
      try {
        if (statSync(full).isDirectory()) stack.push(full);
      } catch {
        /* ignore */
      }
    }
  }
  return null;
}

function findMongod() {
  const which = spawnSync("where", ["mongod"], { encoding: "utf8", shell: true });
  if (which.status === 0) {
    const line = String(which.stdout || "")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean);
    if (line && existsSync(line)) return line;
  }
  const local = findMongodRecursive(join(backendRoot, ".tmp-mongod"));
  if (local) return local;
  const candidates = [
    "C:\\Program Files\\MongoDB\\Server\\9.0\\bin\\mongod.exe",
    "C:\\Program Files\\MongoDB\\Server\\8.0\\bin\\mongod.exe",
    "C:\\Program Files\\MongoDB\\Server\\7.0\\bin\\mongod.exe",
  ];
  return candidates.find((p) => existsSync(p)) || null;
}

function waitPort(port, timeoutMs = 90000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const socket = createConnection({ host: "127.0.0.1", port }, () => {
        socket.end();
        resolve();
      });
      socket.on("error", () => {
        socket.destroy();
        if (Date.now() - start > timeoutMs) reject(new Error("mongod port timeout"));
        else setTimeout(tryOnce, 250);
      });
    };
    tryOnce();
  });
}

async function initiateReplicaSet() {
  const client = new MongoClient(DIRECT_URI, {
    serverSelectionTimeoutMS: 5000,
    directConnection: true,
  });
  await client.connect();
  try {
    try {
      await client.db("admin").command({
        replSetInitiate: {
          _id: REPL_SET,
          members: [{ _id: 0, host: `127.0.0.1:${PORT}` }],
        },
      });
    } catch (err) {
      const msg = String(err?.message || err);
      if (!/already initialized/i.test(msg)) throw err;
    }
  } finally {
    await client.close().catch(() => {});
  }
}

async function waitPrimary(timeoutMs = 90000) {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() - start < timeoutMs) {
    const client = new MongoClient(URI, {
      serverSelectionTimeoutMS: 3000,
      connectTimeoutMS: 3000,
    });
    try {
      await client.connect();
      const hello = await client.db("admin").command({ hello: 1 });
      await client.db(DB_NAME).command({ ping: 1 });
      await client.close();
      if (hello.isWritablePrimary || hello.ismaster) {
        return { databaseName: DB_NAME, uri: URI, port: PORT, replSet: REPL_SET };
      }
      lastErr = new Error("waiting_for_primary");
    } catch (err) {
      lastErr = err;
      try {
        await client.close();
      } catch {
        /* ignore */
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`replica set primary timeout: ${lastErr?.message || lastErr}`);
}

function runNodeTest(files, env) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ["--test", "--test-timeout=300000", "--test-concurrency=1", ...files],
      { cwd: backendRoot, env, stdio: ["ignore", "pipe", "pipe"], shell: false }
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (b) => {
      const s = String(b);
      stdout += s;
      process.stdout.write(s);
    });
    child.stderr.on("data", (b) => {
      const s = String(b);
      stderr += s;
      process.stderr.write(s);
    });
    child.on("close", (code) => {
      resolve({ status: code || 0, stdout, stderr });
    });
  });
}

function parseCounts(stdout) {
  const pass =
    (stdout.match(/ℹ pass\s+(\d+)/) || stdout.match(/# pass\s+(\d+)/) || [])[1];
  const fail =
    (stdout.match(/ℹ fail\s+(\d+)/) || stdout.match(/# fail\s+(\d+)/) || [])[1];
  const skip =
    (stdout.match(/ℹ skipped\s+(\d+)/) ||
      stdout.match(/# skip\s+(\d+)/) ||
      [])[1];
  const tests =
    (stdout.match(/ℹ tests\s+(\d+)/) || stdout.match(/# tests\s+(\d+)/) ||
      [])[1];
  return {
    tests: tests != null ? Number(tests) : null,
    pass: pass != null ? Number(pass) : null,
    fail: fail != null ? Number(fail) : null,
    skip: skip != null ? Number(skip) : null,
  };
}

const mongodPath = findMongod();
if (!mongodPath) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "mongod_not_found",
      detail: "No local mongod — refuse Atlas fallback",
    })
  );
  process.exit(2);
}

const dbPath = mkdtempSync(join(tmpdir(), "otodial-m81d24-rs-"));
mkdirSync(dbPath, { recursive: true });

console.log(
  JSON.stringify(
    {
      mongodPath,
      dbPath,
      port: PORT,
      uri: URI,
      databaseName: DB_NAME,
      topology: "single-node-replica-set",
      workers: WORKERS,
      stressIters: STRESS_ITERS,
      note: "D24 disposable local RS — not Atlas/production",
    },
    null,
    2
  )
);

const child = spawn(
  mongodPath,
  [
    "--dbpath",
    dbPath,
    "--port",
    String(PORT),
    "--bind_ip",
    "127.0.0.1",
    "--replSet",
    REPL_SET,
  ],
  { stdio: "ignore" }
);

let startedCleanup = false;
function shutdown() {
  if (startedCleanup) return;
  startedCleanup = true;
  try {
    child.kill();
  } catch {
    /* ignore */
  }
  try {
    rmSync(dbPath, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

process.on("exit", shutdown);
process.on("SIGINT", () => {
  shutdown();
  process.exit(130);
});

try {
  await waitPort(PORT, 90000);
  await initiateReplicaSet();
  await new Promise((r) => setTimeout(r, 1500));
  const id = await waitPrimary(120000);
  await new Promise((r) => setTimeout(r, 1000));
  console.log(JSON.stringify({ ok: true, verifiedTopology: id }, null, 2));

  const uriGate = assertLocalDisposableMongoUri(URI, {
    expectedDatabaseName: DB_NAME,
    expectedReplicaSet: REPL_SET,
    sourceHint: "M81_D24_MONGODB_URI",
  });
  if (!uriGate.ok) {
    throw new Error(`d24_uri_gate:${uriGate.reason}`);
  }

  // Refuse Atlas-shaped URIs before any test-only env is constructed (adversarial).
  const atlasRefuse = assertLocalDisposableMongoUri(
    "mongodb+srv://u:p@cluster0.mongodb.net/prod",
    { expectedDatabaseName: "prod" }
  );
  if (atlasRefuse.ok) {
    throw new Error("d24_atlas_gate_should_refuse");
  }

  const baseEnv = buildDisposableChildProcessEnv({
    parentEnv: process.env,
    localUriOk: true,
    integrityKey: INTEGRITY_KEY,
    overrides: {
      M81_D24_RESERVATION_INTEGRATION: "1",
      M81_D24_MONGODB_URI: URI,
      M81_D24_WORKER_COUNT: String(WORKERS),
      M81_D24_STRESS_ITERS: String(STRESS_ITERS),
      M81_D4_RESERVATION_INTEGRATION: "1",
      M81_D4_MONGODB_URI: URI,
      M81_D5_RESERVATION_INTEGRATION: "1",
      M81_D5_MONGODB_URI: URI,
      M81_D16_RESERVATION_INTEGRATION: "1",
      M81_D16_MONGODB_URI: URI,
      MONGODB_URI: URI,
      // Keep stress diagnostics readable.
      MONGO_QUERY_LOGGING: "false",
    },
  });

  const afterBuild = snapshotEnvKeys(process.env);
  for (const k of Object.keys(parentEnvSnapshot)) {
    if (parentEnvSnapshot[k] !== afterBuild[k]) {
      throw new Error(`d24_parent_env_mutated:${k}`);
    }
  }

  const isolation = await runNodeTest(
    ["test/m81DisposableTestEnv.m81d24.isolation.test.js"],
    buildDisposableChildProcessEnv({
      parentEnv: process.env,
      localUriOk: true,
      overrides: {},
    })
  );

  const concurrency = await runNodeTest(
    ["test/m81CanaryReservation.m81d24.concurrency.integration.test.js"],
    baseEnv
  );

  const d4d5 = await runNodeTest(
    [
      "test/m81CanaryReservation.m81d4.timeAuthority.integration.test.js",
      "test/m81CanaryReservation.m81d5.durability.integration.test.js",
    ],
    baseEnv
  );

  const d16 = await runNodeTest(
    ["test/m81CanaryReservation.m81d16.integration.test.js"],
    baseEnv
  );

  const finalParent = snapshotEnvKeys(process.env);
  for (const k of Object.keys(parentEnvSnapshot)) {
    if (parentEnvSnapshot[k] !== finalParent[k]) {
      throw new Error(`d24_parent_env_mutated_after_run:${k}`);
    }
  }

  const ok =
    isolation.status === 0 &&
    concurrency.status === 0 &&
    d4d5.status === 0 &&
    d16.status === 0;

  console.log(
    JSON.stringify(
      {
        ok,
        isolationStatus: isolation.status,
        concurrencyStatus: concurrency.status,
        d4d5Status: d4d5.status,
        d16Status: d16.status,
        isolationCounts: parseCounts(isolation.stdout),
        concurrencyCounts: parseCounts(concurrency.stdout),
        d4d5Counts: parseCounts(d4d5.stdout),
        d16Counts: parseCounts(d16.stdout),
        database: DB_NAME,
        uriHost: "127.0.0.1",
        port: PORT,
        topology: "single-node-replica-set",
        replicaSet: REPL_SET,
        workers: WORKERS,
        stressIters: STRESS_ITERS,
        m81Status: "CRITICAL_OPEN",
        canaryExecutionAllowed: false,
        operationallyVerified: false,
        canCloseM81: false,
        note: "D24 concurrency stress + env isolation; not Atlas/production",
      },
      null,
      2
    )
  );
  process.exitCode = ok ? 0 : 1;
} catch (err) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "mongod_boot_or_test_failed",
      detail: String(err?.message || err),
      topologyCoverage: false,
    })
  );
  process.exitCode = 1;
} finally {
  shutdown();
}
