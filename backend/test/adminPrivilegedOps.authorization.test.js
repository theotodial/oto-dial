import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PRIMARY_ADMIN_EMAIL,
  hasPrivilegedAdminAccess,
  canRevealAnalyticsIp,
  getAdminRolesForUser
} from "../src/constants/adminAccess.js";

/**
 * Mirrors adminSite environment gate and analytics IP reveal gate
 * without mounting the full Express app / filesystem env writers.
 */

test("environment mutation gate rejects primary email without site_environment", () => {
  const user = {
    role: "admin",
    email: PRIMARY_ADMIN_EMAIL,
    adminRoles: ["dashboard", "team", "analytics"]
  };
  assert.equal(hasPrivilegedAdminAccess(user), false);
});

test("environment mutation gate allows explicit site_environment privilege", () => {
  const user = {
    role: "admin",
    email: "ops@example.com",
    adminRoles: ["site_environment"]
  };
  assert.equal(hasPrivilegedAdminAccess(user), true);
});

test("unauthorized analytics user cannot reveal IP even with revealIp requested", () => {
  const user = {
    role: "admin",
    email: PRIMARY_ADMIN_EMAIL,
    adminRoles: ["analytics"]
  };
  const revealRequested = true;
  const revealIp = revealRequested && canRevealAnalyticsIp(user);
  assert.equal(revealIp, false);
});

test("authorized privileged analytics user can reveal IP when requested", () => {
  const user = {
    role: "admin",
    email: "owner@example.com",
    adminRoles: ["analytics", "site_environment"]
  };
  const revealRequested = true;
  const revealIp = revealRequested && canRevealAnalyticsIp(user);
  assert.equal(revealIp, true);
});

test("ordinary user never receives privileged admin roles via helpers", () => {
  const user = {
    role: "user",
    email: PRIMARY_ADMIN_EMAIL,
    adminRoles: ["site_environment", "analytics"]
  };
  assert.deepEqual(getAdminRolesForUser(user), []);
  assert.equal(hasPrivilegedAdminAccess(user), false);
  assert.equal(canRevealAnalyticsIp(user), false);
});
