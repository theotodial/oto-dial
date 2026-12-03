import assert from "node:assert/strict";
import { mock, test } from "node:test";
import express from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import User from "../src/models/User.js";
import adminAuthRoutes from "../src/routes/admin/adminAuth.js";
import { PRIMARY_ADMIN_EMAIL, getAllAdminRoles } from "../src/constants/adminAccess.js";
import requireAdmin from "../src/middleware/requireAdmin.js";
import {
  __setTestRedisClient,
  __resetTestRedisClient,
} from "../src/services/adminLoginRateLimitService.js";

const HARDCODED_LEGACY_PASSWORD = "otodialteam";
const TEST_JWT_SECRET = "admin-auth-security-test-secret";
const TEST_HMAC_SECRET = "admin-auth-security-test-hmac";

/** In-memory Redis stand-in for H4 login limiter during unit/HTTP tests. */
function createTestRedis() {
  const store = new Map();
  const now = () => Date.now();
  function getEntry(key) {
    const e = store.get(key);
    if (!e) return null;
    if (e.expiresAt != null && e.expiresAt <= now()) {
      store.delete(key);
      return null;
    }
    return e;
  }
  return {
    isOpen: true,
    async get(key) {
      const e = getEntry(key);
      return e ? e.value : null;
    },
    async ttl(key) {
      const e = getEntry(key);
      if (!e) return -2;
      if (e.expiresAt == null) return -1;
      return Math.max(0, Math.ceil((e.expiresAt - now()) / 1000));
    },
    async del(key) {
      return store.delete(key) ? 1 : 0;
    },
    async eval(_script, { keys, arguments: args }) {
      const key = keys[0];
      const window = Number(args[0]);
      const limit = Number(args[1]);
      let e = getEntry(key);
      const count = (e ? Number(e.value) : 0) + 1;
      if (!e) {
        store.set(key, { value: String(count), expiresAt: now() + window * 1000 });
      } else {
        store.set(key, {
          value: String(count),
          expiresAt: e.expiresAt ?? now() + window * 1000,
        });
      }
      e = getEntry(key);
      const ttl =
        e?.expiresAt != null ? Math.max(1, Math.ceil((e.expiresAt - now()) / 1000)) : window;
      return [count <= limit ? 1 : 0, count, ttl, ttl];
    },
  };
}

function createApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/admin/auth", adminAuthRoutes);
  app.get(
    "/api/admin/protected-sample",
    (req, res, next) => {
      if (!req.headers.authorization) {
        return res.status(401).json({ error: "Unauthorized" });
      }
      try {
        const token = req.headers.authorization.split(" ")[1];
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        req.userId = decoded.userId;
        req.user = {
          _id: decoded.userId,
          role: decoded.role,
          status: "active",
          adminRoles: decoded.adminRoles
        };
        return requireAdmin(req, res, next);
      } catch {
        return res.status(401).json({ error: "Unauthorized" });
      }
    },
    (_req, res) => res.json({ success: true })
  );
  return app;
}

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
      ip: "203.0.113.50",
      connection: { remoteAddress: "203.0.113.50" },
      socket: { remoteAddress: "203.0.113.50" },
      query: {},
      params: {},
      get(name) {
        return this.headers[String(name).toLowerCase()];
      }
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
      }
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

async function withEnv(run) {
  const prevJwt = process.env.JWT_SECRET;
  const prevBootstrap = process.env.ADMIN_BOOTSTRAP_SECRET;
  const prevBootstrapEmail = process.env.ADMIN_BOOTSTRAP_EMAIL;
  const prevHmac = process.env.ADMIN_LOGIN_RATE_LIMIT_HMAC_SECRET;
  const prevRedis = process.env.REDIS_URL;
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.ADMIN_LOGIN_RATE_LIMIT_HMAC_SECRET = TEST_HMAC_SECRET;
  process.env.REDIS_URL = process.env.REDIS_URL || "redis://test-mock";
  __setTestRedisClient(createTestRedis());
  try {
    await run(createApp());
  } finally {
    __resetTestRedisClient();
    if (prevJwt === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwt;
    if (prevBootstrap === undefined) delete process.env.ADMIN_BOOTSTRAP_SECRET;
    else process.env.ADMIN_BOOTSTRAP_SECRET = prevBootstrap;
    if (prevBootstrapEmail === undefined) delete process.env.ADMIN_BOOTSTRAP_EMAIL;
    else process.env.ADMIN_BOOTSTRAP_EMAIL = prevBootstrapEmail;
    if (prevHmac === undefined) delete process.env.ADMIN_LOGIN_RATE_LIMIT_HMAC_SECRET;
    else process.env.ADMIN_LOGIN_RATE_LIMIT_HMAC_SECRET = prevHmac;
    if (prevRedis === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = prevRedis;
  }
}

function mockFindOneResult(userDoc) {
  return mock.method(User, "findOne", async () => userDoc);
}

test("hardcoded legacy password no longer authenticates when user is missing", async () => {
  await withEnv(async (app) => {
    const findOneMock = mockFindOneResult(null);
    try {
      const res = await dispatch(app, {
        method: "POST",
        path: "/api/admin/auth/login",
        body: { email: PRIMARY_ADMIN_EMAIL, password: HARDCODED_LEGACY_PASSWORD }
      });
      assert.equal(res.status, 401);
      assert.equal(res.data?.success, false);
    } finally {
      findOneMock.mock.restore();
    }
  });
});

test("normal user cannot become admin through login with legacy password", async () => {
  await withEnv(async (app) => {
    const normalUser = {
      _id: "user-1",
      email: PRIMARY_ADMIN_EMAIL,
      role: "user",
      status: "active",
      adminRoles: [],
      password: await bcrypt.hash("user-password", 10),
      save: async () => {
        throw new Error("save should not be called for rejected non-admin login");
      }
    };
    const findOneMock = mockFindOneResult(normalUser);
    const createMock = mock.method(User, "create", async () => {
      throw new Error("User.create must not run during login");
    });
    try {
      const res = await dispatch(app, {
        method: "POST",
        path: "/api/admin/auth/login",
        body: { email: PRIMARY_ADMIN_EMAIL, password: HARDCODED_LEGACY_PASSWORD }
      });
      assert.equal(res.status, 401);
      assert.equal(normalUser.role, "user");
      assert.deepEqual(normalUser.adminRoles, []);
      assert.equal(createMock.mock.calls.length, 0);
    } finally {
      findOneMock.mock.restore();
      createMock.mock.restore();
    }
  });
});

test("login does not auto-grant administrator roles to a normal user", async () => {
  await withEnv(async (app) => {
    const normalUser = {
      _id: "user-2",
      email: "member@example.com",
      role: "user",
      status: "active",
      adminRoles: [],
      password: await bcrypt.hash("secret123", 10),
      save: async () => normalUser
    };
    const findOneMock = mockFindOneResult(normalUser);
    try {
      const res = await dispatch(app, {
        method: "POST",
        path: "/api/admin/auth/login",
        body: { email: "member@example.com", password: "secret123" }
      });
      assert.equal(res.status, 401);
      assert.equal(normalUser.role, "user");
      assert.deepEqual(normalUser.adminRoles, []);
    } finally {
      findOneMock.mock.restore();
    }
  });
});

test("existing legitimate admin can still log in with hashed password", async () => {
  await withEnv(async (app) => {
    const password = "LegitAdminPass1";
    const adminUser = {
      _id: "admin-1",
      email: PRIMARY_ADMIN_EMAIL,
      name: "Primary Admin",
      role: "admin",
      status: "active",
      adminRoles: getAllAdminRoles(),
      password: await bcrypt.hash(password, 10),
      save: async function save() {
        return this;
      }
    };
    const findOneMock = mockFindOneResult(adminUser);
    try {
      const res = await dispatch(app, {
        method: "POST",
        path: "/api/admin/auth/login",
        body: { email: PRIMARY_ADMIN_EMAIL, password }
      });
      assert.equal(res.status, 200);
      assert.equal(res.data?.success, true);
      assert.ok(res.data?.token);
      assert.equal(res.data?.user?.role, "admin");
      assert.equal(res.data?.user?.email, PRIMARY_ADMIN_EMAIL);
      assert.ok(Array.isArray(res.data?.user?.adminRoles));
      assert.ok(res.data.user.adminRoles.length > 0);

      const decoded = jwt.verify(res.data.token, TEST_JWT_SECRET);
      assert.equal(decoded.role, "admin");
      assert.equal(decoded.userId, "admin-1");
    } finally {
      findOneMock.mock.restore();
    }
  });
});

test("failed login does not modify user role, permissions, or status", async () => {
  await withEnv(async (app) => {
    let saveCalls = 0;
    const adminUser = {
      _id: "admin-2",
      email: "team@example.com",
      role: "admin",
      status: "active",
      adminRoles: ["dashboard", "support"],
      password: await bcrypt.hash("real-password", 10),
      save: async function save() {
        saveCalls += 1;
        return this;
      }
    };
    const findOneMock = mockFindOneResult(adminUser);
    try {
      const res = await dispatch(app, {
        method: "POST",
        path: "/api/admin/auth/login",
        body: { email: "team@example.com", password: "wrong-password" }
      });
      assert.equal(res.status, 401);
      assert.equal(adminUser.role, "admin");
      assert.equal(adminUser.status, "active");
      assert.deepEqual(adminUser.adminRoles, ["dashboard", "support"]);
      assert.equal(saveCalls, 0);
    } finally {
      findOneMock.mock.restore();
    }
  });
});

test("unauthenticated caller cannot access protected admin routes", async () => {
  await withEnv(async (app) => {
    const res = await dispatch(app, {
      method: "GET",
      path: "/api/admin/protected-sample"
    });
    assert.equal(res.status, 401);
  });
});

test("bootstrap is unavailable when ADMIN_BOOTSTRAP_SECRET is missing", async () => {
  await withEnv(async (app) => {
    delete process.env.ADMIN_BOOTSTRAP_SECRET;
    const countMock = mock.method(User, "countDocuments", async () => 0);
    const createMock = mock.method(User, "create", async () => {
      throw new Error("create should not run");
    });
    try {
      const res = await dispatch(app, {
        method: "POST",
        path: "/api/admin/auth/bootstrap",
        headers: { "x-admin-bootstrap-secret": "anything" },
        body: {
          email: PRIMARY_ADMIN_EMAIL,
          password: "bootstrap-password"
        }
      });
      assert.equal(res.status, 503);
      assert.equal(createMock.mock.calls.length, 0);
    } finally {
      countMock.mock.restore();
      createMock.mock.restore();
    }
  });
});

test("missing bootstrap config does not break legitimate admin authentication", async () => {
  await withEnv(async (app) => {
    delete process.env.ADMIN_BOOTSTRAP_SECRET;
    const password = "StillWorksPass1";
    const adminUser = {
      _id: "admin-3",
      email: PRIMARY_ADMIN_EMAIL,
      name: "Admin",
      role: "admin",
      status: "active",
      adminRoles: getAllAdminRoles(),
      password: await bcrypt.hash(password, 10),
      save: async function save() {
        return this;
      }
    };
    const findOneMock = mockFindOneResult(adminUser);
    try {
      const res = await dispatch(app, {
        method: "POST",
        path: "/api/admin/auth/login",
        body: { email: PRIMARY_ADMIN_EMAIL, password }
      });
      assert.equal(res.status, 200);
      assert.equal(res.data?.success, true);
      assert.ok(res.data?.token);
    } finally {
      findOneMock.mock.restore();
    }
  });
});

test("bootstrap cannot repeatedly create or elevate admin accounts", async () => {
  await withEnv(async (app) => {
    process.env.ADMIN_BOOTSTRAP_SECRET = "one-time-bootstrap-secret";
    const countMock = mock.method(User, "countDocuments", async () => 1);
    const createMock = mock.method(User, "create", async () => {
      throw new Error("create should not run when admin exists");
    });
    const findOneMock = mockFindOneResult(null);
    try {
      const res = await dispatch(app, {
        method: "POST",
        path: "/api/admin/auth/bootstrap",
        headers: { "x-admin-bootstrap-secret": "one-time-bootstrap-secret" },
        body: {
          email: PRIMARY_ADMIN_EMAIL,
          password: "bootstrap-password"
        }
      });
      assert.equal(res.status, 409);
      assert.equal(createMock.mock.calls.length, 0);
    } finally {
      countMock.mock.restore();
      createMock.mock.restore();
      findOneMock.mock.restore();
    }
  });
});

test("bootstrap creates first admin only when secret is valid and no admins exist", async () => {
  await withEnv(async (app) => {
    process.env.ADMIN_BOOTSTRAP_SECRET = "one-time-bootstrap-secret";
    const countMock = mock.method(User, "countDocuments", async () => 0);
    const findOneMock = mockFindOneResult(null);
    const createMock = mock.method(User, "create", async (payload) => ({
      _id: "boot-admin-1",
      ...payload
    }));
    try {
      const res = await dispatch(app, {
        method: "POST",
        path: "/api/admin/auth/bootstrap",
        headers: { "x-admin-bootstrap-secret": "one-time-bootstrap-secret" },
        body: {
          email: PRIMARY_ADMIN_EMAIL,
          password: "bootstrap-password",
          name: "Bootstrap Admin"
        }
      });
      assert.equal(res.status, 201);
      assert.equal(res.data?.success, true);
      assert.equal(createMock.mock.calls.length, 1);
      const created = createMock.mock.calls[0].arguments[0];
      assert.equal(created.role, "admin");
      assert.equal(created.status, "active");
      assert.notEqual(created.password, "bootstrap-password");
      assert.equal(await bcrypt.compare("bootstrap-password", created.password), true);
    } finally {
      countMock.mock.restore();
      findOneMock.mock.restore();
      createMock.mock.restore();
    }
  });
});

test("repository source no longer embeds the legacy hardcoded admin password constant", async () => {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const authPath = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "../src/routes/admin/adminAuth.js"
  );
  const source = await fs.readFile(authPath, "utf8");
  assert.equal(source.includes(HARDCODED_LEGACY_PASSWORD), false);
  assert.equal(source.includes("PRIMARY_ADMIN_PASSWORD"), false);
  assert.equal(source.includes("isPrimaryLogin"), false);
});

test("degraded /me with empty JWT adminRoles denies instead of granting full access", async () => {
  await withEnv(async (app) => {
    const token = jwt.sign(
      {
        userId: "admin-degraded-1",
        role: "admin",
        email: PRIMARY_ADMIN_EMAIL,
        name: "Admin",
        adminRoles: []
      },
      TEST_JWT_SECRET,
      { expiresIn: "1h" }
    );

    const findByIdMock = mock.method(User, "findById", () => {
      const query = {
        select() {
          return query;
        },
        maxTimeMS() {
          return Promise.reject(new Error("admin-me-db-timeout"));
        }
      };
      return query;
    });

    try {
      const res = await dispatch(app, {
        method: "GET",
        path: "/api/admin/auth/me",
        headers: { authorization: `Bearer ${token}` }
      });
      assert.equal(res.status, 403);
      assert.equal(res.data?.success, false);
      assert.equal(res.data?.degraded, true);
      assert.equal(res.data?.user, undefined);
    } finally {
      findByIdMock.mock.restore();
    }
  });
});

test("degraded /me preserves limited JWT roles without expanding them", async () => {
  await withEnv(async (app) => {
    const token = jwt.sign(
      {
        userId: "admin-degraded-2",
        role: "admin",
        email: "limited@example.com",
        name: "Limited",
        adminRoles: ["support", "bogus-role"]
      },
      TEST_JWT_SECRET,
      { expiresIn: "1h" }
    );

    const findByIdMock = mock.method(User, "findById", () => {
      const query = {
        select() {
          return query;
        },
        maxTimeMS() {
          return Promise.reject(new Error("admin-me-db-timeout"));
        }
      };
      return query;
    });

    try {
      const res = await dispatch(app, {
        method: "GET",
        path: "/api/admin/auth/me",
        headers: { authorization: `Bearer ${token}` }
      });
      assert.equal(res.status, 200);
      assert.equal(res.data?.success, true);
      assert.equal(res.data?.degraded, true);
      assert.deepEqual(res.data?.user?.adminRoles, ["support"]);
      assert.equal(res.data.user.adminRoles.includes("users"), false);
    } finally {
      findByIdMock.mock.restore();
    }
  });
});

test("PRIMARY_ADMIN_EMAIL with empty stored roles cannot log in for full access", async () => {
  await withEnv(async (app) => {
    const password = "PrimaryEmptyRoles1";
    const adminUser = {
      _id: "admin-empty-roles",
      email: PRIMARY_ADMIN_EMAIL,
      name: "Primary",
      role: "admin",
      status: "active",
      adminRoles: [],
      password: await bcrypt.hash(password, 10),
      save: async function save() {
        return this;
      }
    };
    const findOneMock = mockFindOneResult(adminUser);
    try {
      const res = await dispatch(app, {
        method: "POST",
        path: "/api/admin/auth/login",
        body: { email: PRIMARY_ADMIN_EMAIL, password }
      });
      assert.equal(res.status, 403);
      assert.match(String(res.data?.error || ""), /permissions/i);
      assert.equal(adminUser.role, "admin");
      assert.deepEqual(adminUser.adminRoles, []);
    } finally {
      findOneMock.mock.restore();
    }
  });
});

test("User schema defines lastAdminLoginAt and adminCreatedBy for persistence", () => {
  assert.ok(User.schema.path("lastAdminLoginAt"));
  assert.ok(User.schema.path("adminCreatedBy"));

  const createdBy = "507f1f77bcf86cd799439011";
  const when = new Date("2026-01-15T12:00:00.000Z");
  const doc = new User({
    email: "schema-meta@example.com",
    password: "hashed-password-value",
    role: "admin",
    adminRoles: ["dashboard"],
    lastAdminLoginAt: when,
    adminCreatedBy: createdBy
  });

  assert.equal(doc.lastAdminLoginAt.toISOString(), when.toISOString());
  assert.equal(String(doc.adminCreatedBy), createdBy);
});

test("successful admin login stamps lastAdminLoginAt on the user document", async () => {
  await withEnv(async (app) => {
    const password = "StampLoginMeta1";
    const adminUser = {
      _id: "admin-meta-1",
      email: "meta@example.com",
      name: "Meta Admin",
      role: "admin",
      status: "active",
      adminRoles: ["dashboard", "users"],
      password: await bcrypt.hash(password, 10),
      lastAdminLoginAt: null,
      save: async function save() {
        return this;
      }
    };
    const findOneMock = mockFindOneResult(adminUser);
    try {
      const res = await dispatch(app, {
        method: "POST",
        path: "/api/admin/auth/login",
        body: { email: "meta@example.com", password }
      });
      assert.equal(res.status, 200);
      assert.ok(adminUser.lastAdminLoginAt instanceof Date);
    } finally {
      findOneMock.mock.restore();
    }
  });
});
