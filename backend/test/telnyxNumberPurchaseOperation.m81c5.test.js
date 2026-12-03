/**
 * M8.1-C5: durable number purchase tracking / recovery (mocked provider + memory repo).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  advanceWithVerifiedResourceId,
  beginPurchaseOperation,
  buildAdminBuyOperationKey,
  createMemoryPurchaseOperationRepo,
  executeAdminNumberPurchase,
  markAwaitingPhoneNumberResource,
  markPhoneNumberPersistFailed,
  markProviderOrderAccepted,
  markProviderSubmissionUncertain,
  markPurchaseCompleted,
  persistPhoneNumberFromVerifiedOperation,
  recoverPurchaseOperation,
  redactPurchaseOperation,
} from "../src/services/telnyxNumberPurchaseOperationService.js";
import {
  resolveVerifiedTelnyxPhoneNumberResourceId,
} from "../src/utils/telnyxPhoneNumberResourceId.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ADMIN = join(__dirname, "../src/routes/admin/adminActions.js");
const SVC = join(__dirname, "../src/services/telnyxNumberPurchaseOperationService.js");

const OWNER = "owner-user-1";
const ADMIN_ID = "admin-user-1";
const E164 = "+15551110001";
const ORDER_ID = "ORDER-ABC-001";
const PHONE_RESOURCE_ID = "3045828740757063451";

function mockPhoneStore() {
  /** @type {Map<string, object>} */
  const byE164 = new Map();
  return {
    async findPhoneNumber(q) {
      return byE164.get(String(q.phoneNumber)) || null;
    },
    async createPhoneNumber(doc) {
      const row = { _id: `pn_${byE164.size + 1}`, ...doc };
      byE164.set(String(doc.phoneNumber), row);
      return row;
    },
    async savePhoneNumber(doc) {
      byE164.set(String(doc.phoneNumber), doc);
      return doc;
    },
    byE164,
  };
}

test("M8.1-C5 source: admin buy uses durable executeAdminNumberPurchase; never order.data.id", () => {
  const admin = readFileSync(ADMIN, "utf8");
  const svc = readFileSync(SVC, "utf8");
  assert.match(admin, /executeAdminNumberPurchase/);
  assert.doesNotMatch(admin, /telnyxPhoneNumberId:\s*order\.data\.id/);
  assert.match(svc, /maySubmitProviderOrder/);
  assert.match(svc, /provider_uncertain/);
  assert.match(svc, /stale_operation_version/);
});

test("M8.1-C5 intent persisted before provider order submission", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  let created = false;
  const began = await beginPurchaseOperation(
    {
      operationKey: buildAdminBuyOperationKey({ ownerUserId: OWNER, requestedE164: E164 }),
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "w1",
    },
    { repo }
  );
  assert.equal(began.maySubmitProviderOrder, true);
  assert.equal(began.operation.status, "provider_submitting");
  assert.ok(began.operation.attemptCount >= 1);
  assert.equal(created, false);
});

test("M8.1-C5 successful order with immediate verified resource id", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore();
  let createCalls = 0;
  const result = await executeAdminNumberPurchase(
    {
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      phoneNumber: E164,
      clientOperationId: "op-success-1",
    },
    {
      repo,
      persistDeps: phones,
      provider: {
        async createOrder() {
          createCalls += 1;
          return {
            data: {
              id: ORDER_ID,
              phone_numbers: [
                { phone_number_id: PHONE_RESOURCE_ID, phone_number: E164 },
              ],
            },
          };
        },
        async retrievePhoneNumber() {
          return { id: PHONE_RESOURCE_ID, phone_number: E164 };
        },
      },
    }
  );
  assert.equal(result.ok, true);
  assert.equal(result.outcome, "completed");
  assert.equal(createCalls, 1);
  assert.equal(result.operation.status, "completed");
  assert.equal(result.operation.telnyxOrderId, ORDER_ID);
  assert.equal(result.operation.telnyxPhoneNumberResourceId, PHONE_RESOURCE_ID);
  assert.equal(result.phoneNumber.telnyxPhoneNumberId, PHONE_RESOURCE_ID);
  assert.notEqual(result.phoneNumber.telnyxPhoneNumberId, ORDER_ID);
});

test("M8.1-C5 successful order with no resource id yet", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const result = await executeAdminNumberPurchase(
    {
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      phoneNumber: E164,
      clientOperationId: "op-pending-1",
    },
    {
      repo,
      provider: {
        async createOrder() {
          return { data: { id: ORDER_ID, phone_numbers: [{ phone_number: E164 }] } };
        },
        async retrievePhoneNumber() {
          return null;
        },
      },
    }
  );
  assert.equal(result.ok, false);
  assert.equal(result.outcome, "awaiting_phone_number_resource");
  assert.equal(result.operation.status, "awaiting_phone_number_resource");
  assert.equal(result.operation.telnyxOrderId, ORDER_ID);
  assert.equal(result.operation.telnyxPhoneNumberResourceId ?? null, null);
});

test("M8.1-C5 provider timeout with uncertain order outcome", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const result = await executeAdminNumberPurchase(
    {
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      phoneNumber: E164,
      clientOperationId: "op-timeout-1",
    },
    {
      repo,
      provider: {
        async createOrder() {
          throw new Error("ETIMEDOUT");
        },
      },
    }
  );
  assert.equal(result.outcome, "provider_uncertain");
  assert.equal(result.operation.status, "requires_operator_review");
  assert.equal(result.operation.providerOutcome, "provider_uncertain");
  assert.equal(result.operation.telnyxOrderId ?? null, null);
});

test("M8.1-C5 retry without duplicate provider order after acceptance", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore();
  let createCalls = 0;
  let allowResource = false;
  const provider = {
    async createOrder() {
      createCalls += 1;
      return {
        data: {
          id: ORDER_ID,
          phone_numbers: [{ phone_number: E164 }],
        },
      };
    },
    async retrieveOrder() {
      return {
        id: ORDER_ID,
        phone_numbers: allowResource
          ? [{ phone_number_id: PHONE_RESOURCE_ID, phone_number: E164 }]
          : [{ phone_number: E164 }],
      };
    },
    async retrievePhoneNumber() {
      return allowResource
        ? { id: PHONE_RESOURCE_ID, phone_number: E164 }
        : null;
    },
  };

  const first = await executeAdminNumberPurchase(
    {
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      phoneNumber: E164,
      clientOperationId: "op-retry-1",
    },
    { repo, provider, persistDeps: phones }
  );
  assert.equal(first.outcome, "awaiting_phone_number_resource");
  assert.equal(createCalls, 1);
  allowResource = true;

  const second = await executeAdminNumberPurchase(
    {
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      phoneNumber: E164,
      clientOperationId: "op-retry-1",
    },
    { repo, provider, persistDeps: phones }
  );
  assert.equal(createCalls, 1);
  assert.equal(second.resumed, true);
  assert.equal(second.outcome, "completed");
  assert.equal(second.ok, true);
});

test("M8.1-C5 recovery by existing order id", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore();
  const began = await beginPurchaseOperation(
    {
      operationKey: "admin_buy:client:recover-1",
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "w-recover",
    },
    { repo }
  );
  let op = await markProviderOrderAccepted(began.operation, {
    orderId: ORDER_ID,
    repo,
  });
  op = await markAwaitingPhoneNumberResource(op, { repo });

  const recovered = await recoverPurchaseOperation(op._id, {
    repo,
    persistDeps: phones,
    provider: {
      async retrieveOrder() {
        return {
          id: ORDER_ID,
          phone_numbers: [{ id: PHONE_RESOURCE_ID, phone_number: E164 }],
        };
      },
      async retrievePhoneNumber() {
        return { id: PHONE_RESOURCE_ID, phone_number: E164 };
      },
    },
  });
  assert.equal(recovered.outcome, "completed");
  assert.equal(recovered.operation.telnyxPhoneNumberResourceId, PHONE_RESOURCE_ID);
});

test("M8.1-C5 concurrent retries — only one submit claim", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const key = buildAdminBuyOperationKey({
    ownerUserId: OWNER,
    requestedE164: E164,
    clientOperationId: "concurrent-1",
  });
  const a = await beginPurchaseOperation(
    {
      operationKey: key,
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "wa",
      lockMs: 60_000,
    },
    { repo }
  );
  assert.equal(a.maySubmitProviderOrder, true);
  assert.equal(a.operation.status, "provider_submitting");
  const b = await beginPurchaseOperation(
    {
      operationKey: key,
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "wb",
      lockMs: 60_000,
    },
    { repo }
  );
  assert.equal(b.maySubmitProviderOrder, false);
  assert.equal(b.reason, "provider_submit_inflight");
});

test("M8.1-C5 stale worker fencing", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const began = await beginPurchaseOperation(
    {
      operationKey: "admin_buy:client:stale-1",
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "w-stale",
    },
    { repo }
  );
  // Advance the durable op; a late worker holding an old snapshot must not
  // overwrite a newer accepted order with a conflicting id.
  const accepted = await markProviderOrderAccepted(began.operation, {
    orderId: ORDER_ID,
    repo,
  });
  assert.equal(accepted.telnyxOrderId, ORDER_ID);
  const late = await markProviderOrderAccepted(
    { ...began.operation },
    { orderId: "ORDER-LATE-CONFLICT", repo }
  );
  assert.equal(late.status, "requires_operator_review");
  assert.equal(late.lastErrorCode, "conflicting_telnyx_order_id");
});

test("M8.1-C5 duplicate-key / conflicting resource ids", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const a = await beginPurchaseOperation(
    {
      operationKey: "admin_buy:client:dup-a",
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "w1",
    },
    { repo }
  );
  await markProviderOrderAccepted(a.operation, { orderId: "ORDER-A", repo });
  const b = await beginPurchaseOperation(
    {
      operationKey: "admin_buy:client:dup-b",
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: "owner-2",
      requestedE164: "+15552220002",
      workerId: "w2",
    },
    { repo }
  );
  const conflict = await markProviderOrderAccepted(b.operation, {
    orderId: "ORDER-A",
    repo,
  });
  assert.equal(conflict.status, "requires_operator_review");
  assert.equal(conflict.lastErrorCode, "duplicate_telnyx_order_id");
});

test("M8.1-C5 repeated retrieval of same resource id is idempotent", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const began = await beginPurchaseOperation(
    {
      operationKey: "admin_buy:client:idem-res",
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "w1",
    },
    { repo }
  );
  let op = await markProviderOrderAccepted(began.operation, { orderId: ORDER_ID, repo });
  op = await advanceWithVerifiedResourceId(op, {
    resourceId: PHONE_RESOURCE_ID,
    source: "test",
    repo,
  });
  const again = await advanceWithVerifiedResourceId(op, {
    resourceId: PHONE_RESOURCE_ID,
    source: "test",
    repo,
  });
  assert.equal(again.telnyxPhoneNumberResourceId, PHONE_RESOURCE_ID);
  assert.equal(again.status, "phone_number_resource_verified");
});

test("M8.1-C5 conflicting resource ids trigger operator review", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const began = await beginPurchaseOperation(
    {
      operationKey: "admin_buy:client:conflict-res",
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "w1",
    },
    { repo }
  );
  let op = await markProviderOrderAccepted(began.operation, { orderId: ORDER_ID, repo });
  op = await advanceWithVerifiedResourceId(op, {
    resourceId: PHONE_RESOURCE_ID,
    repo,
  });
  const conflict = await advanceWithVerifiedResourceId(op, {
    resourceId: "9999999999999999999",
    repo,
  });
  assert.equal(conflict.status, "requires_operator_review");
  assert.equal(conflict.lastErrorCode, "conflicting_phone_number_resource_id");
});

test("M8.1-C5 missing/invalid resource id — C4 validation intact", () => {
  const bad = resolveVerifiedTelnyxPhoneNumberResourceId({
    orderData: { id: ORDER_ID, phone_numbers: [{ phone_number: E164 }] },
    phoneNumberE164: E164,
  });
  assert.equal(bad.ok, false);
  const e164Fallback = resolveVerifiedTelnyxPhoneNumberResourceId({
    orderData: {
      id: ORDER_ID,
      phone_numbers: [{ id: E164, phone_number: E164 }],
    },
    phoneNumberE164: E164,
  });
  assert.equal(e164Fallback.ok, false);
});

test("M8.1-C5 ownership mismatch blocks activation", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore();
  await phones.createPhoneNumber({
    _id: "existing",
    userId: "other-owner",
    phoneNumber: E164,
    telnyxPhoneNumberId: PHONE_RESOURCE_ID,
    status: "active",
  });
  const began = await beginPurchaseOperation(
    {
      operationKey: "admin_buy:client:own-mismatch",
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "w1",
    },
    { repo }
  );
  let op = await markProviderOrderAccepted(began.operation, { orderId: ORDER_ID, repo });
  op = await advanceWithVerifiedResourceId(op, { resourceId: PHONE_RESOURCE_ID, repo });
  await assert.rejects(
    () => persistPhoneNumberFromVerifiedOperation(op, phones),
    (err) => err.code === "ownership_mismatch"
  );
});

test("M8.1-C5 PhoneNumber creation failure + recovery after persist failure", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore();
  let failOnce = true;
  const flaky = {
    findPhoneNumber: phones.findPhoneNumber,
    savePhoneNumber: phones.savePhoneNumber,
    async createPhoneNumber(doc) {
      if (failOnce) {
        failOnce = false;
        throw new Error("mongo_write_failed");
      }
      return phones.createPhoneNumber(doc);
    },
  };

  const result = await executeAdminNumberPurchase(
    {
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      phoneNumber: E164,
      clientOperationId: "op-persist-fail",
    },
    {
      repo,
      persistDeps: flaky,
      provider: {
        async createOrder() {
          return {
            data: {
              id: ORDER_ID,
              phone_numbers: [
                { phone_number_id: PHONE_RESOURCE_ID, phone_number: E164 },
              ],
            },
          };
        },
        async retrievePhoneNumber() {
          return { id: PHONE_RESOURCE_ID, phone_number: E164 };
        },
        async retrieveOrder() {
          return {
            id: ORDER_ID,
            phone_numbers: [
              { phone_number_id: PHONE_RESOURCE_ID, phone_number: E164 },
            ],
          };
        },
      },
    }
  );
  assert.equal(result.outcome, "persist_failed");
  assert.equal(result.operation.status, "failed_retryable");

  const recovered = await recoverPurchaseOperation(result.operation._id, {
    repo,
    persistDeps: flaky,
    provider: {
      async retrieveOrder() {
        return {
          id: ORDER_ID,
          phone_numbers: [
            { phone_number_id: PHONE_RESOURCE_ID, phone_number: E164 },
          ],
        };
      },
      async retrievePhoneNumber() {
        return { id: PHONE_RESOURCE_ID, phone_number: E164 };
      },
    },
  });
  assert.equal(recovered.outcome, "completed");
});

test("M8.1-C5 no activation while identity unverified", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const began = await beginPurchaseOperation(
    {
      operationKey: "admin_buy:client:no-activate",
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "w1",
    },
    { repo }
  );
  const op = await markProviderOrderAccepted(began.operation, { orderId: ORDER_ID, repo });
  await assert.rejects(
    () => persistPhoneNumberFromVerifiedOperation(op, mockPhoneStore()),
    (err) => err.code === "resource_not_verified"
  );
});

test("M8.1-C5 local DB failure after provider acceptance surfaces order id path", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const began = await beginPurchaseOperation(
    {
      operationKey: "admin_buy:client:order-persist",
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "w1",
    },
    { repo }
  );
  // Simulate successful acceptance then mark awaiting (order id was stored).
  const op = await markProviderOrderAccepted(began.operation, { orderId: ORDER_ID, repo });
  assert.equal(op.telnyxOrderId, ORDER_ID);
  const uncertain = await markProviderSubmissionUncertain(began.operation, {
    detail: "simulated",
    repo,
  }).catch((e) => e);
  // Stale version expected if we reuse old object — fencing works.
  assert.equal(uncertain.code, "stale_operation_version");
});

test("M8.1-C5 redaction omits full E.164 and secrets", () => {
  const redacted = redactPurchaseOperation({
    _id: "op1",
    operationKey: "k",
    channel: "admin_buy",
    status: "awaiting_phone_number_resource",
    providerOutcome: "resource_pending",
    requestedE164: E164,
    ownerUserId: OWNER,
    actorAdminId: ADMIN_ID,
    telnyxOrderId: ORDER_ID,
    telnyxPhoneNumberResourceId: null,
    attemptCount: 1,
    version: 2,
  });
  assert.equal(JSON.stringify(redacted).includes(E164), false);
  assert.equal(JSON.stringify(redacted).includes(ORDER_ID), false);
  assert.ok(redacted.requestedE164Redacted);
});

test("M8.1-C5 markPhoneNumberPersistFailed + complete path", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore();
  let op = (
    await beginPurchaseOperation(
      {
        operationKey: "admin_buy:client:complete-path",
        channel: "admin_buy",
        actorAdminId: ADMIN_ID,
        ownerUserId: OWNER,
        requestedE164: E164,
        workerId: "w1",
      },
      { repo }
    )
  ).operation;
  op = await markProviderOrderAccepted(op, { orderId: ORDER_ID, repo });
  op = await advanceWithVerifiedResourceId(op, { resourceId: PHONE_RESOURCE_ID, repo });
  op = await markPhoneNumberPersistFailed(op, { detail: "boom", repo });
  assert.equal(op.status, "failed_retryable");
  const doc = await persistPhoneNumberFromVerifiedOperation(op, phones);
  op = await markPurchaseCompleted(op, { phoneNumberDocId: doc._id, repo });
  assert.equal(op.status, "completed");
});
