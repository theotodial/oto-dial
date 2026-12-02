#!/usr/bin/env node
/**
 * M8.1-D7: disposable local single-node replica set + D2–D7 reservation suites.
 * Multi-document transactions require RS topology (standalone refused).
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

const __dirname = dirname(fileURLToPath(import.meta.url));
const backendRoot = join(__dirname, "..");
const PORT = 27033;
const REPL_SET = "rsD7";
const DB_NAME = "otodial-m81d7";
const URI = `mongodb://127.0.0.1:${PORT}/${DB_NAME}?replicaSet=${REPL_SET}`;
const DIRECT_URI = `mongodb://127.0.0.1:${PORT}/admin`;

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
        return {
          databaseName: DB_NAME,
          uri: URI,
          host: "127.0.0.1",
          port: PORT,
          replSet: REPL_SET,
        };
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
      ["--test", "--test-timeout=120000", "--test-concurrency=1", ...files],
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
    })
  );
  process.exit(2);
}

const dbPath = mkdtempSync(join(tmpdir(), "otodial-m81d7-"));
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
  console.log(JSON.stringify({ ok: true, verifiedDatabase: id }, null, 2));

  const baseEnv = {
    ...process.env,
    NODE_ENV: "test",
    M81_RESERVATION_DISPOSABLE_TEST: "1",
    M81_RESERVATION_TEST_SUPPORT: "1",
    M81_RESERVATION_ALLOW_TEST_COLLECTION_WIPE: "1",
    MONGODB_URI: URI,
    M81_D2_RESERVATION_INTEGRATION: "1",
    M81_D2_MONGODB_URI: URI,
    M81_D3_RESERVATION_INTEGRATION: "1",
    M81_D3_MONGODB_URI: URI,
    M81_D4_RESERVATION_INTEGRATION: "1",
    M81_D4_MONGODB_URI: URI,
    M81_D5_RESERVATION_INTEGRATION: "1",
    M81_D5_MONGODB_URI: URI,
    M81_D6_RESERVATION_INTEGRATION: "1",
    M81_D6_MONGODB_URI: URI,
    M81_D7_RESERVATION_INTEGRATION: "1",
    M81_D7_MONGODB_URI: URI,
  };

  const unit = await runNodeTest(
    ["test/m81CanaryReservation.m81d2.test.js"],
    { ...process.env }
  );

  const suites = await runNodeTest(
    [
      "test/m81CanaryReservation.m81d2.integration.test.js",
      "test/m81CanaryReservation.m81d3.adversarial.integration.test.js",
      "test/m81CanaryReservation.m81d4.timeAuthority.integration.test.js",
      "test/m81CanaryReservation.m81d5.durability.integration.test.js",
      "test/m81CanaryReservation.m81d6.operationIdentity.integration.test.js",
      "test/m81CanaryReservation.m81d7.journalIntegrity.integration.test.js",
    ],
    baseEnv
  );

  console.log(
    JSON.stringify(
      {
        ok: unit.status === 0 && suites.status === 0,
        unitStatus: unit.status,
        suitesStatus: suites.status,
        database: DB_NAME,
        uriHost: "127.0.0.1",
        port: PORT,
        m81Status: "CRITICAL_OPEN",
        canaryExecutionAllowed: false,
        transportFaults: "simulated via installMongoosePostCommitFault (not kernel TCP)",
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
    })
  );
  process.exitCode = 1;
} finally {
  shutdown();
}
