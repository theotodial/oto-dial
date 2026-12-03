/**
 * AD-045…AD-047 — admin export / PII / KYC boundary controls.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  redactAdminUserRecord,
  ADMIN_USER_DETAIL_SELECT,
} from "../src/services/adminUserPrivacy.js";
import { getRequiredAdminRolesForPath } from "../src/constants/adminAccess.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = (...p) => join(__dirname, ...p);

describe("AD-045 admin user detail strips sessions + KYC blobs", () => {
  test("redactAdminUserRecord removes sessions tokens and document blobs", () => {
    const redacted = redactAdminUserRecord({
      _id: "u1",
      email: "a@b.com",
      password: "hash",
      sessions: [{ token: "jwt.secret.here", userAgent: "x" }],
      resetPasswordToken: "abc",
      identityVerification: {
        status: "pending",
        legalName: "Ada",
        idDocument: "data:image/png;base64,AAAA",
        selfieDocument: "data:image/png;base64,BBBB",
        aiVerification: { decision: "pending_manual", overallScore: 10 },
      },
    });
    assert.equal(redacted.email, "a@b.com");
    assert.equal(redacted.password, undefined);
    assert.equal(redacted.sessions, undefined);
    assert.equal(redacted.resetPasswordToken, undefined);
    assert.equal(redacted.identityVerification.status, "pending");
    assert.equal(redacted.identityVerification.legalName, "Ada");
    assert.equal(redacted.identityVerification.idDocument, undefined);
    assert.equal(redacted.identityVerification.selfieDocument, undefined);
    assert.equal(redacted.identityVerification.hasIdDocument, true);
    assert.equal(redacted.identityVerification.hasSelfieDocument, true);
  });

  test("source: users/:id uses privacy select + redaction", () => {
    const src = readFileSync(root("../src/routes/admin/adminUsers.js"), "utf8");
    assert.match(src, /AD-045/);
    assert.match(src, /redactAdminUserRecord/);
    assert.match(src, /ADMIN_USER_DETAIL_SELECT/);
    assert.match(ADMIN_USER_DETAIL_SELECT, /-sessions/);
  });
});

describe("AD-046 call export bounded and role-mapped", () => {
  test("path requires calls role; source enforces range/limit", () => {
    assert.deepEqual(getRequiredAdminRolesForPath("/api/admin/calls/export"), [
      "calls",
    ]);
    const src = readFileSync(root("../src/routes/admin/callExport.js"), "utf8");
    assert.match(src, /AD-046/);
    assert.match(src, /MAX_EXPORT_ROWS|ADMIN_CALL_EXPORT_MAX_ROWS/);
    assert.match(src, /\.limit\(/);
    assert.match(src, /90 days/);
    assert.match(src, /requireAdmin/);
    const mount = readFileSync(root("../src/routes/admin/adminRoutes.js"), "utf8");
    assert.match(mount, /callExport/);
  });
});

describe("AD-047 KYC list excludes document blobs", () => {
  test("source: list select excludes idDocument/selfieDocument", () => {
    const src = readFileSync(root("../src/routes/admin/adminSupport.js"), "utf8");
    const list = src.slice(src.indexOf('router.get("/kyc"'));
    assert.match(list.slice(0, 2500), /AD-047/);
    assert.match(
      list.slice(0, 2500),
      /-identityVerification\.idDocument/
    );
    assert.match(
      list.slice(0, 2500),
      /-identityVerification\.selfieDocument/
    );
  });
});

describe("Admin export role gates (inventory)", () => {
  test("analytics export and admin sections map to roles", () => {
    assert.ok(
      getRequiredAdminRolesForPath("/api/analytics/admin/export").includes(
        "analytics"
      ) ||
        getRequiredAdminRolesForPath("/api/analytics/admin/export").includes(
          "dashboard"
        )
    );
    assert.deepEqual(getRequiredAdminRolesForPath("/api/admin/sms"), ["sms"]);
    assert.deepEqual(getRequiredAdminRolesForPath("/api/admin/support/kyc"), [
      "support",
    ]);
    assert.deepEqual(getRequiredAdminRolesForPath("/api/admin/users/x"), [
      "users",
    ]);
  });
});
