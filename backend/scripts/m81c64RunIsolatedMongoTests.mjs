#!/usr/bin/env node
/**
 * M8.1-C6.4 helper: start a disposable local mongod and run real + mocked suites.
 * Looks for mongod on PATH, Program Files, or backend/.tmp-mongod (portable extract).
 * Never uses Atlas / production URIs.
 *
 * IMPORTANT: do not use spawnSync for the test runner while mongod stdout/stderr
 * are piped into this process — spawnSync blocks the event loop so mongod log
 * pipes never drain and index builds hang.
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

function waitPort(port, timeoutMs = 60000) {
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

async function waitMongoReady(uri, timeoutMs = 60000) {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() - start < timeoutMs) {
    const client = new MongoClient(uri, {
      serverSelectionTimeoutMS: 2000,
      connectTimeoutMS: 2000,
    });
    try {
      await client.connect();
      await client.db().admin().command({ ping: 1 });
      await client.close();
      return;
    } catch (err) {
      lastErr = err;
      try {
        await client.close();
      } catch {
        /* ignore */
      }
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  throw new Error(`mongod hello timeout: ${lastErr?.message || lastErr}`);
}

function runNodeTest(files, env) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ["--test", "--test-timeout=60000", "--test-concurrency=1", ...files],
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
      detail:
        "Place a portable mongod under backend/.tmp-mongod or install MongoDB Community locally. No Atlas fallback.",
    })
  );
  process.exit(2);
}

const dbPath = mkdtempSync(join(tmpdir(), "otodial-m81c64-"));
const port = 27027;
const uri = `mongodb://127.0.0.1:${port}/otodial-m81c64-tmp`;
mkdirSync(dbPath, { recursive: true });

console.log(
  JSON.stringify(
    {
      mongodPath,
      dbPath,
      port,
      uri,
      note: "isolated disposable mongod — not Atlas/production",
    },
    null,
    2
  )
);

// Ignore mongod logs so pipe backpressure cannot stall the server.
const child = spawn(
  mongodPath,
  ["--dbpath", dbPath, "--port", String(port), "--bind_ip", "127.0.0.1"],
  { stdio: "ignore" }
);

try {
  await waitPort(port, 90000);
  await waitMongoReady(uri, 90000);
  const ver = spawnSync(mongodPath, ["--version"], { encoding: "utf8" });
  console.log(String(ver.stdout || ver.stderr || "").split(/\r?\n/)[0]);

  const envReal = {
    ...process.env,
    M81_C64_REAL_MONGO: "1",
    M81_C64_MONGODB_URI: uri,
  };
  const real = await runNodeTest(
    ["test/telnyxPurchaseResourceIdIndex.m81c64.integration.test.js"],
    envReal
  );

  const mocked = await runNodeTest(
    [
      "test/telnyxNumberPurchaseOperation.m81c63.test.js",
      "test/telnyxNumberPurchaseOperation.m81c62.test.js",
      "test/telnyxNumberPurchaseOperation.m81c61.test.js",
      "test/telnyxNumberPurchaseOperation.m81c6.test.js",
      "test/telnyxNumberPurchaseOperation.m81c5.test.js",
    ],
    { ...process.env }
  );

  console.log(
    JSON.stringify({
      ok: real.status === 0 && mocked.status === 0,
      realStatus: real.status,
      mockedStatus: mocked.status,
      database: "disposable local mongod only",
    })
  );
  process.exitCode = real.status || mocked.status || 0;
} catch (err) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "mongod_boot_failed",
      detail: String(err?.message || err),
    })
  );
  process.exitCode = 2;
} finally {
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

process.exit(process.exitCode || 0);
