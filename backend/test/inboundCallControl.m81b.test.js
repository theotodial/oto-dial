/**
 * M8.1-B: server-controlled inbound Call Control delivery (mocked provider; no live Telnyx).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

import {
  buildOwnerTelephonySipUri,
  resolveInboundDeliveryDestination,
} from "../src/services/inboundDeliveryDestination.js";
import {
  claimInboundDelivery,
  deliverInboundCallToOwner,
  encodeInboundDeliveryClientState,
  isInboundCallControlDeliveryEnabled,
  parseInboundDeliveryClientState,
} from "../src/services/inboundCallControlDeliveryService.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const VOICE_SRC = join(__dirname, "../src/routes/webhooks/telnyxVoice.js");
const CTX_SRC = join(__dirname, "../../frontend/src/context/CallContext.jsx");
const FE_OWN = join(__dirname, "../../frontend/src/utils/inboundOwnership.js");

test("M8.1-B source: handleInboundCall wires deliverInboundCallToOwner; no shared SIP fallback", () => {
  const src = readFileSync(VOICE_SRC, "utf8");
  assert.match(src, /deliverInboundCallToOwner/);
  assert.match(src, /isInboundCallControlDeliveryEnabled/);
  assert.match(src, /delivery_disabled/);
  assert.doesNotMatch(src, /TELNYX_SIP_PASSWORD/);
});

test("M8.1-B source: frontend accepts own telephony sipUsername for transferred INVITEs", () => {
  const fe = readFileSync(FE_OWN, "utf8");
  const ctx = readFileSync(CTX_SRC, "utf8");
  assert.match(fe, /ownSipUsername/);
  assert.match(fe, /telephony_sip_username/);
  assert.match(ctx, /ownSipUsername:\s*credsSnapshot\?\.sipUsername/);
});

test("M8.1-B buildOwnerTelephonySipUri: gencred only; rejects shared-looking values", () => {
  assert.equal(
    buildOwnerTelephonySipUri("gencredABC123"),
    "sip:gencredABC123@sip.telnyx.com"
  );
  assert.equal(buildOwnerTelephonySipUri("UBumair"), null);
  assert.equal(buildOwnerTelephonySipUri("sip:evil@x"), null);
  assert.equal(buildOwnerTelephonySipUri(""), null);
});

test("M8.1-B client_state round-trip", () => {
  const enc = encodeInboundDeliveryClientState({
    callId: "507f1f77bcf86cd799439011",
    userId: "507f1f77bcf86cd799439022",
  });
  const parsed = parseInboundDeliveryClientState(enc);
  assert.equal(parsed.callId, "507f1f77bcf86cd799439011");
  assert.equal(parsed.userId, "507f1f77bcf86cd799439022");
});

test("M8.1-D11 delivery flag fail-closed; only canonical true enables", () => {
  assert.equal(isInboundCallControlDeliveryEnabled({}), false);
  assert.equal(
    isInboundCallControlDeliveryEnabled({
      TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "false",
    }),
    false
  );
  assert.equal(
    isInboundCallControlDeliveryEnabled({
      TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
    }),
    true
  );
  assert.equal(
    isInboundCallControlDeliveryEnabled({
      TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "yes",
    }),
    false
  );
});

test("M8.1-B resolveInboundDeliveryDestination: exclusive owner credential routing", async () => {
  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const numberId = new mongoose.Types.ObjectId();

  const dest = await resolveInboundDeliveryDestination({
    rawCalledNumber: "+15551234567",
    resolvedUserId: String(userA),
    ownedNumber: { _id: numberId, userId: userA, phoneNumber: "+15551234567" },
    ownershipAlreadyResolved: true,
    deps: {
      findUser: async () => ({ _id: userA, status: "active" }),
      loadSubscription: async () => ({ isCallEnabled: true }),
      findCredential: async (id) =>
        String(id) === String(userA)
          ? {
              userId: userA,
              status: "ready",
              telnyxCredentialId: "cred-A",
              sipUsername: "gencredUserA",
              connectionId: "conn-1",
            }
          : null,
    },
  });
  assert.equal(dest.ok, true);
  assert.equal(dest.userId, String(userA));
  assert.equal(dest.sipUri, "sip:gencredUserA@sip.telnyx.com");
  assert.notEqual(dest.sipUsername, "gencredUserB");
  assert.notEqual(String(userA), String(userB));
});

test("M8.1-B resolveInboundDeliveryDestination: missing/revoked credential fails closed", async () => {
  const userA = new mongoose.Types.ObjectId();
  const dest = await resolveInboundDeliveryDestination({
    rawCalledNumber: "+15550001111",
    resolvedUserId: String(userA),
    ownedNumber: { _id: new mongoose.Types.ObjectId(), userId: userA },
    ownershipAlreadyResolved: true,
    deps: {
      findUser: async () => ({ _id: userA, status: "active" }),
      loadSubscription: async () => ({ isCallEnabled: true }),
      findCredential: async () => ({
        userId: userA,
        status: "revoked",
        telnyxCredentialId: "x",
        sipUsername: "gencredX",
      }),
    },
  });
  assert.equal(dest.ok, false);
  assert.equal(dest.reason, "credential_revoked");
});

test("M8.1-B deliverInboundCallToOwner: answer+transfer to A only; never shared SIP", async (t) => {
  const callId = new mongoose.Types.ObjectId();
  const userA = new mongoose.Types.ObjectId();
  const Call = (await import("../src/models/Call.js")).default;

  const answered = [];
  const transferred = [];
  const hangups = [];

  const provider = {
    async answer(id, body) {
      answered.push({ id, body });
    },
    async transfer(id, body) {
      transferred.push({ id, body });
    },
    async hangup(id) {
      hangups.push(id);
    },
  };

  const restore = [];
  restore.push(
    mock.method(Call, "findById", () => ({
      select() {
        return {
          lean: async () => ({ _id: callId, user: userA, status: "ringing" }),
        };
      },
    }))
  );
  restore.push(
    mock.method(Call, "findOneAndUpdate", async () => ({
      _id: callId,
      user: userA,
      inboundDeliveryAttempted: true,
      inboundDeliveryStatus: "pending",
    }))
  );
  restore.push(mock.method(Call, "updateOne", async () => ({ acknowledged: true })));

  t.after(() => restore.forEach((m) => m.mock.restore()));

  const result = await deliverInboundCallToOwner({
    callId: String(callId),
    inboundCallControlId: "cc-inbound-1",
    rawCalledNumber: "+15551234567",
    fromNumber: "+15559876543",
    resolvedUserId: String(userA),
    ownedNumber: { userId: userA },
    ownershipAlreadyResolved: true,
    env: { TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true" },
    provider,
    resolveDestination: async () => ({
      ok: true,
      userId: String(userA),
      sipUsername: "gencredUserA",
      sipUri: "sip:gencredUserA@sip.telnyx.com",
      telnyxCredentialId: "cred-A",
      ownedNumber: { userId: userA },
    }),
  });

  assert.equal(result.ok, true);
  assert.equal(answered.length, 1);
  assert.equal(transferred.length, 1);
  assert.equal(transferred[0].body.to, "sip:gencredUserA@sip.telnyx.com");
  assert.equal(hangups.length, 0);
  assert.doesNotMatch(transferred[0].body.to, /UBumair|shared/i);
});

test("M8.1-B claimInboundDelivery is single-winner", async (t) => {
  const callId = new mongoose.Types.ObjectId();
  const Call = (await import("../src/models/Call.js")).default;
  let claims = 0;
  const restore = mock.method(Call, "findOneAndUpdate", async () => {
    claims += 1;
    if (claims === 1) {
      return { _id: callId, inboundDeliveryAttempted: true };
    }
    return null;
  });
  const findRestore = mock.method(Call, "findById", () => ({
    select() {
      return {
        lean: async () => ({
          inboundDeliveryAttempted: true,
          inboundDeliveryStatus: "pending",
        }),
      };
    },
  }));
  t.after(() => {
    restore.mock.restore();
    findRestore.mock.restore();
  });

  const a = await claimInboundDelivery(callId);
  const b = await claimInboundDelivery(callId);
  assert.equal(a.ok, true);
  assert.equal(b.ok, false);
  // Incomplete prior claim (pending) is recoverable, not a silent already_claimed.
  assert.equal(b.reason, "claim_incomplete");
  assert.equal(b.status, "pending");
});

test("M8.1-B claimInboundDelivery: transferred is terminal already_claimed", async (t) => {
  const callId = new mongoose.Types.ObjectId();
  const Call = (await import("../src/models/Call.js")).default;
  const restore = mock.method(Call, "findOneAndUpdate", async () => null);
  const findRestore = mock.method(Call, "findById", () => ({
    select() {
      return {
        lean: async () => ({
          inboundDeliveryAttempted: true,
          inboundDeliveryStatus: "transferred",
        }),
      };
    },
  }));
  t.after(() => {
    restore.mock.restore();
    findRestore.mock.restore();
  });
  const r = await claimInboundDelivery(callId);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "already_claimed");
  assert.equal(r.status, "transferred");
});

test("M8.1-B ownership_inconsistent fails closed", async () => {
  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const dest = await resolveInboundDeliveryDestination({
    rawCalledNumber: "+15551234567",
    resolvedUserId: String(userA),
    ownedNumber: { _id: new mongoose.Types.ObjectId(), userId: userB },
    ownershipAlreadyResolved: true,
    deps: {
      findUser: async () => ({ _id: userA, status: "active" }),
      loadSubscription: async () => ({ isCallEnabled: true }),
      findCredential: async () => null,
    },
  });
  assert.equal(dest.ok, false);
  assert.equal(dest.reason, "ownership_inconsistent");
});

test("M8.1-B shared TELNYX_SIP_USERNAME never selected", async () => {
  const userA = new mongoose.Types.ObjectId();
  const prev = process.env.TELNYX_SIP_USERNAME;
  process.env.TELNYX_SIP_USERNAME = "gencredSharedLegacy";
  try {
    const dest = await resolveInboundDeliveryDestination({
      rawCalledNumber: "+15551234567",
      resolvedUserId: String(userA),
      ownedNumber: { _id: new mongoose.Types.ObjectId(), userId: userA },
      ownershipAlreadyResolved: true,
      deps: {
        findUser: async () => ({ _id: userA, status: "active" }),
        loadSubscription: async () => ({ isCallEnabled: true }),
        findCredential: async () => ({
          userId: userA,
          status: "ready",
          telnyxCredentialId: "cred-shared",
          sipUsername: "gencredSharedLegacy",
        }),
      },
    });
    assert.equal(dest.ok, false);
    assert.equal(dest.reason, "shared_sip_destination_forbidden");
  } finally {
    if (prev === undefined) delete process.env.TELNYX_SIP_USERNAME;
    else process.env.TELNYX_SIP_USERNAME = prev;
  }
});

test("M8.1-B credential_owner_mismatch fails closed", async () => {
  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const dest = await resolveInboundDeliveryDestination({
    rawCalledNumber: "+15551234567",
    resolvedUserId: String(userA),
    ownedNumber: { _id: new mongoose.Types.ObjectId(), userId: userA },
    ownershipAlreadyResolved: true,
    deps: {
      findUser: async () => ({ _id: userA, status: "active" }),
      loadSubscription: async () => ({ isCallEnabled: true }),
      findCredential: async () => ({
        userId: userB,
        status: "ready",
        telnyxCredentialId: "cred-B",
        sipUsername: "gencredUserB",
      }),
    },
  });
  assert.equal(dest.ok, false);
  assert.equal(dest.reason, "credential_owner_mismatch");
});

test("M8.1-B A/B isolation: B number never resolves to A credential", async () => {
  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const destB = await resolveInboundDeliveryDestination({
    rawCalledNumber: "+1555BBB0000",
    resolvedUserId: String(userB),
    ownedNumber: { _id: new mongoose.Types.ObjectId(), userId: userB },
    ownershipAlreadyResolved: true,
    deps: {
      findUser: async (id) =>
        String(id) === String(userB)
          ? { _id: userB, status: "active" }
          : null,
      loadSubscription: async () => ({ isCallEnabled: true }),
      findCredential: async (id) => {
        if (String(id) === String(userA)) {
          return {
            userId: userA,
            status: "ready",
            telnyxCredentialId: "cred-A",
            sipUsername: "gencredUserA",
          };
        }
        if (String(id) === String(userB)) {
          return {
            userId: userB,
            status: "ready",
            telnyxCredentialId: "cred-B",
            sipUsername: "gencredUserB",
          };
        }
        return null;
      },
    },
  });
  assert.equal(destB.ok, true);
  assert.equal(destB.sipUsername, "gencredUserB");
  assert.notEqual(destB.sipUsername, "gencredUserA");
  assert.equal(destB.sipUri, "sip:gencredUserB@sip.telnyx.com");
});

test("M8.1-B client-injected destination ignored (resolveDestination authoritative)", async (t) => {
  const callId = new mongoose.Types.ObjectId();
  const userA = new mongoose.Types.ObjectId();
  const Call = (await import("../src/models/Call.js")).default;
  const transferred = [];
  const provider = {
    async answer() {},
    async transfer(id, body) {
      transferred.push({ id, body });
    },
    async hangup() {},
  };
  const restore = [];
  restore.push(
    mock.method(Call, "findById", () => ({
      select() {
        return {
          lean: async () => ({ _id: callId, user: userA, status: "ringing" }),
        };
      },
    }))
  );
  restore.push(
    mock.method(Call, "findOneAndUpdate", async () => ({
      _id: callId,
      user: userA,
      inboundDeliveryAttempted: true,
      inboundDeliveryStatus: "pending",
    }))
  );
  restore.push(mock.method(Call, "updateOne", async () => ({ acknowledged: true })));
  t.after(() => restore.forEach((m) => m.mock.restore()));

  const result = await deliverInboundCallToOwner({
    callId: String(callId),
    inboundCallControlId: "cc-1",
    rawCalledNumber: "+15551234567",
    // Hostile client-injected fields must not affect routing (not in API surface).
    sipUri: "sip:evil@attacker.example",
    destination: "sip:evil@attacker.example",
    env: { TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true" },
    provider,
    resolveDestination: async () => ({
      ok: true,
      userId: String(userA),
      sipUsername: "gencredUserA",
      sipUri: "sip:gencredUserA@sip.telnyx.com",
      telnyxCredentialId: "cred-A",
    }),
  });
  assert.equal(result.ok, true);
  assert.equal(transferred[0].body.to, "sip:gencredUserA@sip.telnyx.com");
});

test("M8.1-B claim_incomplete resumes transfer with same command_id", async (t) => {
  const callId = new mongoose.Types.ObjectId();
  const userA = new mongoose.Types.ObjectId();
  const Call = (await import("../src/models/Call.js")).default;
  const answered = [];
  const transferred = [];
  const provider = {
    async answer(id, body) {
      answered.push({ id, body });
    },
    async transfer(id, body) {
      transferred.push({ id, body });
    },
    async hangup() {},
  };
  // Claim already taken (answered staging) — resume transfer only.
  const restore = [];
  restore.push(
    mock.method(Call, "findOneAndUpdate", async () => null)
  );
  restore.push(
    mock.method(Call, "findById", () => ({
      select() {
        return {
          lean: async () => ({
            _id: callId,
            user: userA,
            status: "ringing",
            inboundDeliveryAttempted: true,
            inboundDeliveryStatus: "answered",
          }),
        };
      },
    }))
  );
  restore.push(mock.method(Call, "updateOne", async () => ({ acknowledged: true })));
  t.after(() => restore.forEach((m) => m.mock.restore()));

  const result = await deliverInboundCallToOwner({
    callId: String(callId),
    inboundCallControlId: "cc-inbound-1",
    rawCalledNumber: "+15551234567",
    env: { TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true" },
    provider,
    resolveDestination: async () => ({
      ok: true,
      userId: String(userA),
      sipUsername: "gencredUserA",
      sipUri: "sip:gencredUserA@sip.telnyx.com",
      telnyxCredentialId: "cred-A",
    }),
  });
  assert.equal(result.ok, true);
  assert.equal(answered.length, 0, "must not re-answer after staging answer recorded");
  assert.equal(transferred.length, 1);
  assert.equal(transferred[0].body.command_id, `m81b-xfer-${String(callId)}`);
});

test("M8.1-B isInboundControlLegStagingAnswer: suppress premature billing", async () => {
  const { isInboundControlLegStagingAnswer } = await import(
    "../src/services/inboundCallControlDeliveryService.js"
  );
  const call = {
    direction: "inbound",
    inboundDeliveryAttempted: true,
    inboundDeliveryStatus: "answered",
    telnyxCallControlId: "cc-primary",
  };
  assert.equal(isInboundControlLegStagingAnswer(call, "cc-primary"), true);
  assert.equal(
    isInboundControlLegStagingAnswer(
      { ...call, inboundDeliveryStatus: "transferred" },
      "cc-primary"
    ),
    true
  );
  assert.equal(
    isInboundControlLegStagingAnswer(
      { ...call, inboundDeliveryStatus: "transferred" },
      "cc-destination-leg"
    ),
    false
  );
  assert.equal(
    isInboundControlLegStagingAnswer(
      { ...call, inboundDeliveryStatus: "bridged" },
      "cc-primary"
    ),
    false
  );
  assert.equal(
    isInboundControlLegStagingAnswer(
      { direction: "outbound", inboundDeliveryAttempted: true },
      "cc-primary"
    ),
    false
  );
});

test("M8.1-B frontend ownSipUsername: gencred exact match only; reject shared", () => {
  const fe = readFileSync(FE_OWN, "utf8");
  assert.match(fe, /ownSipUsername/);
  assert.match(fe, /\^gencred\[A-Za-z0-9_-\]\+\$\/i/);
  assert.match(fe, /telephony_sip_username/);
  // Must not accept arbitrary shared SIP usernames via string equality alone.
  assert.doesNotMatch(
    fe,
    /if \(destUser && destUser === sipUser\) \{\s*return \{ ok: true/
  );
});

test("M8.1-B correlator uses m81b client_state; tenant mismatch fails closed", async (t) => {
  const Call = (await import("../src/models/Call.js")).default;
  const { findCallForTelnyxEvent } = await import(
    "../src/utils/telnyxWebhookCallResolver.js"
  );
  const { encodeInboundDeliveryClientState } = await import(
    "../src/services/inboundCallControlDeliveryService.js"
  );
  const callId = new mongoose.Types.ObjectId();
  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();

  const restore = mock.method(Call, "findById", async (id) => {
    if (String(id) === String(callId)) {
      return { _id: callId, user: userA, direction: "inbound" };
    }
    return null;
  });
  t.after(() => restore.mock.restore());

  const good = await findCallForTelnyxEvent({
    callControlId: "leg-new",
    callPayload: {
      client_state: encodeInboundDeliveryClientState({
        callId,
        userId: userA,
      }),
    },
  });
  assert.equal(String(good._id), String(callId));

  const bad = await findCallForTelnyxEvent({
    callControlId: "leg-new",
    callPayload: {
      client_state: encodeInboundDeliveryClientState({
        callId,
        userId: userB,
      }),
    },
  });
  assert.equal(bad, null);
});

test("M8.1-B source: staging answer gate wired in telnyxVoice", () => {
  const src = readFileSync(VOICE_SRC, "utf8");
  assert.match(src, /isInboundControlLegStagingAnswer/);
  assert.match(src, /control_leg_staging_answer_ignored/);
});
