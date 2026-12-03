/**
 * PS-033…PS-038 — public surface / KYC / email token / OAuth / upload authz.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateIdentityVerificationAi } from "../src/services/identityVerificationAiService.js";
import {
  signSupportUploadAccess,
  verifySupportUploadAccess,
  sanitizeSupportFilename,
  buildSignedSupportUploadUrl,
} from "../src/services/supportUploadAccessService.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = (...p) => join(__dirname, ...p);

describe("PS-033 client KYC auto-approve disabled", () => {
  test("forged high liveness scores never auto-approve", () => {
    const result = evaluateIdentityVerificationAi({
      user: { name: "Jane Doe", firstName: "Jane", lastName: "Doe" },
      legalName: "Jane Doe",
      dateOfBirth: "1990-01-01",
      documentType: "passport",
      documentCountry: "US",
      selfieLiveness: {
        passed: true,
        livenessScore: 99,
        faceMatchRequired: false,
        faceMatchPassed: true,
        faceMatchScore: 99,
        sessionId: "forged",
        completedAt: new Date().toISOString(),
      },
    });
    assert.equal(result.autoApproved, false);
    assert.equal(result.decision, "pending_manual");
  });

  test("source: upload-verification forces pending regardless of aiResult", () => {
    const src = readFileSync(root("../src/routes/userRoutes.js"), "utf8");
    const slice = src.slice(src.indexOf('router.post("/upload-verification"'));
    assert.match(slice.slice(0, 9000), /PS-033 defense-in-depth/);
    assert.match(slice.slice(0, 9000), /status = "pending"/);
    assert.match(slice.slice(0, 9000), /autoApproved:\s*false/);
    assert.doesNotMatch(
      slice.slice(0, 9000),
      /status = "approved"/
    );
  });
});

describe("PS-034 atomic email token consume", () => {
  test("source: verify-email and reset-password use findOneAndUpdate", () => {
    const src = readFileSync(root("../src/routes/auth.js"), "utf8");
    assert.match(src, /PS-034/);
    const verify = src.slice(src.indexOf('router.get("/verify-email"'));
    assert.match(verify.slice(0, 1800), /findOneAndUpdate/);
    const reset = src.slice(src.indexOf('router.post("/reset-password"'));
    assert.match(reset.slice(0, 2200), /findOneAndUpdate/);
  });
});

describe("PS-035 password reset revokes sockets/sessions", () => {
  test("source: reset-password calls revoke helpers and bumps authTokenVersion", () => {
    const src = readFileSync(root("../src/routes/auth.js"), "utf8");
    const reset = src.slice(src.indexOf('router.post("/reset-password"'));
    assert.match(reset.slice(0, 3500), /PS-035/);
    assert.match(reset.slice(0, 3500), /revokeUserSocketsForUser/);
    assert.match(reset.slice(0, 3500), /revokeAllSessionsForUser/);
    assert.match(reset.slice(0, 3500), /authTokenVersion:\s*1/);
  });
});

describe("PS-036 support upload signed access", () => {
  test("unsigned access verification fails; signed succeeds", () => {
    process.env.JWT_SECRET =
      process.env.JWT_SECRET || "phase6-test-secret-at-least-32-chars!!";
    const filename = sanitizeSupportFilename("123-abcdef12.png");
    assert.ok(filename);
    assert.equal(
      verifySupportUploadAccess({
        filename,
        userId: "u1",
        exp: Math.floor(Date.now() / 1000) + 60,
        sig: "deadbeef",
      }).ok,
      false
    );
    const signed = signSupportUploadAccess({
      filename,
      userId: "u1",
      ttlSec: 600,
    });
    assert.ok(signed);
    assert.equal(
      verifySupportUploadAccess({
        filename: signed.filename,
        userId: signed.userId,
        exp: signed.exp,
        sig: signed.sig,
      }).ok,
      true
    );
    const url = buildSignedSupportUploadUrl({ filename, userId: "u1" });
    assert.match(url, /sig=/);
    assert.match(url, /\/uploads\/support\//);
  });

  test("source: index gates support static path", () => {
    const src = readFileSync(root("../index.js"), "utf8");
    assert.match(src, /requireSignedSupportUpload/);
    assert.match(src, /support_upload_sig_required/);
  });
});

describe("PS-037 Google email verified required", () => {
  test("source: Google strategy rejects verified===false", () => {
    const src = readFileSync(root("../src/routes/auth.js"), "utf8");
    assert.match(src, /PS-037/);
    assert.match(src, /emailEntry\.verified === false/);
  });
});

describe("PS-038 profile redacts identity document blobs", () => {
  test("source: profile uses redactIdentityVerificationForClient", () => {
    const src = readFileSync(root("../src/routes/userRoutes.js"), "utf8");
    assert.match(src, /PS-038/);
    assert.match(src, /redactIdentityVerificationForClient/);
    assert.match(src, /hasIdDocument/);
    assert.doesNotMatch(
      src.slice(src.indexOf("router.get(\"/profile\""), src.indexOf("router.get(\"/me\"")),
      /identityVerification: user\.identityVerification \|\| null/
    );
  });
});
