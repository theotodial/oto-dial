import assert from "node:assert/strict";
import { describe, test, beforeEach } from "node:test";
import {
  __resetAuthSessionMemoryForTests,
  createAuthSession,
  loadAuthSession,
  revokeAuthSession,
  revokeAllSessionsForUser,
  rotateAuthSession,
  verifyCsrfDoubleSubmit,
  buildSessionCookieHeaders,
  resolveAuthSessionMode,
  bearerCompatAllowed,
  authSessionCookiesEnabled,
} from "../src/services/authSessionService.js";
import { csrfProtection } from "../src/middleware/csrfProtection.js";

beforeEach(() => {
  __resetAuthSessionMemoryForTests();
});

describe("auth session mode gates", () => {
  test("default bearer mode keeps cookies disabled", () => {
    assert.equal(resolveAuthSessionMode({}), "bearer");
    assert.equal(authSessionCookiesEnabled({}), false);
    assert.equal(bearerCompatAllowed({}), true);
  });

  test("cookie mode disables bearer unless override", () => {
    const env = { AUTH_SESSION_MODE: "cookie" };
    assert.equal(authSessionCookiesEnabled(env), true);
    assert.equal(bearerCompatAllowed(env), false);
    assert.equal(
      bearerCompatAllowed({ ...env, AUTH_ALLOW_BEARER_COMPAT: "1" }),
      true
    );
  });
});

describe("session lifecycle + revocation", () => {
  test("create load revoke fail-closed", async () => {
    const env = { AUTH_SESSION_MODE: "cookie", AUTH_SESSION_STORE: "memory", NODE_ENV: "test" };
    const created = await createAuthSession({
      userId: "507f1f77bcf86cd799439011",
      roleFamily: "user",
      env,
    });
    assert.equal(created.ok, true);
    const loaded = await loadAuthSession(created.session.sessionId, env);
    assert.equal(loaded.ok, true);

    const revoked = await revokeAuthSession(created.session.sessionId, {
      reason: "logout",
      env,
    });
    assert.equal(revoked.ok, true);

    const again = await loadAuthSession(created.session.sessionId, env);
    assert.equal(again.ok, false);
    assert.equal(again.reason, "session_revoked");
  });

  test("revokeAllSessionsForUser does not touch other users", async () => {
    const env = { AUTH_SESSION_STORE: "memory", NODE_ENV: "test" };
    const a = await createAuthSession({ userId: "u1", env });
    const b = await createAuthSession({ userId: "u2", env });
    const res = await revokeAllSessionsForUser("u1", { env, reason: "password_change" });
    assert.equal(res.ok, true);
    assert.equal(res.revoked, 1);
    assert.equal((await loadAuthSession(a.session.sessionId, env)).ok, false);
    assert.equal((await loadAuthSession(b.session.sessionId, env)).ok, true);
  });

  test("rotate issues new session and revokes old", async () => {
    const env = { AUTH_SESSION_STORE: "memory", NODE_ENV: "test" };
    const created = await createAuthSession({ userId: "u1", env });
    const rotated = await rotateAuthSession(created.session.sessionId, env);
    assert.equal(rotated.ok, true);
    assert.notEqual(rotated.session.sessionId, created.session.sessionId);
    assert.equal((await loadAuthSession(created.session.sessionId, env)).ok, false);
    assert.equal((await loadAuthSession(rotated.session.sessionId, env)).ok, true);
  });
});

describe("CSRF double-submit", () => {
  test("valid header+cookie accepted; mismatch rejected", async () => {
    const env = { AUTH_SESSION_STORE: "memory", NODE_ENV: "test" };
    const created = await createAuthSession({ userId: "u1", env });
    const cookies = buildSessionCookieHeaders(created.session, { env });
    const ok = verifyCsrfDoubleSubmit({
      session: created.session,
      csrfHeader: cookies.csrfToken,
      csrfCookie: cookies.csrfToken,
    });
    assert.equal(ok.ok, true);

    const bad = verifyCsrfDoubleSubmit({
      session: created.session,
      csrfHeader: "evil",
      csrfCookie: cookies.csrfToken,
    });
    assert.equal(bad.ok, false);
  });

  test("csrf middleware blocks POST without token when session cookie present", async () => {
    const env = {
      AUTH_SESSION_MODE: "cookie",
      AUTH_SESSION_STORE: "memory",
      NODE_ENV: "test",
    };
    const created = await createAuthSession({ userId: "u1", env });
    const mw = csrfProtection({ env });
    const req = {
      method: "POST",
      headers: { cookie: `otodial_sid=${created.session.sessionId}` },
      get() {
        return "";
      },
    };
    let status = null;
    const res = {
      status(code) {
        status = code;
        return this;
      },
      json() {
        return this;
      },
    };
    let next = false;
    await mw(req, res, () => {
      next = true;
    });
    assert.equal(next, false);
    assert.equal(status, 403);
  });
});
