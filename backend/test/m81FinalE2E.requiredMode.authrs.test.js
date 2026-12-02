/**
 * M8.1 FINAL E2E — required-mode IPC + privilege boundary (auth RS).
 * Invoked by scripts/m81FinalE2E.requiredMode.disposable.mjs with env set.
 */
import assert from "node:assert/strict";
import { describe, test, before, after, beforeEach } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { MongoClient } from "mongodb";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import {
  M81_PROTECTED_COLLECTIONS_CANONICAL,
  verifyM81MongoPrivileges,
  runM81PrivilegeVerification,
  __forceM81PrivilegeGateForTests,
  __resetM81PrivilegeGateForTests,
  assertInProcessM81MutationAllowed,
  handleIsolationFrame,
  signIsolationRequest,
  mintIsolationNonce,
  claimIsolationReplayKey,
  configureIsolationReplayDurableStore,
  __resetIsolationReplayGuardForTests,
} from "../src/services/m81MutationIsolation/index.js";
import { M81_CANARY_RESERVATION_ADMIN_ROLE } from "../src/services/m81CanaryReservationMutationAuthority.validators.js";
import {
  M81_RESERVATION_AUTHORITY_SOURCES,
  sealReservationMutationAuthority,
} from "../src/services/m81CanaryReservationMutationAuthority.seal.js";
import { mintReservationDeploymentBinding } from "../src/services/m81CanaryReservationDeploymentIdentity.js";
import {
  acquireCanaryReservation,
  buildReservationBinding,
} from "../src/services/m81CanaryReservationService.js";
import { M81_CANARY_SLOT_KEY } from "../src/models/M81CanaryReservation.js";

const enabled = String(process.env.M81_FINAL_E2E_ENABLED || "") === "1";
const DB = process.env.M81_FINAL_E2E_DB || "otodial_m81_e2e";
const APP_URI = process.env.M81_FINAL_E2E_APP_URI || "";
const WORKER_URI = process.env.M81_FINAL_E2E_WORKER_URI || "";
const HMAC = process.env.M81_MUTATION_ISOLATION_HMAC_SECRET || "";
const JWT_SECRET = process.env.JWT_SECRET || "";
const HOST = process.env.M81_MUTATION_ISOLATION_HOST || "127.0.0.1";
const PORT = Number(process.env.M81_MUTATION_ISOLATION_PORT || 0);

function skip() {
  return !enabled;
}

function binding(overrides = {}) {
  return buildReservationBinding({
    evidenceFingerprint: "fp-e2e-final-1",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-e2e",
    e164: "+15551234999",
    providerPhoneNumberId: "pn-e2e-1",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-e2e-1",
    ownerUserId: "owner-e2e-1",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-e2e-1",
    credentialStatus: "ready",
    credentialConnectionId: "cred-conn-e2e-1",
    inboundConnectionId: "cc-e2e-1",
    credentialConnectionEnvId: "cred-conn-e2e-1",
    deliveryEnabled: true,
    sharedInboundBindAllowed: false,
    ...overrides,
  });
}

function requiredEnv(extra = {}) {
  return {
    ...process.env,
    M81_MUTATION_ISOLATION_MODE: "required",
    M81_MUTATION_ISOLATION_HMAC_SECRET: HMAC,
    M81_MUTATION_ISOLATION_HOST: HOST,
    M81_MUTATION_ISOLATION_PORT: String(PORT),
    M81_MUTATION_ISOLATION_TIMEOUT_MS: "30000",
    JWT_SECRET,
    NODE_ENV: "test",
    M81_RESERVATION_DISPOSABLE_TEST: "1",
    M81_RESERVATION_TEST_SUPPORT: "1",
    M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-e2e",
    ...extra,
  };
}

async function connect(uri) {
  const client = new MongoClient(uri, {
    serverSelectionTimeoutMS: 12000,
    connectTimeoutMS: 12000,
  });
  await client.connect();
  return client;
}

function mintHttpAuthority(actorAdminId = "admin-e2e-1") {
  const deploy = mintReservationDeploymentBinding();
  return sealReservationMutationAuthority({
    actorAdminId,
    authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.HTTP_ADMIN,
    permission: "reservation_mutate",
    adminRoles: [M81_CANARY_RESERVATION_ADMIN_ROLE],
    allowedActions: ["acquire"],
    deploymentBinding: deploy.binding || {
      fingerprint: "e2e-app-placeholder",
      unbound: true,
    },
  });
}

function mintProof(actorAdminId = "admin-e2e-1", roles = [M81_CANARY_RESERVATION_ADMIN_ROLE]) {
  return jwt.sign(
    { userId: actorAdminId, adminRoles: roles, role: "admin" },
    JWT_SECRET,
    { expiresIn: "5m" }
  );
}

describe("M8.1 FINAL E2E required-mode auth RS", { skip: skip() }, () => {
  /** @type {import('mongodb').MongoClient} */
  let appClient;
  /** @type {import('mongodb').MongoClient} */
  let workerClient;

  before(async () => {
    appClient = await connect(APP_URI);
    workerClient = await connect(WORKER_URI);
    await mongoose.connect(APP_URI, { serverSelectionTimeoutMS: 12000 });
  });

  after(async () => {
    await mongoose.disconnect().catch(() => {});
    await appClient?.close().catch(() => {});
    await workerClient?.close().catch(() => {});
  });

  beforeEach(() => {
    __resetM81PrivilegeGateForTests();
    __resetIsolationReplayGuardForTests();
  });

  test("1. app privilege verification accepts restricted identity", async () => {
    const r = await verifyM81MongoPrivileges(appClient.db(DB), "application", {
      dbName: DB,
    });
    assert.equal(r.ok, true, JSON.stringify(r));
  });

  test("2. worker privilege verification accepts mutation identity", async () => {
    const r = await verifyM81MongoPrivileges(workerClient.db(DB), "worker", {
      dbName: DB,
    });
    assert.equal(r.ok, true, JSON.stringify(r));
  });

  test("3. app cannot directly mutate protected collections", async () => {
    const db = appClient.db(DB);
    let denied = 0;
    for (const c of M81_PROTECTED_COLLECTIONS_CANONICAL) {
      try {
        await db.collection(c).insertOne({
          slotKey: M81_CANARY_SLOT_KEY,
          adversarial: true,
        });
      } catch {
        denied += 1;
      }
    }
    assert.equal(denied, M81_PROTECTED_COLLECTIONS_CANONICAL.length);
  });

  test("4. required-mode refuses in-process mutation (no fallback)", () => {
    const g = assertInProcessM81MutationAllowed(requiredEnv(), {
      action: "acquire",
    });
    assert.equal(g.ok, false);
  });

  test("5. privilege gate must be verified before IPC routing", async () => {
    __resetM81PrivilegeGateForTests();
    const res = await acquireCanaryReservation({
      env: requiredEnv(),
      operationId: "e2e-gate-block",
      reason: "e2e",
      binding: binding(),
    });
    assert.equal(res.ok, false);
    assert.equal(res.reason, "privilege_gate_not_verified");
  });

  test("6-9. authorized acquire via IPC; persisted mutation; JWT path", async () => {
    const verified = await runM81PrivilegeVerification({
      connection: mongoose.connection,
      env: requiredEnv(),
      profile: "application",
    });
    assert.equal(verified.ok, true, JSON.stringify(verified));

    const opId = `e2e-acq-${Date.now()}`;
    const result = await acquireCanaryReservation({
      env: requiredEnv(),
      mutationAuthority: mintHttpAuthority(),
      actorProofJwt: mintProof(),
      actorAdminId: "admin-e2e-1",
      reason: "final-e2e-acquire",
      binding: binding(),
      operationId: opId,
    });

    assert.equal(result.ok, true, JSON.stringify(result));
    assert.ok(Number(result.fencingGeneration) >= 1);
    assert.equal(result.canaryExecutionAllowed, false);

    const slot = await appClient
      .db(DB)
      .collection("m81canaryreservations")
      .findOne({ slotKey: M81_CANARY_SLOT_KEY });
    assert.ok(slot, "slot must exist after worker acquire");
    assert.equal(slot.status, "reserved");
    assert.ok(Number(slot.fencingGeneration) >= 1);

    const op = await appClient
      .db(DB)
      .collection("m81canaryreservationoperations")
      .findOne({ operationId: opId });
    assert.ok(op, "journal row must exist");
  });

  test("10a. generic admin JWT rejected at worker attestation", async () => {
    const body = {
      v: 1,
      action: "acquire",
      ts: Date.now(),
      nonce: mintIsolationNonce(),
      operationId: "e2e-bad-role",
      payload: {
        isolationAttestation: {
          actorAdminId: "admin-e2e-1",
          authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.HTTP_ADMIN,
        },
        actorProofJwt: mintProof("admin-e2e-1", ["admin"]),
      },
    };
    const frame = { body, signature: signIsolationRequest(body, HMAC) };
    const res = await handleIsolationFrame(frame, {
      env: { ...requiredEnv(), M81_MUTATION_ISOLATION_WORKER: "1" },
      executors: { acquire: async () => ({ ok: true }) },
    });
    assert.equal(res.ok, false);
    assert.equal(res.reason, "actor_proof_missing_reservation_admin_role");
  });

  test("10b. replayed IPC frame rejected", async () => {
    const body = {
      v: 1,
      action: "health",
      ts: Date.now(),
      nonce: mintIsolationNonce(),
      operationId: null,
      payload: {},
    };
    const frame = { body, signature: signIsolationRequest(body, HMAC) };
    const a = await handleIsolationFrame(frame, {
      env: requiredEnv(),
      executors: {},
    });
    const b = await handleIsolationFrame(frame, {
      env: requiredEnv(),
      executors: {},
    });
    assert.equal(a.ok, true);
    assert.equal(b.ok, false);
    assert.equal(b.reason, "replay_detected");
  });

  test("10c. worker unavailable does not enable local mutation", async () => {
    __forceM81PrivilegeGateForTests({ ok: true, profile: "application" });
    const res = await acquireCanaryReservation({
      env: requiredEnv({
        M81_MUTATION_ISOLATION_PORT: "27991",
        M81_MUTATION_ISOLATION_TIMEOUT_MS: "400",
      }),
      operationId: "e2e-no-worker",
      reason: "e2e",
      binding: binding(),
      mutationAuthority: mintHttpAuthority(),
      actorProofJwt: mintProof(),
    });
    assert.equal(res.ok, false);
    assert.ok(
      ["isolation_worker_unavailable", "isolation_worker_timeout"].includes(
        res.reason
      ),
      JSON.stringify(res)
    );
    assert.equal(assertInProcessM81MutationAllowed(requiredEnv()).ok, false);
  });

  test("10d. durable replay store failure fails closed", () => {
    const block = path.join(os.tmpdir(), `m81-e2e-replay-block-${Date.now()}`);
    fs.writeFileSync(block, "x");
    const bad = path.join(block, "child.jsonl");
    const cfg = configureIsolationReplayDurableStore(bad);
    assert.equal(cfg.ok, false);
    const claim = claimIsolationReplayKey("acquire:nonce-e2e-failclosed01:op");
    assert.equal(claim.ok, false);
    try {
      fs.unlinkSync(block);
    } catch {
      /* ignore */
    }
  });

  test("11. worker health reachable after mutation path", async () => {
    await new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: HOST, port: PORT });
      let buf = "";
      const body = {
        v: 1,
        action: "health",
        ts: Date.now(),
        nonce: null,
        operationId: null,
        payload: {},
      };
      const frame = JSON.stringify({
        body,
        signature: signIsolationRequest(body, HMAC),
      });
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error("health timeout"));
      }, 8000);
      socket.setEncoding("utf8");
      socket.on("connect", () => socket.write(`${frame}\n`));
      socket.on("data", (chunk) => {
        buf += chunk;
        if (!buf.includes("\n")) return;
        clearTimeout(timer);
        const parsed = JSON.parse(buf.split("\n")[0]);
        socket.destroy();
        try {
          assert.equal(parsed.ok, true);
          assert.equal(parsed.canCloseM81, false);
          resolve();
        } catch (e) {
          reject(e);
        }
      });
      socket.on("error", reject);
    });
  });
});
