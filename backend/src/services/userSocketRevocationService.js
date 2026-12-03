/**
 * H11 — Immediate local + durable cross-instance /user Socket.IO revocation.
 *
 * Separate from H10 admin streams. Reuses stable instance identity helpers.
 * Retention: never auto-trim unread/pending security events.
 */
import mongoose from "mongoose";
import { getRedisClient } from "./cache.service.js";
import {
  resolveAdminSocketInstanceIdentity,
  buildAdminSocketInstanceIdentity,
} from "./adminSocketRevocationService.js";
import UserSocketRevokeOutbox from "../models/UserSocketRevokeOutbox.js";

export const USER_SOCKET_NAMESPACE = "/user";
export const USER_SOCKET_REVOKE_STREAM = "otodial:user-socket-revoke-stream";
export const USER_SOCKET_REVOKE_GROUP_PREFIX = "otodial:usr:cg:";
export const USER_SOCKET_REVOKE_RETENTION_POLICY = "retain_until_manual_cleanup";

const CONSUMER_BLOCK_MS = Math.max(
  500,
  Number(process.env.USER_SOCKET_REVOKE_BLOCK_MS || 2000)
);
const CONSUMER_BATCH = Math.max(
  1,
  Number(process.env.USER_SOCKET_REVOKE_BATCH || 16)
);
const CONSUMER_RESTART_MS = Math.max(
  1000,
  Number(process.env.USER_SOCKET_REVOKE_RESTART_MS || 5000)
);
const OUTBOX_REDRIVE_MS = Math.max(
  5_000,
  Number(process.env.USER_SOCKET_REVOKE_OUTBOX_REDRIVE_MS || 15_000)
);
const OUTBOX_MAX_ATTEMPTS = Math.max(
  3,
  Number(process.env.USER_SOCKET_REVOKE_OUTBOX_MAX_ATTEMPTS || 25)
);

let ioRef = null;
let consumerRunning = false;
let consumerStop = false;
let consumerLoopPromise = null;
let outboxTimer = null;
let testDurableAppendOverride = undefined;
let testRedisClientOverride = undefined;
let testSkipConsumer = false;
let testOutboxCreateOverride = undefined;
let testInstanceIdOverride = undefined;

function normalizeUserId(userId) {
  const id = String(userId ?? "").trim();
  if (!id || id.length > 128) return null;
  // Reject obvious room-name injection / path junk.
  if (id.includes(":") || id.includes("/") || id.includes(" ")) return null;
  return id;
}

export function userPrivateRoom(userId) {
  return `user:${String(userId)}`;
}

export function resolveUserSocketInstanceIdentity(env = process.env) {
  if (testInstanceIdOverride != null && String(testInstanceIdOverride).trim()) {
    return {
      id: String(testInstanceIdOverride).trim(),
      source: "test_override",
      uniqueGuaranteed: true,
      warning: null,
    };
  }
  return resolveAdminSocketInstanceIdentity(env);
}

export function getUserSocketConsumerGroupName(
  instanceId = resolveUserSocketInstanceIdentity().id
) {
  return `${USER_SOCKET_REVOKE_GROUP_PREFIX}${instanceId}`;
}

export { buildAdminSocketInstanceIdentity as buildUserSocketInstanceIdentity };

async function resolveRedisClient() {
  if (testRedisClientOverride !== undefined) return testRedisClientOverride;
  return getRedisClient();
}

function clearJwtExpiryTimer(socket) {
  if (socket?._userJwtExpiryTimer) {
    clearTimeout(socket._userJwtExpiryTimer);
    socket._userJwtExpiryTimer = null;
  }
}

/**
 * Revoke a single /user socket (JWT expiry / per-connection). Does not
 * disconnect other sockets for the same user that still hold valid JWTs.
 */
export function revokeLocalUserSocket(socket, { reason = "local" } = {}) {
  if (!socket) {
    return { ok: false, revoked: false, error: "missing_socket" };
  }

  const alreadyHandled =
    socket.userAuthRevoked === true || socket.connected === false;

  socket.userAuthRevoked = true;
  clearJwtExpiryTimer(socket);

  const uid = normalizeUserId(socket.userId);
  if (uid) {
    try {
      socket.leave(userPrivateRoom(uid));
    } catch {
      /* ignore */
    }
  }

  try {
    if (socket.connected !== false) {
      socket.disconnect(true);
    }
  } catch (err) {
    console.error("[security] user_socket_disconnect_failed", {
      userId: uid,
      reason,
      error: err?.message || String(err),
    });
  }

  if (!alreadyHandled) {
    console.warn("[security] user_socket_revoked_single", {
      userId: uid,
      socketId: socket.id || null,
      reason,
      scope: "socket",
    });
  }

  return { ok: true, revoked: !alreadyHandled, scope: "socket" };
}

/**
 * Schedule disconnect at JWT exp. Uses server-verified exp only.
 * Expiry is socket-scoped — never user-wide.
 */
export function scheduleUserSocketJwtExpiry(socket) {
  clearJwtExpiryTimer(socket);
  const expMs = Number(socket.tokenExpiresAtMs);
  if (!Number.isFinite(expMs) || expMs <= 0) {
    return { ok: false, error: "missing_exp" };
  }
  const delay = Math.max(0, expMs - Date.now());
  socket._userJwtExpiryTimer = setTimeout(() => {
    try {
      if (socket.userAuthRevoked) return;
      revokeLocalUserSocket(socket, { reason: "jwt_expired" });
    } catch (err) {
      console.error("[security] user_socket_jwt_expiry_failed", {
        error: err?.message || String(err),
      });
    }
  }, delay);
  if (typeof socket._userJwtExpiryTimer.unref === "function") {
    socket._userJwtExpiryTimer.unref();
  }
  return { ok: true, delayMs: delay };
}

export function bindUserSocketServer(io) {
  ioRef = io || null;
  if (!testSkipConsumer) {
    startUserRevokeStreamConsumer().catch((err) => {
      console.warn(
        "[user-socket-revoke] durable consumer start failed:",
        err?.message || err
      );
    });
    startOutboxRedriveLoop();
    // Crash recovery: apply pending intents locally, then redrive to Redis.
    reconcilePendingUserSocketRevokes().catch((err) => {
      console.warn(
        "[user-socket-revoke] pending reconcile failed:",
        err?.message || err
      );
    });
  }
}

function getUserNamespace() {
  if (!ioRef) return null;
  try {
    return ioRef.of(USER_SOCKET_NAMESPACE);
  } catch {
    return null;
  }
}

/**
 * Revoke matching /user sockets on this process (idempotent).
 */
export function revokeLocalUserSocketsForUser(userId, { reason = "local" } = {}) {
  const id = normalizeUserId(userId);
  if (!id) {
    return { ok: false, error: "invalid_user_id", revokedCount: 0, scope: "local" };
  }

  const nsp = getUserNamespace();
  if (!nsp?.sockets) {
    return { ok: true, revokedCount: 0, scope: "local", note: "nsp_unbound" };
  }

  let revokedCount = 0;
  for (const socket of nsp.sockets.values()) {
    if (String(socket.userId || "") !== id) continue;

    // Already revoked / disconnected: force cleanup again but do not re-count
    // (keeps repeated/local+stream delivery idempotent without clearing userId).
    const alreadyHandled =
      socket.userAuthRevoked === true || socket.connected === false;

    socket.userAuthRevoked = true;
    clearJwtExpiryTimer(socket);

    try {
      socket.leave(userPrivateRoom(id));
    } catch {
      /* ignore */
    }

    try {
      if (socket.connected !== false) {
        socket.disconnect(true);
      }
    } catch (err) {
      console.error("[security] user_socket_disconnect_failed", {
        userId: id,
        reason,
        error: err?.message || String(err),
      });
    }

    if (!alreadyHandled) {
      revokedCount += 1;
    }
  }

  if (revokedCount > 0) {
    console.warn("[security] user_sockets_revoked", {
      userId: id,
      revokedCount,
      reason,
      scope: "local",
    });
  }

  return { ok: true, revokedCount, scope: "local" };
}

export function applyDurableUserRevokeEntry(fields = {}, { reason = "redis_stream" } = {}) {
  const id = normalizeUserId(fields.userId ?? fields.user_id);
  if (!id) {
    return { ok: false, error: "invalid_user_id", revokedCount: 0 };
  }
  const local = revokeLocalUserSocketsForUser(id, { reason });
  return {
    ok: local.ok !== false,
    revokedCount: local.revokedCount,
    userId: id,
  };
}

async function ensureConsumerGroup(client, groupName) {
  try {
    await client.xGroupCreate(USER_SOCKET_REVOKE_STREAM, groupName, "$", {
      MKSTREAM: true,
    });
  } catch (err) {
    const msg = String(err?.message || err || "");
    if (!/BUSYGROUP/i.test(msg)) throw err;
  }
}

async function appendToStream(client, userId, reason) {
  return client.xAdd(USER_SOCKET_REVOKE_STREAM, "*", {
    type: "user_socket_revoke",
    userId: String(userId),
    reason: String(reason || "authz_change"),
    at: new Date().toISOString(),
  });
}

function isMongoTransactionUnsupported(err) {
  const msg = String(err?.message || err || "");
  return (
    err?.code === 20 ||
    /Transaction numbers are only allowed/i.test(msg) ||
    /replica set/i.test(msg) ||
    /not support.*transaction/i.test(msg)
  );
}

/**
 * Persist durable revoke intent (Mongo outbox). Prefer calling inside the
 * same Mongo transaction as the account authz mutation.
 */
export async function createUserSocketRevokeOutboxIntent(
  userId,
  reason,
  { session = null, lastError = null } = {}
) {
  const id = normalizeUserId(userId);
  if (!id) {
    throw new Error("invalid_user_id");
  }

  if (typeof testOutboxCreateOverride === "function") {
    return testOutboxCreateOverride({
      userId: id,
      reason,
      lastError,
      session,
    });
  }

  if (!session && mongoose.connection?.readyState !== 1) {
    throw new Error("mongo_not_connected");
  }

  const payload = {
    userId: id,
    reason: String(reason || "authz_change"),
    status: "pending",
    attempts: 0,
    lastError: lastError ? String(lastError).slice(0, 500) : null,
  };

  if (session) {
    const created = await UserSocketRevokeOutbox.create([payload], { session });
    return created[0];
  }
  return UserSocketRevokeOutbox.create(payload);
}

async function markOutboxRecorded(userId, reason, entryId) {
  if (mongoose.connection?.readyState !== 1) return;
  try {
    await UserSocketRevokeOutbox.updateMany(
      {
        userId: String(userId),
        status: "pending",
        ...(reason ? { reason: String(reason) } : {}),
      },
      {
        $set: {
          status: "recorded",
          streamEntryId: entryId ? String(entryId) : null,
          lastError: null,
        },
      }
    );
  } catch {
    /* best-effort; stream already holds the durable event */
  }
}

/**
 * Run account mutation + outbox intent in one Mongo transaction when supported.
 * Falls back to sequential mutate→outbox (documents residual crash window).
 *
 * @param {(session: import("mongoose").ClientSession|null) => Promise<any>} mutate
 */
async function runMutationThenOutboxFallback(id, reason, mutate, txError) {
  const mutateResult = await mutate(null);
  let outboxDoc = null;
  let intentPersisted = false;
  try {
    outboxDoc = await createUserSocketRevokeOutboxIntent(id, reason);
    intentPersisted = true;
  } catch (outboxErr) {
    console.error("[security] user_socket_revoke_intent_fallback_failed", {
      userId: id,
      error: outboxErr?.message || String(outboxErr),
      crashWindow: "post_mutate_pre_outbox",
      txError: txError ? String(txError.message || txError) : null,
    });
  }
  return {
    ok: true,
    transactional: false,
    intentPersisted,
    mutateResult,
    outboxId: outboxDoc?._id ? String(outboxDoc._id) : null,
    crashWindow: intentPersisted
      ? "post_mutate_pre_outbox_closed"
      : "post_mutate_pre_outbox",
    warning: isMongoTransactionUnsupported(txError)
      ? "mongo_transactions_unavailable"
      : "mongo_transaction_fallback",
  };
}

export async function runAccountMutationWithRevokeIntent({
  userId,
  reason,
  mutate,
} = {}) {
  const id = normalizeUserId(userId);
  if (!id) {
    return {
      ok: false,
      error: "invalid_user_id",
      transactional: false,
      intentPersisted: false,
    };
  }
  if (typeof mutate !== "function") {
    return {
      ok: false,
      error: "missing_mutate",
      transactional: false,
      intentPersisted: false,
    };
  }

  // Test hook / offline Mongo: skip sessions and use sequential mutate→outbox.
  if (
    typeof testOutboxCreateOverride === "function" ||
    mongoose.connection?.readyState !== 1
  ) {
    try {
      return await runMutationThenOutboxFallback(
        id,
        reason,
        mutate,
        mongoose.connection?.readyState !== 1
          ? new Error("mongo_not_connected")
          : null
      );
    } catch (mutateErr) {
      return {
        ok: false,
        error: mutateErr?.message || String(mutateErr),
        transactional: false,
        intentPersisted: false,
      };
    }
  }

  let session = null;
  try {
    session = await mongoose.startSession();
    let mutateResult;
    let outboxDoc;
    await session.withTransaction(async () => {
      mutateResult = await mutate(session);
      outboxDoc = await createUserSocketRevokeOutboxIntent(id, reason, {
        session,
      });
    });
    return {
      ok: true,
      transactional: true,
      intentPersisted: true,
      mutateResult,
      outboxId: outboxDoc?._id ? String(outboxDoc._id) : null,
      crashWindow: "none_atomic_intent",
    };
  } catch (err) {
    // Replica-set TX unavailable or TX aborted: fall back to
    // mutate → outbox (residual crash window documented on result).
    try {
      return await runMutationThenOutboxFallback(id, reason, mutate, err);
    } catch (mutateErr) {
      return {
        ok: false,
        error: mutateErr?.message || String(mutateErr),
        transactional: false,
        intentPersisted: false,
      };
    }
  } finally {
    if (session) {
      try {
        await session.endSession();
      } catch {
        /* ignore */
      }
    }
  }
}

async function recordDurableUserRevoke(
  userId,
  reason,
  { intentAlreadyPersisted = false } = {}
) {
  if (typeof testDurableAppendOverride === "function") {
    const overridden = await testDurableAppendOverride(userId, reason);
    // Intent already in Mongo outbox: Redis delivery failure is not a lost intent.
    if (
      intentAlreadyPersisted &&
      overridden &&
      overridden.ok === false &&
      overridden.required
    ) {
      return {
        ok: true,
        durableRecorded: true,
        required: true,
        store: "mongo_outbox",
        outboxQueued: true,
        error: overridden.error || "redis_unavailable",
      };
    }
    return overridden;
  }

  const redisUrl = String(process.env.REDIS_URL || "").trim();
  if (!redisUrl && testRedisClientOverride === undefined) {
    // No Redis configured: Mongo outbox (if present) remains the durable intent.
    if (!intentAlreadyPersisted) {
      try {
        await createUserSocketRevokeOutboxIntent(userId, reason, {
          lastError: "redis_not_configured",
        });
        return {
          ok: true,
          durableRecorded: true,
          required: false,
          skipped: true,
          store: "mongo_outbox",
          outboxQueued: true,
        };
      } catch {
        return {
          ok: true,
          durableRecorded: false,
          skipped: true,
          required: false,
          store: null,
        };
      }
    }
    return {
      ok: true,
      durableRecorded: true,
      skipped: true,
      required: false,
      store: "mongo_outbox",
      outboxQueued: true,
    };
  }

  try {
    const client = await resolveRedisClient();
    if (!client) {
      throw new Error("redis_unavailable");
    }
    const entryId = await appendToStream(client, userId, reason);
    await markOutboxRecorded(userId, reason, entryId);
    console.warn("[security] user_socket_revoke_durable_recorded", {
      userId: String(userId),
      stream: USER_SOCKET_REVOKE_STREAM,
      entryId: String(entryId),
      store: "redis_stream",
      retention: USER_SOCKET_REVOKE_RETENTION_POLICY,
    });
    return {
      ok: true,
      durableRecorded: true,
      required: true,
      store: "redis_stream",
      entryId: String(entryId),
    };
  } catch (err) {
    const message = err?.message || String(err);
    if (intentAlreadyPersisted) {
      console.error("[security] user_socket_revoke_outbox_held_for_redrive", {
        userId: String(userId),
        error: message,
        store: "mongo_outbox",
      });
      return {
        ok: true,
        durableRecorded: true,
        required: true,
        store: "mongo_outbox",
        outboxQueued: true,
        error: message,
      };
    }
    try {
      await createUserSocketRevokeOutboxIntent(userId, reason, {
        lastError: message,
      });
      console.error("[security] user_socket_revoke_outbox_queued", {
        userId: String(userId),
        error: message,
        store: "mongo_outbox",
      });
      return {
        ok: true,
        durableRecorded: true,
        required: true,
        store: "mongo_outbox",
        outboxQueued: true,
        error: message,
      };
    } catch (outboxErr) {
      console.error("[security] user_socket_revoke_durable_record_failed", {
        userId: String(userId),
        redisError: message,
        outboxError: outboxErr?.message || String(outboxErr),
        outstanding: true,
      });
      return {
        ok: false,
        durableRecorded: false,
        required: true,
        store: null,
        error: message,
      };
    }
  }
}

function extractStreamMessages(result) {
  if (!result || !Array.isArray(result)) return [];
  const out = [];
  for (const stream of result) {
    for (const message of stream?.messages || []) {
      out.push({ id: message.id, fields: message.message || {} });
    }
  }
  return out;
}

export async function consumeUserRevokeStreamBatch({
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
    raw = await redis.xReadGroup(
      groupName,
      consumerName,
      { key: USER_SOCKET_REVOKE_STREAM, id },
      { COUNT: CONSUMER_BATCH, BLOCK: id === ">" ? CONSUMER_BLOCK_MS : 1 }
    );
  } catch (err) {
    return {
      ok: false,
      error: err?.message || "xreadgroup_failed",
      processed: 0,
      acked: 0,
    };
  }

  const messages = extractStreamMessages(raw);
  let processed = 0;
  let acked = 0;
  const failures = [];

  for (const msg of messages) {
    processed += 1;
    try {
      const applied = applyDurableUserRevokeEntry(msg.fields, {
        reason: id === "0" ? "redis_stream_pending" : "redis_stream",
      });
      if (!applied.ok) {
        failures.push({ id: msg.id, error: applied.error || "apply_failed" });
        continue;
      }
      await redis.xAck(USER_SOCKET_REVOKE_STREAM, groupName, msg.id);
      acked += 1;
    } catch (err) {
      failures.push({ id: msg.id, error: err?.message || "process_failed" });
      console.error("[security] user_socket_revoke_stream_process_failed", {
        entryId: msg.id,
        error: err?.message || String(err),
      });
    }
  }

  return { ok: failures.length === 0, processed, acked, failures };
}

async function consumerLoopOnce(client, groupName, consumerName) {
  await consumeUserRevokeStreamBatch({
    client,
    groupName,
    consumerName,
    id: "0",
  });
  await consumeUserRevokeStreamBatch({
    client,
    groupName,
    consumerName,
    id: ">",
  });
}

/**
 * After restart/reconnect: locally revoke any pending intents, then redrive
 * to Redis. Failed outbox rows are never deleted; local revoke still applied.
 */
export async function reconcilePendingUserSocketRevokes({ limit = 50 } = {}) {
  let pending = [];
  try {
    pending = await UserSocketRevokeOutbox.find({
      status: { $in: ["pending", "failed"] },
    })
      .sort({ createdAt: 1 })
      .limit(limit);
  } catch (err) {
    return {
      processed: 0,
      localRevoked: 0,
      recorded: 0,
      error: err?.message || "outbox_unavailable",
    };
  }

  let localRevoked = 0;
  for (const doc of pending) {
    const local = revokeLocalUserSocketsForUser(doc.userId, {
      reason: doc.reason || "outbox_reconcile",
    });
    localRevoked += local.revokedCount || 0;
  }

  const redrive = await redriveUserSocketRevokeOutbox({
    limit,
    includeFailed: true,
  });
  return {
    processed: pending.length,
    localRevoked,
    recorded: redrive.recorded || 0,
    redrive,
  };
}

export async function redriveUserSocketRevokeOutbox({
  limit = 20,
  includeFailed = false,
} = {}) {
  if (typeof testOutboxCreateOverride === "function" && !testRedisClientOverride) {
    return { processed: 0, recorded: 0 };
  }

  let pending;
  try {
    const statusFilter = includeFailed
      ? { status: { $in: ["pending", "failed"] } }
      : { status: "pending" };
    pending = await UserSocketRevokeOutbox.find(statusFilter)
      .sort({ createdAt: 1 })
      .limit(limit);
  } catch {
    return { processed: 0, recorded: 0, error: "outbox_unavailable" };
  }

  const client = await resolveRedisClient();
  if (!client) {
    return { processed: 0, recorded: 0, error: "redis_unavailable" };
  }

  let recorded = 0;
  for (const doc of pending) {
    try {
      doc.attempts = (doc.attempts || 0) + 1;
      // Reset failed → pending while retrying so records are not discarded.
      if (doc.status === "failed") {
        doc.status = "pending";
      }
      const entryId = await appendToStream(client, doc.userId, doc.reason);
      doc.status = "recorded";
      doc.streamEntryId = String(entryId);
      doc.lastError = null;
      await doc.save();
      recorded += 1;
    } catch (err) {
      doc.lastError = String(err?.message || err).slice(0, 500);
      if (doc.attempts >= OUTBOX_MAX_ATTEMPTS) {
        doc.status = "failed";
        console.error("[security] user_socket_revoke_outbox_exhausted", {
          userId: doc.userId,
          attempts: doc.attempts,
          error: doc.lastError,
          retained: true,
        });
      }
      await doc.save().catch(() => {});
      console.error("[security] user_socket_revoke_outbox_redrive_failed", {
        userId: doc.userId,
        attempts: doc.attempts,
        error: doc.lastError,
      });
    }
  }

  return { processed: pending.length, recorded };
}

function startOutboxRedriveLoop() {
  if (outboxTimer || testSkipConsumer) return;
  outboxTimer = setInterval(() => {
    redriveUserSocketRevokeOutbox().catch(() => {});
  }, OUTBOX_REDRIVE_MS);
  if (typeof outboxTimer.unref === "function") outboxTimer.unref();
}

export async function startUserRevokeStreamConsumer() {
  if (testSkipConsumer) return null;
  if (consumerRunning) return consumerLoopPromise;

  const redisUrl = String(process.env.REDIS_URL || "").trim();
  if (!redisUrl && testRedisClientOverride === undefined) return null;

  consumerStop = false;
  consumerRunning = true;

  const identity = resolveUserSocketInstanceIdentity();
  const instanceId = identity.id;
  const groupName = getUserSocketConsumerGroupName(instanceId);
  const consumerName = `c:${instanceId}`;

  if (!identity.uniqueGuaranteed) {
    console.error("[security] user_socket_consumer_identity_unsafe", {
      instanceId,
      source: identity.source,
      warning: identity.warning,
      stream: USER_SOCKET_REVOKE_STREAM,
    });
  } else if (identity.warning) {
    console.warn("[security] user_socket_consumer_identity_fallback", {
      instanceId,
      source: identity.source,
      warning: identity.warning,
    });
  }

  consumerLoopPromise = (async () => {
    console.log("[user-socket-revoke] durable stream consumer starting", {
      stream: USER_SOCKET_REVOKE_STREAM,
      group: groupName,
      instanceId,
      identitySource: identity.source,
      uniqueGuaranteed: identity.uniqueGuaranteed,
      retention: USER_SOCKET_REVOKE_RETENTION_POLICY,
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
          "[user-socket-revoke] consumer loop error:",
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

export function stopUserRevokeStreamConsumer() {
  consumerStop = true;
  if (outboxTimer) {
    clearInterval(outboxTimer);
    outboxTimer = null;
  }
}

/**
 * Local revoke + durable cross-instance record (stream or Mongo outbox).
 * Prefer pairing with runAccountMutationWithRevokeIntent so intent is atomic.
 *
 * @param {string} userId
 * @param {string} [reason]
 * @param {{ intentAlreadyPersisted?: boolean }} [options]
 */
export async function revokeUserSocketsForUser(
  userId,
  reason = "authz_change",
  { intentAlreadyPersisted = false } = {}
) {
  const id = normalizeUserId(userId);
  if (!id) {
    return {
      ok: false,
      localOk: false,
      localRevokedCount: 0,
      durableRecorded: false,
      socketRevocationFailed: true,
      error: "invalid_user_id",
    };
  }

  const local = revokeLocalUserSocketsForUser(id, { reason });
  const durable = await recordDurableUserRevoke(id, reason, {
    intentAlreadyPersisted,
  });

  if (durable.required && !durable.ok) {
    return {
      ok: false,
      localOk: true,
      localRevokedCount: local.revokedCount,
      durableRecorded: false,
      store: null,
      crossInstance: "record_failed",
      socketRevocationFailed: true,
      error: durable.error || "durable_record_failed",
    };
  }

  return {
    ok: true,
    localOk: true,
    localRevokedCount: local.revokedCount,
    revokedCount: local.revokedCount,
    durableRecorded: !!durable.durableRecorded,
    store: durable.store || null,
    outboxQueued: !!durable.outboxQueued,
    entryId: durable.entryId,
    intentAlreadyPersisted: !!intentAlreadyPersisted,
    crossInstance: durable.durableRecorded
      ? durable.store === "mongo_outbox"
        ? "outbox_queued"
        : "stream_recorded"
      : durable.skipped
        ? "local_only_no_redis"
        : "local_only",
  };
}

export function getUserRevokeStreamRetentionStatus(meta = {}) {
  return {
    policy: USER_SOCKET_REVOKE_RETENTION_POLICY,
    autoTrimEnabled: false,
    canAdvanceSafely: false,
    ...meta,
    heldReasons: ["maxlen_auto_trim_disabled"],
    note: "Retain user revocation events until operators confirm every consumer group processed them.",
  };
}

export function attemptSafeUserRevokeStreamTrim(_client, meta = {}) {
  const status = getUserRevokeStreamRetentionStatus(meta);
  console.warn("[security] user_socket_revoke_retention_held", {
    stream: USER_SOCKET_REVOKE_STREAM,
    policy: status.policy,
    heldReasons: status.heldReasons,
  });
  return { trimmed: false, deleted: 0, ...status };
}

/** @internal test helpers */
export function __setTestUserSocketIo(io) {
  ioRef = io || null;
}
export function __setTestUserDurableAppend(fn) {
  testDurableAppendOverride = fn;
}
export function __setTestUserRedisClient(client) {
  testRedisClientOverride = client;
}
export function __setTestUserSkipConsumer(skip) {
  testSkipConsumer = !!skip;
}
export function __setTestUserInstanceId(id) {
  testInstanceIdOverride = id == null ? undefined : String(id);
}
export function __setTestUserOutboxCreate(fn) {
  testOutboxCreateOverride = fn;
}
export async function __resetUserSocketRevocationTestState() {
  stopUserRevokeStreamConsumer();
  testDurableAppendOverride = undefined;
  testRedisClientOverride = undefined;
  testSkipConsumer = true;
  testOutboxCreateOverride = undefined;
  testInstanceIdOverride = undefined;
  ioRef = null;
  consumerRunning = false;
  consumerLoopPromise = null;
}
