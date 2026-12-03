/**
 * M8.1-C6: adversarial audit regressions for durable number-purchase recovery.
 * Mocked provider + in-memory repo only — no live Telnyx / production Mongo.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  beginPurchaseOperation,
  buildAdminBuyOperationKey,
  buildUserPurchaseOperationKey,
  createMemoryPurchaseOperationRepo,
  executeAdminNumberPurchase,
  markProviderOrderAccepted,
  markProviderSubmissionUncertain,
  markPurchaseCompleted,
  PURCHASE_STATUS_TRANSITIONS,
  recoverPurchaseOperation,
  assertTransition,
  NumberPurchaseOperationError,
  NO_RESUBMIT,
  SAFE_AUTO_RESUME_STATUSES,
} from "../src/services/telnyxNumberPurchaseOperationService.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI = join(__dirname, "../scripts/m81NumberPurchaseRecover.mjs");
const SVC = join(__dirname, "../src/services/telnyxNumberPurchaseOperationService.js");
const MODEL = join(__dirname, "../src/models/TelnyxNumberPurchaseOperation.js");
const USER_ROUTE = join(__dirname, "../src/routes/telnyxNumbers.js");
const ADMIN_ROUTE = join(__dirname, "../src/routes/admin/adminActions.js");

const OWNER = "owner-user-1";
const OWNER_B = "owner-user-2";
const ADMIN_ID = "admin-user-1";
const E164 = "+15551110001";
const E164_B = "+15552220002";
const ORDER_ID = "ORDER-C6-001";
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
  };
}

function verifiedProvider({ createCalls }) {
  return {
    async createOrder() {
      createCalls.n += 1;
      return {
        data: {
          id: ORDER_ID,
          phone_numbers: [{ phone_number_id: PHONE_RESOURCE_ID, phone_number: E164 }],
        },
      };
    },
    async retrieveOrder() {
      return {
        id: ORDER_ID,
        phone_numbers: [{ phone_number_id: PHONE_RESOURCE_ID, phone_number: E164 }],
      };
    },
    async retrievePhoneNumber() {
      return { id: PHONE_RESOURCE_ID, phone_number: E164 };
    },
  };
}

test("M8.1-C6 source: provider_submitting fencing + CLI confirm + no auto review resume", () => {
  const svc = readFileSync(SVC, "utf8");
  const cli = readFileSync(CLI, "utf8");
  const model = readFileSync(MODEL, "utf8");
  const userRoute = readFileSync(USER_ROUTE, "utf8");
  const adminRoute = readFileSync(ADMIN_ROUTE, "utf8");
  assert.match(svc, /provider_submitting/);
  assert.match(svc, /SAFE_AUTO_RESUME_STATUSES/);
  assert.match(svc, /allowOperatorReviewResume/);
  assert.match(svc, /assertOperationBinding/);
  assert.match(cli, /--confirm/);
  assert.match(cli, /allowOperatorReviewResume/);
  assert.match(cli, /Never creates Telnyx orders/);
  assert.doesNotMatch(cli, /numberOrders\.create\(/);
  assert.match(model, /provider_submitting/);
  assert.doesNotMatch(model, /expireAfterSeconds/);
  assert.match(userRoute, /SAFE_AUTO_RESUME_STATUSES/);
  assert.match(userRoute, /provider_submission_uncertain/);
  assert.match(adminRoute, /requireAdmin/);
  assert.match(adminRoute, /executeAdminNumberPurchase/);
});

test("M8.1-C6 same request with repeated clientOperationId is idempotent", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore();
  const createCalls = { n: 0 };
  const provider = verifiedProvider({ createCalls });
  const body = {
    actorAdminId: ADMIN_ID,
    ownerUserId: OWNER,
    phoneNumber: E164,
    clientOperationId: "c6-idem-1",
  };
  const first = await executeAdminNumberPurchase(body, { repo, provider, persistDeps: phones });
  const second = await executeAdminNumberPurchase(body, { repo, provider, persistDeps: phones });
  assert.equal(first.ok, true);
  assert.equal(createCalls.n, 1);
  assert.equal(second.alreadyCompleted || second.ok, true);
  assert.equal(createCalls.n, 1);
});

test("M8.1-C6 repeated request without clientOperationId coalesces in-flight", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const key = buildAdminBuyOperationKey({ ownerUserId: OWNER, requestedE164: E164 });
  assert.equal(key, `admin_buy:${OWNER}:${E164}`);
  const a = await beginPurchaseOperation(
    {
      operationKey: key,
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "w-a",
    },
    { repo }
  );
  assert.equal(a.maySubmitProviderOrder, true);
  const b = await beginPurchaseOperation(
    {
      operationKey: key,
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "w-b",
    },
    { repo }
  );
  assert.equal(b.maySubmitProviderOrder, false);
  assert.equal(String(a.operation._id), String(b.operation._id));
});

test("M8.1-C6 client timeout retry with same clientOperationId does not second-create", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore();
  let createCalls = 0;
  let failOnce = true;
  const provider = {
    async createOrder() {
      createCalls += 1;
      if (failOnce) {
        failOnce = false;
        throw new Error("ETIMEDOUT");
      }
      return {
        data: {
          id: ORDER_ID,
          phone_numbers: [{ phone_number_id: PHONE_RESOURCE_ID, phone_number: E164 }],
        },
      };
    },
    async retrieveOrder() {
      return {
        id: ORDER_ID,
        phone_numbers: [{ phone_number_id: PHONE_RESOURCE_ID, phone_number: E164 }],
      };
    },
    async retrievePhoneNumber() {
      return { id: PHONE_RESOURCE_ID, phone_number: E164 };
    },
  };
  const body = {
    actorAdminId: ADMIN_ID,
    ownerUserId: OWNER,
    phoneNumber: E164,
    clientOperationId: "c6-timeout-1",
  };
  const first = await executeAdminNumberPurchase(body, { repo, provider, persistDeps: phones });
  assert.equal(first.outcome, "provider_uncertain");
  assert.equal(createCalls, 1);
  const second = await executeAdminNumberPurchase(body, { repo, provider, persistDeps: phones });
  assert.equal(second.ok, false);
  assert.equal(second.outcome, "blocked");
  assert.equal(createCalls, 1);
});

test("M8.1-C6 concurrent duplicate request race — single submit claim", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const key = buildAdminBuyOperationKey({
    ownerUserId: OWNER,
    requestedE164: E164,
    clientOperationId: "c6-race-1",
  });
  const results = await Promise.all([
    beginPurchaseOperation(
      {
        operationKey: key,
        channel: "admin_buy",
        actorAdminId: ADMIN_ID,
        ownerUserId: OWNER,
        requestedE164: E164,
        workerId: "race-a",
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
        workerId: "race-b",
        lockMs: 60_000,
      },
      { repo }
    ),
  ]);
  const submits = results.filter((r) => r.maySubmitProviderOrder);
  assert.equal(submits.length, 1);
});

test("M8.1-C6 restart before provider submission — reclaim from submitting only", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const key = buildAdminBuyOperationKey({
    ownerUserId: OWNER,
    requestedE164: E164,
    clientOperationId: "c6-restart-pre",
  });
  // Simulate crash after upsert but before claim: status remains submitting, no lock.
  await repo.findOneAndUpdate(
    { operationKey: key },
    {
      $setOnInsert: {
        operationKey: key,
        channel: "admin_buy",
        actorAdminId: ADMIN_ID,
        ownerUserId: OWNER,
        requestedE164: E164,
        status: "submitting",
        providerOutcome: "none",
        attemptCount: 0,
        reconciliationStatus: "not_needed",
        version: 0,
        telnyxOrderId: null,
        telnyxPhoneNumberResourceId: null,
        processingLockUntil: null,
      },
    },
    { upsert: true, new: true }
  );
  const began = await beginPurchaseOperation(
    {
      operationKey: key,
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "restart-1",
    },
    { repo }
  );
  assert.equal(began.maySubmitProviderOrder, true);
  assert.equal(began.operation.status, "provider_submitting");
});

test("M8.1-C6 restart after provider acceptance before local order-id persist path", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore();
  const began = await beginPurchaseOperation(
    {
      operationKey: buildAdminBuyOperationKey({
        ownerUserId: OWNER,
        requestedE164: E164,
        clientOperationId: "c6-restart-post",
      }),
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "w1",
    },
    { repo }
  );
  // Late response records order id after crash-style uncertain boundary.
  const uncertain = await markProviderSubmissionUncertain(began.operation, {
    detail: "crash_before_persist",
    repo,
  });
  assert.equal(uncertain.status, "requires_operator_review");
  const attached = await markProviderOrderAccepted(uncertain, { orderId: ORDER_ID, repo });
  assert.equal(attached.status, "provider_order_accepted");
  assert.equal(attached.telnyxOrderId, ORDER_ID);

  const recovered = await recoverPurchaseOperation(attached._id, {
    repo,
    persistDeps: phones,
    allowOperatorReviewResume: false,
    provider: {
      async retrieveOrder() {
        return {
          id: ORDER_ID,
          phone_numbers: [{ phone_number_id: PHONE_RESOURCE_ID, phone_number: E164 }],
        };
      },
      async retrievePhoneNumber() {
        return { id: PHONE_RESOURCE_ID, phone_number: E164 };
      },
    },
  });
  assert.equal(recovered.outcome, "completed");
});

test("M8.1-C6 lease expiry after submission boundary does not resubmit", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const key = buildAdminBuyOperationKey({
    ownerUserId: OWNER,
    requestedE164: E164,
    clientOperationId: "c6-lease-1",
  });
  const a = await beginPurchaseOperation(
    {
      operationKey: key,
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "lease-a",
      lockMs: 1,
    },
    { repo }
  );
  assert.equal(a.operation.status, "provider_submitting");
  assert.equal(NO_RESUBMIT.has("provider_submitting"), true);
  // Force lock expiry
  await repo.findOneAndUpdate(
    { _id: a.operation._id, version: a.operation.version },
    { $set: { processingLockUntil: new Date(Date.now() - 1000) }, $inc: { version: 1 } },
    { new: true }
  );
  const b = await beginPurchaseOperation(
    {
      operationKey: key,
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "lease-b",
      lockMs: 60_000,
    },
    { repo }
  );
  assert.equal(b.maySubmitProviderOrder, false);
  assert.equal(b.reason, "provider_submit_inflight");
});

test("M8.1-C6 stale worker late provider response cannot overwrite newer state", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const began = await beginPurchaseOperation(
    {
      operationKey: buildAdminBuyOperationKey({
        ownerUserId: OWNER,
        requestedE164: E164,
        clientOperationId: "c6-stale-1",
      }),
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "stale-a",
    },
    { repo }
  );
  const accepted = await markProviderOrderAccepted(began.operation, {
    orderId: ORDER_ID,
    repo,
  });
  const late = await markProviderOrderAccepted(
    { ...began.operation },
    { orderId: "ORDER-OTHER", repo }
  );
  assert.equal(late.status, "requires_operator_review");
  assert.equal(accepted.telnyxOrderId, ORDER_ID);
});

test("M8.1-C6 no automatic second numberOrders.create after uncertain submission", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const createCalls = { n: 0 };
  const first = await executeAdminNumberPurchase(
    {
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      phoneNumber: E164,
      clientOperationId: "c6-uncertain-1",
    },
    {
      repo,
      provider: {
        async createOrder() {
          createCalls.n += 1;
          throw new Error("socket hang up");
        },
      },
    }
  );
  assert.equal(first.outcome, "provider_uncertain");
  const second = await executeAdminNumberPurchase(
    {
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      phoneNumber: E164,
      clientOperationId: "c6-uncertain-1",
    },
    {
      repo,
      provider: {
        async createOrder() {
          createCalls.n += 1;
          return { data: { id: ORDER_ID } };
        },
      },
    }
  );
  assert.equal(createCalls.n, 1);
  assert.equal(second.outcome, "blocked");
});

test("M8.1-C6 illegal state transition rejected", () => {
  assert.throws(
    () => assertTransition("completed", "provider_submitting"),
    (err) => err instanceof NumberPurchaseOperationError && err.code === "illegal_status_transition"
  );
  assert.equal(PURCHASE_STATUS_TRANSITIONS.completed.size, 0);
  assert.equal(PURCHASE_STATUS_TRANSITIONS.requires_operator_review.has("provider_submitting"), false);
});

test("M8.1-C6 requires_operator_review cannot be automatically recovered", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const began = await beginPurchaseOperation(
    {
      operationKey: buildAdminBuyOperationKey({
        ownerUserId: OWNER,
        requestedE164: E164,
        clientOperationId: "c6-review-1",
      }),
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "w1",
    },
    { repo }
  );
  const reviewed = await markProviderSubmissionUncertain(began.operation, {
    detail: "manual",
    repo,
  });
  await assert.rejects(
    () =>
      recoverPurchaseOperation(reviewed._id, {
        repo,
        allowOperatorReviewResume: false,
        provider: {
          async retrieveOrder() {
            return null;
          },
          async retrievePhoneNumber() {
            return null;
          },
        },
      }),
    (err) => err.code === "operator_review_required"
  );
});

test("M8.1-C6 completed operation cannot be reopened for submit", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore();
  const createCalls = { n: 0 };
  const body = {
    actorAdminId: ADMIN_ID,
    ownerUserId: OWNER,
    phoneNumber: E164,
    clientOperationId: "c6-complete-1",
  };
  const first = await executeAdminNumberPurchase(body, {
    repo,
    provider: verifiedProvider({ createCalls }),
    persistDeps: phones,
  });
  assert.equal(first.operation.status, "completed");
  const again = await executeAdminNumberPurchase(body, {
    repo,
    provider: verifiedProvider({ createCalls }),
    persistDeps: phones,
  });
  assert.equal(createCalls.n, 1);
  assert.equal(again.alreadyCompleted || again.operation.status === "completed", true);
  await assert.rejects(
    () =>
      markPurchaseCompleted(first.operation, {
        phoneNumberDocId: first.phoneNumber._id,
        repo,
      }),
    (err) =>
      err.code === "illegal_status_transition" || err.code === "stale_operation_version"
  );
});

test("M8.1-C6 same resource id returned repeatedly is idempotent", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore();
  const createCalls = { n: 0 };
  const body = {
    actorAdminId: ADMIN_ID,
    ownerUserId: OWNER,
    phoneNumber: E164,
    clientOperationId: "c6-res-idem",
  };
  await executeAdminNumberPurchase(body, {
    repo,
    provider: verifiedProvider({ createCalls }),
    persistDeps: phones,
  });
  const resumed = await executeAdminNumberPurchase(body, {
    repo,
    provider: verifiedProvider({ createCalls }),
    persistDeps: phones,
  });
  assert.equal(createCalls.n, 1);
  assert.equal(resumed.operation.telnyxPhoneNumberResourceId, PHONE_RESOURCE_ID);
});

test("M8.1-C6 conflicting resource id on retry → operator review", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const began = await beginPurchaseOperation(
    {
      operationKey: buildAdminBuyOperationKey({
        ownerUserId: OWNER,
        requestedE164: E164,
        clientOperationId: "c6-res-conflict",
      }),
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "w1",
    },
    { repo }
  );
  let op = await markProviderOrderAccepted(began.operation, { orderId: ORDER_ID, repo });
  const { advanceWithVerifiedResourceId } = await import(
    "../src/services/telnyxNumberPurchaseOperationService.js"
  );
  op = await advanceWithVerifiedResourceId(op, { resourceId: PHONE_RESOURCE_ID, repo });
  const conflict = await advanceWithVerifiedResourceId(op, {
    resourceId: "9999999999999999999",
    repo,
  });
  assert.equal(conflict.status, "requires_operator_review");
});

test("M8.1-C6 duplicate-key operation race reloads existing", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const key = buildAdminBuyOperationKey({
    ownerUserId: OWNER,
    requestedE164: E164,
    clientOperationId: "c6-dupkey",
  });
  const a = await beginPurchaseOperation(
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
  const b = await beginPurchaseOperation(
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
  assert.equal(String(a.operation._id), String(b.operation._id));
  assert.equal(b.maySubmitProviderOrder, false);
});

test("M8.1-C6 missing/null/empty optional index values do not collide", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const a = await beginPurchaseOperation(
    {
      operationKey: "admin_buy:owner-a:+15550001111",
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: "owner-a",
      requestedE164: "+15550001111",
      workerId: "w1",
    },
    { repo }
  );
  const b = await beginPurchaseOperation(
    {
      operationKey: "admin_buy:owner-b:+15550002222",
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: "owner-b",
      requestedE164: "+15550002222",
      workerId: "w2",
    },
    { repo }
  );
  assert.equal(a.operation.telnyxOrderId ?? null, null);
  assert.equal(b.operation.telnyxOrderId ?? null, null);
  assert.notEqual(String(a.operation._id), String(b.operation._id));
  // Empty string normalized away on accept path
  const accepted = await markProviderOrderAccepted(a.operation, { orderId: "  ", repo }).catch(
    (e) => e
  );
  assert.equal(accepted.code, "missing_order_id");
});

test("M8.1-C6 CLI list mode is read-only and recover never creates orders", () => {
  const cli = readFileSync(CLI, "utf8");
  assert.match(cli, /writes:\s*false/);
  assert.match(cli, /confirm_required/);
  assert.match(cli, /must never call numberOrders\.create/);
  assert.match(cli, /operation_id_required/);
  assert.doesNotMatch(cli, /telnyx\.numberOrders\.create/);
});

test("M8.1-C6 cross-user operation access rejected via binding", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const key = buildUserPurchaseOperationKey({
    ownerUserId: OWNER,
    requestedE164: E164,
    clientOperationId: "c6-cross-user",
  });
  await beginPurchaseOperation(
    {
      operationKey: key,
      channel: "user_purchase",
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
          channel: "user_purchase",
          ownerUserId: OWNER_B,
          requestedE164: E164,
          workerId: "w2",
        },
        { repo }
      ),
    (err) => err.code === "operation_parameter_conflict"
  );
});

test("M8.1-C6 operation id reused with different purchase parameters conflicts", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const key = buildAdminBuyOperationKey({
    ownerUserId: OWNER,
    requestedE164: E164,
    clientOperationId: "c6-param-reuse",
  });
  const keyB = buildAdminBuyOperationKey({
    ownerUserId: OWNER,
    requestedE164: E164_B,
    clientOperationId: "c6-param-reuse",
  });
  assert.equal(key, keyB);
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
          operationKey: keyB,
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

test("M8.1-C6 without clientOperationId does not invent retry idempotency across completed ops", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore();
  const createCalls = { n: 0 };
  const first = await executeAdminNumberPurchase(
    { actorAdminId: ADMIN_ID, ownerUserId: OWNER, phoneNumber: E164 },
    { repo, provider: verifiedProvider({ createCalls }), persistDeps: phones }
  );
  assert.equal(first.ok, true);
  const second = await executeAdminNumberPurchase(
    { actorAdminId: ADMIN_ID, ownerUserId: OWNER, phoneNumber: E164 },
    { repo, provider: verifiedProvider({ createCalls }), persistDeps: phones }
  );
  assert.equal(createCalls.n, 1);
  assert.equal(second.alreadyCompleted || second.operation.status === "completed", true);
});

test("M8.1-C6 SAFE_AUTO_RESUME excludes provider_submitting and requires_operator_review", () => {
  assert.equal(SAFE_AUTO_RESUME_STATUSES.has("provider_submitting"), false);
  assert.equal(SAFE_AUTO_RESUME_STATUSES.has("requires_operator_review"), false);
  assert.equal(SAFE_AUTO_RESUME_STATUSES.has("awaiting_phone_number_resource"), true);
});

test("M8.1-C6 recover provider_submitting without order id is blocked", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const began = await beginPurchaseOperation(
    {
      operationKey: buildAdminBuyOperationKey({
        ownerUserId: OWNER,
        requestedE164: E164,
        clientOperationId: "c6-inflight-recover",
      }),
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
      recoverPurchaseOperation(began.operation._id, {
        repo,
        provider: {
          async retrievePhoneNumber() {
            return { id: PHONE_RESOURCE_ID, phone_number: E164 };
          },
        },
      }),
    (err) => err.code === "provider_submit_inflight"
  );
});
