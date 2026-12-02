#!/usr/bin/env node
/**
 * M8.1-D21: disposable local single-node replica set + audit checkpoint suites.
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
const PORT = 27038;
const REPL_SET = "rsD21";
const DB_NAME = "otodial-m81d21";
const URI = `mongodb://127.0.0.1:${PORT}/${DB_NAME}?replicaSet=${REPL_SET}`;
const DIRECT_URI = `mongodb://127.0.0.1:${PORT}/admin`;
const INTEGRITY_KEY = "d21-disposable-hmac-key-32chars!!";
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
      ["--test", "--test-timeout=180000", "--test-concurrency=1", ...files],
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

const dbPath = mkdtempSync(join(tmpdir(), "otodial-m81d21-rs-"));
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
      note: "disposable local RS — not Atlas/production",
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
}

process.on("exit", shutdown);
process.on("SIGINT", () => {
  shutdown();
  process.exit(130);
});

try {
  await waitPort(PORT, 90000);
  await initiateReplicaSet();
  const id = await waitPrimary(90000);
  console.log(JSON.stringify({ ok: true, verifiedTopology: id }, null, 2));

  const uriGate = assertLocalDisposableMongoUri(URI, {
    expectedDatabaseName: DB_NAME,
    expectedReplicaSet: REPL_SET,
    sourceHint: "M81_D21_MONGODB_URI",
  });
  if (!uriGate.ok) {
    throw new Error(`d21_uri_gate:${uriGate.reason}`);
  }

  const baseEnv = buildDisposableChildProcessEnv({
    parentEnv: process.env,
    localUriOk: true,
    allowTestSigning: true,
    integrityKey: INTEGRITY_KEY,
    overrides: {
      M81_D21_RESERVATION_INTEGRATION: "1",
      M81_D21_MONGODB_URI: URI,
    },
  });

  const afterBuild = snapshotEnvKeys(process.env);
  for (const k of Object.keys(parentEnvSnapshot)) {
    if (parentEnvSnapshot[k] !== afterBuild[k]) {
      throw new Error(`d21_parent_env_mutated:${k}`);
    }
  }

  const unit = await runNodeTest(
    ["test/m81CanaryReservation.m81d21.checkpoint.test.js"],
    buildDisposableChildProcessEnv({
      parentEnv: process.env,
      localUriOk: true,
      allowTestSigning: true,
      integrityKey: INTEGRITY_KEY,
      overrides: {},
    })
  );

  const suites = await runNodeTest(
    ["test/m81CanaryReservation.m81d21.mongoCheckpoint.test.js"],
    baseEnv
  );

  const parseCounts = (stdout) => {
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
  };

  console.log(
    JSON.stringify(
      {
        ok: unit.status === 0 && suites.status === 0,
        unitStatus: unit.status,
        suitesStatus: suites.status,
        d21UnitCounts: parseCounts(unit.stdout),
        d21SuiteCounts: parseCounts(suites.stdout),
        database: DB_NAME,
        uriHost: "127.0.0.1",
        port: PORT,
        topology: "single-node-replica-set",
        replicaSet: REPL_SET,
        classification: "offline_operator_retained_checkpoint",
        m81Status: "CRITICAL_OPEN",
        canaryExecutionAllowed: false,
        operationallyVerified: false,
        note: "D21 disposable RS checkpoint compare; not Atlas/production; not automatic external anchoring",
      },
      null,
      2
    )
  );
  process.exitCode = unit.status || suites.status || 0;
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
