#!/usr/bin/env node
/**
 * D73 — Run webhookClaimOwnership against disposable local single-node RS.
 * Never Atlas/production. Rejects non-local URIs.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  existsSync,
  readdirSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createConnection } from "node:net";
import { MongoClient } from "mongodb";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const backendRoot = join(__dirname, "..");
const PORT = 27072;
const REPL_SET = "rsD73";
const DB_NAME = "otodial-d73-webhook";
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
  return (
    findMongodRecursive(join(backendRoot, ".tmp-mongod")) ||
    [
      "C:\\Program Files\\MongoDB\\Server\\9.0\\bin\\mongod.exe",
      "C:\\Program Files\\MongoDB\\Server\\8.0\\bin\\mongod.exe",
      "C:\\Program Files\\MongoDB\\Server\\7.0\\bin\\mongod.exe",
    ].find((p) => existsSync(p)) ||
    null
  );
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
        if (Date.now() - start > timeoutMs) reject(new Error("port_timeout"));
        else setTimeout(tryOnce, 250);
      });
    };
    tryOnce();
  });
}

async function initiateReplicaSet() {
  const client = new MongoClient(DIRECT_URI, {
    serverSelectionTimeoutMS: 15000,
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
    } catch (e) {
      if (!/already initialized/i.test(String(e?.message || e))) throw e;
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
        return { ok: true };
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
  throw new Error(`primary_timeout: ${lastErr?.message || lastErr}`);
}

function runNodeTest(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--test", "--test-timeout=120000", ...args], {
      cwd: backendRoot,
      env,
      stdio: "inherit",
    });
    child.on("exit", (code, signal) => resolve({ code: code ?? 1, signal }));
  });
}

const identity = describeMongoUriIdentity(URI, "D73_DISPOSABLE");
if (!identity.looksLocal) {
  console.error(JSON.stringify({ blocked: true, reason: "uri_not_local", identity }));
  process.exit(2);
}

const mongodPath = findMongod();
if (!mongodPath) {
  console.error(JSON.stringify({ blocked: true, reason: "mongod_not_found" }));
  process.exit(2);
}

const dbPath = mkdtempSync(join(tmpdir(), "otodial-d73-rs-"));
console.log(JSON.stringify({ mongodPath, dbPath, port: PORT, uri: URI }, null, 2));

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
  await waitPort(PORT);
  await initiateReplicaSet();
  await waitPrimary();
  const result = await runNodeTest(["test/webhookClaimOwnership.test.js"], {
    ...process.env,
    NODE_ENV: "test",
    MONGODB_URI: URI,
  });
  console.log(JSON.stringify({ d73WebhookOwnership: result }, null, 2));
  process.exit(result.code === 0 ? 0 : 1);
} catch (e) {
  console.error(JSON.stringify({ blocked: true, error: String(e?.message || e) }));
  process.exit(2);
} finally {
  shutdown();
}
