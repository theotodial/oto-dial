/**
 * PS-039 — Google claim of unverified password accounts
 * PS-040 — sealed HMAC OAuth state (nonce, expiry, single-use)
 * PS-035 strengthen — authTokenVersion bound into JWT + middleware
 */
import assert from "node:assert/strict";
import { describe, test, before } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import jwt from "jsonwebtoken";
import {
  sealOAuthState,
  verifyOAuthState,
  consumeOAuthState,
  __resetOAuthStateConsumedForTests,
} from "../src/services/oauthStateService.js";
import {
  buildOAuthState,
  consumeOAuthStateOnCallback,
  parseOAuthState,
} from "../src/services/affiliateService.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = (...p) => join(__dirname, ...p);

before(() => {
  process.env.JWT_SECRET =
    process.env.JWT_SECRET || "phase6-followup-secret-at-least-32-chars!";
});

describe("PS-040 sealed OAuth state", () => {
  test("unsigned base64url JSON is rejected", () => {
    __resetOAuthStateConsumedForTests();
    const forged = Buffer.from(
      JSON.stringify({ affiliateCode: "AFFDEAD", mode: "affiliate" }),
      "utf8"
    ).toString("base64url");
    const v = verifyOAuthState(forged);
    assert.equal(v.ok, false);
    assert.equal(v.reason, "oauth_state_missing");
    const c = consumeOAuthState(forged);
    assert.equal(c.ok, false);
  });

  test("tampered payload fails HMAC", () => {
    __resetOAuthStateConsumedForTests();
    const sealed = sealOAuthState({ affiliateCode: "AFFOK01" });
    assert.ok(sealed);
    const [body] = sealed.split(".");
    const tamperedBody = Buffer.from(
      JSON.stringify({
        affiliateCode: "AFFHACK",
        n: "x",
        e: Date.now() + 60_000,
      }),
      "utf8"
    ).toString("base64url");
    const bad = `${tamperedBody}.${sealed.split(".")[1]}`;
    assert.equal(verifyOAuthState(bad).ok, false);
    assert.equal(verifyOAuthState(`${body}.deadbeefsigxxxxxx`).ok, false);
  });

  test("consume is single-use; replay rejected", () => {
    __resetOAuthStateConsumedForTests();
    const sealed = buildOAuthState({ mode: "user", affiliateCode: "AFF1234" });
    assert.ok(sealed);
    const first = consumeOAuthStateOnCallback(sealed);
    assert.equal(first.ok, true);
    assert.equal(first.payload.mode, "user");
    assert.equal(first.payload.affiliateCode, "AFF1234");
    assert.equal(first.payload.n, undefined);
    const replay = consumeOAuthStateOnCallback(sealed);
    assert.equal(replay.ok, false);
    assert.equal(replay.reason, "oauth_state_replay");
  });

  test("expired state rejected", async () => {
    __resetOAuthStateConsumedForTests();
    const sealed = sealOAuthState({ mode: "user" }, { ttlMs: 1 });
    await new Promise((r) => setTimeout(r, 15));
    const v = verifyOAuthState(sealed);
    assert.equal(v.ok, false);
    assert.equal(v.reason, "oauth_state_expired");
  });

  test("parseOAuthState does not consume; callback consume does", () => {
    __resetOAuthStateConsumedForTests();
    const sealed = buildOAuthState({ mode: "affiliate" });
    const soft = parseOAuthState(sealed);
    assert.equal(soft.mode, "affiliate");
    const soft2 = parseOAuthState(sealed);
    assert.equal(soft2.mode, "affiliate");
    const hard = consumeOAuthStateOnCallback(sealed);
    assert.equal(hard.ok, true);
    assert.equal(consumeOAuthStateOnCallback(sealed).ok, false);
  });

  test("source: user + affiliate Google callbacks consume sealed state", () => {
    const auth = readFileSync(root("../src/routes/auth.js"), "utf8");
    assert.match(auth, /PS-040/);
    assert.match(auth, /consumeOAuthStateOnCallback/);
    assert.match(auth, /always seal state/);
    const aff = readFileSync(root("../src/routes/affiliateAuth.js"), "utf8");
    assert.match(aff, /consumeOAuthStateOnCallback/);
    assert.match(aff, /state\.mode !== "affiliate"/);
  });
});

describe("PS-039 Google claim of unverified password account", () => {
  test("source: strategy claims isEmailVerified===false and burns password", () => {
    const src = readFileSync(root("../src/routes/auth.js"), "utf8");
    assert.match(src, /PS-039/);
    assert.match(src, /isEmailVerified === false/);
    assert.match(src, /unusableUserPasswordHash/);
    assert.match(src, /google_oauth_claim_unverified/);
    assert.match(src, /authTokenVersion = Number\(user\.authTokenVersion/);
    // New Google creates must not store plaintext sentinel.
    const createSlice = src.slice(src.indexOf("if (!user)"), src.indexOf("} else if (user.isEmailVerified === false)"));
    assert.match(createSlice, /unusableUserPasswordHash/);
    assert.doesNotMatch(createSlice, /password:\s*"google-oauth"/);
  });
});

describe("PS-035 authTokenVersion JWT binding", () => {
  test("source: reset-password and change-password bump version; sign embeds tv", () => {
    const auth = readFileSync(root("../src/routes/auth.js"), "utf8");
    assert.match(auth, /signUserAccessToken/);
    assert.match(auth, /\$inc:\s*\{\s*authTokenVersion:\s*1/);
    assert.match(auth, /tv:/);
    const users = readFileSync(root("../src/routes/userRoutes.js"), "utf8");
    assert.match(users, /authTokenVersion = Number\(user\.authTokenVersion/);
    const mw = readFileSync(root("../src/middleware/authenticateUser.js"), "utf8");
    assert.match(mw, /auth_token_version_mismatch/);
    const model = readFileSync(root("../src/models/User.js"), "utf8");
    assert.match(model, /authTokenVersion/);
  });

  test("runtime: mismatched tv is detectable from JWT payload vs version", () => {
    const secret = process.env.JWT_SECRET;
    const userId = "507f1f77bcf86cd799439011";
    const stale = jwt.sign({ userId, tv: 0 }, secret, { expiresIn: "1h" });
    const decoded = jwt.verify(stale, secret);
    assert.equal(Number(decoded.tv || 0), 0);
    const currentVersion = 1;
    assert.notEqual(Number(decoded.tv || 0), currentVersion);
    const fresh = jwt.sign({ userId, tv: currentVersion }, secret, {
      expiresIn: "1h",
    });
    assert.equal(Number(jwt.verify(fresh, secret).tv), 1);
  });
});
