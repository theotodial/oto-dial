/**
 * H10 — Durable admin Socket.IO revocation (local + Redis Stream semantics).
 *
 * Uses mocked Socket.IO sockets and an in-process fake Redis Streams client.
 * Distinguishes simulated durable delivery from genuine multi-process Redis.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import {
  ADMIN_BELL_ROOM,
  ADMIN_LIVE_ROOM,
  ADMIN_SOCKET_REVOKE_RETENTION_POLICY,
  ADMIN_SOCKET_REVOKE_STREAM,
  __resetAdminSocketRevocationTestState,
  __setTestAdminSocketIo,
  __setTestDurableAppend,
  __setTestInstanceId,
  __setTestRedisClient,
  __setTestRevokePublish,
  __setTestSkipConsumer,
  applyDurableRevokeEntry,
  attemptSafeRevokeStreamTrim,
  buildAdminSocketInstanceIdentity,
  canAdminSocketJoinLiveRooms,
  consumeRevokeStreamBatch,
  getAdminSocketConsumerGroupName,
  getRevokeStreamRetentionStatus,
  revokeAdminSocketsForUser,
  revokeLocalAdminSocketsForUser,
} from "../src/services/adminSocketRevocationService.js";
import { canJoinAdminLiveRoom } from "../src/constants/adminAccess.js";

const ADMIN_A = "507f1f77bcf86cd7994390a1";
const ADMIN_B = "507f1f77bcf86cd7994390b2";

function createFakeSocket({
  id,
  userId,
  liveAuthorized = true,
  adminRoles = ["dashboard", "calls"],
} = {}) {
  const rooms = new Set();
  const received = [];
  let connected = true;

  const socket = {
    id,
    adminAuthRevoked: false,
    adminLiveAuthorized: liveAuthorized,
    adminUser: {
      _id: userId,
      role: "admin",
      status: "active",
      adminRoles,
    },
    rooms,
    received,
    join(room) {
      if (!connected || this.adminAuthRevoked) return;
      rooms.add(room);
    },
    leave(room) {
      rooms.delete(room);
    },
    disconnect() {
      connected = false;
      rooms.clear();
    },
    emit(event, payload) {
      received.push({ event, payload });
    },
  };

  Object.defineProperty(socket, "connected", {
    get() {
      return connected;
    },
    set(v) {
      connected = !!v;
    },
    configurable: true,
  });

  return socket;
}

function createFakeIo(sockets = []) {
  const map = new Map();
  for (const s of sockets) map.set(s.id, s);
  return {
    sockets: { sockets: map },
    to(room) {
      return {
        emit(event, payload) {
          for (const socket of map.values()) {
            if (socket.rooms.has(room) && socket.connected) {
              socket.emit(event, payload);
            }
          }
        },
      };
    },
  };
}

/**
 * Minimal Redis Streams stand-in: XADD / XGROUP / XREADGROUP / XACK.
 * Supports pending recovery (id "0") and never-delivered (id ">").
 */
function createFakeRedisStream() {
  let seq = 0;
  const entries = []; // { id, fields }
  /** @type {Map<string, { lastDelivered: string|null, pending: Map<string, { entryId, consumer }> }>} */
  const groups = new Map();

  function nextId() {
    seq += 1;
    return `${Date.now()}-${seq}`;
  }

  return {
    isOpen: true,
    entries,
    groups,
    async xAdd(_key, _id, fields) {
      const id = nextId();
      entries.push({ id, fields: { ...fields } });
      return id;
    },
    async xGroupCreate(_key, groupName, startId, _opts = {}) {
      if (groups.has(groupName)) {
        const err = new Error("BUSYGROUP Consumer Group name already exists");
        throw err;
      }
      groups.set(groupName, {
        startId: startId || "$",
        lastDelivered: startId === "0" ? "0-0" : null,
        createdAtIndex: startId === "0" ? -1 : entries.length - 1,
        pending: new Map(),
      });
      return "OK";
    },
    async xReadGroup(groupName, consumerName, { id }, _opts = {}) {
      const group = groups.get(groupName);
      if (!group) {
        const err = new Error("NOGROUP");
        throw err;
      }

      const messages = [];

      if (id === "0") {
        for (const [entryId, meta] of group.pending) {
          if (meta.consumer !== consumerName) continue;
          const entry = entries.find((e) => e.id === entryId);
          if (entry) {
            messages.push({ id: entry.id, message: { ...entry.fields } });
          }
        }
      } else if (id === ">") {
        const startIdx =
          group.lastDelivered == null
            ? group.createdAtIndex + 1
            : entries.findIndex((e) => e.id === group.lastDelivered) + 1;
        for (let i = Math.max(0, startIdx); i < entries.length; i += 1) {
          const entry = entries[i];
          if (group.pending.has(entry.id)) continue;
          group.pending.set(entry.id, { entryId: entry.id, consumer: consumerName });
          group.lastDelivered = entry.id;
          messages.push({ id: entry.id, message: { ...entry.fields } });
        }
      }

      if (!messages.length) return null;
      return [{ name: ADMIN_SOCKET_REVOKE_STREAM, messages }];
    },
    async xAck(_key, groupName, entryId) {
      const group = groups.get(groupName);
      if (!group) return 0;
      return group.pending.delete(entryId) ? 1 : 0;
    },
  };
}

function secondaryLiveJoin(socket) {
  if (socket.adminAuthRevoked === true || !socket.adminUser) return false;
  const liveAuthorized =
    canAdminSocketJoinLiveRooms(socket) || canJoinAdminLiveRoom(socket.adminUser);
  if (!liveAuthorized) return false;
  socket.join(ADMIN_LIVE_ROOM);
  return true;
}

beforeEach(async () => {
  await __resetAdminSocketRevocationTestState();
  __setTestSkipConsumer(true);
  __setTestDurableAppend(async () => ({
    ok: true,
    durableRecorded: false,
    published: false,
    skipped: true,
    required: false,
  }));
});

afterEach(async () => {
  await __resetAdminSocketRevocationTestState();
});

test("H10.1 local immediate revocation clears both rooms and disconnects", async () => {
  const target = createFakeSocket({ id: "sock-a", userId: ADMIN_A });
  target.join(ADMIN_BELL_ROOM);
  target.join(ADMIN_LIVE_ROOM);
  const io = createFakeIo([target]);
  __setTestAdminSocketIo(io);

  const result = await revokeAdminSocketsForUser(ADMIN_A);
  assert.equal(result.ok, true);
  assert.equal(result.localOk, true);
  assert.equal(result.localRevokedCount, 1);
  assert.equal(target.connected, false);
  assert.equal(target.adminAuthRevoked, true);
  assert.equal(target.rooms.has(ADMIN_LIVE_ROOM), false);
  assert.equal(target.rooms.has(ADMIN_BELL_ROOM), false);

  const before = target.received.length;
  io.to(ADMIN_LIVE_ROOM).emit("admin:live_calls", { kind: "call" });
  assert.equal(target.received.length, before);
});

test("H10.2 remote instance consumes durable revocation", async () => {
  const redis = createFakeRedisStream();
  __setTestDurableAppend(undefined);
  __setTestRedisClient(redis);

  // Instance A already online with its consumer group before the revoke is recorded.
  const groupA = getAdminSocketConsumerGroupName("instance-a");
  await redis.xGroupCreate(ADMIN_SOCKET_REVOKE_STREAM, groupA, "$", { MKSTREAM: true });

  // Originating instance B records durable event.
  __setTestInstanceId("instance-b");
  __setTestAdminSocketIo(createFakeIo([]));
  const recorded = await revokeAdminSocketsForUser(ADMIN_A);
  assert.equal(recorded.ok, true);
  assert.equal(recorded.durableRecorded, true);
  assert.equal(redis.entries.length, 1);

  // Remote instance A holds the socket and consumes never-delivered entries.
  const remoteSocket = createFakeSocket({ id: "sock-remote", userId: ADMIN_A });
  remoteSocket.join(ADMIN_LIVE_ROOM);
  remoteSocket.join(ADMIN_BELL_ROOM);
  __setTestAdminSocketIo(createFakeIo([remoteSocket]));
  __setTestInstanceId("instance-a");

  const consumed = await consumeRevokeStreamBatch({
    client: redis,
    groupName: groupA,
    consumerName: "c:instance-a",
    id: ">",
  });

  assert.equal(consumed.processed, 1);
  assert.equal(consumed.acked, 1);
  assert.equal(remoteSocket.connected, false);
  assert.equal(remoteSocket.rooms.has(ADMIN_LIVE_ROOM), false);
  assert.equal(remoteSocket.rooms.has(ADMIN_BELL_ROOM), false);
});

test("H10.3 disconnected consumer later receives durable revoke via >", async () => {
  const redis = createFakeRedisStream();
  __setTestDurableAppend(undefined);
  __setTestRedisClient(redis);
  __setTestInstanceId("instance-a");

  const group = getAdminSocketConsumerGroupName("instance-a");
  // Group exists (instance was healthy), then consumer disconnects (no reads).
  await redis.xGroupCreate(ADMIN_SOCKET_REVOKE_STREAM, group, "$", { MKSTREAM: true });

  __setTestAdminSocketIo(createFakeIo([]));
  await revokeAdminSocketsForUser(ADMIN_A);
  assert.equal(redis.entries.length, 1);

  // Reconnect: socket present; never-delivered messages available on ">".
  const sock = createFakeSocket({ id: "sock-reconnect", userId: ADMIN_A });
  sock.join(ADMIN_LIVE_ROOM);
  sock.join(ADMIN_BELL_ROOM);
  __setTestAdminSocketIo(createFakeIo([sock]));

  const recovered = await consumeRevokeStreamBatch({
    client: redis,
    groupName: group,
    consumerName: "c:instance-a",
    id: ">",
  });
  assert.equal(recovered.processed, 1);
  assert.equal(recovered.acked, 1);
  assert.equal(sock.connected, false);
});

test("H10.4 duplicate durable delivery is idempotent", async () => {
  const sock = createFakeSocket({ id: "sock-dup", userId: ADMIN_A });
  sock.join(ADMIN_LIVE_ROOM);
  __setTestAdminSocketIo(createFakeIo([sock]));

  const first = applyDurableRevokeEntry({ userId: ADMIN_A });
  assert.equal(first.ok, true);
  assert.equal(first.revokedCount, 1);

  const second = applyDurableRevokeEntry({ userId: ADMIN_A });
  assert.equal(second.ok, true);
  assert.equal(second.revokedCount, 0);
  assert.equal(sock.connected, false);
});

test("H10.5 consumer restart with pending events", async () => {
  const redis = createFakeRedisStream();
  __setTestDurableAppend(undefined);
  __setTestRedisClient(redis);
  __setTestInstanceId("slot-1");
  __setTestAdminSocketIo(createFakeIo([]));

  const group = getAdminSocketConsumerGroupName("slot-1");
  await redis.xGroupCreate(ADMIN_SOCKET_REVOKE_STREAM, group, "$");
  await revokeAdminSocketsForUser(ADMIN_A);

  // Deliver without ACK (crash).
  await redis.xReadGroup(group, "c:slot-1", { id: ">" }, {});
  assert.equal(redis.groups.get(group).pending.size, 1);

  // Process restart: same group + consumer, socket appears, drain pending.
  const sock = createFakeSocket({ id: "sock-restart", userId: ADMIN_A });
  sock.join(ADMIN_BELL_ROOM);
  __setTestAdminSocketIo(createFakeIo([sock]));

  const batch = await consumeRevokeStreamBatch({
    client: redis,
    groupName: group,
    consumerName: "c:slot-1",
    id: "0",
  });
  assert.equal(batch.acked, 1);
  assert.equal(sock.connected, false);
});

test("H10.6 failure before acknowledgement leaves entry pending", async () => {
  const redis = createFakeRedisStream();
  __setTestDurableAppend(undefined);
  __setTestRedisClient(redis);
  __setTestInstanceId("slot-fail");
  __setTestAdminSocketIo(createFakeIo([]));

  const group = getAdminSocketConsumerGroupName("slot-fail");
  await redis.xGroupCreate(ADMIN_SOCKET_REVOKE_STREAM, group, "$");
  await revokeAdminSocketsForUser(ADMIN_A);

  const delivered = await redis.xReadGroup(group, "c:slot-fail", { id: ">" }, {});
  const entryId = delivered[0].messages[0].id;

  // Simulate process dying before xAck — pending remains.
  assert.equal(redis.groups.get(group).pending.has(entryId), true);

  // Explicit: consumeRevokeStreamBatch ACKs only after apply succeeds.
  const sock = createFakeSocket({ id: "sock-ack", userId: ADMIN_A });
  sock.join(ADMIN_LIVE_ROOM);
  __setTestAdminSocketIo(createFakeIo([sock]));
  const done = await consumeRevokeStreamBatch({
    client: redis,
    groupName: group,
    consumerName: "c:slot-fail",
    id: "0",
  });
  assert.equal(done.acked, 1);
  assert.equal(redis.groups.get(group).pending.has(entryId), false);
});

test("H10.7 Redis unavailable during revocation does not claim global success", async () => {
  const target = createFakeSocket({ id: "sock-f", userId: ADMIN_A });
  target.join(ADMIN_LIVE_ROOM);
  __setTestAdminSocketIo(createFakeIo([target]));

  __setTestRevokePublish(async () => ({
    ok: false,
    durableRecorded: false,
    published: false,
    required: true,
    error: "redis_unavailable",
  }));

  const result = await revokeAdminSocketsForUser(ADMIN_A);
  assert.equal(result.ok, false);
  assert.equal(result.localOk, true);
  assert.equal(result.durableRecorded, false);
  assert.equal(result.socketRevocationFailed, true);
  assert.equal(result.crossInstance, "stream_record_failed");
  assert.equal(target.connected, false);
});

test("H10.8 both privileged rooms revoked for live and bell-only admins", async () => {
  const live = createFakeSocket({ id: "live", userId: ADMIN_A, liveAuthorized: true });
  live.join(ADMIN_LIVE_ROOM);
  live.join(ADMIN_BELL_ROOM);
  const support = createFakeSocket({
    id: "support",
    userId: ADMIN_A,
    liveAuthorized: false,
    adminRoles: ["support"],
  });
  support.join(ADMIN_BELL_ROOM);

  __setTestAdminSocketIo(createFakeIo([live, support]));
  await revokeAdminSocketsForUser(ADMIN_A);

  assert.equal(live.connected, false);
  assert.equal(support.connected, false);
  assert.equal(live.rooms.has(ADMIN_LIVE_ROOM), false);
  assert.equal(support.rooms.has(ADMIN_BELL_ROOM), false);
});

test("H10.9 unrelated administrator sockets unaffected", async () => {
  const victim = createFakeSocket({ id: "v", userId: ADMIN_A });
  const other = createFakeSocket({ id: "o", userId: ADMIN_B });
  victim.join(ADMIN_LIVE_ROOM);
  other.join(ADMIN_LIVE_ROOM);
  other.join(ADMIN_BELL_ROOM);
  const io = createFakeIo([victim, other]);
  __setTestAdminSocketIo(io);

  await revokeAdminSocketsForUser(ADMIN_A);
  assert.equal(victim.connected, false);
  assert.equal(other.connected, true);
  assert.equal(other.rooms.has(ADMIN_LIVE_ROOM), true);

  io.to(ADMIN_LIVE_ROOM).emit("admin:live_sms", { kind: "sms" });
  assert.equal(other.received.some((e) => e.event === "admin:live_sms"), true);
});

test("H10.10 secondary handler cannot rejoin after revoke", async () => {
  const socket = createFakeSocket({ id: "h", userId: ADMIN_A });
  socket.join(ADMIN_LIVE_ROOM);
  __setTestAdminSocketIo(createFakeIo([socket]));
  await revokeAdminSocketsForUser(ADMIN_A);

  socket.adminLiveAuthorized = true;
  socket.adminUser = {
    _id: ADMIN_A,
    role: "admin",
    status: "active",
    adminRoles: ["dashboard"],
  };
  assert.equal(socket.adminAuthRevoked, true);
  assert.equal(secondaryLiveJoin(socket), false);
});

test("H10.11 no sockets and invalid id edge cases", async () => {
  __setTestAdminSocketIo(createFakeIo([]));
  const empty = await revokeAdminSocketsForUser(ADMIN_A);
  assert.equal(empty.ok, true);
  assert.equal(empty.localRevokedCount, 0);

  const bad = await revokeAdminSocketsForUser(" ");
  assert.equal(bad.ok, false);
  assert.equal(bad.socketRevocationFailed, true);
});

test("H10.12 stream-recorded status when durable append succeeds", async () => {
  __setTestAdminSocketIo(createFakeIo([]));
  __setTestRevokePublish(async () => ({
    ok: true,
    durableRecorded: true,
    published: true,
    required: true,
    entryId: "1-1",
  }));
  const result = await revokeAdminSocketsForUser(ADMIN_A);
  assert.equal(result.ok, true);
  assert.equal(result.durableRecorded, true);
  assert.equal(result.crossInstance, "stream_recorded");
});

test("H10 local helper revokeLocalAdminSocketsForUser is safe unbound", () => {
  __setTestAdminSocketIo(null);
  const result = revokeLocalAdminSocketsForUser(ADMIN_A);
  assert.equal(result.ok, true);
  assert.equal(result.revokedCount, 0);
});

test("H10 retention: offline consumer group retains unread revocation events", async () => {
  const redis = createFakeRedisStream();
  __setTestDurableAppend(undefined);
  __setTestRedisClient(redis);
  __setTestInstanceId("online-writer");

  const offlineGroup = getAdminSocketConsumerGroupName("offline-slot");
  await redis.xGroupCreate(ADMIN_SOCKET_REVOKE_STREAM, offlineGroup, "$");

  __setTestAdminSocketIo(createFakeIo([]));
  await revokeAdminSocketsForUser(ADMIN_A);
  await revokeAdminSocketsForUser(ADMIN_B);

  assert.equal(redis.entries.length, 2);
  // Offline group never read — entries must still be present for later ">".
  const delivered = await redis.xReadGroup(offlineGroup, "c:offline-slot", { id: ">" }, {});
  assert.equal(delivered[0].messages.length, 2);
  assert.equal(redis.entries.length, 2);
});

test("H10 retention: cleanup cannot remove unacked / unread events", async () => {
  const redis = createFakeRedisStream();
  __setTestDurableAppend(undefined);
  __setTestRedisClient(redis);
  __setTestInstanceId("trim-guard");
  __setTestAdminSocketIo(createFakeIo([]));

  const group = getAdminSocketConsumerGroupName("trim-guard");
  await redis.xGroupCreate(ADMIN_SOCKET_REVOKE_STREAM, group, "$");
  await revokeAdminSocketsForUser(ADMIN_A);
  await redis.xReadGroup(group, "c:trim-guard", { id: ">" }, {});
  assert.equal(redis.groups.get(group).pending.size, 1);
  assert.equal(redis.entries.length, 1);

  const trim = attemptSafeRevokeStreamTrim(redis, {
    entryCount: redis.entries.length,
    pendingCount: redis.groups.get(group).pending.size,
    unreadForAnyGroup: false,
  });
  assert.equal(trim.trimmed, false);
  assert.equal(trim.deleted, 0);
  assert.equal(trim.autoTrimEnabled, false);
  assert.equal(trim.policy, ADMIN_SOCKET_REVOKE_RETENTION_POLICY);
  assert.equal(redis.entries.length, 1);
  assert.ok(trim.heldReasons.includes("pending_entries_present"));
});

test("H10 retention: status reports maxlen auto-trim disabled", () => {
  const status = getRevokeStreamRetentionStatus({
    entryCount: 9000,
    pendingCount: 0,
    unreadForAnyGroup: true,
  });
  assert.equal(status.autoTrimEnabled, false);
  assert.equal(status.canAdvanceSafely, false);
  assert.ok(status.heldReasons.includes("maxlen_auto_trim_disabled"));
  assert.ok(status.heldReasons.includes("unread_entries_for_consumer_group"));
});

test("H10 identity: different hosts with same slot get distinct groups", () => {
  const a = buildAdminSocketInstanceIdentity({
    hostname: "api-host-a",
    nodeAppInstance: "0",
  });
  const b = buildAdminSocketInstanceIdentity({
    hostname: "api-host-b",
    nodeAppInstance: "0",
  });
  assert.equal(a.uniqueGuaranteed, true);
  assert.equal(b.uniqueGuaranteed, true);
  assert.notEqual(a.id, b.id);
  assert.notEqual(
    getAdminSocketConsumerGroupName(a.id),
    getAdminSocketConsumerGroupName(b.id)
  );
});

test("H10 identity: same host different slots get distinct identities", () => {
  const a = buildAdminSocketInstanceIdentity({
    hostname: "shared-host",
    nodeAppInstance: "0",
  });
  const b = buildAdminSocketInstanceIdentity({
    hostname: "shared-host",
    pmId: "1",
  });
  assert.notEqual(a.id, b.id);
  assert.equal(a.uniqueGuaranteed, true);
  assert.equal(b.uniqueGuaranteed, true);
});

test("H10 identity: configured OTODIAL_INSTANCE_ID recovers same group after restart", () => {
  const before = buildAdminSocketInstanceIdentity({
    otodialInstanceId: "prod-socket-3",
  });
  const afterRestart = buildAdminSocketInstanceIdentity({
    otodialInstanceId: "prod-socket-3",
  });
  assert.equal(before.id, "prod-socket-3");
  assert.equal(afterRestart.id, before.id);
  assert.equal(
    getAdminSocketConsumerGroupName(before.id),
    getAdminSocketConsumerGroupName(afterRestart.id)
  );
  assert.equal(before.source, "OTODIAL_INSTANCE_ID");
});

test("H10 identity: hostname alone is flagged unsafe", () => {
  const id = buildAdminSocketInstanceIdentity({ hostname: "lonely-host" });
  assert.equal(id.uniqueGuaranteed, false);
  assert.equal(id.source, "hostname_only_unsafe");
  assert.match(String(id.warning || ""), /OTODIAL_INSTANCE_ID/);
});

test("H10 identity: duplicate delivery remains safe with stable group", async () => {
  __setTestInstanceId("stable-dup");
  const sock = createFakeSocket({ id: "dup2", userId: ADMIN_A });
  sock.join(ADMIN_LIVE_ROOM);
  __setTestAdminSocketIo(createFakeIo([sock]));

  applyDurableRevokeEntry({ userId: ADMIN_A });
  applyDurableRevokeEntry({ userId: ADMIN_A });
  assert.equal(sock.connected, false);

  const again = buildAdminSocketInstanceIdentity({
    otodialInstanceId: "stable-dup",
  });
  assert.equal(again.id, "stable-dup");
});
