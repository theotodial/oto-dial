#!/usr/bin/env node
/**
 * M8.1-D17: disposable local THREE-member replica set + failover suites.
 * Never Atlas/production. Stops all mongods and removes dbpaths on exit.
 *
 * If mongod cannot bind three local ports, exits with an explicit limitation
 * report — do not claim multi-node coverage from a single-node RS.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  writeFileSync,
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
const REPL_SET = "rsD17";
const DB_NAME = "otodial-m81d17";
const PORTS = [27040, 27041, 27042];
const SEEDS = PORTS.map((p) => `127.0.0.1:${p}`).join(",");
const URI = `mongodb://${SEEDS}/${DB_NAME}?replicaSet=${REPL_SET}`;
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
        if (Date.now() - start > timeoutMs) reject(new Error(`port ${port} timeout`));
        else setTimeout(tryOnce, 250);
      });
    };
    tryOnce();
  });
}

async function initiateReplicaSet() {
  const direct = `mongodb://127.0.0.1:${PORTS[0]}/admin`;
  const client = new MongoClient(direct, {
    serverSelectionTimeoutMS: 5000,
    directConnection: true,
  });
  await client.connect();
  try {
    try {
      await client.db("admin").command({
        replSetInitiate: {
          _id: REPL_SET,
          members: PORTS.map((port, i) => ({
            _id: i,
            host: `127.0.0.1:${port}`,
          })),
        },
      });
    } catch (err) {
      if (!/already initialized/i.test(String(err?.message || err))) throw err;
    }
  } finally {
    await client.close().catch(() => {});
  }
}

async function waitPrimary(timeoutMs = 120000) {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() - start < timeoutMs) {
    const client = new MongoClient(URI, {
      serverSelectionTimeoutMS: 4000,
      connectTimeoutMS: 4000,
    });
    try {
      await client.connect();
      const hello = await client.db("admin").command({ hello: 1 });
      const status = await client.db("admin").command({ replSetGetStatus: 1 });
      await client.db(DB_NAME).command({ ping: 1 });
      const members = (status.members || []).map((m) => ({
        name: m.name,
        stateStr: m.stateStr,
        health: m.health,
      }));
      await client.close();
      if (hello.isWritablePrimary || hello.ismaster) {
        return {
          databaseName: DB_NAME,
          uri: URI,
          ports: PORTS,
          replSet: REPL_SET,
          primary: hello.me || hello.primary,
          members,
          memberCount: members.length,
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

/** D35: suite wall budget — D24.1 stress has its own 420s test timeout + internal deadline. */
const SUITE_TEST_TIMEOUT_MS = Math.max(
  60_000,
  Number(process.env.M81_D17_SUITE_TEST_TIMEOUT_MS || 480_000) || 480_000
);

function runNodeTest(files, env) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        "--test",
        `--test-timeout=${SUITE_TEST_TIMEOUT_MS}`,
        "--test-concurrency=1",
        ...files,
      ],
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
      multiNodeCoverage: false,
      detail: "No local mongod — refuse Atlas fallback; multi-node failover NOT proven",
    })
  );
  process.exit(2);
}

const rootDbPath = mkdtempSync(join(tmpdir(), "otodial-m81d17-rs3-"));
const children = [];
const dbPaths = [];

function shutdown() {
  for (const c of children) {
    try {
      c.kill();
    } catch {
      /* ignore */
    }
  }
  try {
    rmSync(rootDbPath, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

process.on("exit", shutdown);
process.on("SIGINT", () => {
  shutdown();
  process.exit(130);
});

console.log(
  JSON.stringify(
    {
      mongodPath,
      rootDbPath,
      ports: PORTS,
      uri: URI,
      databaseName: DB_NAME,
      topology: "three-member-replica-set",
      note: "disposable local multi-node RS — not Atlas/production",
    },
    null,
    2
  )
);

try {
  for (const port of PORTS) {
    const dbPath = join(rootDbPath, `n${port}`);
    mkdirSync(dbPath, { recursive: true });
    dbPaths.push(dbPath);
    const child = spawn(
      mongodPath,
      [
        "--dbpath",
        dbPath,
        "--port",
        String(port),
        "--bind_ip",
        "127.0.0.1",
        "--replSet",
        REPL_SET,
      ],
      { stdio: "ignore" }
    );
    children.push(child);
  }

  for (const port of PORTS) {
    await waitPort(port, 90000);
  }
  await initiateReplicaSet();
  const id = await waitPrimary(120000);
  if (id.memberCount < 3) {
    throw new Error(`expected 3 members, got ${id.memberCount}`);
  }
  console.log(JSON.stringify({ ok: true, verifiedTopology: id }, null, 2));

  // Publish topology for integration tests (stepdown helpers).
  const topoFile = join(rootDbPath, "topology.json");
  writeFileSync(
    topoFile,
    JSON.stringify(
      {
        uri: URI,
        ports: PORTS,
        replSet: REPL_SET,
        databaseName: DB_NAME,
        primary: id.primary,
        members: id.members,
      },
      null,
      2
    )
  );

  const uriGate = assertLocalDisposableMongoUri(URI, {
    expectedDatabaseName: DB_NAME,
    expectedReplicaSet: REPL_SET,
    sourceHint: "M81_D17_MONGODB_URI",
  });
  if (!uriGate.ok) {
    throw new Error(`d17_uri_gate:${uriGate.reason}`);
  }

  const INTEGRITY_KEY = "d241-disposable-integrity-key-32c!";
  const baseEnv = buildDisposableChildProcessEnv({
    parentEnv: process.env,
    localUriOk: true,
    integrityKey: INTEGRITY_KEY,
    overrides: {
      M81_D17_RESERVATION_INTEGRATION: "1",
      M81_D17_MONGODB_URI: URI,
      M81_D17_TOPOLOGY_FILE: topoFile,
      M81_D17_MULTI_NODE: "1",
      M81_D241_RESERVATION_INTEGRATION: "1",
      M81_D241_MONGODB_URI: URI,
      M81_D241_WORKER_COUNT: "8",
      M81_D241_STRESS_ITERS: "10",
      // D35: bounded stress — election wait 30s, overall stress budget 360s, min 3 iters.
      M81_D241_STRESS_BUDGET_MS: "360000",
      M81_D241_ELECTION_WAIT_MS: "30000",
      M81_D241_STRESS_MIN_ITERS: "3",
      M81_D17_SUITE_TEST_TIMEOUT_MS: String(SUITE_TEST_TIMEOUT_MS),
      M81_D25_RESERVATION_INTEGRATION: "1",
      M81_D25_MONGODB_URI: URI,
      M81_D25_ENABLED: "1",
      M81_D25_WORKER_COUNT: "8",
      M81_D25_STRESS_ITERS: "8",
      M81_D26_RESERVATION_INTEGRATION: "1",
      M81_D26_MONGODB_URI: URI,
      M81_D26_ENABLED: "1",
      M81_D26_WORKER_COUNT: "16",
      M81_D26_DENY_TOTAL: "50",
      M81_D27_RESERVATION_INTEGRATION: "1",
      M81_D27_MONGODB_URI: URI,
      M81_D27_ENABLED: "1",
      M81_D27_WORKER_COUNT: "16",
      M81_D27_DENY_TOTAL: "50",
      M81_D28_RESERVATION_INTEGRATION: "1",
      M81_D28_MONGODB_URI: URI,
      M81_D28_ENABLED: "1",
      M81_D28_WORKER_COUNT: "4",
      M81_D28_STRESS_ITERS: "3",
      M81_D281_RESERVATION_INTEGRATION: "1",
      M81_D281_MONGODB_URI: URI,
      M81_D281_ENABLED: "1",
      M81_D281_WORKER_COUNT: "8",
      M81_D281_STRESS_ITERS: "20",
      M81_D281_INSTANCE_COUNT: "3",
      M81_D29_RESERVATION_INTEGRATION: "1",
      M81_D29_MONGODB_URI: URI,
      M81_D29_ENABLED: "1",
      M81_D29_WORKER_COUNT: "8",
      M81_D29_STRESS_ITERS: "20",
      M81_D16_RESERVATION_INTEGRATION: "1",
      M81_D16_MONGODB_URI: URI,
      // Optional webhook ownership against disposable local URI only.
      MONGODB_URI: URI,
    },
  });

  const afterBuild = snapshotEnvKeys(process.env);
  for (const k of Object.keys(parentEnvSnapshot)) {
    if (parentEnvSnapshot[k] !== afterBuild[k]) {
      throw new Error(`d17_parent_env_mutated:${k}`);
    }
  }

  const unit = await runNodeTest(
    ["test/m81CanaryReservation.m81d17.failover.test.js"],
    buildDisposableChildProcessEnv({
      parentEnv: process.env,
      localUriOk: true,
      overrides: {},
    })
  );

  const filter = String(process.env.M81_D17_SUITE_FILTER || "").trim();
  const suiteFiles =
    filter === "d281"
      ? [
          "test/m81CanaryReservation.m81d28.outcomeRecovery.integration.test.js",
          "test/m81CanaryReservation.m81d281.multiInstance.integration.test.js",
        ]
      : filter === "d29"
        ? [
            "test/m81CanaryReservation.m81d29.crossBoundary.integration.test.js",
            "test/m81CanaryReservation.m81d281.multiInstance.integration.test.js",
          ]
        : filter === "d30"
          ? [
              "test/m81CanaryReservation.m81d29.crossBoundary.integration.test.js",
              "test/m81CanaryReservation.m81d281.multiInstance.integration.test.js",
            ]
          : filter === "d31" ||
              filter === "d311" ||
              filter === "d312" ||
              filter === "d313" ||
              filter === "d32"
            ? [
                "test/m81CanaryReservation.m81d29.crossBoundary.integration.test.js",
                "test/m81CanaryReservation.m81d281.multiInstance.integration.test.js",
              ]
          : [
              "test/m81CanaryReservation.m81d17.integration.test.js",
              "test/m81CanaryReservation.m81d241.multiNode.integration.test.js",
              "test/m81CanaryReservation.m81d25.deniedAudit.integration.test.js",
              "test/m81CanaryReservation.m81d26.chainSequencing.integration.test.js",
              "test/m81CanaryReservation.m81d27.persistenceBoundary.integration.test.js",
              "test/m81CanaryReservation.m81d28.outcomeRecovery.integration.test.js",
              "test/m81CanaryReservation.m81d281.multiInstance.integration.test.js",
              "test/m81CanaryReservation.m81d29.crossBoundary.integration.test.js",
              "test/webhookClaimOwnership.test.js",
            ];
  const suites = await runNodeTest(suiteFiles, baseEnv);

  const parseCounts = (stdout) => {
    const pass = (stdout.match(/ℹ pass\s+(\d+)/) || stdout.match(/# pass\s+(\d+)/) || [])[1];
    const fail = (stdout.match(/ℹ fail\s+(\d+)/) || stdout.match(/# fail\s+(\d+)/) || [])[1];
    const skip = (stdout.match(/ℹ skipped\s+(\d+)/) || stdout.match(/# skip\s+(\d+)/) || [])[1];
    const tests = (stdout.match(/ℹ tests\s+(\d+)/) || stdout.match(/# tests\s+(\d+)/) || [])[1];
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
        unitCounts: parseCounts(unit.stdout),
        suiteCounts: parseCounts(suites.stdout),
        database: DB_NAME,
        uriHost: "127.0.0.1",
        ports: PORTS,
        topology: "three-member-replica-set",
        replicaSet: REPL_SET,
        multiNodeCoverage: true,
        d241Included: true,
        m81Status: "CRITICAL_OPEN",
        canaryExecutionAllowed: false,
        operationallyVerified: false,
        canCloseM81: false,
        note: "D17/D24.1 three-member disposable RS; not Atlas/production",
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
      multiNodeCoverage: false,
      detail: String(err?.message || err),
      note: "Do not claim multi-node failover coverage without a verified 3-member RS.",
    })
  );
  process.exitCode = 1;
} finally {
  shutdown();
}
