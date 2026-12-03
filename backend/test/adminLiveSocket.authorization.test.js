import assert from "node:assert/strict";
import { test } from "node:test";
import jwt from "jsonwebtoken";
import { authenticateAdminSocketHandshake } from "../src/services/adminLiveEventsService.js";
import {
  PRIMARY_ADMIN_EMAIL,
  canJoinAdminLiveRoom,
  getAllAdminRoles
} from "../src/constants/adminAccess.js";

const SECRET = "admin-socket-auth-test-secret";

function signAdmin(claims = {}) {
  return jwt.sign(
    {
      userId: "admin-1",
      role: "admin",
      email: "ops@example.com",
      adminRoles: ["dashboard"],
      ...claims
    },
    SECRET,
    { expiresIn: "1h" }
  );
}

test("valid admin socket connection succeeds with live room authorization", async () => {
  const token = signAdmin();
  const result = await authenticateAdminSocketHandshake({
    token,
    jwtSecret: SECRET,
    lookupUser: async () => ({
      _id: "admin-1",
      email: "ops@example.com",
      role: "admin",
      status: "active",
      adminRoles: ["dashboard", "calls"]
    })
  });
  assert.equal(result.ok, true);
  assert.equal(result.liveAuthorized, true);
});

test("valid admin with limited permissions can connect but may not join live room", async () => {
  const token = signAdmin({ adminRoles: ["support"] });
  const result = await authenticateAdminSocketHandshake({
    token,
    jwtSecret: SECRET,
    lookupUser: async () => ({
      _id: "admin-1",
      email: "support@example.com",
      role: "admin",
      status: "active",
      adminRoles: ["support"]
    })
  });
  assert.equal(result.ok, true);
  assert.equal(result.liveAuthorized, false);
  assert.equal(
    canJoinAdminLiveRoom({
      role: "admin",
      adminRoles: ["support"]
    }),
    false
  );
});

test("revoked admin (role demoted) cannot connect", async () => {
  const token = signAdmin();
  const result = await authenticateAdminSocketHandshake({
    token,
    jwtSecret: SECRET,
    lookupUser: async () => ({
      _id: "admin-1",
      email: "ops@example.com",
      role: "user",
      status: "active",
      adminRoles: getAllAdminRoles()
    })
  });
  assert.equal(result.ok, false);
});

test("inactive admin cannot connect", async () => {
  const token = signAdmin();
  const result = await authenticateAdminSocketHandshake({
    token,
    jwtSecret: SECRET,
    lookupUser: async () => ({
      _id: "admin-1",
      role: "admin",
      status: "suspended",
      adminRoles: ["dashboard"]
    })
  });
  assert.equal(result.ok, false);
});

test("empty roles cannot connect", async () => {
  const token = signAdmin({
    email: PRIMARY_ADMIN_EMAIL,
    adminRoles: []
  });
  const result = await authenticateAdminSocketHandshake({
    token,
    jwtSecret: SECRET,
    lookupUser: async () => ({
      _id: "admin-1",
      email: PRIMARY_ADMIN_EMAIL,
      role: "admin",
      status: "active",
      adminRoles: []
    })
  });
  assert.equal(result.ok, false);
});

test("missing roles cannot connect", async () => {
  const token = signAdmin();
  const result = await authenticateAdminSocketHandshake({
    token,
    jwtSecret: SECRET,
    lookupUser: async () => ({
      _id: "admin-1",
      role: "admin",
      status: "active"
    })
  });
  assert.equal(result.ok, false);
});

test("invalid token is rejected", async () => {
  const result = await authenticateAdminSocketHandshake({
    token: "not-a-jwt",
    jwtSecret: SECRET,
    lookupUser: async () => {
      throw new Error("lookup should not run");
    }
  });
  assert.equal(result.ok, false);
});

test("database timeout fails closed", async () => {
  const token = signAdmin();
  const result = await authenticateAdminSocketHandshake({
    token,
    jwtSecret: SECRET,
    dbTimeoutMs: 20,
    lookupUser: () =>
      new Promise((resolve) => {
        setTimeout(() => {
          resolve({
            _id: "admin-1",
            role: "admin",
            status: "active",
            adminRoles: ["dashboard"]
          });
        }, 200);
      })
  });
  assert.equal(result.ok, false);
});

test("database verification failure fails closed", async () => {
  const token = signAdmin();
  const result = await authenticateAdminSocketHandshake({
    token,
    jwtSecret: SECRET,
    lookupUser: async () => {
      throw new Error("mongo unavailable");
    }
  });
  assert.equal(result.ok, false);
});

test("unauthorized room: support-only admin is not live-room authorized", async () => {
  assert.equal(
    canJoinAdminLiveRoom({ role: "admin", adminRoles: ["support", "blog"] }),
    false
  );
  assert.equal(
    canJoinAdminLiveRoom({ role: "admin", adminRoles: ["dashboard"] }),
    true
  );
});

test("AC-032: notifications/oto_agents/system_health cannot join live room", () => {
  assert.equal(
    canJoinAdminLiveRoom({ role: "admin", adminRoles: ["notifications"] }),
    false
  );
  assert.equal(
    canJoinAdminLiveRoom({ role: "admin", adminRoles: ["oto_agents"] }),
    false
  );
  assert.equal(
    canJoinAdminLiveRoom({ role: "admin", adminRoles: ["system_health"] }),
    false
  );
  assert.equal(
    canJoinAdminLiveRoom({ role: "admin", adminRoles: ["calls"] }),
    true
  );
});
