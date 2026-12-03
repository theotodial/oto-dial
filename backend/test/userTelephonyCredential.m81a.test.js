/**
 * M8.1-A: per-user Telnyx telephony credential isolation (mocked provider; no live Telnyx).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  TelephonyCredentialError,
  createMemoryTelephonyCredentialRepo,
  ensureUserTelephonyCredential,
  mintLoginTokenForUser,
  revokeUserTelephonyCredential,
} from "../src/services/userTelephonyCredentialService.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WEBRTC_SRC = join(__dirname, "../src/routes/webrtcRoutes.js");
const CTX_SRC = join(__dirname, "../../frontend/src/context/CallContext.jsx");
const ENV_EX = join(__dirname, "../.env.example");
const SVC_SRC = join(
  __dirname,
  "../src/services/userTelephonyCredentialService.js"
);

function mockProvider(overrides = {}) {
  let createCount = 0;
  const created = [];
  const deleted = [];
  const tokens = [];
  return {
    createCount: () => createCount,
    created: () => created,
    deleted: () => deleted,
    tokens: () => tokens,
    async createCredential({ connectionId, name }) {
      createCount += 1;
      if (overrides.failCreate) {
        throw new Error(overrides.failCreate);
      }
      const id = overrides.nextId || `cred-${createCount}-${name}`;
      const row = {
        id,
        sipUsername: `gencred${createCount}`,
        connectionId,
      };
      created.push(row);
      return { id: row.id, sipUsername: row.sipUsername };
    },
    async createToken(credentialId) {
      if (overrides.failToken) {
        throw new Error(overrides.failToken);
      }
      // Client-supplied id must never be used by callers; tests pass assigned id only.
      const token = `jwt-for-${credentialId}`;
      tokens.push({ credentialId, token });
      return token;
    },
    async deleteCredential(credentialId) {
      deleted.push(String(credentialId));
    },
  };
}

test("M8.1-A source: token route never returns sipPassword / shared SIP auth", () => {
  const src = readFileSync(WEBRTC_SRC, "utf8");
  assert.match(src, /mintLoginTokenForUser/);
  assert.match(src, /per_user_telephony_jwt|telephony_jwt/);
  assert.doesNotMatch(src, /sipPasswordServer/);
  assert.doesNotMatch(src, /VITE_TELNYX_SIP_PASSWORD/);
  assert.doesNotMatch(src, /sipPassword:\s*sipPasswordServer/);
  assert.match(src, /client_credential_id_ignored/);
});

test("M8.1-A source: CallContext is JWT-only (no VITE SIP password fallback)", () => {
  const src = readFileSync(CTX_SRC, "utf8");
  assert.match(src, /login_token:\s*loginToken/);
  assert.doesNotMatch(src, /VITE_TELNYX_SIP_PASSWORD/);
  assert.doesNotMatch(src, /password:\s*sipPassword/);
  assert.match(src, /initializeClient_clear_stale_user_creds/);
});

test("M8.1-A source: .env.example deprecates shared SIP password to clients", () => {
  const src = readFileSync(ENV_EX, "utf8");
  assert.match(src, /DEPRECATED/);
  assert.match(src, /per-user telephony credential/);
  assert.match(src, /TELNYX_CONNECTION_ID/);
});

test("M8.1-A source: service never persists sip_password", () => {
  const src = readFileSync(SVC_SRC, "utf8");
  assert.match(src, /Intentionally ignore sip_password/);
  assert.doesNotMatch(src, /sip_password:\s/);
});

test("M8.1-A provision: user A and B get distinct credentials (idempotent)", async () => {
  const repo = createMemoryTelephonyCredentialRepo();
  const provider = mockProvider();
  const env = { TELNYX_CONNECTION_ID: "conn-1" };

  const a1 = await ensureUserTelephonyCredential("userA", {
    provider,
    repo,
    env,
  });
  const a2 = await ensureUserTelephonyCredential("userA", {
    provider,
    repo,
    env,
  });
  const b1 = await ensureUserTelephonyCredential("userB", {
    provider,
    repo,
    env,
  });

  assert.equal(a1.status, "ready");
  assert.equal(a2.telnyxCredentialId, a1.telnyxCredentialId);
  assert.notEqual(a1.telnyxCredentialId, b1.telnyxCredentialId);
  assert.equal(provider.createCount(), 2);
});

test("M8.1-A mint: JWT uses assigned credential only; ignores foreign id concept", async () => {
  const repo = createMemoryTelephonyCredentialRepo();
  const provider = mockProvider();
  const env = { TELNYX_CONNECTION_ID: "conn-1" };

  const mintedA = await mintLoginTokenForUser("userA", { provider, repo, env });
  const mintedB = await mintLoginTokenForUser("userB", { provider, repo, env });

  assert.equal(mintedA.loginToken, `jwt-for-${mintedA.telnyxCredentialId}`);
  assert.equal(mintedB.loginToken, `jwt-for-${mintedB.telnyxCredentialId}`);
  assert.notEqual(mintedA.telnyxCredentialId, mintedB.telnyxCredentialId);
  assert.notEqual(mintedA.loginToken, mintedB.loginToken);
});

test("M8.1-A mint: provider token failure fails closed (no shared password)", async () => {
  const repo = createMemoryTelephonyCredentialRepo();
  const provider = mockProvider({ failToken: "boom" });
  const env = { TELNYX_CONNECTION_ID: "conn-1" };

  await assert.rejects(
    () => mintLoginTokenForUser("userA", { provider, repo, env }),
    (err) =>
      err instanceof TelephonyCredentialError &&
      err.code === "telnyx_token_failed"
  );
});

test("M8.1-A provision: provider create failure marks failed and cannot mint", async () => {
  const repo = createMemoryTelephonyCredentialRepo();
  const provider = mockProvider({ failCreate: "telnyx down" });
  const env = { TELNYX_CONNECTION_ID: "conn-1" };

  await assert.rejects(
    () => ensureUserTelephonyCredential("userA", { provider, repo, env }),
    (err) =>
      err instanceof TelephonyCredentialError &&
      err.code === "telnyx_create_failed"
  );

  const row = await repo.findOne({ userId: "userA" });
  assert.equal(row.status, "failed");

  await assert.rejects(
    () =>
      mintLoginTokenForUser("userA", {
        provider: mockProvider({ failCreate: "still down" }),
        repo,
        env,
        ensure: false,
      }),
    (err) =>
      err instanceof TelephonyCredentialError &&
      (err.code === "credential_not_ready" || err.code === "telnyx_create_failed")
  );
});

test("M8.1-A provision: missing connection id fails closed", async () => {
  const repo = createMemoryTelephonyCredentialRepo();
  await assert.rejects(
    () =>
      ensureUserTelephonyCredential("userA", {
        provider: mockProvider(),
        repo,
        env: {},
      }),
    (err) =>
      err instanceof TelephonyCredentialError &&
      err.code === "webrtc_not_configured"
  );
});

test("M8.1-A concurrent claim: lock held returns provisioning_in_progress", async () => {
  const repo = createMemoryTelephonyCredentialRepo();
  await repo.findOneAndUpdate(
    { userId: "userA" },
    {
      $setOnInsert: { userId: "userA" },
      $set: {
        status: "pending",
        provisionLockUntil: new Date(Date.now() + 60_000),
        connectionId: "conn-1",
      },
    },
    { upsert: true, new: true }
  );

  await assert.rejects(
    () =>
      ensureUserTelephonyCredential("userA", {
        provider: mockProvider(),
        repo,
        env: { TELNYX_CONNECTION_ID: "conn-1" },
      }),
    (err) =>
      err instanceof TelephonyCredentialError &&
      err.code === "provisioning_in_progress"
  );
});

test("M8.1-A revoke clears binding; remint provisions new credential", async () => {
  const repo = createMemoryTelephonyCredentialRepo();
  const provider = mockProvider();
  const env = { TELNYX_CONNECTION_ID: "conn-1" };

  const first = await ensureUserTelephonyCredential("userA", {
    provider,
    repo,
    env,
  });
  const rev = await revokeUserTelephonyCredential("userA", { provider, repo });
  assert.equal(rev.reason, "revoked");
  assert.deepEqual(provider.deleted(), [String(first.telnyxCredentialId)]);

  const second = await ensureUserTelephonyCredential("userA", {
    provider,
    repo,
    env,
  });
  assert.equal(second.status, "ready");
  assert.notEqual(second.telnyxCredentialId, first.telnyxCredentialId);
});

test("M8.1-A response shape: minted payload has no sipPassword / api key fields", async () => {
  const repo = createMemoryTelephonyCredentialRepo();
  const provider = mockProvider();
  const minted = await mintLoginTokenForUser("userA", {
    provider,
    repo,
    env: { TELNYX_CONNECTION_ID: "conn-1" },
  });
  assert.equal(Object.hasOwn(minted, "sipPassword"), false);
  assert.equal(Object.hasOwn(minted, "apiKey"), false);
  assert.equal(Object.hasOwn(minted, "password"), false);
  assert.ok(minted.loginToken);
});
