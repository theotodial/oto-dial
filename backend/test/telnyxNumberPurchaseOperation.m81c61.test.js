/**
 * M8.1-C6.1: purchase operation-key lifecycle / idempotency (mocked provider + memory repo).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  allocateNextNoClientGenerationKey,
  allowNewLogicalPurchaseAfterCompleted,
  beginPurchaseOperation,
  buildAdminBuyOperationKey,
  buildUserPurchaseOperationKey,
  createMemoryPurchaseOperationRepo,
  executeAdminNumberPurchase,
  isClientScopedOperationKey,
  markProviderSubmissionUncertain,
  markPurchaseCompleted,
  NO_RESUBMIT,
  PURCHASE_STATUS_TRANSITIONS,
} from "../src/services/telnyxNumberPurchaseOperationService.js";

const OWNER = "owner-user-1";
const OWNER_B = "owner-user-2";
const ADMIN_ID = "admin-user-1";
const E164 = "+15551110001";
const E164_B = "+15552220002";
const ORDER_ID = "ORDER-C61-001";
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

function verifiedProvider({ createCalls }) {
  return {
    async createOrder() {
      createCalls.n += 1;
      return {
        data: {
          id: `${ORDER_ID}-${createCalls.n}`,
          phone_numbers: [
            {
              phone_number_id: `${PHONE_RESOURCE_ID}${createCalls.n}`,
              phone_number: E164,
            },
          ],
        },
      };
    },
    async retrieveOrder(orderId) {
      return {
        id: orderId,
        phone_numbers: [
          { phone_number_id: `${PHONE_RESOURCE_ID}1`, phone_number: E164 },
        ],
      };
    },
    async retrievePhoneNumber() {
      return { id: `${PHONE_RESOURCE_ID}1`, phone_number: E164 };
    },
  };
}

test("M8.1-C6.1 key scopes: client ids are channel+owner scoped, not global", () => {
  const admin = buildAdminBuyOperationKey({
    ownerUserId: OWNER,
    requestedE164: E164,
    clientOperationId: "same-cid",
  });
  const user = buildUserPurchaseOperationKey({
    ownerUserId: OWNER,
    requestedE164: E164,
    clientOperationId: "same-cid",
  });
  const otherOwner = buildUserPurchaseOperationKey({
    ownerUserId: OWNER_B,
    requestedE164: E164,
    clientOperationId: "same-cid",
  });
  assert.equal(admin, `admin_buy:${OWNER}:client:same-cid`);
  assert.equal(user, `user_purchase:${OWNER}:client:same-cid`);
  assert.notEqual(admin, user);
  assert.notEqual(user, otherOwner);
  assert.equal(isClientScopedOperationKey(admin), true);
  assert.equal(
    isClientScopedOperationKey(buildAdminBuyOperationKey({ ownerUserId: OWNER, requestedE164: E164 })),
    false
  );
});

test("M8.1-C6.1 completed + delayed retry same client ID returns original completed op", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore();
  const createCalls = { n: 0 };
  const body = {
    actorAdminId: ADMIN_ID,
    ownerUserId: OWNER,
    phoneNumber: E164,
    clientOperationId: "c61-delayed-1",
  };
  const first = await executeAdminNumberPurchase(body, {
    repo,
    provider: verifiedProvider({ createCalls }),
    persistDeps: phones,
  });
  assert.equal(first.ok, true);
  const second = await executeAdminNumberPurchase(body, {
    repo,
    provider: verifiedProvider({ createCalls }),
    persistDeps: phones,
  });
  assert.equal(createCalls.n, 1);
  assert.equal(second.alreadyCompleted, true);
  assert.equal(String(second.operation._id), String(first.operation._id));
  assert.equal(second.operation.status, "completed");
});

test("M8.1-C6.1 completed + same no-client-ID request while still owned → already_completed", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore();
  const createCalls = { n: 0 };
  const first = await executeAdminNumberPurchase(
    { actorAdminId: ADMIN_ID, ownerUserId: OWNER, phoneNumber: E164 },
    { repo, provider: verifiedProvider({ createCalls }), persistDeps: phones }
  );
  assert.equal(first.ok, true);
  assert.equal(phones.byE164.get(E164).status, "active");
  const second = await executeAdminNumberPurchase(
    { actorAdminId: ADMIN_ID, ownerUserId: OWNER, phoneNumber: E164 },
    { repo, provider: verifiedProvider({ createCalls }), persistDeps: phones }
  );
  assert.equal(createCalls.n, 1);
  assert.equal(second.alreadyCompleted, true);
  assert.equal(String(second.operation._id), String(first.operation._id));
});

test("M8.1-C6.1 legitimate repurchase after release uses distinct :gN identity", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore();
  const createCalls = { n: 0 };
  const first = await executeAdminNumberPurchase(
    { actorAdminId: ADMIN_ID, ownerUserId: OWNER, phoneNumber: E164 },
    { repo, provider: verifiedProvider({ createCalls }), persistDeps: phones }
  );
  assert.equal(first.ok, true);
  const historicalKey = first.operation.operationKey;
  assert.equal(historicalKey, `admin_buy:${OWNER}:${E164}`);

  // Release locally (does not delete purchase op).
  const pn = phones.byE164.get(E164);
  pn.status = "released";
  await phones.savePhoneNumber(pn);

  const second = await executeAdminNumberPurchase(
    { actorAdminId: ADMIN_ID, ownerUserId: OWNER, phoneNumber: E164 },
    { repo, provider: verifiedProvider({ createCalls }), persistDeps: phones }
  );
  assert.equal(second.ok, true);
  assert.equal(createCalls.n, 2);
  assert.equal(second.operation.operationKey, `admin_buy:${OWNER}:${E164}:g2`);
  assert.notEqual(String(second.operation._id), String(first.operation._id));

  const historical = await repo.findOne({ operationKey: historicalKey });
  assert.equal(historical.status, "completed");
  assert.equal(String(historical._id), String(first.operation._id));
});

test("M8.1-C6.1 client-scoped completed never auto-mints; new purchase needs new client ID", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore();
  const createCalls = { n: 0 };
  const first = await executeAdminNumberPurchase(
    {
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      phoneNumber: E164,
      clientOperationId: "c61-cid-1",
    },
    { repo, provider: verifiedProvider({ createCalls }), persistDeps: phones }
  );
  phones.byE164.get(E164).status = "released";
  const blocked = await executeAdminNumberPurchase(
    {
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      phoneNumber: E164,
      clientOperationId: "c61-cid-1",
    },
    { repo, provider: verifiedProvider({ createCalls }), persistDeps: phones }
  );
  assert.equal(createCalls.n, 1);
  assert.equal(blocked.alreadyCompleted, true);

  const next = await executeAdminNumberPurchase(
    {
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      phoneNumber: E164,
      clientOperationId: "c61-cid-2",
    },
    { repo, provider: verifiedProvider({ createCalls }), persistDeps: phones }
  );
  assert.equal(next.ok, true);
  assert.equal(createCalls.n, 2);
  assert.notEqual(String(next.operation._id), String(first.operation._id));
});

test("M8.1-C6.1 reusing client ID with different E.164 is rejected", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const key = buildAdminBuyOperationKey({
    ownerUserId: OWNER,
    requestedE164: E164,
    clientOperationId: "c61-params",
  });
  await beginPurchaseOperation(
    {
      operationKey: key,
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "w1",
    },
    { repo }
  );
  await assert.rejects(
    () =>
      beginPurchaseOperation(
        {
          operationKey: key,
          channel: "admin_buy",
          actorAdminId: ADMIN_ID,
          ownerUserId: OWNER,
          requestedE164: E164_B,
          workerId: "w2",
        },
        { repo }
      ),
    (err) => err.code === "operation_parameter_conflict"
  );
});

test("M8.1-C6.1 cross-owner same client ID string creates distinct ops (no cross access)", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const keyA = buildUserPurchaseOperationKey({
    ownerUserId: OWNER,
    requestedE164: E164,
    clientOperationId: "shared-cid-string",
  });
  const keyB = buildUserPurchaseOperationKey({
    ownerUserId: OWNER_B,
    requestedE164: E164,
    clientOperationId: "shared-cid-string",
  });
  assert.notEqual(keyA, keyB);
  const a = await beginPurchaseOperation(
    {
      operationKey: keyA,
      channel: "user_purchase",
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "wa",
    },
    { repo }
  );
  const b = await beginPurchaseOperation(
    {
      operationKey: keyB,
      channel: "user_purchase",
      ownerUserId: OWNER_B,
      requestedE164: E164,
      workerId: "wb",
    },
    { repo }
  );
  assert.notEqual(String(a.operation._id), String(b.operation._id));
  await assert.rejects(
    () =>
      beginPurchaseOperation(
        {
          operationKey: keyA,
          channel: "user_purchase",
          ownerUserId: OWNER_B,
          requestedE164: E164,
          workerId: "evil",
        },
        { repo }
      ),
    (err) => err.code === "operation_parameter_conflict"
  );
});

test("M8.1-C6.1 cross-channel same client ID string creates distinct ops", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const adminKey = buildAdminBuyOperationKey({
    ownerUserId: OWNER,
    requestedE164: E164,
    clientOperationId: "cross-channel-cid",
  });
  const userKey = buildUserPurchaseOperationKey({
    ownerUserId: OWNER,
    requestedE164: E164,
    clientOperationId: "cross-channel-cid",
  });
  const a = await beginPurchaseOperation(
    {
      operationKey: adminKey,
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "wa",
    },
    { repo }
  );
  const b = await beginPurchaseOperation(
    {
      operationKey: userKey,
      channel: "user_purchase",
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "wb",
    },
    { repo }
  );
  assert.notEqual(String(a.operation._id), String(b.operation._id));
  assert.equal(a.operation.channel, "admin_buy");
  assert.equal(b.operation.channel, "user_purchase");
});

test("M8.1-C6.1 concurrent same logical purchase — single submit claim", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const key = buildAdminBuyOperationKey({
    ownerUserId: OWNER,
    requestedE164: E164,
    clientOperationId: "c61-race",
  });
  const results = await Promise.all([
    beginPurchaseOperation(
      {
        operationKey: key,
        channel: "admin_buy",
        actorAdminId: ADMIN_ID,
        ownerUserId: OWNER,
        requestedE164: E164,
        workerId: "r1",
        lockMs: 60_000,
      },
      { repo }
    ),
    beginPurchaseOperation(
      {
        operationKey: key,
        channel: "admin_buy",
        actorAdminId: ADMIN_ID,
        ownerUserId: OWNER,
        requestedE164: E164,
        workerId: "r2",
        lockMs: 60_000,
      },
      { repo }
    ),
  ]);
  assert.equal(results.filter((r) => r.maySubmitProviderOrder).length, 1);
});

test("M8.1-C6.1 uncertain retry never creates another provider order / never mints :gN", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore();
  let createCalls = 0;
  const body = {
    actorAdminId: ADMIN_ID,
    ownerUserId: OWNER,
    phoneNumber: E164,
    clientOperationId: "c61-uncertain",
  };
  const first = await executeAdminNumberPurchase(body, {
    repo,
    persistDeps: phones,
    provider: {
      async createOrder() {
        createCalls += 1;
        throw new Error("ETIMEDOUT");
      },
    },
  });
  assert.equal(first.outcome, "provider_uncertain");
  assert.equal(first.operation.status, "requires_operator_review");
  const second = await executeAdminNumberPurchase(body, {
    repo,
    persistDeps: phones,
    provider: {
      async createOrder() {
        createCalls += 1;
        return { data: { id: ORDER_ID } };
      },
    },
  });
  assert.equal(createCalls, 1);
  assert.equal(second.outcome, "blocked");
  assert.equal(second.operation.operationKey.includes(":g"), false);
});

test("M8.1-C6.1 completed operations cannot transition back to submission", () => {
  assert.equal(PURCHASE_STATUS_TRANSITIONS.completed.size, 0);
  assert.equal(NO_RESUBMIT.has("completed"), true);
});

test("M8.1-C6.1 completed cannot be reopened even after markPurchaseCompleted attempt", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore();
  const createCalls = { n: 0 };
  const first = await executeAdminNumberPurchase(
    {
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      phoneNumber: E164,
      clientOperationId: "c61-terminal",
    },
    { repo, provider: verifiedProvider({ createCalls }), persistDeps: phones }
  );
  await assert.rejects(
    () =>
      markPurchaseCompleted(first.operation, {
        phoneNumberDocId: first.phoneNumber._id,
        repo,
      }),
    (err) =>
      err.code === "illegal_status_transition" || err.code === "stale_operation_version"
  );
  const began = await beginPurchaseOperation(
    {
      operationKey: first.operation.operationKey,
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "reopen",
    },
    { repo, findPhoneNumber: phones.findPhoneNumber }
  );
  assert.equal(began.maySubmitProviderOrder, false);
  assert.equal(began.reason, "already_completed");
});

test("M8.1-C6.1 allowNewLogicalPurchaseAfterCompleted gate", async () => {
  const phones = mockPhoneStore();
  assert.equal(
    await allowNewLogicalPurchaseAfterCompleted(
      { ownerUserId: OWNER, requestedE164: E164 },
      { findPhoneNumber: phones.findPhoneNumber }
    ),
    true
  );
  await phones.createPhoneNumber({
    userId: OWNER,
    phoneNumber: E164,
    status: "active",
    telnyxPhoneNumberId: PHONE_RESOURCE_ID,
  });
  assert.equal(
    await allowNewLogicalPurchaseAfterCompleted(
      { ownerUserId: OWNER, requestedE164: E164 },
      { findPhoneNumber: phones.findPhoneNumber }
    ),
    false
  );
  phones.byE164.get(E164).status = "released";
  assert.equal(
    await allowNewLogicalPurchaseAfterCompleted(
      { ownerUserId: OWNER, requestedE164: E164 },
      { findPhoneNumber: phones.findPhoneNumber }
    ),
    true
  );
});

test("M8.1-C6.1 allocateNextNoClientGenerationKey skips completed gens", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const base = `admin_buy:${OWNER}:${E164}`;
  await repo.findOneAndUpdate(
    { operationKey: `${base}:g2` },
    {
      $setOnInsert: {
        operationKey: `${base}:g2`,
        channel: "admin_buy",
        ownerUserId: OWNER,
        requestedE164: E164,
        status: "completed",
        version: 0,
      },
    },
    { upsert: true, new: true }
  );
  const next = await allocateNextNoClientGenerationKey(base, { repo });
  assert.equal(next, `${base}:g3`);
});

test("M8.1-C6.1 no-client uncertain does not allocate generation on retry", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const key = buildAdminBuyOperationKey({ ownerUserId: OWNER, requestedE164: E164 });
  const began = await beginPurchaseOperation(
    {
      operationKey: key,
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "w1",
    },
    { repo }
  );
  const uncertain = await markProviderSubmissionUncertain(began.operation, {
    detail: "timeout",
    repo,
  });
  assert.equal(uncertain.status, "requires_operator_review");
  const retry = await beginPurchaseOperation(
    {
      operationKey: key,
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "w2",
    },
    { repo }
  );
  assert.equal(retry.maySubmitProviderOrder, false);
  assert.equal(retry.operation.operationKey, key);
  assert.equal(retry.operation.status, "requires_operator_review");
});
