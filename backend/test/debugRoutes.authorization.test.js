/**
 * H7: debug route self-only authorization (IDOR regression).
 *
 * Classifications:
 * - Unit: isValidMongoUserId / requireSelfUserIdParam
 * - Express HTTP integration with injectable route deps (not live Mongo)
 * - Source-level: middleware mount order
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import mongoose from "mongoose";
import debugRoutes, {
  __setDebugRouteDeps,
  __resetDebugRouteDeps,
} from "../src/routes/debugRoutes.js";
import {
  isValidMongoUserId,
  requireSelfUserIdParam,
} from "../src/middleware/requireSelfUserIdParam.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

const SELF_ID = "507f1f77bcf86cd799439011";
const OTHER_ID = "507f1f77bcf86cd799439099";
const ADMIN_ID = "507f1f77bcf86cd7994390aa";

const calls = {
  findUserById: 0,
  loadLatest: 0,
  customPackage: 0,
  activity: 0,
  loadUserSubscription: 0,
  usageSnapshot: 0,
  ids: [],
};

function resetCalls() {
  calls.findUserById = 0;
  calls.loadLatest = 0;
  calls.customPackage = 0;
  calls.activity = 0;
  calls.loadUserSubscription = 0;
  calls.usageSnapshot = 0;
  calls.ids = [];
}

function installDeps() {
  __setDebugRouteDeps({
    findUserById: async (id) => {
      calls.findUserById += 1;
      calls.ids.push(String(id));
      return { _id: id, email: "self@example.com", name: "Self", status: "active" };
    },
    loadLatestSubscriptionDocument: async (id) => {
      calls.loadLatest += 1;
      calls.ids.push(String(id));
      return { _id: "sub1", userId: id, status: "active" };
    },
    getActiveCustomPackage: async (id) => {
      calls.customPackage += 1;
      calls.ids.push(String(id));
      return null;
    },
    computeUserActivityUsage: async (id) => {
      calls.activity += 1;
      calls.ids.push(String(id));
      return { smsUsed: 1, minutesUsed: 2, secondsUsed: 120 };
    },
    loadUserSubscription: async (id) => {
      calls.loadUserSubscription += 1;
      calls.ids.push(String(id));
      return {
        _id: "sub1",
        userId: id,
        status: "active",
        smsRemaining: 10,
        minutesRemaining: 20,
      };
    },
    buildEffectiveUsage: () => ({ smsRemaining: 10, minutesRemaining: 20 }),
    getComputedUsageSnapshot: async (id) => {
      calls.usageSnapshot += 1;
      calls.ids.push(String(id));
      return {
        subscription: { _id: "sub1", userId: id },
        customPackage: null,
        smsUsed: 1,
        minutesUsed: 2,
        smsLimit: 100,
        minutesLimit: 200,
        smsRemaining: 99,
        minutesRemaining: 198,
      };
    },
  });
}

function createApp({ userId = null, role = "user" } = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (userId) {
      req.userId = userId;
      req.user = {
        _id: userId,
        role,
        status: "active",
        email: role === "admin" ? "admin@example.com" : "user@example.com",
      };
    }
    next();
  });
  app.use("/api/debug", debugRoutes);
  return app;
}

function dispatch(app, { method, path }) {
  return new Promise((resolve, reject) => {
    const req = {
      method: method.toUpperCase(),
      url: path,
      originalUrl: path,
      path,
      headers: {},
      body: {},
      query: {},
      params: {},
      get() {
        return undefined;
      },
    };
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`timeout ${method} ${path}`));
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
      } else if (!settled) finish(res.statusCode || 404, null);
    });
  });
}

test("H7 unit: isValidMongoUserId accepts real ObjectIds only", () => {
  assert.equal(isValidMongoUserId(SELF_ID), true);
  assert.equal(isValidMongoUserId(OTHER_ID), true);
  assert.equal(isValidMongoUserId("not-an-id"), false);
  assert.equal(isValidMongoUserId("507f1f77bcf86cd79943901"), false);
  assert.equal(isValidMongoUserId(""), false);
  assert.equal(isValidMongoUserId(null), false);
  assert.equal(isValidMongoUserId(new mongoose.Types.ObjectId(SELF_ID)), true);
});

test("H7 unit: requireSelfUserIdParam rejects missing auth, bad id, other user", async () => {
  const run = (req) =>
    new Promise((resolve) => {
      const res = {
        status(code) {
          this.statusCode = code;
          return this;
        },
        json(data) {
          resolve({ status: this.statusCode, data });
          return this;
        },
      };
      requireSelfUserIdParam(req, res, () => resolve({ status: 200, next: true }));
    });

  assert.equal((await run({ params: { userId: SELF_ID } })).status, 401);
  assert.equal((await run({ userId: SELF_ID, params: {} })).status, 400);
  const bad = await run({ userId: SELF_ID, params: { userId: "bad" } });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.error, "invalid_user_id");
  assert.equal((await run({ userId: SELF_ID, params: { userId: OTHER_ID } })).status, 403);
  assert.equal((await run({ userId: SELF_ID, params: { userId: SELF_ID } })).next, true);
});

test("H7 source: both routes mount requireSelfUserIdParam; no admin bypass", () => {
  const src = readFileSync(join(__dirname, "../src/routes/debugRoutes.js"), "utf8");
  assert.match(src, /requireSelfUserIdParam/);
  assert.match(src, /\/subscription\/:userId",\s*requireSelfUserIdParam/);
  assert.match(src, /\/user-usage\/:userId",\s*requireSelfUserIdParam/);
  assert.match(src, /req\.authorizedUserId/);
  assert.doesNotMatch(src, /role\s*===\s*["']admin["']/);
});

test("H7 HTTP: unauthenticated → 401; no deps called", async () => {
  resetCalls();
  installDeps();
  const app = createApp({ userId: null });
  for (const path of [
    `/api/debug/subscription/${SELF_ID}`,
    `/api/debug/user-usage/${SELF_ID}`,
  ]) {
    assert.equal((await dispatch(app, { method: "GET", path })).status, 401);
  }
  assert.equal(calls.findUserById, 0);
  assert.equal(calls.loadUserSubscription, 0);
  assert.equal(calls.usageSnapshot, 0);
  __resetDebugRouteDeps();
});

test("H7 HTTP: cross-user subscription → 403; loadUserSubscription not called", async () => {
  resetCalls();
  installDeps();
  const app = createApp({ userId: SELF_ID });
  const res = await dispatch(app, {
    method: "GET",
    path: `/api/debug/subscription/${OTHER_ID}`,
  });
  assert.equal(res.status, 403);
  assert.equal(res.data?.error, "Forbidden");
  assert.equal(calls.findUserById, 0);
  assert.equal(calls.loadLatest, 0);
  assert.equal(calls.customPackage, 0);
  assert.equal(calls.activity, 0);
  assert.equal(calls.loadUserSubscription, 0);
  __resetDebugRouteDeps();
});

test("H7 HTTP: cross-user usage → 403; getComputedUsageSnapshot not called", async () => {
  resetCalls();
  installDeps();
  const app = createApp({ userId: SELF_ID });
  const res = await dispatch(app, {
    method: "GET",
    path: `/api/debug/user-usage/${OTHER_ID}`,
  });
  assert.equal(res.status, 403);
  assert.equal(calls.usageSnapshot, 0);
  __resetDebugRouteDeps();
});

test("H7 HTTP: admin cross-user also 403 on both endpoints", async () => {
  resetCalls();
  installDeps();
  const app = createApp({ userId: ADMIN_ID, role: "admin" });
  assert.equal(
    (
      await dispatch(app, {
        method: "GET",
        path: `/api/debug/subscription/${OTHER_ID}`,
      })
    ).status,
    403
  );
  assert.equal(
    (
      await dispatch(app, {
        method: "GET",
        path: `/api/debug/user-usage/${OTHER_ID}`,
      })
    ).status,
    403
  );
  assert.equal(calls.loadUserSubscription, 0);
  assert.equal(calls.usageSnapshot, 0);
  __resetDebugRouteDeps();
});

test("H7 HTTP: malformed userId → 400; no deps called", async () => {
  resetCalls();
  installDeps();
  const app = createApp({ userId: SELF_ID });
  const res = await dispatch(app, {
    method: "GET",
    path: `/api/debug/subscription/not-a-valid-objectid`,
  });
  assert.equal(res.status, 400);
  assert.equal(res.data?.error, "invalid_user_id");
  assert.equal(calls.findUserById, 0);
  assert.equal(calls.loadUserSubscription, 0);
  __resetDebugRouteDeps();
});

test("H7 HTTP: self subscription succeeds using authenticated id", async () => {
  resetCalls();
  installDeps();
  const app = createApp({ userId: SELF_ID });
  const res = await dispatch(app, {
    method: "GET",
    path: `/api/debug/subscription/${SELF_ID}`,
  });
  assert.equal(res.status, 200);
  assert.equal(res.data?.success, true);
  assert.ok(res.data?.user);
  assert.ok("smsUsed" in res.data);
  assert.ok("minutesRemaining" in res.data);
  assert.ok("resolvedSubscription" in res.data);
  assert.equal(calls.loadUserSubscription, 1);
  assert.ok(calls.ids.every((id) => id === SELF_ID));
  __resetDebugRouteDeps();
});

test("H7 HTTP: self usage succeeds with preserved snapshot shape", async () => {
  resetCalls();
  installDeps();
  const app = createApp({ userId: SELF_ID });
  const res = await dispatch(app, {
    method: "GET",
    path: `/api/debug/user-usage/${SELF_ID}`,
  });
  assert.equal(res.status, 200);
  assert.equal(res.data?.success, true);
  assert.equal(calls.usageSnapshot, 1);
  assert.equal(calls.ids[0], SELF_ID);
  assert.ok("smsUsed" in res.data);
  assert.ok("minutesRemaining" in res.data);
  assert.ok("subscription" in res.data);
  __resetDebugRouteDeps();
});
