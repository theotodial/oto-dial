/**
 * D71 — Auth / CORS / CSRF boundary adversarial tests (Bearer-localStorage model).
 */
import assert from "node:assert/strict";
import { test, describe } from "node:test";
import fs from "node:fs";
import {
  CORS_CREDENTIALS_ENABLED,
  assertCorsConfigForEnvironment,
  createCorsOriginDelegate,
  getSharedCorsOptions,
  isOriginAllowed,
  normalizeRequestOrigin,
  resolveCorsAllowedOrigins,
} from "../src/utils/corsOrigins.js";
import { assertAuthTransportConsistency } from "../src/services/authSessionArchitecture.js";

describe("D71 CORS adversarial", () => {
  test("credentials remain disabled (no wildcard credentialed CORS)", () => {
    assert.equal(CORS_CREDENTIALS_ENABLED, false);
    const opts = getSharedCorsOptions({
      NODE_ENV: "development",
      CORS_ALLOWED_ORIGINS: "https://app.example.com",
    });
    assert.equal(opts.credentials, false);
  });

  test("forged / unexpected origins denied", () => {
    const env = {
      NODE_ENV: "production",
      CORS_ALLOWED_ORIGINS: "https://app.example.com",
      FRONTEND_URL: "https://app.example.com",
    };
    assert.equal(isOriginAllowed("https://evil.example", env), false);
    assert.equal(isOriginAllowed("https://app.example.com.evil.com", env), false);
    assert.equal(isOriginAllowed("https://evil.app.example.com", env), false);
    assert.equal(isOriginAllowed("https://app.example.com", env), true);
  });

  test("malformed and null Origin denied", () => {
    assert.equal(normalizeRequestOrigin("null"), null);
    assert.equal(normalizeRequestOrigin("NULL"), null);
    assert.equal(normalizeRequestOrigin("https://"), null);
    assert.equal(normalizeRequestOrigin("ftp://app.example.com"), null);
    assert.equal(normalizeRequestOrigin("https://app.example.com/path"), null);
    assert.equal(normalizeRequestOrigin("https://app.example.com?x=1"), null);
  });

  test("origin delegate: missing Origin allowed; unknown denied without reflection", async () => {
    const env = {
      NODE_ENV: "production",
      CORS_ALLOWED_ORIGINS: "https://app.example.com",
    };
    const delegate = createCorsOriginDelegate(env);
    const missing = await new Promise((resolve, reject) =>
      delegate(undefined, (err, v) => (err ? reject(err) : resolve(v)))
    );
    assert.equal(missing, true);
    const denied = await new Promise((resolve, reject) =>
      delegate("https://attacker.example", (err, v) => (err ? reject(err) : resolve(v)))
    );
    assert.equal(denied, false);
  });

  test("production rejects empty allowlist and localhost", () => {
    assert.throws(() =>
      assertCorsConfigForEnvironment({ NODE_ENV: "production", CORS_ALLOWED_ORIGINS: "" })
    );
    assert.throws(() =>
      assertCorsConfigForEnvironment({
        NODE_ENV: "production",
        CORS_ALLOWED_ORIGINS: "http://localhost:3000",
      })
    );
  });
});

describe("D71 CSRF model under Bearer-localStorage", () => {
  test("no CSRF middleware required while cookies unused; document residual for cookie mode", () => {
    const index = fs.readFileSync(new URL("../index.js", import.meta.url), "utf8");
    assert.doesNotMatch(index, /csurf|csrf-csrf|double.?csrf/i);
    // Browser will not auto-attach Authorization from victim localStorage cross-site.
    const arch = assertAuthTransportConsistency();
    assert.equal(arch.ok, true);
  });

  test("authenticateUser / requireAdmin / affiliate do not accept cookie session", () => {
    for (const rel of [
      "../src/middleware/authenticateUser.js",
      "../src/middleware/requireAdmin.js",
      "../src/middleware/authenticateAffiliate.js",
    ]) {
      const src = fs.readFileSync(new URL(rel, import.meta.url), "utf8");
      assert.doesNotMatch(src, /req\.cookies|cookie-parser/);
    }
  });
});

describe("D71 auth middleware contracts", () => {
  test("missing Bearer fails closed (source)", () => {
    const src = fs.readFileSync(
      new URL("../src/middleware/authenticateUser.js", import.meta.url),
      "utf8"
    );
    assert.match(src, /missing_or_invalid_authorization_header/);
    assert.match(src, /status:\s*401/);
  });

  test("requireAdmin reloads User from DB (not cache-only)", () => {
    const src = fs.readFileSync(
      new URL("../src/middleware/requireAdmin.js", import.meta.url),
      "utf8"
    );
    assert.match(src, /User\.findById/);
    assert.match(src, /evaluateAdminAccessForPath/);
    assert.match(src, /role !== "admin"/);
  });

  test("Socket.IO and Express share exact-origin CORS helper", () => {
    const index = fs.readFileSync(new URL("../index.js", import.meta.url), "utf8");
    assert.match(index, /getSharedCorsOptions/);
    assert.match(index, /cors:\s*sharedCors/);
  });

  test("user auth rate limit redis unavailable fails closed (suite present)", () => {
    const src = fs.readFileSync(
      new URL("./userAuthRateLimit.d48.test.js", import.meta.url),
      "utf8"
    );
    assert.match(src, /redis unavailable fails closed/);
  });

  test("OAuth redirect allowlist uses resolveFrontendUrl / buildFrontendErrorRedirect", () => {
    const auth = fs.readFileSync(
      new URL("../src/routes/auth.js", import.meta.url),
      "utf8"
    );
    assert.match(auth, /resolveFrontendUrl|FRONTEND_URL/);
    assert.doesNotMatch(auth, /oauth-success\?token=/);
  });
});
