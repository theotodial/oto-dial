import assert from "node:assert/strict";
import { test } from "node:test";
import bcrypt from "bcryptjs";
import {
  timingSafeEqualString,
  verifyStoredAdminPassword,
  evaluateAdminBootstrapRequest,
  buildBootstrapAdminFields,
  getAllowedBootstrapEmail,
  getConfiguredBootstrapSecret
} from "../src/services/adminAuthSecurityService.js";
import { PRIMARY_ADMIN_EMAIL, getAllAdminRoles } from "../src/constants/adminAccess.js";

test("timingSafeEqualString accepts equal secrets and rejects mismatches", () => {
  assert.equal(timingSafeEqualString("abc123", "abc123"), true);
  assert.equal(timingSafeEqualString("abc123", "abc124"), false);
  assert.equal(timingSafeEqualString("abc", "abcd"), false);
  assert.equal(timingSafeEqualString("", "secret"), false);
  assert.equal(timingSafeEqualString("secret", ""), false);
});

test("verifyStoredAdminPassword accepts bcrypt hashes only (no plaintext match)", async () => {
  const password = "CorrectHorseBattery";
  const hash = await bcrypt.hash(password, 10);

  assert.equal(await verifyStoredAdminPassword(password, hash), true);
  assert.equal(await verifyStoredAdminPassword("wrong", hash), false);
  // Legacy plaintext storage must not authenticate.
  assert.equal(await verifyStoredAdminPassword(password, password), false);
  assert.equal(await verifyStoredAdminPassword(password, null), false);
  assert.equal(await verifyStoredAdminPassword(password, ""), false);
});

test("evaluateAdminBootstrapRequest fails closed when secret is unset", () => {
  const result = evaluateAdminBootstrapRequest({
    configuredSecret: "",
    providedSecret: "anything",
    existingAdminCount: 0,
    existingUser: null,
    email: PRIMARY_ADMIN_EMAIL,
    password: "long-enough-password"
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 503);
});

test("evaluateAdminBootstrapRequest rejects wrong secret", () => {
  const result = evaluateAdminBootstrapRequest({
    configuredSecret: "real-secret-value",
    providedSecret: "wrong-secret-value",
    existingAdminCount: 0,
    existingUser: null,
    email: PRIMARY_ADMIN_EMAIL,
    password: "long-enough-password"
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 401);
});

test("evaluateAdminBootstrapRequest blocks when an admin already exists", () => {
  const result = evaluateAdminBootstrapRequest({
    configuredSecret: "real-secret-value",
    providedSecret: "real-secret-value",
    existingAdminCount: 1,
    existingUser: null,
    email: PRIMARY_ADMIN_EMAIL,
    password: "long-enough-password"
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.match(result.error, /already provisioned/i);
});

test("evaluateAdminBootstrapRequest refuses to elevate an existing user", () => {
  const result = evaluateAdminBootstrapRequest({
    configuredSecret: "real-secret-value",
    providedSecret: "real-secret-value",
    existingAdminCount: 0,
    existingUser: { _id: "u1", email: PRIMARY_ADMIN_EMAIL, role: "user" },
    email: PRIMARY_ADMIN_EMAIL,
    password: "long-enough-password"
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 409);
  assert.match(result.error, /already exists/i);
});

test("evaluateAdminBootstrapRequest rejects disallowed bootstrap email", () => {
  const result = evaluateAdminBootstrapRequest({
    configuredSecret: "real-secret-value",
    providedSecret: "real-secret-value",
    existingAdminCount: 0,
    existingUser: null,
    email: "attacker@example.com",
    password: "long-enough-password"
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 400);
});

test("evaluateAdminBootstrapRequest accepts first-time valid bootstrap", () => {
  const result = evaluateAdminBootstrapRequest({
    configuredSecret: "real-secret-value",
    providedSecret: "real-secret-value",
    existingAdminCount: 0,
    existingUser: null,
    email: PRIMARY_ADMIN_EMAIL,
    password: "long-enough-password"
  });
  assert.equal(result.ok, true);
});

test("buildBootstrapAdminFields assigns admin role and all modules", () => {
  const fields = buildBootstrapAdminFields({
    email: PRIMARY_ADMIN_EMAIL,
    passwordHash: "hashed",
    name: "Primary"
  });
  assert.equal(fields.role, "admin");
  assert.equal(fields.status, "active");
  assert.deepEqual(fields.adminRoles, getAllAdminRoles());
  assert.equal(fields.password, "hashed");
});

test("getConfiguredBootstrapSecret and getAllowedBootstrapEmail read env safely", () => {
  const prevSecret = process.env.ADMIN_BOOTSTRAP_SECRET;
  const prevEmail = process.env.ADMIN_BOOTSTRAP_EMAIL;

  delete process.env.ADMIN_BOOTSTRAP_SECRET;
  assert.equal(getConfiguredBootstrapSecret(), "");

  process.env.ADMIN_BOOTSTRAP_SECRET = "  env-secret  ";
  assert.equal(getConfiguredBootstrapSecret(), "env-secret");

  delete process.env.ADMIN_BOOTSTRAP_EMAIL;
  assert.equal(getAllowedBootstrapEmail(), PRIMARY_ADMIN_EMAIL.toLowerCase());

  process.env.ADMIN_BOOTSTRAP_EMAIL = "Ops@Example.com";
  assert.equal(getAllowedBootstrapEmail(), "ops@example.com");

  if (prevSecret === undefined) delete process.env.ADMIN_BOOTSTRAP_SECRET;
  else process.env.ADMIN_BOOTSTRAP_SECRET = prevSecret;
  if (prevEmail === undefined) delete process.env.ADMIN_BOOTSTRAP_EMAIL;
  else process.env.ADMIN_BOOTSTRAP_EMAIL = prevEmail;
});
