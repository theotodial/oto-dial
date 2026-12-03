/**
 * M8.2: inbound SMS ownership consistency, lease claim recovery, persistence idempotency.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

import {
  normalizeInboundNumberStrict,
  resolveInboundOwner,
} from "../src/utils/inboundOwnership.js";
import { normalizeThreadPhone } from "../src/utils/smsThreadKey.js";
import {
  inboundSmsMatchesDuplicateIdentity,
  isMongoDuplicateKeyError,
  processInboundSms,
} from "../src/services/smsInboundProcessor.js";
import {
  resolveSmsWebhookClaimResponse,
  isPermanentSmsDropReason,
  SMS_TENANT_COLLISION_CLAIM,
} from "../src/routes/webhooks/telnyxSms.js";
import {
  classifyIndexCreateError,
  TELNYX_MESSAGE_ID_INDEX_SPEC,
} from "../src/services/smsTelnyxMessageIdIndexService.js";
import {
  isWebhookFailedRetryEligible,
  acquireWebhookEventForRedrive,
} from "../src/services/distributedWebhookDedupService.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SMS_SRC = join(__dirname, "../src/routes/webhooks/telnyxSms.js");
const PROC_SRC = join(__dirname, "../src/services/smsInboundProcessor.js");
const MODEL_SRC = join(__dirname, "../src/models/SMS.js");

test("M8.2 source: SMS webhook uses lease mode + resolveInboundOwner + complete/fail", () => {
  const src = readFileSync(SMS_SRC, "utf8");
  assert.match(src, /mode:\s*"lease"/);
  assert.match(src, /resolveInboundOwner/);
  assert.match(src, /completeWebhookEventClaim/);
  assert.match(src, /failWebhookEventClaim/);
  assert.doesNotMatch(src, /buildOwnedNumberCandidates/);
  assert.doesNotMatch(src, /Never fail webhooks/);
  assert.match(src, /sms_webhook_persist_failed/);
  assert.match(src, /status\(503\)/);
  assert.match(src, /quarantineSmsTenantCollisionClaim/);
  assert.match(src, /cross_tenant_telnyx_message_id/);
});

test("M8.2 source: SMS model uses partial unique telnyxMessageId (excludes empty/null)", () => {
  const src = readFileSync(MODEL_SRC, "utf8");
  assert.match(src, /telnyxMessageId_unique_sparse/);
  assert.match(src, /partialFilterExpression/);
  assert.match(src, /telnyxMessageId:\s*\{\s*\$type:\s*"string",\s*\$gt:\s*""\s*\}/);
  // The provider-id index must not use plain sparse (null/"" would still collide).
  const idxBlock = src.slice(src.indexOf("telnyxMessageId_unique_sparse") - 200);
  assert.doesNotMatch(idxBlock.slice(0, 400), /sparse:\s*true/);
});

test("M8.2 source: processInboundSms handles duplicate-key races", () => {
  const src = readFileSync(PROC_SRC, "utf8");
  assert.match(src, /inboundSmsMatchesDuplicateIdentity/);
  assert.match(src, /tenantCollision/);
  assert.match(src, /isMongoDuplicateKeyError/);
});

test("M8.2 normalization: voice strict and SMS must agree on US 10-digit", () => {
  const raw = "5551234567";
  const strict = normalizeInboundNumberStrict(raw);
  assert.equal(strict, "+15551234567");
  // Legacy thread helper alone is NOT authoritative for ownership (missing +1).
  assert.equal(normalizeThreadPhone(raw), "+5551234567");
  assert.notEqual(normalizeThreadPhone(raw), strict);
});

test("M8.2 normalization: +1 E.164 stable across helpers", () => {
  const raw = "+15551234567";
  assert.equal(normalizeInboundNumberStrict(raw), raw);
  assert.equal(normalizeThreadPhone(raw), raw);
});

test("M8.2 ownership: no_match / ambiguous fail closed via shared resolver", async (t) => {
  const PhoneNumber = (await import("../src/models/PhoneNumber.js")).default;
  const IsolationSecurityAlert = (await import("../src/models/IsolationSecurityAlert.js"))
    .default;
  const alertRestore = mock.method(
    IsolationSecurityAlert,
    "findOneAndUpdate",
    async () => ({})
  );
  t.after(() => alertRestore.mock.restore());

  const restoreFind = mock.method(PhoneNumber, "find", () => ({
    select() {
      return {
        limit() {
          return {
            lean: async () => [],
          };
        },
      };
    },
  }));
  try {
    const none = await resolveInboundOwner({
      rawCalledNumber: "+15550001111",
      telnyxEventId: "evt-none",
    });
    assert.equal(none.ok, false);
    assert.equal(none.reason, "no_match");
  } finally {
    restoreFind.mock.restore();
  }

  const restoreAmb = mock.method(PhoneNumber, "find", () => ({
    select() {
      return {
        limit() {
          return {
            lean: async () => [
              { _id: new mongoose.Types.ObjectId(), userId: new mongoose.Types.ObjectId(), phoneNumber: "+15550001111" },
              { _id: new mongoose.Types.ObjectId(), userId: new mongoose.Types.ObjectId(), phoneNumber: "+15550001111" },
            ],
          };
        },
      };
    },
  }));
  try {
    const amb = await resolveInboundOwner({
      rawCalledNumber: "+15550001111",
      telnyxEventId: "evt-amb",
    });
    assert.equal(amb.ok, false);
    assert.equal(amb.reason, "ambiguous_match");
  } finally {
    restoreAmb.mock.restore();
  }
});

test("M8.2 ownership: untrusted userId in payload is irrelevant to resolver API", async () => {
  const PhoneNumber = (await import("../src/models/PhoneNumber.js")).default;
  const owner = new mongoose.Types.ObjectId();
  const restore = mock.method(PhoneNumber, "find", () => ({
    select() {
      return {
        limit() {
          return {
            lean: async () => [
              {
                _id: new mongoose.Types.ObjectId(),
                userId: owner,
                phoneNumber: "+15551234567",
              },
            ],
          };
        },
      };
    },
  }));
  try {
    const r = await resolveInboundOwner({
      rawCalledNumber: "+15551234567",
      // Hostile fields are not part of the resolver contract:
      userId: "attacker",
      tenantId: "evil",
    });
    assert.equal(r.ok, true);
    assert.equal(r.resolvedUserId, String(owner));
    assert.notEqual(r.resolvedUserId, "attacker");
  } finally {
    restore.mock.restore();
  }
});

test("M8.2 claim response mapping", () => {
  assert.equal(resolveSmsWebhookClaimResponse({ accepted: true }), null);
  assert.deepEqual(resolveSmsWebhookClaimResponse({ reason: "completed", status: "completed" }), {
    status: 200,
    body: { received: true, duplicate: true },
  });
  assert.equal(
    resolveSmsWebhookClaimResponse({ reason: "processing", status: "processing" }).status,
    503
  );
  assert.equal(isPermanentSmsDropReason("ambiguous_match"), true);
  assert.equal(isPermanentSmsDropReason("persist_failed"), false);
});

test("M8.2 inboundSmsMatchesDuplicateIdentity tenant fence", () => {
  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const existing = {
    telnyxMessageId: "msg-1",
    direction: "inbound",
    user: userA,
  };
  assert.equal(
    inboundSmsMatchesDuplicateIdentity(existing, {
      telnyxMessageId: "msg-1",
      userId: userA,
    }),
    true
  );
  assert.equal(
    inboundSmsMatchesDuplicateIdentity(existing, {
      telnyxMessageId: "msg-1",
      userId: userB,
    }),
    false
  );
  assert.equal(
    inboundSmsMatchesDuplicateIdentity(
      { ...existing, direction: "outbound" },
      { telnyxMessageId: "msg-1", userId: userA }
    ),
    false
  );
  assert.equal(isMongoDuplicateKeyError({ code: 11000 }), true);
  assert.equal(isMongoDuplicateKeyError({ code: 1 }), false);
});

test("M8.2 processInboundSms: duplicate-key same tenant is idempotent", async (t) => {
  const SMS = (await import("../src/models/SMS.js")).default;
  const userA = new mongoose.Types.ObjectId();
  const smsId = new mongoose.Types.ObjectId();
  const restore = [];
  restore.push(
    mock.method(SMS, "create", async () => {
      const err = new Error("E11000 duplicate");
      err.code = 11000;
      throw err;
    })
  );
  restore.push(
    mock.method(SMS, "findOne", () => ({
      lean: async () => ({
        _id: smsId,
        user: userA,
        direction: "inbound",
        telnyxMessageId: "telnyx-msg-1",
        body: "hi",
      }),
    }))
  );
  t.after(() => restore.forEach((m) => m.mock.restore()));

  const result = await processInboundSms({
    userId: userA,
    toNumber: "+15551234567",
    fromNumber: "+15559876543",
    ownedNumber: "+15551234567",
    externalNumber: "+15559876543",
    messageText: "hi",
    telnyxId: "telnyx-msg-1",
  });
  assert.equal(result.duplicate, true);
  assert.equal(result.tenantCollision, undefined);
  assert.equal(String(result.sms._id), String(smsId));
  assert.equal(result.sms.__inboundDuplicate, true);
});

test("M8.2 processInboundSms: duplicate-key cross-tenant fails closed", async (t) => {
  const SMS = (await import("../src/models/SMS.js")).default;
  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const restore = [];
  restore.push(
    mock.method(SMS, "create", async () => {
      const err = new Error("E11000 duplicate");
      err.code = 11000;
      throw err;
    })
  );
  restore.push(
    mock.method(SMS, "findOne", () => ({
      lean: async () => ({
        _id: new mongoose.Types.ObjectId(),
        user: userB,
        direction: "inbound",
        telnyxMessageId: "telnyx-msg-x",
      }),
    }))
  );
  t.after(() => restore.forEach((m) => m.mock.restore()));

  const result = await processInboundSms({
    userId: userA,
    toNumber: "+15551234567",
    fromNumber: "+15559876543",
    messageText: "hi",
    telnyxId: "telnyx-msg-x",
  });
  assert.equal(result.tenantCollision, true);
  assert.equal(result.sms, null);
});

test("M8.2 processInboundSms: missing telnyx id does not use unique collision path", async (t) => {
  const SMS = (await import("../src/models/SMS.js")).default;
  const created = [];
  const restore = mock.method(SMS, "create", async (doc) => {
    created.push(doc);
    return {
      _id: new mongoose.Types.ObjectId(),
      ...doc,
    };
  });
  const updateRestore = mock.method(SMS, "updateOne", async () => ({ acknowledged: true }));
  t.after(() => {
    restore.mock.restore();
    updateRestore.mock.restore();
  });

  // No provider id → no unique-key collision path; inserts stay independent.
  // userId omitted so billing/socket side effects are skipped in unit scope.
  await processInboundSms({
    userId: null,
    toNumber: "+15551234567",
    fromNumber: "+15551110001",
    messageText: "a",
    telnyxId: null,
  });
  await processInboundSms({
    userId: null,
    toNumber: "+15551234567",
    fromNumber: "+15551110002",
    messageText: "b",
    telnyxId: null,
  });
  assert.equal(created.length, 2);
  assert.equal(created[0].telnyxMessageId, undefined);
  assert.equal(created[1].telnyxMessageId, undefined);
});

test("M8.2 index preflight reports duplicates without deleting", async () => {
  const { findDuplicateTelnyxMessageIds, ensureTelnyxMessageIdUniqueIndex } =
    await import("../src/services/smsTelnyxMessageIdIndexService.js");
  const SMS = (await import("../src/models/SMS.js")).default;
  const restoreAgg = mock.method(SMS, "aggregate", async () => [
    {
      _id: "dup-msg",
      count: 2,
      users: [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()],
      ids: [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()],
    },
  ]);
  try {
    const dups = await findDuplicateTelnyxMessageIds(5);
    assert.equal(dups.length, 1);
    assert.equal(dups[0].telnyxMessageId, "dup-msg");
    const ensured = await ensureTelnyxMessageIdUniqueIndex();
    assert.equal(ensured.ok, false);
    assert.equal(ensured.reason, "legacy_duplicate_telnyx_message_ids");
  } finally {
    restoreAgg.mock.restore();
  }
});

test("M8.2 collision claim: HTTP 200 quarantine is failed+needs_review (not auto-retryable)", () => {
  assert.equal(SMS_TENANT_COLLISION_CLAIM.httpStatus, 200);
  assert.equal(SMS_TENANT_COLLISION_CLAIM.dropped, true);
  assert.equal(SMS_TENANT_COLLISION_CLAIM.claimStatus, "failed");
  assert.equal(SMS_TENANT_COLLISION_CLAIM.retryable, false);
  assert.equal(SMS_TENANT_COLLISION_CLAIM.requiresOperatorReview, true);
  assert.equal(
    SMS_TENANT_COLLISION_CLAIM.externalSideEffectRisk,
    "cross_tenant_telnyx_message_id"
  );

  const quarantineDoc = {
    status: "failed",
    requiresOperatorReview: true,
    retryable: false,
    lastError: SMS_TENANT_COLLISION_CLAIM.reason,
    externalSideEffectRisk: SMS_TENANT_COLLISION_CLAIM.externalSideEffectRisk,
  };
  assert.equal(isWebhookFailedRetryEligible(quarantineDoc), false);

  // Replays of needs_review map to HTTP 200 (Telnyx must not storm).
  const replay = resolveSmsWebhookClaimResponse({
    accepted: false,
    reason: "needs_review",
    requiresOperatorReview: true,
    status: "failed",
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.needsReview, true);
});

test("M8.2 collision: recovery worker cannot redrive without side-effect acknowledgement", async (t) => {
  const ProcessedWebhookEvent = (
    await import("../src/models/ProcessedWebhookEvent.js")
  ).default;
  const restore = mock.method(ProcessedWebhookEvent, "findOne", () => ({
    lean: async () => ({
      provider: "telnyx:sms",
      eventId: "evt-collision-1",
      status: "failed",
      requiresOperatorReview: true,
      retryable: false,
      externalSideEffectRisk: "cross_tenant_telnyx_message_id",
      lastError: "inbound_sms_telnyx_id_tenant_collision",
      payloadHash: "abc",
      attemptCount: 1,
    }),
  }));
  t.after(() => restore.mock.restore());

  const blocked = await acquireWebhookEventForRedrive({
    provider: "telnyx:sms",
    eventId: "evt-collision-1",
    acknowledgeSideEffects: false,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, "requires_side_effect_acknowledgement");
  assert.equal(blocked.requiresOperatorReview, true);
});

test("M8.2 empty/whitespace provider ids are not persisted as index keys", async (t) => {
  const SMS = (await import("../src/models/SMS.js")).default;
  const created = [];
  const restore = mock.method(SMS, "create", async (doc) => {
    created.push(doc);
    return { _id: new mongoose.Types.ObjectId(), ...doc };
  });
  const updateRestore = mock.method(SMS, "updateOne", async () => ({ acknowledged: true }));
  t.after(() => {
    restore.mock.restore();
    updateRestore.mock.restore();
  });

  await processInboundSms({
    userId: null,
    toNumber: "+15551234567",
    fromNumber: "+15551110001",
    messageText: "x",
    telnyxId: "   ",
  });
  await processInboundSms({
    userId: null,
    toNumber: "+15551234567",
    fromNumber: "+15551110002",
    messageText: "y",
    telnyxId: "",
  });
  assert.equal(created[0].telnyxMessageId, undefined);
  assert.equal(created[1].telnyxMessageId, undefined);
});

test("M8.2 index spec excludes null/empty; conflicts are not silent success", () => {
  assert.equal(TELNYX_MESSAGE_ID_INDEX_SPEC.options.unique, true);
  assert.deepEqual(TELNYX_MESSAGE_ID_INDEX_SPEC.options.partialFilterExpression, {
    telnyxMessageId: { $type: "string", $gt: "" },
  });
  assert.equal("sparse" in TELNYX_MESSAGE_ID_INDEX_SPEC.options, false);

  assert.equal(
    classifyIndexCreateError("Index already exists").ok,
    true
  );
  assert.equal(
    classifyIndexCreateError("IndexOptionsConflict").ok,
    false
  );
  assert.equal(
    classifyIndexCreateError("IndexOptionsConflict").reason,
    "index_definition_conflict"
  );
  assert.equal(
    classifyIndexCreateError("E11000 duplicate key error").reason,
    "legacy_duplicate_telnyx_message_ids"
  );
});

test("M8.2 ensure surfaces create failure accurately when preflight clean", async (t) => {
  const { ensureTelnyxMessageIdUniqueIndex } = await import(
    "../src/services/smsTelnyxMessageIdIndexService.js"
  );
  const SMS = (await import("../src/models/SMS.js")).default;
  const restoreAgg = mock.method(SMS, "aggregate", async () => []);
  const restoreCreate = mock.method(SMS.collection, "createIndex", async () => {
    const err = new Error("IndexOptionsConflict: existing index differs");
    throw err;
  });
  t.after(() => {
    restoreAgg.mock.restore();
    restoreCreate.mock.restore();
  });
  const result = await ensureTelnyxMessageIdUniqueIndex();
  assert.equal(result.ok, false);
  assert.equal(result.reason, "index_definition_conflict");
});
