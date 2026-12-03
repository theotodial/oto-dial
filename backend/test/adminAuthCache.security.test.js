/**
 * H9 — Stale admin authentication cache / immediate revocation.
 *
 * Uses node:test + Express dispatch with mocked User / cache helpers.
 * Does not require live MongoDB, Redis, or multi-process instances.
 */
import assert from "node:assert/strict";
import { mock, test, beforeEach, afterEach } from "node:test";
import express from "express";
import jwt from "jsonwebtoken";
import User from "../src/models/User.js";
import requireAdmin from "../src/middleware/requireAdmin.js";
import authenticateUser from "../src/middleware/authenticateUser.js";
import adminTeamRoutes from "../src/routes/admin/adminTeam.js";
import {
  cacheKeys,
  setCachedJson,
  getCachedJson,
  deleteCachedKey,
} from "../src/services/cache.service.js";

const TEST_JWT_SECRET = "h9-admin-auth-cache-test-secret";
const TARGET_ADMIN_ID = "507f1f77bcf86cd7994390aa";
const ACTOR_ADMIN_ID = "507f1f77bcf86cd7994390bb";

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
      ip: "198.51.100.10",
      connection: { remoteAddress: "198.51.100.10" },
      socket: { remoteAddress: "198.51.100.10" },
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
      resolve({ status, data, ok: status >= 200 && status < 300 });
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

function signAdminToken({
  userId = TARGET_ADMIN_ID,
  role = "admin",
  adminRoles = ["dashboard", "users", "team"],
} = {}) {
  return jwt.sign(
    {
      userId,
      role,
      email: "target-admin@example.com",
      name: "Target Admin",
      adminRoles,
    },
    TEST_JWT_SECRET,
    { expiresIn: "1h" }
  );
}

function createProtectedApp() {
  const app = express();
  app.use(express.json());
  // D49/D72: path must match adminAccess mapping (/api/admin/dashboard-sample is unmapped → deny).
  app.get(
    "/api/admin/stats",
    authenticateUser,
    requireAdmin,
    (_req, res) => res.json({ success: true, path: "dashboard" })
  );
  app.get(
    "/api/admin/users/sample",
    authenticateUser,
    requireAdmin,
    (_req, res) => res.json({ success: true, path: "users" })
  );
  return app;
}

function createTeamApp(actorUser) {
  const app = express();
  app.use(express.json());
  app.use(
    "/api/admin/team",
    (req, _res, next) => {
      req.userId = actorUser._id;
      req.user = actorUser;
      next();
    },
    requireAdmin,
    adminTeamRoutes
  );
  return app;
}

function makeAdminDoc(overrides = {}) {
  const doc = {
    _id: TARGET_ADMIN_ID,
    email: "target-admin@example.com",
    name: "Target Admin",
    role: "admin",
    status: "active",
    adminRoles: ["dashboard", "users", "team"],
    save: async function save() {
      return this;
    },
    ...overrides,
  };
  return doc;
}

/**
 * D72: authenticateUser calls User.findById(id).select().maxTimeMS().lean()
 * while requireAdmin awaits User.findById(id). Mock must support both.
 */
function mockUserFindById(docOrFactory) {
  return mock.method(User, "findById", (...args) => {
    const doc =
      typeof docOrFactory === "function" ? docOrFactory(...args) : docOrFactory;
    if (doc instanceof Error) {
      throw doc;
    }
    const query = {
      select() {
        return this;
      },
      maxTimeMS() {
        return this;
      },
      lean() {
        return Promise.resolve(doc);
      },
      then(resolve, reject) {
        return Promise.resolve(doc).then(resolve, reject);
      },
    };
    return query;
  });
}

let prevJwt;
let findByIdMock;

beforeEach(() => {
  prevJwt = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_JWT_SECRET;
});

afterEach(() => {
  if (findByIdMock) {
    findByIdMock.mock.restore();
    findByIdMock = null;
  }
  if (prevJwt === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = prevJwt;
});

test("H9 Test 4: requireAdmin denies when DB is suspended despite stale cached req.user", async () => {
  const staleCachedUser = makeAdminDoc({ status: "active" });
  const dbUser = makeAdminDoc({ status: "suspended" });
  findByIdMock = mockUserFindById(dbUser);

  const req = {
    userId: TARGET_ADMIN_ID,
    user: staleCachedUser,
    originalUrl: "/api/admin/stats",
  };
  const res = {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  let nextCalled = false;
  await requireAdmin(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body?.error, "User is not active");
  assert.equal(findByIdMock.mock.calls.length, 1);
});

test("H9 Test 5: requireAdmin fails closed when authoritative User lookup throws", async () => {
  findByIdMock = mock.method(User, "findById", async () => {
    throw new Error("simulated mongo outage");
  });

  const req = {
    userId: TARGET_ADMIN_ID,
    user: makeAdminDoc({ status: "active" }),
    originalUrl: "/api/admin/stats",
  };
  const res = {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  let nextCalled = false;
  await requireAdmin(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 500);
  assert.equal(res.body?.error, "Admin check failed");
});

test("H9 Test 6: missing user and non-admin role are denied", async () => {
  findByIdMock = mockUserFindById(null);
  {
    const req = { userId: TARGET_ADMIN_ID, originalUrl: "/api/admin/stats" };
    const res = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        return this;
      },
    };
    let nextCalled = false;
    await requireAdmin(req, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body?.error, "User not found");
  }
  findByIdMock.mock.restore();

  findByIdMock = mockUserFindById(
    makeAdminDoc({ role: "user", adminRoles: [] })
  );
  {
    const req = { userId: TARGET_ADMIN_ID, originalUrl: "/api/admin/stats" };
    const res = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        return this;
      },
    };
    let nextCalled = false;
    await requireAdmin(req, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body?.error, "Admin access required");
  }
});

test("H9 Test 7: active administrator with valid roles retains access", async () => {
  const dbUser = makeAdminDoc({
    status: "active",
    adminRoles: ["dashboard", "users"],
  });
  findByIdMock = mockUserFindById(dbUser);

  const app = createProtectedApp();
  // authenticateUser will also call findById via cache miss path — seed cache
  await setCachedJson(
    cacheKeys.userProfile(TARGET_ADMIN_ID),
    {
      _id: TARGET_ADMIN_ID,
      email: dbUser.email,
      name: dbUser.name,
      role: "admin",
      status: "active",
      adminRoles: ["dashboard", "users"],
    },
    300
  );

  const token = signAdminToken({ adminRoles: ["dashboard", "users"] });
  const res = await dispatch(app, {
    method: "GET",
    path: "/api/admin/stats",
    headers: { authorization: `Bearer ${token}` },
  });

  assert.equal(res.status, 200);
  assert.equal(res.data?.success, true);
});

test("H9 Test 2: role downgrade denies previously permitted module (authoritative DB)", async () => {
  // Stale cache still has "users"; DB only has "dashboard"
  await setCachedJson(
    cacheKeys.userProfile(TARGET_ADMIN_ID),
    {
      _id: TARGET_ADMIN_ID,
      email: "target-admin@example.com",
      name: "Target Admin",
      role: "admin",
      status: "active",
      adminRoles: ["dashboard", "users", "team"],
    },
    300
  );

  findByIdMock = mockUserFindById(
    makeAdminDoc({
      status: "active",
      adminRoles: ["dashboard"],
    })
  );

  const app = createProtectedApp();
  const token = signAdminToken({ adminRoles: ["dashboard", "users", "team"] });
  const res = await dispatch(app, {
    method: "GET",
    path: "/api/admin/users/sample",
    headers: { authorization: `Bearer ${token}` },
  });

  assert.equal(res.status, 403);
  assert.match(String(res.data?.error || ""), /do not have access/i);
});

test("H9 Test 1: suspended administrator is denied on protected admin HTTP with same JWT", async () => {
  await setCachedJson(
    cacheKeys.userProfile(TARGET_ADMIN_ID),
    {
      _id: TARGET_ADMIN_ID,
      email: "target-admin@example.com",
      name: "Target Admin",
      role: "admin",
      status: "active",
      adminRoles: ["dashboard", "users", "team"],
    },
    300
  );

  // authenticateUser may still see cached active; requireAdmin must deny via DB.
  findByIdMock = mockUserFindById(makeAdminDoc({ status: "suspended" }));

  const app = createProtectedApp();
  const token = signAdminToken();
  const res = await dispatch(app, {
    method: "GET",
    path: "/api/admin/stats",
    headers: { authorization: `Bearer ${token}` },
  });

  assert.ok(res.status === 403 || res.status === 401);
  assert.notEqual(res.data?.success, true);
});

function mockTeamFindById(actor, target) {
  let targetLoads = 0;
  return mock.method(User, "findById", (id) => {
    if (String(id) === String(ACTOR_ADMIN_ID)) {
      return Promise.resolve(actor);
    }
    if (String(id) === String(TARGET_ADMIN_ID)) {
      targetLoads += 1;
      // First load in PUT/DELETE is a plain document; refresh uses a chain.
      if (targetLoads === 1) {
        return Promise.resolve(target);
      }
      const query = {
        select() {
          return query;
        },
        populate() {
          return Promise.resolve({
            ...target,
            adminCreatedBy: null,
          });
        },
      };
      return query;
    }
    return Promise.resolve(null);
  });
}

test("H9 Test 3: team PUT status change invalidates auth profile cache after save", async () => {
  const profileKey = cacheKeys.userProfile(TARGET_ADMIN_ID);
  await setCachedJson(
    profileKey,
    {
      _id: TARGET_ADMIN_ID,
      role: "admin",
      status: "active",
      adminRoles: ["dashboard", "users", "team"],
    },
    300
  );

  const target = makeAdminDoc({ status: "active" });
  const actor = makeAdminDoc({
    _id: ACTOR_ADMIN_ID,
    email: "actor@example.com",
    adminRoles: ["team", "dashboard"],
  });
  findByIdMock = mockTeamFindById(actor, target);

  const app = createTeamApp(actor);
  const res = await dispatch(app, {
    method: "PUT",
    path: `/api/admin/team/${TARGET_ADMIN_ID}`,
    body: { isActive: false },
  });

  assert.equal(res.status, 200);
  assert.equal(res.data?.success, true);
  assert.equal(target.status, "suspended");
  assert.equal(await getCachedJson(profileKey), null);
});

test("H9 Test 3b: team PUT role change invalidates auth profile cache after save", async () => {
  const profileKey = cacheKeys.userProfile(TARGET_ADMIN_ID);
  await setCachedJson(
    profileKey,
    {
      _id: TARGET_ADMIN_ID,
      role: "admin",
      status: "active",
      adminRoles: ["dashboard", "users", "team"],
    },
    300
  );

  const target = makeAdminDoc({
    status: "active",
    adminRoles: ["dashboard", "users", "team"],
  });
  const actor = makeAdminDoc({
    _id: ACTOR_ADMIN_ID,
    email: "actor@example.com",
    adminRoles: ["team", "dashboard"],
  });
  findByIdMock = mockTeamFindById(actor, target);

  const app = createTeamApp(actor);
  const res = await dispatch(app, {
    method: "PUT",
    path: `/api/admin/team/${TARGET_ADMIN_ID}`,
    body: { roles: ["dashboard"] },
  });

  assert.equal(res.status, 200);
  assert.equal(res.data?.success, true);
  assert.deepEqual(target.adminRoles, ["dashboard"]);
  assert.equal(await getCachedJson(profileKey), null);
});

test("H9 Test 3c: failed persistence does not report success or invalidate cache", async () => {
  const profileKey = cacheKeys.userProfile(TARGET_ADMIN_ID);
  const cachedProfile = {
    _id: TARGET_ADMIN_ID,
    role: "admin",
    status: "active",
    adminRoles: ["dashboard"],
  };
  await setCachedJson(profileKey, cachedProfile, 300);

  const target = makeAdminDoc({
    status: "active",
    save: async () => {
      throw new Error("simulated save failure");
    },
  });
  const actor = makeAdminDoc({
    _id: ACTOR_ADMIN_ID,
    email: "actor@example.com",
    adminRoles: ["team", "dashboard"],
  });
  findByIdMock = mockTeamFindById(actor, target);

  const app = createTeamApp(actor);
  const res = await dispatch(app, {
    method: "PUT",
    path: `/api/admin/team/${TARGET_ADMIN_ID}`,
    body: { isActive: false },
  });

  assert.equal(res.status, 500);
  assert.notEqual(res.data?.success, true);
  const stillCached = await getCachedJson(profileKey);
  assert.ok(stillCached);
  assert.equal(stillCached.status, "active");
});

test("H9 Test 3d: team DELETE suspension invalidates auth profile cache", async () => {
  const profileKey = cacheKeys.userProfile(TARGET_ADMIN_ID);
  await setCachedJson(
    profileKey,
    {
      _id: TARGET_ADMIN_ID,
      role: "admin",
      status: "active",
      adminRoles: ["dashboard"],
    },
    300
  );

  const target = makeAdminDoc({
    status: "active",
    email: "deactivated@example.com",
  });
  const actor = makeAdminDoc({
    _id: ACTOR_ADMIN_ID,
    email: "actor@example.com",
    adminRoles: ["team", "dashboard"],
  });
  findByIdMock = mockTeamFindById(actor, target);

  const app = createTeamApp(actor);
  const res = await dispatch(app, {
    method: "DELETE",
    path: `/api/admin/team/${TARGET_ADMIN_ID}`,
  });

  assert.equal(res.status, 200);
  assert.equal(target.status, "suspended");
  assert.equal(await getCachedJson(profileKey), null);
});

test("H9 cache helpers: deleteCachedKey clears process-local memory entry", async () => {
  const key = cacheKeys.userProfile("cache-clear-subject");
  await setCachedJson(
    key,
    { _id: "cache-clear-subject", status: "active", role: "admin" },
    300
  );
  assert.ok(await getCachedJson(key));
  await deleteCachedKey(key);
  assert.equal(await getCachedJson(key), null);
});
