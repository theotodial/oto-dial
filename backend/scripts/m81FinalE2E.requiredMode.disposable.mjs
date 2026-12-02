#!/usr/bin/env node
/**
 * M8.1 FINAL E2E — required-mode IPC + privilege boundary on disposable auth RS.
 * No Atlas/production. No canary. No HTTP router mount.
 *
 * Boots local mongod replSet+auth, provisions app/worker identities, starts the
 * real isolation worker, then proves mutations via IPC and denials for the app.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  existsSync,
  readdirSync,
  statSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createConnection, createServer } from "node:net";
import { MongoClient } from "mongodb";
import {
  M81_PROTECTED_COLLECTIONS_CANONICAL,
  buildM81RoleProvisioningCommands,
} from "../src/services/m81MutationIsolation/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const backendRoot = join(__dirname, "..");

const RS_NAME = "m81e2ers";
const DB_NAME = "otodial_m81_e2e";
const ROOT_USER = "m81_e2e_root";
const ROOT_PASS = "m81-e2e-root-disposable-only";
const APP_USER = "otodial_m81_app";
const APP_PASS = "m81-e2e-app-disposable-only";
const WORKER_USER = "otodial_m81_worker";
const WORKER_PASS = "m81-e2e-worker-disposable-only";
const HMAC = "m81-final-e2e-isolation-hmac-secret-32b!!";
const JWT_SECRET = "m81-final-e2e-jwt-secret-for-actor-proof!!";
const INTEGRITY_KEY =
  "test-integrity-key-material-disposable-e2e-only-32plus";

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
    serverSelectionTimeoutMS: 12000,
    connectTimeoutMS: 12000,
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

function runNodeTest(files, env) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ["--test", "--test-concurrency=1", "--test-timeout=180000", ...files],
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
      const pass = [...out.matchAll(/(?:# pass|ℹ pass)\s+(\d+)/g)].pop()?.[1];
      const fail = [...out.matchAll(/(?:# fail|ℹ fail)\s+(\d+)/g)].pop()?.[1];
      const tests = [...out.matchAll(/(?:# tests|ℹ tests)\s+(\d+)/g)].pop()?.[1];
      resolve({
        code: code ?? 1,
        summary: {
          tests: tests ? Number(tests) : null,
          pass: pass ? Number(pass) : null,
          fail: fail ? Number(fail) : null,
        },
        out,
      });
    });
  });
}

async function main() {
  const mongodPath = findMongod();
  if (!mongodPath) {
    console.error(
      JSON.stringify({
        ok: false,
        verdict: "REPOSITORY ACCEPTANCE INCOMPLETE — INSUFFICIENT ENVIRONMENT/EVIDENCE",
        reason: "mongod_not_found",
        canCloseM81: false,
      })
    );
    process.exit(2);
  }

  const mongoPort = await freePort();
  const workerPort = await freePort();
  const dbpath = mkdtempSync(join(tmpdir(), "m81-e2e-mongo-"));
  const keyfile = join(dbpath, "keyfile");
  const replayFile = join(dbpath, "isolation-replay.jsonl");
  writeFileSync(keyfile, "m81e2edisposablekeyfilematerial0001\n");
  if (process.platform !== "win32") spawnSync("chmod", ["600", keyfile]);

  console.log(`[m81-e2e] mongod=${mongodPath} mongoPort=${mongoPort} workerPort=${workerPort}`);

  let mongod = null;
  let worker = null;
  const cleanup = async () => {
    await stopChild(worker);
    await stopChild(mongod);
    try {
      rmSync(dbpath, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  };

  try {
    // Phase 1: noauth
    mongod = startMongod(mongodPath, [
      "--dbpath",
      dbpath,
      "--port",
      String(mongoPort),
      "--bind_ip",
      "127.0.0.1",
      "--replSet",
      RS_NAME,
      "--logpath",
      join(dbpath, "mongod-phase1.log"),
    ]);
    await waitPort(mongoPort);
    const plainUri = `mongodb://127.0.0.1:${mongoPort}/admin?directConnection=true`;
    await withClient(plainUri, async (client) => {
      try {
        await client.db("admin").command({
          replSetInitiate: {
            _id: RS_NAME,
            members: [{ _id: 0, host: `127.0.0.1:${mongoPort}` }],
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
    await stopChild(mongod);
    mongod = null;

    // Phase 2: auth
    mongod = startMongod(mongodPath, [
      "--dbpath",
      dbpath,
      "--port",
      String(mongoPort),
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
    await waitPort(mongoPort);
    const rootUri = `mongodb://${encodeURIComponent(ROOT_USER)}:${encodeURIComponent(ROOT_PASS)}@127.0.0.1:${mongoPort}/admin?authSource=admin&directConnection=true&replicaSet=${RS_NAME}`;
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
      for (const role of cmds.roles) await db.command(role);
      for (const user of cmds.users) await db.command(user);
      for (const c of M81_PROTECTED_COLLECTIONS_CANONICAL) {
        await db.collection(c).insertOne({ _seed: true, slotKey: "seed" });
        await db.collection(c).deleteMany({ _seed: true });
      }
      await db.collection("unrelated_business").insertOne({ ok: 1 });
    });

    const appUri = `mongodb://${encodeURIComponent(APP_USER)}:${encodeURIComponent(APP_PASS)}@127.0.0.1:${mongoPort}/${DB_NAME}?authSource=${DB_NAME}&directConnection=true&replicaSet=${RS_NAME}`;
    const workerUri = `mongodb://${encodeURIComponent(WORKER_USER)}:${encodeURIComponent(WORKER_PASS)}@127.0.0.1:${mongoPort}/${DB_NAME}?authSource=${DB_NAME}&directConnection=true&replicaSet=${RS_NAME}`;

    const keyring = JSON.stringify([
      {
        id: "test-key-e2e-1",
        key: INTEGRITY_KEY,
        testOnly: true,
      },
    ]);

    const workerEnv = {
      ...process.env,
      NODE_ENV: "test",
      M81_MUTATION_ISOLATION_WORKER: "1",
      M81_MUTATION_ISOLATION_MODE: "worker",
      M81_MUTATION_MONGO_URI: workerUri,
      MONGODB_URI: workerUri,
      M81_MUTATION_ISOLATION_HMAC_SECRET: HMAC,
      M81_MUTATION_ISOLATION_HOST: "127.0.0.1",
      M81_MUTATION_ISOLATION_PORT: String(workerPort),
      M81_ISOLATION_REPLAY_STORE_PATH: replayFile,
      JWT_SECRET,
      M81_RESERVATION_DISPOSABLE_TEST: "1",
      M81_RESERVATION_TEST_SUPPORT: "1",
      M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
      M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: keyring,
      M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-e2e",
      M81_CANARY_RESERVATION_LEASE_MS: String(120_000),
      M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(600_000),
      M81_ISOLATION_ENFORCE_PRODUCTION_GUARD: "0",
    };

    worker = spawn(
      process.execPath,
      [join(backendRoot, "scripts", "m81MutationIsolationWorker.mjs")],
      {
        cwd: backendRoot,
        env: workerEnv,
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    let workerOut = "";
    worker.stdout.on("data", (d) => {
      workerOut += d.toString();
    });
    worker.stderr.on("data", (d) => {
      workerOut += d.toString();
    });

    const workerReadyDeadline = Date.now() + 45000;
    while (Date.now() < workerReadyDeadline) {
      if (/m81-mutation-isolation-worker/.test(workerOut) && /"ok":true/.test(workerOut)) {
        break;
      }
      if (worker.exitCode != null) {
        throw new Error(`worker exited early: ${workerOut.slice(-800)}`);
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!/"ok":true/.test(workerOut)) {
      throw new Error(`worker not ready: ${workerOut.slice(-800)}`);
    }
    console.log("[m81-e2e] worker ready");

    const testEnv = {
      ...process.env,
      NODE_ENV: "test",
      M81_FINAL_E2E_ENABLED: "1",
      M81_FINAL_E2E_DB: DB_NAME,
      M81_FINAL_E2E_APP_URI: appUri,
      M81_FINAL_E2E_WORKER_URI: workerUri,
      M81_FINAL_E2E_ROOT_URI: rootUri,
      M81_MUTATION_ISOLATION_MODE: "required",
      M81_MUTATION_ISOLATION_HMAC_SECRET: HMAC,
      M81_MUTATION_ISOLATION_HOST: "127.0.0.1",
      M81_MUTATION_ISOLATION_PORT: String(workerPort),
      M81_MUTATION_ISOLATION_TIMEOUT_MS: "30000",
      MONGODB_URI: appUri,
      JWT_SECRET,
      M81_RESERVATION_DISPOSABLE_TEST: "1",
      M81_RESERVATION_TEST_SUPPORT: "1",
      M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
      M81_RESERVATION_AUDIT_INTEGRITY_KEYRING: keyring,
      M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-e2e",
      M81_CANARY_RESERVATION_LEASE_MS: String(120_000),
      M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(600_000),
      M81_ISOLATION_REPLAY_STORE_PATH: replayFile,
      M81_FINAL_E2E_REPLAY_PATH: replayFile,
      M81_FINAL_E2E_WORKER_PID: String(worker.pid || ""),
    };

    const result = await runNodeTest(
      ["test/m81FinalE2E.requiredMode.authrs.test.js"],
      testEnv
    );

    if (result.code !== 0) {
      console.error(
        "[m81-e2e] worker log tail:\n",
        workerOut.slice(-4000)
      );
    }

    console.log(
      JSON.stringify({
        ok: result.code === 0,
        e2eExit: result.code,
        e2eTests: result.summary,
        identities: {
          appUser: APP_USER,
          workerUser: WORKER_USER,
          dbName: DB_NAME,
          rsName: RS_NAME,
        },
        canCloseM81: false,
        canaryExecutionAllowed: false,
        operationallyVerified: false,
        verdict:
          result.code === 0
            ? "REPOSITORY ACCEPTANCE PASSED"
            : "REPOSITORY ACCEPTANCE FAILED — REPRODUCIBLE DEFECT",
      })
    );

    await cleanup();
    process.exit(result.code);
  } catch (err) {
    console.error("[m81-e2e] FAILED:", err?.stack || err?.message || err);
    console.log(
      JSON.stringify({
        ok: false,
        verdict: "REPOSITORY ACCEPTANCE INCOMPLETE — INSUFFICIENT ENVIRONMENT/EVIDENCE",
        reason: String(err?.message || err).slice(0, 300),
        canCloseM81: false,
        canaryExecutionAllowed: false,
        operationallyVerified: false,
      })
    );
    await cleanup();
    process.exit(1);
  }
}

main();
