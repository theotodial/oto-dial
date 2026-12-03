import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PRIMARY_ADMIN_EMAIL,
  getAllAdminRoles,
  getAdminRolesForUser,
  buildDegradedAdminFromJwtClaims,
  evaluateAdminAccessForPath,
  normalizeAdminRoles,
  hasPrivilegedAdminAccess,
  canRevealAnalyticsIp,
  canJoinAdminLiveRoom
} from "../src/constants/adminAccess.js";

test("empty adminRoles never grants all roles", () => {
  const roles = getAdminRolesForUser({
    role: "admin",
    email: PRIMARY_ADMIN_EMAIL,
    adminRoles: []
  });
  assert.deepEqual(roles, []);
  assert.notEqual(roles.length, getAllAdminRoles().length);
});

test("missing adminRoles never grants all roles", () => {
  const roles = getAdminRolesForUser({
    role: "admin",
    email: PRIMARY_ADMIN_EMAIL
  });
  assert.deepEqual(roles, []);
});

test("malformed adminRoles never grants all roles", () => {
  assert.deepEqual(
    getAdminRolesForUser({ role: "admin", adminRoles: "dashboard,users" }),
    []
  );
  assert.deepEqual(
    getAdminRolesForUser({ role: "admin", adminRoles: { dashboard: true } }),
    []
  );
  assert.deepEqual(
    normalizeAdminRoles(["dashboard", "not-a-real-role", 12, null]),
    ["dashboard"]
  );
});

test("valid limited roles remain limited", () => {
  const roles = getAdminRolesForUser({
    role: "admin",
    email: "team@example.com",
    adminRoles: ["support", "notifications"]
  });
  assert.deepEqual(roles, ["support", "notifications"]);
});

test("PRIMARY_ADMIN_EMAIL alone cannot override revoked or empty permissions", () => {
  const revoked = getAdminRolesForUser({
    role: "admin",
    email: PRIMARY_ADMIN_EMAIL,
    adminRoles: []
  });
  assert.deepEqual(revoked, []);

  const restricted = getAdminRolesForUser({
    role: "admin",
    email: PRIMARY_ADMIN_EMAIL,
    adminRoles: ["dashboard"]
  });
  assert.deepEqual(restricted, ["dashboard"]);
  assert.equal(restricted.includes("team"), false);
  assert.equal(restricted.includes("site_environment"), false);
});

test("email matching does not silently elevate an ordinary user", () => {
  assert.deepEqual(
    getAdminRolesForUser({
      role: "user",
      email: PRIMARY_ADMIN_EMAIL,
      adminRoles: getAllAdminRoles()
    }),
    []
  );
});

test("explicitly provisioned admin permissions still work", () => {
  const roles = getAdminRolesForUser({
    role: "admin",
    email: PRIMARY_ADMIN_EMAIL,
    adminRoles: getAllAdminRoles()
  });
  assert.deepEqual(roles, getAllAdminRoles());
});

test("admin role revocation is not undone by identity fallbacks", () => {
  const user = {
    role: "admin",
    email: PRIMARY_ADMIN_EMAIL,
    adminRoles: ["support"]
  };
  assert.deepEqual(getAdminRolesForUser(user), ["support"]);

  user.adminRoles = [];
  assert.deepEqual(getAdminRolesForUser(user), []);

  const access = evaluateAdminAccessForPath(user, "/api/admin/users");
  assert.equal(access.allowed, false);
});

test("degraded JWT: empty adminRoles never grants all roles", () => {
  const profile = buildDegradedAdminFromJwtClaims({
    userId: "u1",
    role: "admin",
    email: PRIMARY_ADMIN_EMAIL,
    adminRoles: []
  });
  assert.deepEqual(profile.adminRoles, []);
  assert.deepEqual(profile.allowedModules, []);
});

test("degraded JWT: missing adminRoles never grants all roles", () => {
  const profile = buildDegradedAdminFromJwtClaims({
    userId: "u1",
    role: "admin",
    email: PRIMARY_ADMIN_EMAIL
  });
  assert.deepEqual(profile.adminRoles, []);
});

test("degraded JWT: malformed adminRoles never grants all roles", () => {
  const profile = buildDegradedAdminFromJwtClaims({
    userId: "u1",
    role: "admin",
    adminRoles: "all"
  });
  assert.deepEqual(profile.adminRoles, []);
});

test("degraded JWT: valid limited role remains limited", () => {
  const profile = buildDegradedAdminFromJwtClaims({
    userId: "u1",
    role: "admin",
    email: "ops@example.com",
    name: "Ops",
    adminRoles: ["calls", "sms", "fake-role"]
  });
  assert.deepEqual(profile.adminRoles, ["calls", "sms"]);
  assert.equal(profile.isPrimaryAdmin, false);
});

test("PRIMARY_ADMIN_EMAIL alone cannot authorize environment mutations", () => {
  assert.equal(
    hasPrivilegedAdminAccess({
      role: "admin",
      email: PRIMARY_ADMIN_EMAIL,
      adminRoles: ["dashboard", "analytics"]
    }),
    false
  );
  assert.equal(
    hasPrivilegedAdminAccess({
      role: "admin",
      email: "other@example.com",
      adminRoles: ["site_environment"]
    }),
    true
  );
});

test("analytics alone cannot reveal IP; privileged role can", () => {
  assert.equal(
    canRevealAnalyticsIp({
      role: "admin",
      email: PRIMARY_ADMIN_EMAIL,
      adminRoles: ["analytics", "dashboard"]
    }),
    false
  );
  assert.equal(
    canRevealAnalyticsIp({
      role: "admin",
      email: "analyst@example.com",
      adminRoles: ["analytics", "site_environment"]
    }),
    true
  );
});

test("frontend-equivalent superadmin check uses site_environment not email identity", () => {
  // Mirrors frontend isSuperAdmin(adminProfile) => hasAdminRole(..., "site_environment")
  const hasSiteEnvironment = (profile) =>
    getAdminRolesForUser({
      role: profile.role || "admin",
      adminRoles: profile.adminRoles
    }).includes("site_environment");

  assert.equal(
    hasSiteEnvironment({
      isPrimaryAdmin: true,
      role: "admin",
      adminRoles: ["dashboard"]
    }),
    false
  );
  assert.equal(
    hasSiteEnvironment({
      isPrimaryAdmin: false,
      role: "admin",
      adminRoles: ["site_environment"]
    }),
    true
  );
});

test("missing or empty roles never produce unrestricted live or privileged access", () => {
  assert.equal(canJoinAdminLiveRoom({ role: "admin", adminRoles: [] }), false);
  assert.equal(hasPrivilegedAdminAccess({ role: "admin", adminRoles: [] }), false);
  assert.equal(canRevealAnalyticsIp({ role: "admin" }), false);
});

test("D49: unmapped /api/admin path fails closed", () => {
  const user = {
    role: "admin",
    email: "ops@example.com",
    adminRoles: ["dashboard", "users", "site_environment"],
  };
  const access = evaluateAdminAccessForPath(user, "/api/admin/totally-new-unmapped-endpoint");
  assert.equal(access.allowed, false);
  assert.equal(access.mapping, "unmapped_deny");
  assert.deepEqual(access.requiredRoles, []);
});

test("D49: empty required-role mapping no longer default-allows admin APIs", () => {
  const emptyRolesAdmin = {
    role: "admin",
    email: "ops@example.com",
    adminRoles: [],
  };
  const access = evaluateAdminAccessForPath(emptyRolesAdmin, "/api/admin/unknown-area");
  assert.equal(access.allowed, false);
});

test("D49: mapped routes still allow matching roles", () => {
  const user = { role: "admin", adminRoles: ["users"] };
  assert.equal(evaluateAdminAccessForPath(user, "/api/admin/users").allowed, true);
  assert.equal(evaluateAdminAccessForPath(user, "/api/admin/team").allowed, false);
});

test("D49: nav-counts requires any module role", () => {
  assert.equal(
    evaluateAdminAccessForPath(
      { role: "admin", adminRoles: [] },
      "/api/admin/nav-counts"
    ).allowed,
    false
  );
  assert.equal(
    evaluateAdminAccessForPath(
      { role: "admin", adminRoles: ["notifications"] },
      "/api/admin/nav-counts"
    ).allowed,
    true
  );
});
