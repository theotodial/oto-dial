import test from "node:test";
import assert from "node:assert/strict";
import {
  ensureUserTelephonyCredential,
  mintLoginTokenForUser,
  createMemoryTelephonyCredentialRepo,
  isPerUserTelephonyCredentialsEnabled,
  getWebRtcCredentialConnectionId,
} from "../src/services/userTelephonyCredentialService.js";
import {
  deliverInboundToOwnerCredential,
  isPerUserInboundConnection,
  decodeInboundClientState,
  INBOUND_CALLED_NUMBER_HEADER,
} from "../src/services/perUserInboundDelivery.js";
import { buildOwnerTelephonySipUri } from "../src/services/inboundDeliveryDestination.js";

const USER_A = "64b000000000000000000aaa";
const USER_B = "64b000000000000000000bbb";

function fakeProvider() {
  let n = 0;
  const created = [];
  return {
    created,
    async createCredential({ connectionId, name }) {
      n += 1;
      const c = { id: `cred-${n}`, sipUsername: `gencredUser${n}`, connectionId, name };
      created.push(c);
      return c;
    },
    async createToken(id) {
      return `jwt-for-${id}`;
    },
    async deleteCredential() {},
  };
}

test("each user gets their OWN telephony credential and JWT (never shared)", async () => {
  const repo = createMemoryTelephonyCredentialRepo();
  const provider = fakeProvider();
  const env = { TELNYX_PER_USER_CREDENTIAL_CONNECTION_ID: "conn-per-user", TELNYX_CONNECTION_ID: "conn-shared" };
  const a = await mintLoginTokenForUser(USER_A, { repo, provider, env });
  const b = await mintLoginTokenForUser(USER_B, { repo, provider, env });
  assert.notEqual(a.telnyxCredentialId, b.telnyxCredentialId);
  assert.notEqual(a.sipUsername, b.sipUsername);
  assert.equal(a.loginToken, `jwt-for-${a.telnyxCredentialId}`);
  assert.equal(b.loginToken, `jwt-for-${b.telnyxCredentialId}`);
  assert.equal(provider.created[0].connectionId, "conn-per-user");
  // idempotent: second call reuses A's credential
  const a2 = await mintLoginTokenForUser(USER_A, { repo, provider, env });
  assert.equal(a2.telnyxCredentialId, a.telnyxCredentialId);
  assert.equal(provider.created.length, 2);
});

test("ensure is lazy + idempotent per user", async () => {
  const repo = createMemoryTelephonyCredentialRepo();
  const provider = fakeProvider();
  const env = { TELNYX_CONNECTION_ID: "conn-shared" };
  const d1 = await ensureUserTelephonyCredential(USER_A, { repo, provider, env });
  const d2 = await ensureUserTelephonyCredential(USER_A, { repo, provider, env });
  assert.equal(d1.telnyxCredentialId, d2.telnyxCredentialId);
  assert.equal(provider.created.length, 1);
});

test("rollout flag + allowlist", () => {
  assert.equal(isPerUserTelephonyCredentialsEnabled({}, USER_A), false);
  assert.equal(isPerUserTelephonyCredentialsEnabled({ TELNYX_PER_USER_CREDENTIALS: "true" }, USER_A), true);
  const env = { TELNYX_PER_USER_CREDENTIALS: "true", TELNYX_PER_USER_CREDENTIALS_USER_IDS: USER_A };
  assert.equal(isPerUserTelephonyCredentialsEnabled(env, USER_A), true);
  assert.equal(isPerUserTelephonyCredentialsEnabled(env, USER_B), false);
  assert.equal(getWebRtcCredentialConnectionId({ TELNYX_CONNECTION_ID: "x" }), "x");
});

test("sip uri builder only accepts gencred usernames", () => {
  assert.equal(buildOwnerTelephonySipUri("gencredAbc123"), "sip:gencredAbc123@sip.telnyx.com");
  assert.equal(buildOwnerTelephonySipUri("UBumair"), null);
  assert.equal(buildOwnerTelephonySipUri("gencred@evil"), null);
});

function recordingProvider() {
  const calls = [];
  return {
    calls,
    async transfer(ccid, body) { calls.push(["transfer", ccid, body]); return { data: {} }; },
    async answer(ccid) { calls.push(["answer", ccid]); return { data: {} }; },
    async hangup(ccid) { calls.push(["hangup", ccid]); return { data: {} }; },
  };
}

// DID -> owner table; each owner has own credential
const DIDS = { "+15550000001": USER_A, "+15550000002": USER_B };
const CREDS = { [USER_A]: "gencredAAA", [USER_B]: "gencredBBB" };
async function fakeResolve({ rawCalledNumber }) {
  const owner = DIDS[rawCalledNumber];
  if (!owner) return { ok: false, reason: "no_owner" };
  return {
    ok: true,
    userId: owner,
    ownedNumber: { phoneNumber: rawCalledNumber, userId: owner },
    sipUsername: CREDS[owner],
    sipUri: buildOwnerTelephonySipUri(CREDS[owner]),
  };
}

test("inbound to user B's DID is transferred ONLY to user B's credential (never A)", async () => {
  const provider = recordingProvider();
  const r = await deliverInboundToOwnerCredential({
    payload: { call_control_id: "cc-1", to: "+15550000002", from: "+12125551234" },
    deps: { provider, resolveDestination: fakeResolve },
    env: { TELNYX_API_KEY: "x" },
  });
  assert.equal(r.ok, true);
  assert.equal(provider.calls.length, 1);
  const [, ccid, body] = provider.calls[0];
  assert.equal(ccid, "cc-1");
  assert.equal(body.to, "sip:gencredBBB@sip.telnyx.com");
  assert.notEqual(body.to, "sip:gencredAAA@sip.telnyx.com");
  assert.equal(body.from, "+12125551234");
  assert.deepEqual(body.custom_headers, [{ name: INBOUND_CALLED_NUMBER_HEADER, value: "+15550000002" }]);
  assert.equal(decodeInboundClientState(body.client_state).userId, USER_B);
});

test("inbound to user A's DID goes only to A", async () => {
  const provider = recordingProvider();
  await deliverInboundToOwnerCredential({
    payload: { call_control_id: "cc-2", to: "+15550000001", from: "+12125551234" },
    deps: { provider, resolveDestination: fakeResolve },
    env: { TELNYX_API_KEY: "x" },
  });
  assert.equal(provider.calls[0][2].to, "sip:gencredAAA@sip.telnyx.com");
});

test("unowned DID is hung up, never delivered anywhere", async () => {
  const provider = recordingProvider();
  const r = await deliverInboundToOwnerCredential({
    payload: { call_control_id: "cc-3", to: "+15559999999", from: "+12125551234" },
    deps: { provider, resolveDestination: fakeResolve },
    env: { TELNYX_API_KEY: "x" },
  });
  assert.equal(r.ok, false);
  assert.deepEqual(provider.calls.map((c) => c[0]), ["hangup"]);
});

test("transfer 422 falls back to answer+transfer to same owner", async () => {
  const calls = [];
  let first = true;
  const provider = {
    async transfer(ccid, body) {
      calls.push(["transfer", body.to]);
      if (first) { first = false; const e = new Error("422"); e.response = { status: 422 }; throw e; }
    },
    async answer() { calls.push(["answer"]); },
    async hangup() { calls.push(["hangup"]); },
  };
  const r = await deliverInboundToOwnerCredential({
    payload: { call_control_id: "cc-4", to: "+15550000001", from: "+1212" },
    deps: { provider, resolveDestination: fakeResolve },
    env: { TELNYX_API_KEY: "x" },
  });
  assert.equal(r.ok, true);
  assert.deepEqual(calls, [["transfer", "sip:gencredAAA@sip.telnyx.com"], ["answer"], ["transfer", "sip:gencredAAA@sip.telnyx.com"]]);
});

test("per-user inbound connection detection", () => {
  const env = { TELNYX_INBOUND_CALL_CONTROL_APP_ID: "2862455648522602235" };
  assert.equal(isPerUserInboundConnection("2862455648522602235", env), true);
  assert.equal(isPerUserInboundConnection("2879954700558402724", env), false);
  assert.equal(isPerUserInboundConnection(null, env), false);
});

test("inbound call-record upsert never sets the same path in $set and $setOnInsert", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../src/routes/webhooks/telnyxVoice.js", import.meta.url), "utf8");
  const fn = src.slice(src.indexOf("async function handleInboundCall"), src.indexOf("function logCallEvent"));
  const blocks = [...fn.matchAll(/\$setOnInsert:\s*\{([\s\S]*?)\},\s*\$set:\s*\{([\s\S]*?)\}/g)];
  assert.ok(blocks.length >= 2);
  for (const [, ins, set] of blocks) {
    const keys = (b) => new Set([...b.matchAll(/^\s*([A-Za-z_]+):/gm)].map((m) => m[1]));
    const a = keys(ins), b = keys(set);
    for (const k of a) assert.ok(!b.has(k), `path ${k} in both $setOnInsert and $set`);
  }
});

test("telnyxVoice imports recordUserTelecomSignal (answered/hangup must not throw ReferenceError)", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../src/routes/webhooks/telnyxVoice.js", import.meta.url), "utf8");
  assert.match(src, /import\s*\{\s*recordUserTelecomSignal\s*\}\s*from\s*"\.\.\/\.\.\/services\/hotUserIsolationService\.js"/);
});

test("inbound destination lookups run concurrently and still enforce owner rules", async () => {
  const { resolveInboundDeliveryDestination } = await import("../src/services/inboundDeliveryDestination.js");
  let inFlight = 0;
  let maxInFlight = 0;
  const slow = (v) => async () => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 20));
    inFlight -= 1;
    return v;
  };
  const uid = "695fb4573925f8cf08a60ff2";
  const res = await resolveInboundDeliveryDestination({
    rawCalledNumber: "+18334932923",
    resolvedUserId: uid,
    ownedNumber: { userId: uid, phoneNumber: "+18334932923" },
    ownershipAlreadyResolved: true,
    deps: {
      findUser: slow({ _id: uid, status: "active" }),
      loadSubscription: slow({ isCallEnabled: true }),
      checkInboundVoiceAllowed: async () => ({ fairUse: false }),
      findCredential: slow({ userId: uid, status: "ready", telnyxCredentialId: "c1", sipUsername: "gencredABC123" }),
    },
  });
  assert.equal(res.ok, true);
  assert.equal(maxInFlight, 3);
  const bad = await resolveInboundDeliveryDestination({
    rawCalledNumber: "+18334932923",
    resolvedUserId: uid,
    ownedNumber: { userId: uid, phoneNumber: "+18334932923" },
    ownershipAlreadyResolved: true,
    deps: {
      findUser: slow({ _id: uid, status: "suspended" }),
      loadSubscription: slow(null),
      checkInboundVoiceAllowed: async () => ({ fairUse: false }),
      findCredential: slow({ userId: uid, status: "ready", telnyxCredentialId: "c1", sipUsername: "gencredABC123" }),
    },
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, "owner_ineligible");
});

test("call.answered persists callAnsweredAt even if ANSWERED transition is rejected, and never dereferences a null row", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../src/routes/webhooks/telnyxVoice.js", import.meta.url), "utf8");
  assert.match(src, /answeredRes\.ok && answeredRes\.call/);
  assert.match(src, /\{ _id: call\._id, callAnsweredAt: null \}/);
  assert.match(src, /if \(!fresh\) fresh = call;/);
});
