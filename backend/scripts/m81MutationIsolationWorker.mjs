#!/usr/bin/env node
/**
 * Privileged M8.1 mutation isolation worker.
 *
 * Requires:
 *   M81_MUTATION_ISOLATION_HMAC_SECRET (>=32 chars, non-trivial)
 *   M81_MUTATION_ISOLATION_WORKER=1
 *   M81_MUTATION_MONGO_URI (preferred) or MONGODB_URI
 *
 * Atlas/cloud URIs refused unless M81_MUTATION_ALLOW_ATLAS=1 and
 * M81_MUTATION_EXPLICIT_ENDPOINT_FINGERPRINT matches (authorized future deploy).
 * This mission never contacts production/Atlas.
 *
 * Worker refuses to accept mutation IPC until effective Mongo privileges verify.
 */
import net from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import mongoose from "mongoose";

const __dirname = dirname(fileURLToPath(import.meta.url));
const backendRoot = join(__dirname, "..");

process.env.M81_MUTATION_ISOLATION_WORKER = "1";
if (!process.env.M81_MUTATION_ISOLATION_MODE) {
  process.env.M81_MUTATION_ISOLATION_MODE = "worker";
}

const {
  resolveIsolationHmacSecret,
  resolveIsolationListen,
  handleIsolationFrame,
  M81_ISOLATION_MAX_FRAME_BYTES,
  resolveWorkerMongoUri,
  configureIsolationReplayDurableStore,
  getIsolationReplayDurableStatus,
  installM81PrivilegeReconnectHooks,
  assertM81PrivilegeBoundaryReadyForWorker,
  getM81PrivilegeGateState,
  assertProductionIsolationDeploymentGuard,
} = await import("../src/services/m81MutationIsolation/index.js");

const prodIso = assertProductionIsolationDeploymentGuard(process.env);
if (!prodIso.ok) {
  console.error(
    "[m81-isolation-worker] production isolation guard refused:",
    prodIso.reason
  );
  process.exit(2);
}

const secret = resolveIsolationHmacSecret(process.env);
if (!secret) {
  console.error("[m81-isolation-worker] missing/invalid M81_MUTATION_ISOLATION_HMAC_SECRET");
  process.exit(2);
}

const mongo = resolveWorkerMongoUri(process.env);
if (!mongo.ok) {
  console.error("[m81-isolation-worker] mongo uri rejected:", mongo.reason);
  process.exit(2);
}

// Prefer dedicated mutation URI for mongoose inside worker process.
if (mongo.source === "M81_MUTATION_MONGO_URI") {
  process.env.MONGODB_URI = mongo.uri;
}

const replayFile =
  process.env.M81_ISOLATION_REPLAY_STORE_PATH ||
  join(tmpdir(), "otodial-m81-isolation-replay.jsonl");
const replayCfg = configureIsolationReplayDurableStore(replayFile);
if (!replayCfg?.ok) {
  console.error(
    "[m81-isolation-worker] durable replay store unavailable:",
    replayCfg?.reason || "unknown"
  );
  process.exit(2);
}
const replayStatus = getIsolationReplayDurableStatus();
if (replayStatus.configured && replayStatus.ok === false) {
  console.error(
    "[m81-isolation-worker] durable replay store not ready:",
    replayStatus.reason
  );
  process.exit(2);
}

try {
  await mongoose.connect(mongo.uri, {
    serverSelectionTimeoutMS: 15_000,
    connectTimeoutMS: 15_000,
  });
} catch (err) {
  console.error(
    "[m81-isolation-worker] mongo connect failed:",
    err?.message || err
  );
  process.exit(2);
}

installM81PrivilegeReconnectHooks({ connection: mongoose.connection });
const priv = await assertM81PrivilegeBoundaryReadyForWorker({
  connection: mongoose.connection,
  env: process.env,
});
if (!priv.ok) {
  console.error(
    "[m81-isolation-worker] privilege boundary refused:",
    priv.reason || "unknown"
  );
  await mongoose.disconnect().catch(() => {});
  process.exit(2);
}

const {
  acquireCanaryReservation,
  renewCanaryReservation,
  releaseCanaryReservation,
  invalidateCanaryReservation,
} = await import("../src/services/m81CanaryReservationService.js");

const executors = {
  acquire: (opts) => acquireCanaryReservation(opts),
  renew: (opts) => renewCanaryReservation(opts),
  release: (opts) => releaseCanaryReservation(opts),
  invalidate: (opts) => invalidateCanaryReservation(opts),
};

const { host, port } = resolveIsolationListen(process.env);
if (host !== "127.0.0.1" && host !== "::1" && host !== "localhost") {
  if (String(process.env.M81_ISOLATION_ALLOW_NON_LOOPBACK || "") !== "1") {
    console.error("[m81-isolation-worker] refusing non-loopback bind without M81_ISOLATION_ALLOW_NON_LOOPBACK=1");
    process.exit(2);
  }
}

const server = net.createServer((socket) => {
  let buf = Buffer.alloc(0);
  socket.on("data", async (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    if (buf.length > M81_ISOLATION_MAX_FRAME_BYTES) {
      socket.write(
        `${JSON.stringify({ ok: false, reason: "frame_too_large" })}\n`
      );
      socket.end();
      return;
    }
    const nl = buf.indexOf(0x0a);
    if (nl === -1) return;
    const line = buf.slice(0, nl).toString("utf8");
    buf = buf.slice(nl + 1);
    let frame;
    try {
      frame = JSON.parse(line);
      frame.__rawByteLength = Buffer.byteLength(line, "utf8");
    } catch {
      socket.write(`${JSON.stringify({ ok: false, reason: "malformed_json" })}\n`);
      socket.end();
      return;
    }

    const gate = getM81PrivilegeGateState();
    if (!gate.ok) {
      socket.write(
        `${JSON.stringify({
          ok: false,
          reason: "m81_privilege_gate_not_ready",
          canaryExecutionAllowed: false,
          canCloseM81: false,
        })}\n`
      );
      socket.end();
      return;
    }

    const result = await handleIsolationFrame(frame, {
      env: process.env,
      executors,
    });
    // Never echo secrets
    if (result && typeof result === "object") {
      delete result.ownerToken;
    }
    socket.write(`${JSON.stringify(result)}\n`);
    socket.end();
  });
});

server.listen(port, host, () => {
  console.log(
    JSON.stringify({
      ok: true,
      service: "m81-mutation-isolation-worker",
      host,
      port,
      backendRoot,
      mongoSource: mongo.source,
      mongoSafetyClass: mongo.safety?.class || null,
      replayStore: replayFile,
      privilegeBoundary: "verified",
      canaryExecutionAllowed: false,
      canCloseM81: false,
      operationallyVerified: false,
      m81Status: "CRITICAL_OPEN",
    })
  );
});
