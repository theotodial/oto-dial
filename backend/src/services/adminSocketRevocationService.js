/**
 * H10 — Immediate local + durable cross-instance admin Socket.IO revocation.
 *
 * Local sockets are revoked on the originating process immediately.
 * When REDIS_URL is set, revocation events are appended to a Redis Stream and
 * consumed independently by each Socket.IO instance via a stable per-instance
 * consumer group (at-least-once, idempotent local revoke, ACK after success).
 *
 * Redis Pub/Sub is intentionally not used: disconnected subscribers miss messages.
 */
import os from "node:os";
import { getRedisClient } from "./cache.service.js";

export const ADMIN_LIVE_ROOM = "admins";
export const ADMIN_BELL_ROOM = "admins:bell";

/** @deprecated Pub/Sub channel retained only for reference; no longer used. */
export const ADMIN_SOCKET_REVOKE_CHANNEL = "otodial:admin-socket-revoke";

export const ADMIN_SOCKET_REVOKE_STREAM = "otodial:admin-socket-revoke-stream";
export const ADMIN_SOCKET_REVOKE_GROUP_PREFIX = "otodial:asr:cg:";

/**
 * Retention policy: never auto-trim with MAXLEN.
 * Unread events for offline consumer groups are not protected by PEL alone;
 * approximate MAXLEN can delete them. Prefer a temporarily growing stream.
 * Operators may delete fully-processed historical entries only after verifying
 * every active consumer group has no lag/pending (manual ops runbook).
 */
export const ADMIN_SOCKET_REVOKE_RETENTION_POLICY = "retain_until_manual_cleanup";

const CONSUMER_BLOCK_MS = Math.max(
  500,
  Number(process.env.ADMIN_SOCKET_REVOKE_BLOCK_MS || 2000)
);
const CONSUMER_BATCH = Math.max(
  1,
  Number(process.env.ADMIN_SOCKET_REVOKE_BATCH || 16)
);
const CONSUMER_RESTART_MS = Math.max(
  1000,
  Number(process.env.ADMIN_SOCKET_REVOKE_RESTART_MS || 5000)
);

let ioRef = null;
let consumerRunning = false;
let consumerStop = false;
let consumerLoopPromise = null;
let testDurableAppendOverride = undefined;
let testRedisClientOverride = undefined;
let testSkipConsumer = false;
let testInstanceIdOverride = undefined;

function normalizeUserId(userId) {
  const id = String(userId ?? "").trim();
  return id || null;
}

function sanitizeInstancePart(value, maxLen = 80) {
  const cleaned = String(value ?? "")
    .trim()
    .replace(/[^a-zA-Z0-9._:-]/g, "_");
  return cleaned.slice(0, maxLen);
}

/**
 * Pure identity builder (testable). Prefer OTODIAL_INSTANCE_ID.
 * Never generates a random ID (would break pending recovery after restart).
 */
export function buildAdminSocketInstanceIdentity({
  otodialInstanceId = "",
  nodeAppInstance = "",
  pmId = "",
  hostname = "",
} = {}) {
  const explicit = sanitizeInstancePart(otodialInstanceId, 120);
  if (explicit) {
    return {
      id: explicit,
      source: "OTODIAL_INSTANCE_ID",
      uniqueGuaranteed: true,
      warning: null,
    };
  }

  const host = sanitizeInstancePart(hostname, 60) || "unknown-host";
  const slot = sanitizeInstancePart(nodeAppInstance || pmId || "", 40);

  if (slot) {
    return {
      id: `${host}:${slot}`,
      source: "hostname_and_process_slot",
      uniqueGuaranteed: true,
      warning:
        "OTODIAL_INSTANCE_ID is unset; using hostname+process-slot. Set OTODIAL_INSTANCE_ID to a globally unique per-process value in production.",
    };
  }

  return {
    id: `${host}:unspecified`,
    source: "hostname_only_unsafe",
    uniqueGuaranteed: false,
    warning:
      "OTODIAL_INSTANCE_ID unset and no NODE_APP_INSTANCE/pm_id; consumer-group identity may collide if multiple Socket.IO processes share this host. Set OTODIAL_INSTANCE_ID uniquely per process.",
  };
}

/**
 * Resolve a stable Socket.IO process identity for consumer groups.
 *
 * Deployment: set OTODIAL_INSTANCE_ID uniquely per Socket.IO process
 * (not merely per machine). Example: `prod-api-1`, `prod-api-2`.
 */
export function resolveAdminSocketInstanceIdentity(env = process.env) {
  if (testInstanceIdOverride != null && String(testInstanceIdOverride).trim()) {
    const id = sanitizeInstancePart(testInstanceIdOverride, 120);
    return {
      id: id || "test",
      source: "test_override",
      uniqueGuaranteed: true,
      warning: null,
    };
  }

  return buildAdminSocketInstanceIdentity({
    otodialInstanceId: env.OTODIAL_INSTANCE_ID,
    nodeAppInstance: env.NODE_APP_INSTANCE,
    pmId: env.pm_id,
    hostname: os.hostname(),
  });
}

export function getAdminSocketInstanceId() {
  return resolveAdminSocketInstanceIdentity().id;
}

export function getAdminSocketConsumerGroupName(instanceId = getAdminSocketInstanceId()) {
  return `${ADMIN_SOCKET_REVOKE_GROUP_PREFIX}${instanceId}`;
}

/**
 * Auto stream trimming is disabled. Returns why retention cannot advance via MAXLEN.
 * Callers must not delete unread/pending revocation events to meet a size target.
 */
export function getRevokeStreamRetentionStatus({
  entryCount = null,
  pendingCount = null,
  unreadForAnyGroup = null,
} = {}) {
  const heldReasons = [];
  if (pendingCount == null || pendingCount > 0 || unreadForAnyGroup == null || unreadForAnyGroup) {
    heldReasons.push("maxlen_auto_trim_disabled");
  }
  if (pendingCount > 0) heldReasons.push("pending_entries_present");
  if (unreadForAnyGroup) heldReasons.push("unread_entries_for_consumer_group");

  return {
    policy: ADMIN_SOCKET_REVOKE_RETENTION_POLICY,
    autoTrimEnabled: false,
    canAdvanceSafely: false,
    entryCount,
    pendingCount,
    unreadForAnyGroup,
    heldReasons,
    note: "Retain revocation events until operators confirm every consumer group has processed them; never use approximate MAXLEN trimming.",
  };
}

/**
 * Explicitly refuse unsafe cleanup. Always retains; never deletes for size.
 */
export function attemptSafeRevokeStreamTrim(_client, meta = {}) {
  const status = getRevokeStreamRetentionStatus(meta);
  console.warn("[security] admin_socket_revoke_retention_held", {
    stream: ADMIN_SOCKET_REVOKE_STREAM,
    policy: status.policy,
    heldReasons: status.heldReasons,
    entryCount: status.entryCount,
    pendingCount: status.pendingCount,
  });
  return {
    trimmed: false,
    deleted: 0,
    ...status,
  };
}

function socketBelongsToUser(socket, userId) {
  const raw =
    socket?.adminUser?._id ??
    socket?.adminUser?.id ??
    socket?.adminUserId ??
    null;
  if (raw == null) return false;
  return String(raw) === userId;
}

function stripAdminSocketAuthorization(socket) {
  socket.adminAuthRevoked = true;
  socket.adminLiveAuthorized = false;
  socket.adminUser = null;
}

function leavePrivilegedRooms(socket) {
  try {
    socket.leave(ADMIN_LIVE_ROOM);
  } catch {
    /* ignore */
  }
  try {
    socket.leave(ADMIN_BELL_ROOM);
  } catch {
    /* ignore */
  }
}

export function canAdminSocketJoinLiveRooms(socket) {
  if (!socket || socket.adminAuthRevoked === true) return false;
  if (socket.connected === false) return false;
  if (socket.adminLiveAuthorized === true) return true;
  return false;
}

async function resolveRedisClient() {
  if (testRedisClientOverride !== undefined) {
    return testRedisClientOverride;
  }
  return getRedisClient();
}

export function bindAdminSocketServer(io) {
  ioRef = io || null;
  if (!testSkipConsumer) {
    startRevokeStreamConsumer().catch((err) => {
      console.warn(
        "[admin-socket-revoke] durable consumer start failed:",
        err?.message || err
      );
    });
  }
}

/**
 * Revoke matching sockets on this Node process only (idempotent).
 */
export function revokeLocalAdminSocketsForUser(userId, { reason = "local" } = {}) {
  const id = normalizeUserId(userId);
  if (!id) {
    return { ok: false, error: "invalid_user_id", revokedCount: 0, scope: "local" };
  }

  if (!ioRef?.sockets?.sockets) {
    return { ok: true, revokedCount: 0, scope: "local", note: "io_unbound" };
  }

  let revokedCount = 0;
  for (const socket of ioRef.sockets.sockets.values()) {
    if (!socketBelongsToUser(socket, id)) continue;

    stripAdminSocketAuthorization(socket);
    leavePrivilegedRooms(socket);

    try {
      socket.disconnect(true);
    } catch (err) {
      console.error("[security] admin_socket_disconnect_failed", {
        userId: id,
        reason,
        error: err?.message || String(err),
      });
    }

    revokedCount += 1;
  }

  if (revokedCount > 0) {
    console.warn("[security] admin_sockets_revoked", {
      userId: id,
      revokedCount,
      reason,
      scope: "local",
    });
  }

  return { ok: true, revokedCount, scope: "local" };
}

/**
 * Process one durable stream entry: local revoke first, then caller may ACK.
 * Does not ACK — acknowledgement must happen only after this returns ok.
 */
export function applyDurableRevokeEntry(fields = {}, { reason = "redis_stream" } = {}) {
  const id = normalizeUserId(fields.userId ?? fields.user_id);
  if (!id) {
    return { ok: false, error: "invalid_user_id", revokedCount: 0 };
  }
  const local = revokeLocalAdminSocketsForUser(id, { reason });
  return {
    ok: local.ok !== false,
    revokedCount: local.revokedCount,
    userId: id,
  };
}

async function ensureConsumerGroup(client, groupName) {
  try {
    // Start from '$' so brand-new groups do not replay ancient history;
    // pending + never-delivered messages while this group exists are recoverable.
    await client.xGroupCreate(ADMIN_SOCKET_REVOKE_STREAM, groupName, "$", {
      MKSTREAM: true,
    });
  } catch (err) {
    const msg = String(err?.message || err || "");
    if (!/BUSYGROUP/i.test(msg)) {
      throw err;
    }
  }
}

async function recordDurableRevoke(userId) {
  if (typeof testDurableAppendOverride === "function") {
    return testDurableAppendOverride(userId);
  }

  const redisUrl = String(process.env.REDIS_URL || "").trim();
  if (!redisUrl && testRedisClientOverride === undefined) {
    return {
      ok: true,
      durableRecorded: false,
      published: false,
      skipped: true,
      required: false,
    };
  }

  try {
    const client = await resolveRedisClient();
    if (!client?.isOpen && testRedisClientOverride === undefined) {
      return {
        ok: false,
        durableRecorded: false,
        published: false,
        required: true,
        error: "redis_unavailable",
      };
    }
    if (!client) {
      return {
        ok: false,
        durableRecorded: false,
        published: false,
        required: true,
        error: "redis_unavailable",
      };
    }

    // No MAXLEN/XTRIM on append — unread events for offline groups must survive.
    const entryId = await client.xAdd(ADMIN_SOCKET_REVOKE_STREAM, "*", {
      type: "admin_socket_revoke",
      userId: String(userId),
      at: new Date().toISOString(),
    });

    console.warn("[security] admin_socket_revoke_durable_recorded", {
      userId: String(userId),
      stream: ADMIN_SOCKET_REVOKE_STREAM,
      entryId: String(entryId),
      retention: ADMIN_SOCKET_REVOKE_RETENTION_POLICY,
      note: "recorded_not_global_ack",
    });

    return {
      ok: true,
      durableRecorded: true,
      published: true,
      required: true,
      entryId: String(entryId),
    };
  } catch (err) {
    return {
      ok: false,
      durableRecorded: false,
      published: false,
      required: true,
      error: err?.message || "stream_append_failed",
    };
  }
}

async function readGroupBatch(client, groupName, consumerName, id) {
  const result = await client.xReadGroup(
    groupName,
    consumerName,
    {
      key: ADMIN_SOCKET_REVOKE_STREAM,
      id,
    },
    {
      COUNT: CONSUMER_BATCH,
      BLOCK: id === ">" ? CONSUMER_BLOCK_MS : 1,
    }
  );
  return result;
}

function extractStreamMessages(result) {
  if (!result || !Array.isArray(result)) return [];
  const out = [];
  for (const stream of result) {
    const messages = stream?.messages || [];
    for (const message of messages) {
      out.push({
        id: message.id,
        fields: message.message || {},
      });
    }
  }
  return out;
}

/**
 * Consume and ACK a batch. ACK only after local revocation completes.
 * Returns counts for observability / tests.
 */
export async function consumeRevokeStreamBatch({
  client,
  groupName,
  consumerName,
  id = ">",
} = {}) {
  const redis = client || (await resolveRedisClient());
  if (!redis) {
    return { ok: false, error: "redis_unavailable", processed: 0, acked: 0 };
  }

  await ensureConsumerGroup(redis, groupName);

  let raw;
  try {
    raw = await readGroupBatch(redis, groupName, consumerName, id);
  } catch (err) {
    return { ok: false, error: err?.message || "xreadgroup_failed", processed: 0, acked: 0 };
  }

  const messages = extractStreamMessages(raw);
  let processed = 0;
  let acked = 0;
  const failures = [];

  for (const msg of messages) {
    processed += 1;
    try {
      const applied = applyDurableRevokeEntry(msg.fields, {
        reason: id === "0" ? "redis_stream_pending" : "redis_stream",
      });
      if (!applied.ok) {
        failures.push({ id: msg.id, error: applied.error || "apply_failed" });
        // Do not ACK — leave pending for retry after restart/reconnect.
        continue;
      }
      await redis.xAck(ADMIN_SOCKET_REVOKE_STREAM, groupName, msg.id);
      acked += 1;
    } catch (err) {
      failures.push({ id: msg.id, error: err?.message || "process_failed" });
      console.error("[security] admin_socket_revoke_stream_process_failed", {
        entryId: msg.id,
        error: err?.message || String(err),
      });
    }
  }

  return {
    ok: failures.length === 0,
    processed,
    acked,
    failures,
  };
}

async function consumerLoopOnce(client, groupName, consumerName) {
  // Recover pending entries assigned to this consumer after reconnect/restart.
  await consumeRevokeStreamBatch({
    client,
    groupName,
    consumerName,
    id: "0",
  });
  // New never-delivered messages for this instance group.
  await consumeRevokeStreamBatch({
    client,
    groupName,
    consumerName,
    id: ">",
  });
}

export async function startRevokeStreamConsumer() {
  if (testSkipConsumer) return null;
  if (consumerRunning) return consumerLoopPromise;

  const redisUrl = String(process.env.REDIS_URL || "").trim();
  if (!redisUrl && testRedisClientOverride === undefined) {
    return null;
  }

  consumerStop = false;
  consumerRunning = true;

  const identity = resolveAdminSocketInstanceIdentity();
  const instanceId = identity.id;
  const groupName = getAdminSocketConsumerGroupName(instanceId);
  const consumerName = `c:${instanceId}`;

  if (!identity.uniqueGuaranteed) {
    console.error("[security] admin_socket_consumer_identity_unsafe", {
      instanceId,
      source: identity.source,
      warning: identity.warning,
      stream: ADMIN_SOCKET_REVOKE_STREAM,
    });
  } else if (identity.warning) {
    console.warn("[security] admin_socket_consumer_identity_fallback", {
      instanceId,
      source: identity.source,
      warning: identity.warning,
    });
  }

  consumerLoopPromise = (async () => {
    console.log("[admin-socket-revoke] durable stream consumer starting", {
      stream: ADMIN_SOCKET_REVOKE_STREAM,
      group: groupName,
      instanceId,
      identitySource: identity.source,
      uniqueGuaranteed: identity.uniqueGuaranteed,
      retention: ADMIN_SOCKET_REVOKE_RETENTION_POLICY,
    });

    while (!consumerStop) {
      try {
        const client = await resolveRedisClient();
        if (!client) {
          await new Promise((r) => setTimeout(r, CONSUMER_RESTART_MS));
          continue;
        }
        await ensureConsumerGroup(client, groupName);
        await consumerLoopOnce(client, groupName, consumerName);
      } catch (err) {
        console.warn(
          "[admin-socket-revoke] consumer loop error:",
          err?.message || err
        );
        await new Promise((r) => setTimeout(r, CONSUMER_RESTART_MS));
      }
    }
  })().finally(() => {
    consumerRunning = false;
    consumerLoopPromise = null;
  });

  return consumerLoopPromise;
}

export function stopRevokeStreamConsumer() {
  consumerStop = true;
}

/**
 * Revoke locally, then durably record for peer instances when Redis is configured.
 *
 * `ok: true` means local revoke completed and (if Redis required) the event was
 * appended to the stream. It does NOT mean every peer has already ACKed.
 */
export async function revokeAdminSocketsForUser(userId) {
  const id = normalizeUserId(userId);
  if (!id) {
    return {
      ok: false,
      revokedCount: 0,
      localRevokedCount: 0,
      localOk: false,
      durableRecorded: false,
      published: false,
      socketRevocationFailed: true,
      error: "invalid_user_id",
    };
  }

  const local = revokeLocalAdminSocketsForUser(id, { reason: "authz_change" });
  const durable = await recordDurableRevoke(id);

  if (durable.required && !durable.ok) {
    console.error("[security] admin_socket_revocation_durable_record_failed", {
      userId: id,
      localRevokedCount: local.revokedCount,
      error: durable.error || "stream_append_failed",
      outstanding: true,
    });
    return {
      ok: false,
      revokedCount: local.revokedCount,
      localRevokedCount: local.revokedCount,
      localOk: true,
      durableRecorded: false,
      published: false,
      crossInstance: "stream_record_failed",
      socketRevocationFailed: true,
      error: durable.error || "durable_record_failed",
    };
  }

  return {
    ok: true,
    revokedCount: local.revokedCount,
    localRevokedCount: local.revokedCount,
    localOk: true,
    durableRecorded: !!durable.durableRecorded,
    published: !!durable.durableRecorded,
    entryId: durable.entryId,
    crossInstance: durable.durableRecorded
      ? "stream_recorded"
      : durable.skipped
        ? "local_only_no_redis"
        : "local_only",
  };
}

/** @internal test helpers */
export function __setTestAdminSocketIo(io) {
  ioRef = io || null;
}

/** @deprecated use __setTestDurableAppend */
export function __setTestRevokePublish(fn) {
  testDurableAppendOverride = fn;
}

export function __setTestDurableAppend(fn) {
  testDurableAppendOverride = fn;
}

export function __setTestRedisClient(client) {
  testRedisClientOverride = client;
}

export function __setTestSkipSubscribe(skip) {
  testSkipConsumer = !!skip;
}

export function __setTestSkipConsumer(skip) {
  testSkipConsumer = !!skip;
}

export function __setTestInstanceId(id) {
  testInstanceIdOverride = id == null ? undefined : String(id);
}

export async function __resetAdminSocketRevocationTestState() {
  stopRevokeStreamConsumer();
  testDurableAppendOverride = undefined;
  testRedisClientOverride = undefined;
  testSkipConsumer = true;
  testInstanceIdOverride = undefined;
  ioRef = null;
  consumerRunning = false;
  consumerLoopPromise = null;
}
