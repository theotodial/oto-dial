#!/usr/bin/env node
/**
 * Disposable local MongoDB replica set WITH AUTH for M8.1 privilege boundary tests.
 * Never contacts Atlas/production. Ephemeral dbpath + users only.
 *
 * Boot strategy (reliable on Windows):
 *  1) Start mongod replSet without auth → initiate → create root user
 *  2) Restart with --auth --keyFile → provision least-privilege roles/users
 *  3) Run unit + adversarial suites
 */
import { spawn, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  existsSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createConnection, createServer } from "node:net";
import { MongoClient } from "mongodb";
import {
  M81_PROTECTED_COLLECTIONS_CANONICAL,
  buildM81RoleProvisioningCommands,
  M81_APP_ROLE_NAME,
  M81_WORKER_ROLE_NAME,
} from "../src/services/m81MutationIsolation/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const backendRoot = join(__dirname, "..");

const RS_NAME = "m81privrs";
const DB_NAME = "otodial_m81_priv";
const ROOT_USER = "m81_root";
const ROOT_PASS = "m81-root-disposable-only";
const APP_USER = "otodial_m81_app";
const APP_PASS = "m81-app-disposable-only";
const WORKER_USER = "otodial_m81_worker";
const WORKER_PASS = "m81-worker-disposable-only";
const BAD_WORKER_USER = "otodial_m81_bad_worker";
const BAD_WORKER_PASS = "m81-bad-worker-disposable";
const BROAD_APP_USER = "otodial_m81_broad_app";
const BROAD_APP_PASS = "m81-broad-app-disposable";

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
  return (
    [
      "C:\\Program Files\\MongoDB\\Server\\9.0\\bin\\mongod.exe",
      "C:\\Program Files\\MongoDB\\Server\\8.0\\bin\\mongod.exe",
      "C:\\Program Files\\MongoDB\\Server\\7.0\\bin\\mongod.exe",
    ].find((p) => existsSync(p)) || null
  );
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

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

async function withClient(uri, fn) {
  const client = new MongoClient(uri, {
    serverSelectionTimeoutMS: 10000,
    connectTimeoutMS: 10000,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.close().catch(() => {});
  }
}

function startMongod(mongodPath, args) {
  return spawn(mongodPath, args, { stdio: ["ignore", "ignore", "ignore"] });
}

async function stopChild(child) {
  if (!child || child.killed) return;
  try {
    child.kill("SIGTERM");
  } catch {
    /* ignore */
  }
  await new Promise((r) => setTimeout(r, 800));
  try {
    child.kill("SIGKILL");
  } catch {
    /* ignore */
  }
  await new Promise((r) => setTimeout(r, 400));
}

async function waitPrimary(uri, timeoutMs = 60000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const ok = await withClient(uri, async (client) => {
        const hello = await client.db("admin").command({ hello: 1 });
        return Boolean(hello.isWritablePrimary || hello.ismaster);
      });
      if (ok) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error("replica set primary timeout");
}

function runTests(files, env) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ["--test", "--test-concurrency=1", "--test-timeout=120000", ...files],
      { cwd: backendRoot, env, stdio: ["ignore", "pipe", "pipe"] }
    );
    let out = "";
    child.stdout.on("data", (d) => {
      const s = d.toString();
      out += s;
      process.stdout.write(s);
    });
    child.stderr.on("data", (d) => {
      const s = d.toString();
      out += s;
      process.stderr.write(s);
    });
    child.on("close", (code) => {
      const pass = [...out.matchAll(/# pass\s+(\d+)/g)].pop()?.[1];
      const fail = [...out.matchAll(/# fail\s+(\d+)/g)].pop()?.[1];
      const tests = [...out.matchAll(/# tests\s+(\d+)/g)].pop()?.[1];
      resolve({
        code: code ?? 1,
        summary: {
          tests: tests ? Number(tests) : null,
          pass: pass ? Number(pass) : null,
          fail: fail ? Number(fail) : null,
        },
      });
    });
  });
}

async function main() {
  const mongodPath = findMongod();
  if (!mongodPath) {
    console.error("mongod not found");
    process.exit(2);
  }

  const port = await freePort();
  const dbpath = mkdtempSync(join(tmpdir(), "m81-priv-mongo-"));
  const keyfile = join(dbpath, "keyfile");
  writeFileSync(keyfile, "m81privdisposablekeyfilematerial0001\n");
  if (process.platform !== "win32") spawnSync("chmod", ["600", keyfile]);

  console.log(`[m81-priv] mongod=${mongodPath} port=${port}`);
  console.log(`[m81-priv] dbpath=${dbpath}`);

  let child = null;
  const cleanup = async () => {
    await stopChild(child);
    try {
      rmSync(dbpath, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  };

  try {
    // ---- Phase 1: no auth ----
    child = startMongod(mongodPath, [
      "--dbpath",
      dbpath,
      "--port",
      String(port),
      "--bind_ip",
      "127.0.0.1",
      "--replSet",
      RS_NAME,
      "--logpath",
      join(dbpath, "mongod-phase1.log"),
    ]);
    await waitPort(port);

    const plainUri = `mongodb://127.0.0.1:${port}/admin?directConnection=true`;
    await withClient(plainUri, async (client) => {
      try {
        await client.db("admin").command({
          replSetInitiate: {
            _id: RS_NAME,
            members: [{ _id: 0, host: `127.0.0.1:${port}` }],
          },
        });
      } catch (e) {
        if (!/already initialized/i.test(String(e?.message || e))) throw e;
      }
    });
    await waitPrimary(plainUri);
    await withClient(plainUri, async (client) => {
      await client.db("admin").command({
        createUser: ROOT_USER,
        pwd: ROOT_PASS,
        roles: [{ role: "root", db: "admin" }],
      });
    });

    await stopChild(child);
    child = null;

    // ---- Phase 2: auth + keyFile ----
    child = startMongod(mongodPath, [
      "--dbpath",
      dbpath,
      "--port",
      String(port),
      "--bind_ip",
      "127.0.0.1",
      "--replSet",
      RS_NAME,
      "--keyFile",
      keyfile,
      "--auth",
      "--logpath",
      join(dbpath, "mongod-phase2.log"),
    ]);
    await waitPort(port);

    const rootUri = `mongodb://${encodeURIComponent(ROOT_USER)}:${encodeURIComponent(ROOT_PASS)}@127.0.0.1:${port}/admin?authSource=admin&directConnection=true&replicaSet=${RS_NAME}`;
    await waitPrimary(rootUri);

    await withClient(rootUri, async (client) => {
      const db = client.db(DB_NAME);
      const cmds = buildM81RoleProvisioningCommands({
        dbName: DB_NAME,
        appUserName: APP_USER,
        workerUserName: WORKER_USER,
        appPassword: APP_PASS,
        workerPassword: WORKER_PASS,
        appUnrelatedWriteCollections: ["unrelated_business"],
      });

      for (const role of cmds.roles) {
        await db.command(role);
      }
      for (const user of cmds.users) {
        await db.command(user);
      }

      await db.command({
        createRole: "otodial_m81_bad_worker_role",
        privileges: M81_PROTECTED_COLLECTIONS_CANONICAL.map((collection) => ({
          resource: { db: DB_NAME, collection },
          actions: ["find", "update", "remove", "createIndex", "createCollection"],
        })),
        roles: [],
      });
      await db.command({
        createUser: BAD_WORKER_USER,
        pwd: BAD_WORKER_PASS,
        roles: [{ role: "otodial_m81_bad_worker_role", db: DB_NAME }],
      });

      await db.command({
        createUser: BROAD_APP_USER,
        pwd: BROAD_APP_PASS,
        roles: [{ role: "readWrite", db: DB_NAME }],
      });

      for (const c of M81_PROTECTED_COLLECTIONS_CANONICAL) {
        await db.collection(c).insertOne({ _seed: true, slotKey: "seed" });
        await db.collection(c).deleteMany({ _seed: true });
      }
      await db.collection("unrelated_business").insertOne({ ok: 1 });
      console.log("[m81-priv] provisioned", M81_APP_ROLE_NAME, M81_WORKER_ROLE_NAME);
    });

    const appUri = `mongodb://${encodeURIComponent(APP_USER)}:${encodeURIComponent(APP_PASS)}@127.0.0.1:${port}/${DB_NAME}?authSource=${DB_NAME}&directConnection=true&replicaSet=${RS_NAME}`;
    const workerUri = `mongodb://${encodeURIComponent(WORKER_USER)}:${encodeURIComponent(WORKER_PASS)}@127.0.0.1:${port}/${DB_NAME}?authSource=${DB_NAME}&directConnection=true&replicaSet=${RS_NAME}`;
    const badWorkerUri = `mongodb://${encodeURIComponent(BAD_WORKER_USER)}:${encodeURIComponent(BAD_WORKER_PASS)}@127.0.0.1:${port}/${DB_NAME}?authSource=${DB_NAME}&directConnection=true&replicaSet=${RS_NAME}`;
    const broadAppUri = `mongodb://${encodeURIComponent(BROAD_APP_USER)}:${encodeURIComponent(BROAD_APP_PASS)}@127.0.0.1:${port}/${DB_NAME}?authSource=${DB_NAME}&directConnection=true&replicaSet=${RS_NAME}`;

    const env = {
      ...process.env,
      M81_PRIVILEGE_TEST_DB: DB_NAME,
      M81_PRIVILEGE_TEST_APP_URI: appUri,
      M81_PRIVILEGE_TEST_WORKER_URI: workerUri,
      M81_PRIVILEGE_TEST_BAD_WORKER_URI: badWorkerUri,
      M81_PRIVILEGE_TEST_BROAD_APP_URI: broadAppUri,
      M81_PRIVILEGE_TEST_ROOT_URI: rootUri,
      M81_PRIVILEGE_TEST_ENABLED: "1",
    };

    const unit = await runTests(["test/m81PrivilegeBoundary.unit.test.js"], env);
    const adv = await runTests(
      ["test/m81PrivilegeBoundary.adversarial.authrs.test.js"],
      env
    );

    const exitCode = unit.code !== 0 ? unit.code : adv.code;
    console.log(
      JSON.stringify({
        ok: exitCode === 0,
        unitExit: unit.code,
        adversarialExit: adv.code,
        unitTests: unit.summary,
        adversarialTests: adv.summary,
        canCloseM81: false,
        canaryExecutionAllowed: false,
        operationallyVerified: false,
      })
    );
    await cleanup();
    process.exit(exitCode);
  } catch (err) {
    console.error("[m81-priv] FAILED:", err?.stack || err?.message || err);
    await cleanup();
    process.exit(1);
  }
}

main();
