#!/usr/bin/env node
/**
 * M8.1-D23: End-to-end checkpoint recovery & rollback verification.
 *
 * Boots a disposable local single-node replica set, runs D23 Mongo+CLI
 * integration suites, then tears down only resources this runner created.
 *
 * Never Atlas/production. Refuses unexpected non-local URIs in child env.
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
const PORT = 27039;
const REPL_SET = "rsD23";
const DB_NAME = "otodial-m81d23";
const URI = `mongodb://127.0.0.1:${PORT}/${DB_NAME}?replicaSet=${REPL_SET}`;
const DIRECT_URI = `mongodb://127.0.0.1:${PORT}/admin`;
const INTEGRITY_KEY = "d23-disposable-hmac-key-32chars!!";
const V1_KEY = "d23-integrity-v1-material-32chars!";
const V2_KEY = "d23-integrity-v2-material-32chars!";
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
    (stdout.match(/ℹ skipped\s+(\d+)/) || stdout.match(/# skip\s+(\d+)/) || [])[1];
  const tests =
    (stdout.match(/ℹ tests\s+(\d+)/) || stdout.match(/# tests\s+(\d+)/) || [])[1];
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
      topologyCoverage: false,
    })
  );
  process.exit(2);
}

const dbPath = mkdtempSync(join(tmpdir(), "otodial-m81d23-rs-"));
mkdirSync(dbPath, { recursive: true });
const externalRetainDir = mkdtempSync(join(tmpdir(), "otodial-m81d23-retain-"));

console.log(
  JSON.stringify(
    {
      mongodPath,
      dbPath,
      externalRetainDir,
      port: PORT,
      uri: URI,
      databaseName: DB_NAME,
      topology: "single-node-replica-set",
      note: "disposable local RS — not Atlas/production; checkpoints retained outside Mongo",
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

function shutdown() {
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
  try {
    rmSync(externalRetainDir, { recursive: true, force: true });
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
  // Allow election to settle before child processes connect via replicaSet URI.
  await new Promise((r) => setTimeout(r, 2000));
  const id = await waitPrimary(120000);
  await new Promise((r) => setTimeout(r, 1500));
  console.log(JSON.stringify({ ok: true, verifiedTopology: id }, null, 2));

  // D24: verify local disposable URI BEFORE constructing any test-only child env.
  const uriGate = assertLocalDisposableMongoUri(URI, {
    expectedDatabaseName: DB_NAME,
    expectedReplicaSet: REPL_SET,
    sourceHint: "M81_D23_MONGODB_URI",
  });
  if (!uriGate.ok) {
    throw new Error(`d23_uri_gate:${uriGate.reason}`);
  }

  const baseEnv = buildDisposableChildProcessEnv({
    parentEnv: process.env,
    localUriOk: true,
    allowTestSigning: true,
    integrityKey: INTEGRITY_KEY,
    overrides: {
      M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: JSON.stringify([
        { id: "v1", key: V1_KEY },
        { id: "v2", key: V2_KEY },
      ]),
      M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID: "v1",
      M81_D23_RESERVATION_INTEGRATION: "1",
      M81_D23_MONGODB_URI: URI,
      M81_D23_EXTERNAL_RETAIN_DIR: externalRetainDir,
      M81_D23_INTEGRITY_V1: V1_KEY,
      M81_D23_INTEGRITY_V2: V2_KEY,
      MONGODB_URI: URI,
    },
  });

  // Parent process.env must remain unchanged by child-env construction.
  const afterBuild = snapshotEnvKeys(process.env);
  for (const k of Object.keys(parentEnvSnapshot)) {
    if (parentEnvSnapshot[k] !== afterBuild[k]) {
      throw new Error(`d23_parent_env_mutated:${k}`);
    }
  }

  const e2e = await runNodeTest(
    ["test/m81CanaryReservation.m81d23.e2eRecovery.test.js"],
    baseEnv
  );

  // Also re-run D22 trust unit suite under the same disposable child env (no Mongo required)
  const d22 = await runNodeTest(
    ["test/m81CanaryReservation.m81d22.checkpointTrust.test.js"],
    buildDisposableChildProcessEnv({
      parentEnv: process.env,
      localUriOk: true,
      allowTestSigning: true,
      integrityKey: INTEGRITY_KEY,
      overrides: {},
    })
  );

  console.log(
    JSON.stringify(
      {
        ok: e2e.status === 0 && d22.status === 0,
        e2eStatus: e2e.status,
        d22Status: d22.status,
        d23E2eCounts: parseCounts(e2e.stdout),
        d22UnitCounts: parseCounts(d22.stdout),
        database: DB_NAME,
        uriHost: "127.0.0.1",
        port: PORT,
        topology: "single-node-replica-set",
        replicaSet: REPL_SET,
        classification: "offline_operator_retained_checkpoint_e2e",
        m81Status: "CRITICAL_OPEN",
        canaryExecutionAllowed: false,
        operationallyVerified: false,
        canCloseM81: false,
        note: "D23 disposable RS E2E recovery/rollback; not Atlas/production; not canary authorization",
      },
      null,
      2
    )
  );
  process.exitCode = e2e.status || d22.status || 0;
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
