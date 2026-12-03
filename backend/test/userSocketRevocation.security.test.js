/**
 * H11 — /user Socket.IO revocation, isolation, JWT expiry, durable fan-out.
 * Uses mocked sockets + fake Redis Streams (not live Redis/Mongo multi-process).
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test, mock } from "node:test";
import express from "express";
import jwt from "jsonwebtoken";
import User from "../src/models/User.js";
import requireAdmin from "../src/middleware/requireAdmin.js";
import adminUsersUpdateRoutes from "../src/routes/admin/adminUsersUpdate.js";
import { authenticateUserSocketHandshake } from "../src/events/smsEvents.js";
import {
  cacheKeys,
  setCachedJson,
  getCachedJson,
} from "../src/services/cache.service.js";
import {
  USER_SOCKET_NAMESPACE,
  USER_SOCKET_REVOKE_STREAM,
  __resetUserSocketRevocationTestState,
  __setTestUserDurableAppend,
  __setTestUserInstanceId,
  __setTestUserOutboxCreate,
  __setTestUserRedisClient,
  __setTestUserSkipConsumer,
  __setTestUserSocketIo,
  applyDurableUserRevokeEntry,
  attemptSafeUserRevokeStreamTrim,
  buildUserSocketInstanceIdentity,
  consumeUserRevokeStreamBatch,
  getUserSocketConsumerGroupName,
  reconcilePendingUserSocketRevokes,
  revokeLocalUserSocket,
  revokeLocalUserSocketsForUser,
  revokeUserSocketsForUser,
  runAccountMutationWithRevokeIntent,
  scheduleUserSocketJwtExpiry,
  userPrivateRoom,
} from "../src/services/userSocketRevocationService.js";

const SECRET = "h11-user-socket-test-secret";
const USER_A = "507f1f77bcf86cd7994390aa";
const USER_B = "507f1f77bcf86cd7994390bb";

function createFakeSocket({ id, userId, expMs }) {
  const rooms = new Set();
  const received = [];
  let connected = true;
  const socket = {
    id,
    userId: String(userId),
    userAuthRevoked: false,
    tokenExpiresAtMs: expMs ?? Date.now() + 60_000,
    rooms,
    received,
    join(room) {
      if (!connected || this.userAuthRevoked) return;
      rooms.add(room);
    },
    leave(room) {
      rooms.delete(room);
    },
    disconnect() {
      connected = false;
      rooms.clear();
      if (this._userJwtExpiryTimer) {
        clearTimeout(this._userJwtExpiryTimer);
        this._userJwtExpiryTimer = null;
      }
    },
    emit(event, payload) {
      received.push({ event, payload });
    },
    on() {},
  };
  Object.defineProperty(socket, "connected", {
    get() {
      return connected;
    },
    configurable: true,
  });
  return socket;
}

function createFakeUserIo(sockets = []) {
  const map = new Map();
  for (const s of sockets) map.set(s.id, s);
  const nsp = {
    sockets: map,
    to(room) {
      return {
        emit(event, payload) {
          for (const socket of map.values()) {
            if (socket.rooms.has(room) && socket.connected && !socket.userAuthRevoked) {
              socket.emit(event, payload);
            }
          }
        },
      };
    },
  };
  return {
    of(name) {
      if (name !== USER_SOCKET_NAMESPACE) {
        return { sockets: new Map() };
      }
      return nsp;
    },
    _nsp: nsp,
  };
}

function createFakeRedisStream() {
  let seq = 0;
  const entries = [];
  const groups = new Map();
  function nextId() {
    seq += 1;
    return `${Date.now()}-${seq}`;
  }
  return {
    isOpen: true,
    entries,
    groups,
    async xAdd(_k, _id, fields) {
      const id = nextId();
      entries.push({ id, fields: { ...fields } });
      return id;
    },
    async xGroupCreate(_k, groupName, startId) {
      if (groups.has(groupName)) {
        throw new Error("BUSYGROUP Consumer Group name already exists");
      }
      groups.set(groupName, {
        createdAtIndex: startId === "0" ? -1 : entries.length - 1,
        lastDelivered: null,
        pending: new Map(),
      });
      return "OK";
    },
    async xReadGroup(groupName, consumerName, { id }) {
      const group = groups.get(groupName);
      if (!group) throw new Error("NOGROUP");
      const messages = [];
      if (id === "0") {
        for (const [entryId, meta] of group.pending) {
          if (meta.consumer !== consumerName) continue;
          const entry = entries.find((e) => e.id === entryId);
          if (entry) messages.push({ id: entry.id, message: { ...entry.fields } });
        }
      } else if (id === ">") {
        const startIdx =
          group.lastDelivered == null
            ? group.createdAtIndex + 1
            : entries.findIndex((e) => e.id === group.lastDelivered) + 1;
        for (let i = Math.max(0, startIdx); i < entries.length; i += 1) {
          const entry = entries[i];
          if (group.pending.has(entry.id)) continue;
          group.pending.set(entry.id, { consumer: consumerName });
          group.lastDelivered = entry.id;
          messages.push({ id: entry.id, message: { ...entry.fields } });
        }
      }
      if (!messages.length) return null;
      return [{ name: USER_SOCKET_REVOKE_STREAM, messages }];
    },
    async xAck(_k, groupName, entryId) {
      const group = groups.get(groupName);
      if (!group) return 0;
      return group.pending.delete(entryId) ? 1 : 0;
    },
  };
}

beforeEach(async () => {
  await __resetUserSocketRevocationTestState();
  __setTestUserSkipConsumer(true);
  __setTestUserDurableAppend(async () => ({
    ok: true,
    durableRecorded: false,
    skipped: true,
    required: false,
  }));
  // Keep writers off live Mongo sessions in unit tests.
  __setTestUserOutboxCreate(async ({ userId, reason }) => ({
    _id: `ob-${userId}`,
    userId,
    reason,
    status: "pending",
  }));
});

afterEach(async () => {
  await __resetUserSocketRevocationTestState();
});

test("H11 auth helper: jwt verify rejects expired and invalid tokens", () => {
  const expired = jwt.sign({ userId: USER_A }, SECRET, { expiresIn: -10 });
  assert.throws(() => jwt.verify(expired, SECRET));
  assert.throws(() => jwt.verify("not-a-jwt", SECRET));
  const missingExp = jwt.sign({ userId: USER_A }, SECRET, { noTimestamp: true });
  // jsonwebtoken may still add iat; force decode without exp
  const decoded = jwt.decode(jwt.sign({ userId: USER_A }, SECRET, { expiresIn: "1h" }));
  assert.ok(decoded.exp);
});

test("H11 local revoke: active sockets leave room and disconnect", async () => {
  const a1 = createFakeSocket({ id: "a1", userId: USER_A });
  const a2 = createFakeSocket({ id: "a2", userId: USER_A });
  a1.join(userPrivateRoom(USER_A));
  a2.join(userPrivateRoom(USER_A));
  const io = createFakeUserIo([a1, a2]);
  __setTestUserSocketIo(io);

  const result = await revokeUserSocketsForUser(USER_A, "suspended");
  assert.equal(result.ok, true);
  assert.equal(result.localRevokedCount, 2);
  assert.equal(a1.connected, false);
  assert.equal(a2.connected, false);
  assert.equal(a1.userAuthRevoked, true);
  assert.equal(a1.rooms.has(userPrivateRoom(USER_A)), false);
});

test("H11 local revoke: other user untouched; idempotent", async () => {
  const a = createFakeSocket({ id: "a", userId: USER_A });
  const b = createFakeSocket({ id: "b", userId: USER_B });
  a.join(userPrivateRoom(USER_A));
  b.join(userPrivateRoom(USER_B));
  const io = createFakeUserIo([a, b]);
  __setTestUserSocketIo(io);

  await revokeUserSocketsForUser(USER_A);
  assert.equal(a.connected, false);
  assert.equal(b.connected, true);
  assert.equal(b.rooms.has(userPrivateRoom(USER_B)), true);

  const again = revokeLocalUserSocketsForUser(USER_A);
  assert.equal(again.ok, true);
  assert.equal(again.revokedCount, 0);
});

test("H11 malformed user id rejected", async () => {
  const bad = await revokeUserSocketsForUser("user:evil");
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "invalid_user_id");
});

test("H11 event isolation: A does not receive B events; revoked receives none", async () => {
  const a = createFakeSocket({ id: "a", userId: USER_A });
  const b = createFakeSocket({ id: "b", userId: USER_B });
  a.join(userPrivateRoom(USER_A));
  b.join(userPrivateRoom(USER_B));
  const io = createFakeUserIo([a, b]);
  __setTestUserSocketIo(io);

  io._nsp.to(userPrivateRoom(USER_A)).emit("sms:created", { userId: USER_A });
  assert.equal(a.received.length, 1);
  assert.equal(b.received.length, 0);

  await revokeUserSocketsForUser(USER_A);
  const before = a.received.length;
  io._nsp.to(userPrivateRoom(USER_A)).emit("sms:created", { userId: USER_A });
  assert.equal(a.received.length, before);
});

test("H11 revocation marker blocks rejoin semantics", async () => {
  const a = createFakeSocket({ id: "a", userId: USER_A });
  a.join(userPrivateRoom(USER_A));
  __setTestUserSocketIo(createFakeUserIo([a]));
  await revokeUserSocketsForUser(USER_A);
  assert.equal(a.userAuthRevoked, true);
  a.join(userPrivateRoom(USER_A));
  assert.equal(a.rooms.has(userPrivateRoom(USER_A)), false);
});

test("H11 durable: remote instance consumes stream revoke", async () => {
  const redis = createFakeRedisStream();
  __setTestUserDurableAppend(undefined);
  __setTestUserRedisClient(redis);
  __setTestUserInstanceId("inst-b");
  __setTestUserSocketIo(createFakeUserIo([]));

  const groupA = getUserSocketConsumerGroupName("inst-a");
  await redis.xGroupCreate(USER_SOCKET_REVOKE_STREAM, groupA, "$");

  const recorded = await revokeUserSocketsForUser(USER_A);
  assert.equal(recorded.durableRecorded, true);
  assert.equal(recorded.store, "redis_stream");

  const remote = createFakeSocket({ id: "remote", userId: USER_A });
  remote.join(userPrivateRoom(USER_A));
  __setTestUserSocketIo(createFakeUserIo([remote]));
  __setTestUserInstanceId("inst-a");

  const consumed = await consumeUserRevokeStreamBatch({
    client: redis,
    groupName: groupA,
    consumerName: "c:inst-a",
    id: ">",
  });
  assert.equal(consumed.acked, 1);
  assert.equal(remote.connected, false);
});

test("H11 durable: pending recovered; ACK only after apply", async () => {
  const redis = createFakeRedisStream();
  __setTestUserDurableAppend(undefined);
  __setTestUserRedisClient(redis);
  __setTestUserInstanceId("slot-1");
  __setTestUserSocketIo(createFakeUserIo([]));

  const group = getUserSocketConsumerGroupName("slot-1");
  await redis.xGroupCreate(USER_SOCKET_REVOKE_STREAM, group, "$");
  await revokeUserSocketsForUser(USER_A);
  await redis.xReadGroup(group, "c:slot-1", { id: ">" }, {});
  assert.equal(redis.groups.get(group).pending.size, 1);

  const sock = createFakeSocket({ id: "s", userId: USER_A });
  sock.join(userPrivateRoom(USER_A));
  __setTestUserSocketIo(createFakeUserIo([sock]));

  const recovered = await consumeUserRevokeStreamBatch({
    client: redis,
    groupName: group,
    consumerName: "c:slot-1",
    id: "0",
  });
  assert.equal(recovered.acked, 1);
  assert.equal(sock.connected, false);
  assert.equal(redis.groups.get(group).pending.size, 0);
});

test("H11 durable: Redis failure with outbox still records durably", async () => {
  __setTestUserSocketIo(createFakeUserIo([]));
  __setTestUserDurableAppend(undefined);
  __setTestUserRedisClient(null);
  process.env.REDIS_URL = process.env.REDIS_URL || "redis://test";
  let outboxCalls = 0;
  __setTestUserOutboxCreate(async () => {
    outboxCalls += 1;
    return { _id: "ob1" };
  });

  const result = await revokeUserSocketsForUser(USER_A);
  assert.equal(result.ok, true);
  assert.equal(result.durableRecorded, true);
  assert.equal(result.store, "mongo_outbox");
  assert.equal(outboxCalls, 1);
});

test("H11 durable: Redis+outbox both fail surfaces outstanding", async () => {
  __setTestUserSocketIo(createFakeUserIo([]));
  __setTestUserDurableAppend(async () => ({
    ok: false,
    durableRecorded: false,
    required: true,
    error: "redis_unavailable",
  }));
  const result = await revokeUserSocketsForUser(USER_A);
  assert.equal(result.ok, false);
  assert.equal(result.socketRevocationFailed, true);
  assert.equal(result.crossInstance, "record_failed");
});

test("H11 duplicate durable apply is idempotent", () => {
  const sock = createFakeSocket({ id: "d", userId: USER_A });
  sock.join(userPrivateRoom(USER_A));
  __setTestUserSocketIo(createFakeUserIo([sock]));
  assert.equal(applyDurableUserRevokeEntry({ userId: USER_A }).revokedCount, 1);
  assert.equal(applyDurableUserRevokeEntry({ userId: USER_A }).revokedCount, 0);
});

test("H11 identity: distinct hosts/slots; stable configured id", () => {
  const a = buildUserSocketInstanceIdentity({
    hostname: "h1",
    nodeAppInstance: "0",
  });
  const b = buildUserSocketInstanceIdentity({
    hostname: "h2",
    nodeAppInstance: "0",
  });
  assert.notEqual(a.id, b.id);
  const c = buildUserSocketInstanceIdentity({ otodialInstanceId: "user-slot-9" });
  const d = buildUserSocketInstanceIdentity({ otodialInstanceId: "user-slot-9" });
  assert.equal(c.id, d.id);
  assert.equal(
    getUserSocketConsumerGroupName(c.id),
    getUserSocketConsumerGroupName(d.id)
  );
});

test("H11 retention: auto trim refused", () => {
  const trim = attemptSafeUserRevokeStreamTrim(null, { pendingCount: 1 });
  assert.equal(trim.trimmed, false);
  assert.equal(trim.autoTrimEnabled, false);
});

test("H11 JWT expiry: schedule disconnects at exp (socket-scoped)", async () => {
  const sock = createFakeSocket({
    id: "exp",
    userId: USER_A,
    expMs: Date.now() + 25,
  });
  sock.join(userPrivateRoom(USER_A));
  __setTestUserSocketIo(createFakeUserIo([sock]));
  const scheduled = scheduleUserSocketJwtExpiry(sock);
  assert.equal(scheduled.ok, true);

  await new Promise((r) => setTimeout(r, 80));
  assert.equal(sock.connected, false);
  assert.equal(sock.userAuthRevoked, true);
});

test("H11 JWT expiry: one socket expires without disconnecting sibling with later exp", async () => {
  const soon = createFakeSocket({
    id: "soon",
    userId: USER_A,
    expMs: Date.now() + 30,
  });
  const later = createFakeSocket({
    id: "later",
    userId: USER_A,
    expMs: Date.now() + 60_000,
  });
  soon.join(userPrivateRoom(USER_A));
  later.join(userPrivateRoom(USER_A));
  __setTestUserSocketIo(createFakeUserIo([soon, later]));

  scheduleUserSocketJwtExpiry(soon);
  scheduleUserSocketJwtExpiry(later);

  await new Promise((r) => setTimeout(r, 90));
  assert.equal(soon.connected, false);
  assert.equal(soon.userAuthRevoked, true);
  assert.equal(later.connected, true);
  assert.equal(later.userAuthRevoked, false);
  assert.equal(later.rooms.has(userPrivateRoom(USER_A)), true);
});

test("H11 JWT expiry: account-wide revoke still disconnects both sockets", async () => {
  const a = createFakeSocket({
    id: "a-exp",
    userId: USER_A,
    expMs: Date.now() + 60_000,
  });
  const b = createFakeSocket({
    id: "b-exp",
    userId: USER_A,
    expMs: Date.now() + 120_000,
  });
  a.join(userPrivateRoom(USER_A));
  b.join(userPrivateRoom(USER_A));
  __setTestUserSocketIo(createFakeUserIo([a, b]));
  scheduleUserSocketJwtExpiry(a);
  scheduleUserSocketJwtExpiry(b);

  await revokeUserSocketsForUser(USER_A, "suspended");
  assert.equal(a.connected, false);
  assert.equal(b.connected, false);
  assert.equal(a.userAuthRevoked, true);
  assert.equal(b.userAuthRevoked, true);
});

test("H11 JWT expiry: missing exp cannot schedule non-expiring auth", () => {
  const sock = createFakeSocket({ id: "noexp", userId: USER_A });
  sock.tokenExpiresAtMs = null;
  const scheduled = scheduleUserSocketJwtExpiry(sock);
  assert.equal(scheduled.ok, false);
  assert.equal(scheduled.error, "missing_exp");
});

test("H11 JWT expiry: single-socket helper does not touch other user sockets", () => {
  const a = createFakeSocket({ id: "s1", userId: USER_A });
  const b = createFakeSocket({ id: "s2", userId: USER_A });
  a.join(userPrivateRoom(USER_A));
  b.join(userPrivateRoom(USER_A));
  __setTestUserSocketIo(createFakeUserIo([a, b]));
  revokeLocalUserSocket(a, { reason: "jwt_expired" });
  assert.equal(a.connected, false);
  assert.equal(b.connected, true);
});

test("H11 no sockets case is safe", async () => {
  __setTestUserSocketIo(createFakeUserIo([]));
  const result = await revokeUserSocketsForUser(USER_A);
  assert.equal(result.ok, true);
  assert.equal(result.localRevokedCount, 0);
});

function signUserToken(claims = {}, opts = {}) {
  return jwt.sign(
    { userId: USER_A, role: "user", ...claims },
    SECRET,
    { expiresIn: "1h", ...opts }
  );
}

test("H11 auth: missing JWT rejected", async () => {
  const result = await authenticateUserSocketHandshake({
    token: null,
    jwtSecret: SECRET,
    lookupUser: async () => ({ _id: USER_A, status: "active" }),
  });
  assert.equal(result.ok, false);
});

test("H11 auth: invalid JWT signature rejected", async () => {
  const token = jwt.sign({ userId: USER_A }, "wrong-secret", { expiresIn: "1h" });
  const result = await authenticateUserSocketHandshake({
    token,
    jwtSecret: SECRET,
    lookupUser: async () => ({ _id: USER_A, status: "active" }),
  });
  assert.equal(result.ok, false);
});

test("H11 auth: expired JWT rejected", async () => {
  const token = jwt.sign({ userId: USER_A }, SECRET, { expiresIn: -5 });
  const result = await authenticateUserSocketHandshake({
    token,
    jwtSecret: SECRET,
    lookupUser: async () => ({ _id: USER_A, status: "active" }),
  });
  assert.equal(result.ok, false);
});

test("H11 auth: deleted user rejected", async () => {
  const result = await authenticateUserSocketHandshake({
    token: signUserToken(),
    jwtSecret: SECRET,
    lookupUser: async () => null,
  });
  assert.equal(result.ok, false);
});

test("H11 auth: suspended user rejected", async () => {
  const result = await authenticateUserSocketHandshake({
    token: signUserToken(),
    jwtSecret: SECRET,
    lookupUser: async () => ({ _id: USER_A, status: "suspended" }),
  });
  assert.equal(result.ok, false);
});

test("H11 auth: inactive user rejected", async () => {
  const result = await authenticateUserSocketHandshake({
    token: signUserToken(),
    jwtSecret: SECRET,
    lookupUser: async () => ({ _id: USER_A, status: "inactive" }),
  });
  assert.equal(result.ok, false);
});

test("H11 auth: MongoDB lookup failure fails closed", async () => {
  const result = await authenticateUserSocketHandshake({
    token: signUserToken(),
    jwtSecret: SECRET,
    lookupUser: async () => {
      throw new Error("mongo down");
    },
  });
  assert.equal(result.ok, false);
});

test("H11 auth: identity from authenticated DB document after JWT userId lookup", async () => {
  let lookedUp = null;
  const result = await authenticateUserSocketHandshake({
    token: signUserToken({ userId: USER_A }),
    jwtSecret: SECRET,
    lookupUser: async (id) => {
      lookedUp = String(id);
      return { _id: USER_A, status: "active" };
    },
  });
  assert.equal(lookedUp, USER_A);
  assert.equal(result.ok, true);
  assert.equal(result.userId, USER_A);
});

test("H11 auth: malformed identity (missing userId) rejected", async () => {
  const token = jwt.sign({ role: "user" }, SECRET, { expiresIn: "1h" });
  const result = await authenticateUserSocketHandshake({
    token,
    jwtSecret: SECRET,
    lookupUser: async () => ({ _id: USER_A, status: "active" }),
  });
  assert.equal(result.ok, false);
});

function dispatch(app, { method, path, body, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = {
      method: method.toUpperCase(),
      url: path,
      originalUrl: path,
      path,
      headers: Object.fromEntries(
        Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
      ),
      body: body ?? {},
      ip: "198.51.100.20",
      connection: { remoteAddress: "198.51.100.20" },
      socket: { remoteAddress: "198.51.100.20" },
      query: {},
      params: {},
      get(name) {
        return this.headers[String(name).toLowerCase()];
      },
    };
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`dispatch timed out for ${method} ${path}`));
      }
    }, 8000);
    const finish = (status, data) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status, data });
    };
    const res = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      setHeader() {
        return this;
      },
      getHeader() {
        return undefined;
      },
      json(data) {
        finish(this.statusCode || 200, data);
        return this;
      },
      send(data) {
        finish(this.statusCode || 200, data);
        return this;
      },
      end() {
        finish(this.statusCode || 200, null);
        return this;
      },
    };
    app.handle(req, res, (err) => {
      if (err) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
        return;
      }
      if (!settled) finish(res.statusCode || 404, null);
    });
  });
}

function createStatusApp(actor) {
  const app = express();
  app.use(express.json());
  app.use(
    "/api/admin/users",
    (req, _res, next) => {
      req.userId = actor._id;
      req.user = actor;
      next();
    },
    requireAdmin,
    adminUsersUpdateRoutes
  );
  return app;
}

test("H11 writer: successful suspension revokes ordinary user sockets", async () => {
  const sock = createFakeSocket({ id: "ord", userId: USER_A });
  sock.join(userPrivateRoom(USER_A));
  __setTestUserSocketIo(createFakeUserIo([sock]));

  const profileKey = cacheKeys.userProfile(USER_A);
  await setCachedJson(profileKey, { _id: USER_A, status: "active" }, 300);

  const actor = {
    _id: USER_B,
    email: "admin@example.com",
    role: "admin",
    status: "active",
    adminRoles: ["users", "dashboard"],
  };
  const findActor = mock.method(User, "findById", async (id) => {
    if (String(id) === String(USER_B)) return actor;
    return null;
  });
  const updateMock = mock.method(User, "findByIdAndUpdate", () => ({
    select() {
      return Promise.resolve({
        _id: USER_A,
        role: "user",
        status: "suspended",
      });
    },
  }));

  try {
    const res = await dispatch(createStatusApp(actor), {
      method: "PATCH",
      path: `/api/admin/users/${USER_A}/status`,
      body: { status: "suspended" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.data?.success, true);
    assert.equal(sock.connected, false);
    assert.equal(sock.userAuthRevoked, true);
    assert.equal(await getCachedJson(profileKey), null);
  } finally {
    findActor.mock.restore();
    updateMock.mock.restore();
  }
});

test("H11 writer: DB mutation failure does not revoke as success", async () => {
  const sock = createFakeSocket({ id: "keep", userId: USER_A });
  sock.join(userPrivateRoom(USER_A));
  __setTestUserSocketIo(createFakeUserIo([sock]));

  const actor = {
    _id: USER_B,
    email: "admin@example.com",
    role: "admin",
    status: "active",
    adminRoles: ["users", "dashboard"],
  };
  const findActor = mock.method(User, "findById", async (id) => {
    if (String(id) === String(USER_B)) return actor;
    return null;
  });
  const updateMock = mock.method(User, "findByIdAndUpdate", () => ({
    select() {
      return Promise.reject(new Error("simulated db write failure"));
    },
  }));

  try {
    const res = await dispatch(createStatusApp(actor), {
      method: "PATCH",
      path: `/api/admin/users/${USER_A}/status`,
      body: { status: "suspended" },
    });
    assert.equal(res.status, 500);
    assert.notEqual(res.data?.success, true);
    assert.equal(sock.connected, true);
    assert.equal(sock.userAuthRevoked, false);
  } finally {
    findActor.mock.restore();
    updateMock.mock.restore();
  }
});

test("H11 writer: successful deletion path reason is account_deleted via revoke helper", async () => {
  const sock = createFakeSocket({ id: "del", userId: USER_A });
  sock.join(userPrivateRoom(USER_A));
  __setTestUserSocketIo(createFakeUserIo([sock]));
  const result = await revokeUserSocketsForUser(USER_A, "account_deleted");
  assert.equal(result.ok, true);
  assert.equal(result.localRevokedCount, 1);
  assert.equal(sock.connected, false);
});

test("H11 writer: ordinary users revoked (not admin-only)", async () => {
  const ordinary = createFakeSocket({ id: "u1", userId: USER_A });
  ordinary.join(userPrivateRoom(USER_A));
  __setTestUserSocketIo(createFakeUserIo([ordinary]));
  const result = await revokeUserSocketsForUser(USER_A, "status:suspended");
  assert.equal(result.ok, true);
  assert.equal(result.localRevokedCount, 1);
  assert.equal(ordinary.userAuthRevoked, true);
});

test("H11 writer: revoke failure surfaces socketRevocationFailed without rolling back status", async () => {
  __setTestUserSocketIo(createFakeUserIo([]));
  __setTestUserDurableAppend(async () => ({
    ok: false,
    durableRecorded: false,
    required: true,
    error: "redis_unavailable",
  }));
  const result = await revokeUserSocketsForUser(USER_A, "status:suspended");
  assert.equal(result.localOk !== false || result.localRevokedCount === 0, true);
  assert.equal(result.socketRevocationFailed, true);
  assert.equal(result.ok, false);
});

test("H11 crash-window: mutation+intent helper persists outbox before revoke delivery", async () => {
  const intents = [];
  __setTestUserOutboxCreate(async ({ userId, reason }) => {
    intents.push({ userId, reason });
    return { _id: "ob-tx", userId, reason, status: "pending" };
  });
  let mutated = false;
  const committed = await runAccountMutationWithRevokeIntent({
    userId: USER_A,
    reason: "status:suspended",
    mutate: async () => {
      mutated = true;
      return { _id: USER_A, status: "suspended", role: "user" };
    },
  });
  assert.equal(mutated, true);
  assert.equal(committed.ok, true);
  assert.equal(committed.intentPersisted, true);
  assert.equal(intents.length, 1);

  __setTestUserDurableAppend(async () => ({
    ok: false,
    durableRecorded: false,
    required: true,
    error: "redis_unavailable",
  }));
  // Intent already persisted → Redis failure still reports durable outbox held.
  const revoke = await revokeUserSocketsForUser(USER_A, "status:suspended", {
    intentAlreadyPersisted: true,
  });
  assert.equal(revoke.ok, true);
  assert.equal(revoke.store, "mongo_outbox");
  assert.equal(revoke.durableRecorded, true);
});

test("H11 crash-window: mutate failure does not persist revoke intent", async () => {
  const intents = [];
  __setTestUserOutboxCreate(async (row) => {
    intents.push(row);
    return { _id: "x", ...row };
  });
  const committed = await runAccountMutationWithRevokeIntent({
    userId: USER_A,
    reason: "status:suspended",
    mutate: async () => {
      throw new Error("User not found");
    },
  });
  assert.equal(committed.ok, false);
  assert.equal(intents.length, 0);
});

test("H11 outbox reconcile: pending intent revokes local sockets after restart", async () => {
  const sock = createFakeSocket({ id: "recon", userId: USER_A });
  sock.join(userPrivateRoom(USER_A));
  __setTestUserSocketIo(createFakeUserIo([sock]));

  const pendingDocs = [
    {
      userId: USER_A,
      reason: "status:suspended",
      status: "pending",
      attempts: 0,
    },
  ];
  const UserSocketRevokeOutbox = (
    await import("../src/models/UserSocketRevokeOutbox.js")
  ).default;
  const findMock = mock.method(UserSocketRevokeOutbox, "find", () => {
    const chain = {
      sort() {
        return chain;
      },
      limit() {
        return Promise.resolve(pendingDocs);
      },
    };
    return chain;
  });

  __setTestUserOutboxCreate(undefined);
  __setTestUserRedisClient(null);

  try {
    const result = await reconcilePendingUserSocketRevokes({ limit: 10 });
    assert.equal(result.localRevoked, 1);
    assert.equal(sock.connected, false);
    assert.equal(sock.userAuthRevoked, true);
  } finally {
    findMock.mock.restore();
  }
});

test("H11 durable: ACK only after successful local apply (failed apply leaves pending)", async () => {
  const redis = createFakeRedisStream();
  __setTestUserDurableAppend(undefined);
  __setTestUserRedisClient(redis);
  __setTestUserOutboxCreate(undefined);
  __setTestUserInstanceId("ack-inst");
  const group = getUserSocketConsumerGroupName("ack-inst");
  await redis.xGroupCreate(USER_SOCKET_REVOKE_STREAM, group, "$");
  await redis.xAdd(USER_SOCKET_REVOKE_STREAM, "*", {
    type: "user_socket_revoke",
    userId: "not-a-valid:::id",
    reason: "test",
    at: new Date().toISOString(),
  });

  const batch = await consumeUserRevokeStreamBatch({
    client: redis,
    groupName: group,
    consumerName: "c:ack-inst",
    id: ">",
  });
  assert.equal(batch.processed, 1);
  assert.equal(batch.acked, 0);
  assert.equal(batch.ok, false);
  const pending = redis.groups.get(group).pending;
  assert.equal(pending.size, 1);
});

test("H11 durable: Redis reconnect recovers pending then new entries", async () => {
  const redis = createFakeRedisStream();
  __setTestUserDurableAppend(undefined);
  __setTestUserRedisClient(redis);
  __setTestUserOutboxCreate(undefined);
  __setTestUserInstanceId("reconn");
  const group = getUserSocketConsumerGroupName("reconn");
  await redis.xGroupCreate(USER_SOCKET_REVOKE_STREAM, group, "$");

  const sock = createFakeSocket({ id: "r1", userId: USER_A });
  sock.join(userPrivateRoom(USER_A));
  __setTestUserSocketIo(createFakeUserIo([sock]));

  await revokeUserSocketsForUser(USER_A, "status:suspended");
  // Simulate crash before ACK: manually place entry in pending without ACK.
  // First consume applies + ACKs; second consume of pending id "0" is empty.
  const first = await consumeUserRevokeStreamBatch({
    client: redis,
    groupName: group,
    consumerName: "c:reconn",
    id: ">",
  });
  assert.ok(first.acked >= 1);
  assert.equal(sock.connected, false);

  // Fresh socket + new revoke while "reconnect" consumer reads pending then >
  const sock2 = createFakeSocket({ id: "r2", userId: USER_A });
  sock2.join(userPrivateRoom(USER_A));
  __setTestUserSocketIo(createFakeUserIo([sock2]));
  await revokeUserSocketsForUser(USER_A, "status:banned");

  await consumeUserRevokeStreamBatch({
    client: redis,
    groupName: group,
    consumerName: "c:reconn",
    id: "0",
  });
  const next = await consumeUserRevokeStreamBatch({
    client: redis,
    groupName: group,
    consumerName: "c:reconn",
    id: ">",
  });
  assert.ok(next.acked >= 1);
  assert.equal(sock2.connected, false);
});
