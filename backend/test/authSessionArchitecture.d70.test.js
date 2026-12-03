/**
 * D70 — Auth architecture inventory + transport consistency (no cookie dual-mode).
 */
import assert from "node:assert/strict";
import { test, describe } from "node:test";
import fs from "node:fs";
import {
  AUTH_CLIENT_MODE,
  AUTH_COOKIE_MIGRATION_PREREQUISITES,
  AUTH_STORAGE_KEYS,
  assertAuthTransportConsistency,
  describeCurrentAuthArchitecture,
} from "../src/services/authSessionArchitecture.js";
import { CORS_CREDENTIALS_ENABLED } from "../src/utils/corsOrigins.js";

describe("D70 auth architecture", () => {
  test("Bearer-localStorage mode; CORS credentials disabled", () => {
    assert.equal(AUTH_CLIENT_MODE, "bearer_localstorage");
    assert.equal(CORS_CREDENTIALS_ENABLED, false);
    const check = assertAuthTransportConsistency();
    assert.equal(check.ok, true);
  });

  test("credentialed CORS + bearer localStorage fails closed", () => {
    const bad = assertAuthTransportConsistency({
      credentialsEnabled: true,
      clientMode: "bearer_localstorage",
      allowCredentialedBearer: false,
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.reason, "credentialed_cors_with_bearer_localstorage_forbidden");
  });

  test("cookie migration prerequisites documented", () => {
    assert.ok(AUTH_COOKIE_MIGRATION_PREREQUISITES.length >= 6);
    assert.ok(
      AUTH_COOKIE_MIGRATION_PREREQUISITES.includes("csrf_protection_for_mutations")
    );
    assert.ok(
      AUTH_COOKIE_MIGRATION_PREREQUISITES.includes("single_authority_cutover_no_dual_mode")
    );
  });

  test("describeCurrentAuthArchitecture surfaces XSS residual", () => {
    const d = describeCurrentAuthArchitecture();
    assert.match(d.xssTokenExposure, /HIGH/);
    assert.equal(d.refreshTokens, false);
    assert.deepEqual(d.storageKeys, AUTH_STORAGE_KEYS);
  });
});

describe("D70 token inventory (static)", () => {
  test("auth routes issue JWT in JSON body, not Set-Cookie", () => {
    for (const rel of [
      "../src/routes/auth.js",
      "../src/routes/admin/adminAuth.js",
      "../src/routes/affiliateAuth.js",
    ]) {
      const src = fs.readFileSync(new URL(rel, import.meta.url), "utf8");
      assert.match(src, /jwt\.sign/);
      assert.doesNotMatch(src, /res\.cookie\(/);
      assert.doesNotMatch(src, /httpOnly:\s*true/);
    }
  });

  test("authenticateUser requires Bearer header only", () => {
    const src = fs.readFileSync(
      new URL("../src/middleware/authenticateUser.js", import.meta.url),
      "utf8"
    );
    assert.match(src, /Bearer /);
    assert.doesNotMatch(src, /req\.cookies/);
    // Must not log the raw JWT / Authorization header value
    assert.doesNotMatch(src, /console\.(log|info|warn|error)\([^;]*authHeader/);
    assert.doesNotMatch(src, /console\.(log|info|warn|error)\([^;]*\btoken\b\s*[,)]/);
  });

  test("OAuth success uses code exchange; no token query", () => {
    const auth = fs.readFileSync(
      new URL("../src/routes/auth.js", import.meta.url),
      "utf8"
    );
    assert.match(auth, /oauth-success\?code=/);
    assert.doesNotMatch(auth, /oauth-success\?token=/);
  });

  test("frontend centralizes auth storage keys + clears on logout path", () => {
    const storage = fs.readFileSync(
      new URL("../../frontend/src/utils/authStorage.js", import.meta.url),
      "utf8"
    );
    assert.match(storage, /clearAllClientAuthStorage/);
    assert.match(storage, /USER_TOKEN_KEY/);
    assert.match(storage, /ADMIN_TOKEN_KEY/);
    assert.match(storage, /AFFILIATE_TOKEN_KEY/);

    const appState = fs.readFileSync(
      new URL("../../frontend/src/context/AppStateContext.jsx", import.meta.url),
      "utf8"
    );
    assert.match(appState, /clearAdminAuthStorage/);
    assert.match(appState, /clearAffiliateToken/);
    assert.match(appState, /clearUserAuthStorage/);
  });

  test("api interceptor attaches Authorization from localStorage keys", () => {
    const api = fs.readFileSync(
      new URL("../../frontend/src/api.js", import.meta.url),
      "utf8"
    );
    assert.match(api, /USER_TOKEN_KEY|ADMIN_TOKEN_KEY/);
    assert.match(api, /Authorization.*Bearer/);
    assert.doesNotMatch(api, /withCredentials:\s*true/);
  });

  test("corsOrigins documents credentials disabled for Bearer design", () => {
    const src = fs.readFileSync(
      new URL("../src/utils/corsOrigins.js", import.meta.url),
      "utf8"
    );
    assert.match(src, /CORS_CREDENTIALS_ENABLED = false/);
    assert.match(src, /Bearer JWT in localStorage/);
  });
});
