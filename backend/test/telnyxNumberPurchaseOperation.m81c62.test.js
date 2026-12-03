/**
 * M8.1-C6.2: generation allocation concurrency, release races, resource-id index migration.
 * Mocked provider + in-memory repo / fake collections only.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  beginPurchaseOperation,
  buildAdminBuyOperationKey,
  createMemoryPurchaseOperationRepo,
  executeAdminNumberPurchase,
  markProviderSubmissionUncertain,
  openOrCreateNextNoClientGeneration,
  allowNewLogicalPurchaseAfterCompleted,
  recoverPurchaseOperation,
  advanceWithVerifiedResourceId,
  markProviderOrderAccepted,
  NO_RESUBMIT,
} from "../src/services/telnyxNumberPurchaseOperationService.js";
import {
  OLD_RESOURCE_ID_INDEX_NAME,
  NEW_RESOURCE_ID_INDEX_NAME,
  NEW_RESOURCE_ID_INDEX_SPEC,
  planResourceIdIndexMigration,
  applyResourceIdIndexMigration,
  newIndexMatchesSpec,
  findActiveDuplicateResourceIds,
} from "../src/services/m81PurchaseResourceIdIndexMigration.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATE_CLI = join(__dirname, "../scripts/m81PurchaseResourceIdIndexMigrate.mjs");
const MODEL = join(__dirname, "../src/models/TelnyxNumberPurchaseOperation.js");
const SVC = join(__dirname, "../src/services/telnyxNumberPurchaseOperationService.js");

const OWNER = "owner-user-1";
const OWNER_B = "owner-user-2";
const ADMIN_ID = "admin-user-1";
const E164 = "+15551110001";
const ORDER_ID = "ORDER-C62-001";
const PHONE_RESOURCE_ID = "3045828740757063451";

function mockPhoneStore(initial = []) {
  /** @type {Map<string, object>} */
  const byE164 = new Map();
  for (const row of initial) byE164.set(String(row.phoneNumber), { ...row });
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
              phone_number_id: PHONE_RESOURCE_ID,
              phone_number: E164,
            },
          ],
        },
      };
    },
    async retrieveOrder(orderId) {
      return {
        id: orderId,
        phone_numbers: [{ phone_number_id: PHONE_RESOURCE_ID, phone_number: E164 }],
      };
    },
    async retrievePhoneNumber() {
      return { id: PHONE_RESOURCE_ID, phone_number: E164 };
    },
  };
}

function fakeCollection({ indexes = [], docs = [] } = {}) {
  /** @type {object[]} */
  let idx = indexes.map((i) => ({ ...i }));
  /** @type {object[]} */
  const rows = docs.map((d) => ({ ...d }));
  return {
    async indexes() {
      return idx.map((i) => ({ ...i }));
    },
    find(query = {}, opts = {}) {
      const matched = rows.filter((r) => {
        const or = query.$or;
        if (!or) return true;
        return or.some((clause) => {
          if (clause.telnyxPhoneNumberResourceId === "") {
            return r.telnyxPhoneNumberResourceId === "";
          }
          if (clause.telnyxPhoneNumberResourceId?.$regex) {
            return (
              typeof r.telnyxPhoneNumberResourceId === "string" &&
              clause.telnyxPhoneNumberResourceId.$regex.test(r.telnyxPhoneNumberResourceId)
            );
          }
          return false;
        });
      });
      const limit = opts.limit || matched.length;
      return {
        async toArray() {
          return matched.slice(0, limit).map((r) => ({ ...r }));
        },
      };
    },
    async createIndex(key, options = {}) {
      if (idx.some((i) => i.name === options.name)) {
        const err = new Error(`Index already exists with name ${options.name}`);
        throw err;
      }
      // Simulate duplicate-key failure for active dupes when unique partial would fail
      if (options.unique && options.partialFilterExpression) {
        const dups = await findActiveDuplicateResourceIds(
          {
            aggregate: (pipeline) => ({
              async toArray() {
                // reuse in-memory aggregate below via this.collection pattern — inline
                const matched = rows.filter(
                  (r) =>
                    typeof r.telnyxPhoneNumberResourceId === "string" &&
                    r.telnyxPhoneNumberResourceId &&
                    r.status !== "completed"
                );
                const map = new Map();
                for (const r of matched) {
                  const k = r.telnyxPhoneNumberResourceId;
                  if (!map.has(k)) map.set(k, []);
                  map.get(k).push(r);
                }
                return [...map.entries()]
                  .filter(([, v]) => v.length > 1)
                  .map(([id, v]) => ({
                    _id: id,
                    count: v.length,
                    statuses: [...new Set(v.map((x) => x.status))],
                    operationKeys: v.map((x) => x.operationKey),
                    ids: v.map((x) => x._id),
                  }));
              },
            }),
          },
          5
        );
        if (dups.length) {
          const err = new Error("E11000 duplicate key error");
          throw err;
        }
      }
      idx.push({ key, ...options, name: options.name });
      return options.name;
    },
    async dropIndex(name) {
      const before = idx.length;
      idx = idx.filter((i) => i.name !== name);
      if (idx.length === before) {
        throw new Error(`index not found ${name}`);
      }
    },
    aggregate(pipeline) {
      // Minimal aggregate for our two pipelines
      const match = pipeline[0]?.$match || {};
      let filtered = rows.filter((r) => {
        if (match.telnyxPhoneNumberResourceId?.$type === "string") {
          if (typeof r.telnyxPhoneNumberResourceId !== "string") return false;
          if (match.telnyxPhoneNumberResourceId.$gt === "" && !r.telnyxPhoneNumberResourceId) {
            return false;
          }
        }
        if (match.status === "completed" && r.status !== "completed") return false;
        if (match.status?.$ne === "completed" && r.status === "completed") return false;
        if (match.status?.$in && !match.status.$in.includes(r.status)) return false;
        return true;
      });
      const group = pipeline[1]?.$group;
      const map = new Map();
      for (const r of filtered) {
        const id = r[group._id.replace(/^\$/, "")];
        if (!map.has(id)) {
          map.set(id, {
            _id: id,
            count: 0,
            statuses: new Set(),
            operationKeys: [],
            ids: [],
          });
        }
        const g = map.get(id);
        g.count += 1;
        g.statuses.add(r.status);
        g.operationKeys.push(r.operationKey);
        g.ids.push(r._id);
      }
      const matched = [...map.values()]
        .filter((g) => g.count > 1)
        .map((g) => ({
          ...g,
          statuses: [...g.statuses],
        }));
      const limit = pipeline.find((p) => p.$limit)?.$limit || matched.length;
      return {
        async toArray() {
          return matched.slice(0, limit);
        },
      };
    },
  };
}

test("M8.1-C6.2 source: atomic openOrCreate + migration CLI safety", () => {
  const svc = readFileSync(SVC, "utf8");
  const model = readFileSync(MODEL, "utf8");
  const cli = readFileSync(MIGRATE_CLI, "utf8");
  assert.match(svc, /openOrCreateNextNoClientGeneration/);
  assert.match(svc, /number_active_during_submit_claim/);
  assert.match(model, /telnyxPhoneNumberResourceId_unique_active_isolation/);
  assert.match(model, /Do NOT register/);
  assert.doesNotMatch(
    model,
    /schema\.index\(\s*\{\s*telnyxPhoneNumberResourceId[\s\S]*unique_active_isolation/
  );
  assert.match(cli, /dry_run/);
  assert.match(cli, /confirm_required|confirm/);
  assert.match(cli, /M81_ALLOW_NONLOCAL_INDEX_MIGRATE/);
  assert.match(cli, /database_identity_mismatch/);
  assert.match(cli, /OLD_RESOURCE_ID_INDEX_NAME|apply-drop-old/);
});

test("M8.1-C6.2 concurrent generation allocation coalesces on one :gN", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore();
  const createCalls = { n: 0 };
  const first = await executeAdminNumberPurchase(
    { actorAdminId: ADMIN_ID, ownerUserId: OWNER, phoneNumber: E164 },
    { repo, provider: verifiedProvider({ createCalls }), persistDeps: phones }
  );
  assert.equal(first.ok, true);
  phones.byE164.get(E164).status = "released";

  const results = await Promise.all([
    beginPurchaseOperation(
      {
        operationKey: buildAdminBuyOperationKey({ ownerUserId: OWNER, requestedE164: E164 }),
        channel: "admin_buy",
        actorAdminId: ADMIN_ID,
        ownerUserId: OWNER,
        requestedE164: E164,
        workerId: "c1",
        lockMs: 60_000,
      },
      { repo, findPhoneNumber: phones.findPhoneNumber }
    ),
    beginPurchaseOperation(
      {
        operationKey: buildAdminBuyOperationKey({ ownerUserId: OWNER, requestedE164: E164 }),
        channel: "admin_buy",
        actorAdminId: ADMIN_ID,
        ownerUserId: OWNER,
        requestedE164: E164,
        workerId: "c2",
        lockMs: 60_000,
      },
      { repo, findPhoneNumber: phones.findPhoneNumber }
    ),
  ]);
  const keys = new Set(results.map((r) => r.operation.operationKey));
  assert.equal(keys.size, 1);
  assert.equal([...keys][0], `admin_buy:${OWNER}:${E164}:g2`);
  assert.equal(results.filter((r) => r.maySubmitProviderOrder).length, 1);
  assert.equal(String(results[0].operation._id), String(results[1].operation._id));
});

test("M8.1-C6.2 retry during generation allocation resolves to same generation", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore([
    {
      _id: "pn1",
      userId: OWNER,
      phoneNumber: E164,
      status: "released",
      telnyxPhoneNumberId: PHONE_RESOURCE_ID,
    },
  ]);
  // Seed completed root
  await repo.findOneAndUpdate(
    { operationKey: `admin_buy:${OWNER}:${E164}` },
    {
      $setOnInsert: {
        operationKey: `admin_buy:${OWNER}:${E164}`,
        channel: "admin_buy",
        ownerUserId: OWNER,
        requestedE164: E164,
        status: "completed",
        phoneNumberDocId: "pn1",
        telnyxPhoneNumberResourceId: PHONE_RESOURCE_ID,
        version: 1,
      },
    },
    { upsert: true, new: true }
  );
  const a = await beginPurchaseOperation(
    {
      operationKey: buildAdminBuyOperationKey({ ownerUserId: OWNER, requestedE164: E164 }),
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "t1",
      lockMs: 60_000,
    },
    { repo, findPhoneNumber: phones.findPhoneNumber }
  );
  assert.equal(a.maySubmitProviderOrder, true);
  const b = await beginPurchaseOperation(
    {
      operationKey: buildAdminBuyOperationKey({ ownerUserId: OWNER, requestedE164: E164 }),
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "t2",
      lockMs: 60_000,
    },
    { repo, findPhoneNumber: phones.findPhoneNumber }
  );
  assert.equal(b.maySubmitProviderOrder, false);
  assert.equal(b.operation.operationKey, a.operation.operationKey);
  assert.equal(b.reason, "provider_submit_inflight");
});

test("M8.1-C6.2 process interruption before insert — retry allocates same empty :gN via upsert", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const peeked = await openOrCreateNextNoClientGeneration(`admin_buy:${OWNER}:${E164}`, {
    channel: "admin_buy",
    actorAdminId: ADMIN_ID,
    ownerUserId: OWNER,
    requestedE164: E164,
    repo,
  });
  assert.equal(peeked.operationKey, `admin_buy:${OWNER}:${E164}:g2`);
  const again = await openOrCreateNextNoClientGeneration(`admin_buy:${OWNER}:${E164}`, {
    channel: "admin_buy",
    actorAdminId: ADMIN_ID,
    ownerUserId: OWNER,
    requestedE164: E164,
    repo,
  });
  assert.equal(String(again._id), String(peeked._id));
});

test("M8.1-C6.2 unresolved previous purchase blocks generation advancement", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore([
    {
      _id: "pn1",
      userId: OWNER,
      phoneNumber: E164,
      status: "released",
      telnyxPhoneNumberId: PHONE_RESOURCE_ID,
    },
  ]);
  await repo.findOneAndUpdate(
    { operationKey: `admin_buy:${OWNER}:${E164}` },
    {
      $setOnInsert: {
        operationKey: `admin_buy:${OWNER}:${E164}`,
        channel: "admin_buy",
        ownerUserId: OWNER,
        requestedE164: E164,
        status: "completed",
        phoneNumberDocId: "pn1",
        version: 1,
      },
    },
    { upsert: true, new: true }
  );
  const g2 = await openOrCreateNextNoClientGeneration(`admin_buy:${OWNER}:${E164}`, {
    channel: "admin_buy",
    ownerUserId: OWNER,
    requestedE164: E164,
    repo,
  });
  await markProviderSubmissionUncertain(g2, { detail: "uncertain", repo });
  const next = await beginPurchaseOperation(
    {
      operationKey: buildAdminBuyOperationKey({ ownerUserId: OWNER, requestedE164: E164 }),
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "block",
    },
    { repo, findPhoneNumber: phones.findPhoneNumber }
  );
  assert.equal(next.maySubmitProviderOrder, false);
  assert.equal(next.operation.operationKey, `admin_buy:${OWNER}:${E164}:g2`);
  assert.equal(next.operation.status, "requires_operator_review");
  assert.equal(NO_RESUBMIT.has("requires_operator_review"), true);
});

test("M8.1-C6.2 cross-owner active number blocks new generation / submit", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore([
    {
      _id: "pn1",
      userId: OWNER_B,
      phoneNumber: E164,
      status: "active",
      telnyxPhoneNumberId: PHONE_RESOURCE_ID,
    },
  ]);
  await repo.findOneAndUpdate(
    { operationKey: `admin_buy:${OWNER}:${E164}` },
    {
      $setOnInsert: {
        operationKey: `admin_buy:${OWNER}:${E164}`,
        channel: "admin_buy",
        ownerUserId: OWNER,
        requestedE164: E164,
        status: "completed",
        phoneNumberDocId: "pn-old",
        version: 1,
      },
    },
    { upsert: true, new: true }
  );
  const began = await beginPurchaseOperation(
    {
      operationKey: buildAdminBuyOperationKey({ ownerUserId: OWNER, requestedE164: E164 }),
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "xowner",
    },
    { repo, findPhoneNumber: phones.findPhoneNumber }
  );
  assert.equal(began.maySubmitProviderOrder, false);
  assert.equal(began.reason, "already_completed");
});

test("M8.1-C6.2 release failure / still-active after gate refuses submit claim", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  let status = "released";
  const phones = {
    async findPhoneNumber() {
      return {
        _id: "pn1",
        userId: OWNER,
        phoneNumber: E164,
        status,
        telnyxPhoneNumberId: PHONE_RESOURCE_ID,
      };
    },
  };
  await repo.findOneAndUpdate(
    { operationKey: `admin_buy:${OWNER}:${E164}` },
    {
      $setOnInsert: {
        operationKey: `admin_buy:${OWNER}:${E164}`,
        channel: "admin_buy",
        ownerUserId: OWNER,
        requestedE164: E164,
        status: "completed",
        phoneNumberDocId: "pn1",
        version: 1,
      },
    },
    { upsert: true, new: true }
  );
  // Flip back to active after generation open (simulates failed/partial release race).
  const beganPromise = beginPurchaseOperation(
    {
      operationKey: buildAdminBuyOperationKey({ ownerUserId: OWNER, requestedE164: E164 }),
      channel: "admin_buy",
      actorAdminId: ADMIN_ID,
      ownerUserId: OWNER,
      requestedE164: E164,
      workerId: "race-rel",
    },
    {
      repo,
      findPhoneNumber: async (q) => {
        const row = await phones.findPhoneNumber(q);
        // After first released observation for allowNew, subsequent reads see active.
        status = "active";
        return row;
      },
    }
  );
  const began = await beganPromise;
  assert.equal(began.maySubmitProviderOrder, false);
});

test("M8.1-C6.2 orphan completed phoneNumberDocId without row blocks new generation", async () => {
  assert.equal(
    await allowNewLogicalPurchaseAfterCompleted(
      {
        ownerUserId: OWNER,
        requestedE164: E164,
        completedOperation: { phoneNumberDocId: "missing-doc" },
      },
      { findPhoneNumber: async () => null }
    ),
    false
  );
});

test("M8.1-C6.2 same resource ID: completed historical + active new coexist in memory repo", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const a = await beginPurchaseOperation(
    {
      operationKey: "admin_buy:o1:+15550001111",
      channel: "admin_buy",
      ownerUserId: "o1",
      requestedE164: "+15550001111",
      workerId: "w1",
    },
    { repo }
  );
  let op = await markProviderOrderAccepted(a.operation, { orderId: "ORD-1", repo });
  op = await advanceWithVerifiedResourceId(op, { resourceId: PHONE_RESOURCE_ID, repo });
  // complete via cas path
  const { markPurchaseCompleted } = await import(
    "../src/services/telnyxNumberPurchaseOperationService.js"
  );
  op = await markPurchaseCompleted(op, { phoneNumberDocId: "pn1", repo });
  assert.equal(op.status, "completed");

  const b = await beginPurchaseOperation(
    {
      operationKey: "admin_buy:o1:+15550001111:g2",
      channel: "admin_buy",
      ownerUserId: "o1",
      requestedE164: "+15550001111",
      workerId: "w2",
    },
    { repo }
  );
  let op2 = await markProviderOrderAccepted(b.operation, { orderId: "ORD-2", repo });
  op2 = await advanceWithVerifiedResourceId(op2, { resourceId: PHONE_RESOURCE_ID, repo });
  assert.equal(op2.telnyxPhoneNumberResourceId, PHONE_RESOURCE_ID);
  assert.equal(op2.status, "phone_number_resource_verified");
});

test("M8.1-C6.2 duplicate resource ID across two active ops is rejected", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const a = await beginPurchaseOperation(
    {
      operationKey: "admin_buy:dup-a:+15550001111",
      channel: "admin_buy",
      ownerUserId: "dup-a",
      requestedE164: "+15550001111",
      workerId: "w1",
    },
    { repo }
  );
  let opa = await markProviderOrderAccepted(a.operation, { orderId: "ORD-A", repo });
  opa = await advanceWithVerifiedResourceId(opa, { resourceId: PHONE_RESOURCE_ID, repo });
  assert.equal(opa.status, "phone_number_resource_verified");

  const b = await beginPurchaseOperation(
    {
      operationKey: "admin_buy:dup-b:+15550002222",
      channel: "admin_buy",
      ownerUserId: "dup-b",
      requestedE164: "+15550002222",
      workerId: "w2",
    },
    { repo }
  );
  let opb = await markProviderOrderAccepted(b.operation, { orderId: "ORD-B", repo });
  opb = await advanceWithVerifiedResourceId(opb, { resourceId: PHONE_RESOURCE_ID, repo });
  assert.equal(opb.status, "requires_operator_review");
  assert.equal(opb.lastErrorCode, "duplicate_phone_number_resource_id");
});

test("M8.1-C6.2 recovery by operation id remains deterministic with shared historical resource ids", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const phones = mockPhoneStore();
  const began = await beginPurchaseOperation(
    {
      operationKey: "admin_buy:rec:+15550003333:g2",
      channel: "admin_buy",
      ownerUserId: OWNER,
      requestedE164: "+15550003333",
      workerId: "w1",
    },
    { repo }
  );
  let op = await markProviderOrderAccepted(began.operation, { orderId: "ORD-REC", repo });
  op = await advanceWithVerifiedResourceId(op, { resourceId: PHONE_RESOURCE_ID, repo });
  const recovered = await recoverPurchaseOperation(op._id, {
    repo,
    persistDeps: phones,
    workerId: "w1",
    provider: {
      async retrieveOrder() {
        return {
          id: "ORD-REC",
          phone_numbers: [
            { phone_number_id: PHONE_RESOURCE_ID, phone_number: "+15550003333" },
          ],
        };
      },
      async retrievePhoneNumber() {
        return { id: PHONE_RESOURCE_ID, phone_number: "+15550003333" };
      },
    },
  });
  assert.equal(recovered.outcome, "completed");
  assert.equal(String(recovered.operation._id), String(op._id));
});

test("M8.1-C6.2 migration dry-run detects active duplicates and refuses create", async () => {
  const coll = fakeCollection({
    indexes: [
      {
        name: OLD_RESOURCE_ID_INDEX_NAME,
        key: { telnyxPhoneNumberResourceId: 1 },
        unique: true,
        sparse: true,
      },
    ],
    docs: [
      {
        _id: "1",
        operationKey: "a",
        status: "awaiting_phone_number_resource",
        telnyxPhoneNumberResourceId: "RID-1",
      },
      {
        _id: "2",
        operationKey: "b",
        status: "provider_order_accepted",
        telnyxPhoneNumberResourceId: "RID-1",
      },
    ],
  });
  const plan = await planResourceIdIndexMigration(coll, {
    databaseIdentity: { looksLocal: true, databaseName: "test" },
  });
  assert.equal(plan.activeDuplicates.length, 1);
  assert.equal(plan.canCreateNewIndex, false);
  const applied = await applyResourceIdIndexMigration(coll, {
    applyCreate: true,
    applyDropOld: true,
  });
  assert.equal(applied.ok, false);
  assert.equal(applied.droppedOld, false);
});

test("M8.1-C6.2 migration create then drop is ordered; rerun idempotent", async () => {
  const coll = fakeCollection({
    indexes: [
      {
        name: OLD_RESOURCE_ID_INDEX_NAME,
        key: { telnyxPhoneNumberResourceId: 1 },
        unique: true,
        sparse: true,
      },
      { name: "_id_", key: { _id: 1 } },
    ],
    docs: [
      {
        _id: "c1",
        operationKey: "hist",
        status: "completed",
        telnyxPhoneNumberResourceId: "RID-SAME",
      },
      {
        _id: "c2",
        operationKey: "hist2",
        status: "completed",
        telnyxPhoneNumberResourceId: "RID-SAME",
      },
    ],
  });
  const dry = await applyResourceIdIndexMigration(coll, {});
  assert.equal(dry.reason, "dry_run");
  assert.equal(dry.droppedOld, false);

  const created = await applyResourceIdIndexMigration(coll, {
    applyCreate: true,
    applyDropOld: false,
  });
  assert.equal(created.ok, true);
  assert.equal(created.created, true);
  assert.equal(created.droppedOld, false);
  assert.equal(newIndexMatchesSpec((await coll.indexes()).find((i) => i.name === NEW_RESOURCE_ID_INDEX_NAME)), true);

  const dropped = await applyResourceIdIndexMigration(coll, {
    applyCreate: true,
    applyDropOld: true,
  });
  assert.equal(dropped.ok, true);
  assert.equal(dropped.droppedOld, true);
  assert.equal(
    (await coll.indexes()).some((i) => i.name === OLD_RESOURCE_ID_INDEX_NAME),
    false
  );
  assert.equal(
    (await coll.indexes()).some((i) => i.name === "_id_"),
    true
  );

  const rerun = await applyResourceIdIndexMigration(coll, {
    applyCreate: true,
    applyDropOld: true,
  });
  assert.equal(rerun.ok, true);
});

test("M8.1-C6.2 migration create failure preserves old index", async () => {
  const coll = fakeCollection({
    indexes: [
      {
        name: OLD_RESOURCE_ID_INDEX_NAME,
        key: { telnyxPhoneNumberResourceId: 1 },
        unique: true,
        sparse: true,
      },
    ],
    docs: [
      {
        _id: "1",
        operationKey: "a",
        status: "submitting",
        telnyxPhoneNumberResourceId: "RID-X",
      },
      {
        _id: "2",
        operationKey: "b",
        status: "failed_retryable",
        telnyxPhoneNumberResourceId: "RID-X",
      },
    ],
  });
  const result = await applyResourceIdIndexMigration(coll, {
    applyCreate: true,
    applyDropOld: true,
  });
  assert.equal(result.ok, false);
  assert.equal(result.droppedOld, false);
  assert.equal(
    (await coll.indexes()).some((i) => i.name === OLD_RESOURCE_ID_INDEX_NAME),
    true
  );
});

test("M8.1-C6.2 new index spec excludes empty string via $gt", () => {
  const partial = NEW_RESOURCE_ID_INDEX_SPEC.options.partialFilterExpression;
  assert.deepEqual(partial.telnyxPhoneNumberResourceId, {
    $type: "string",
    $gt: "",
  });
  assert.ok(Array.isArray(partial.status.$in));
  assert.equal(partial.status.$in.includes("completed"), false);
  assert.equal(NEW_RESOURCE_ID_INDEX_SPEC.options.name, NEW_RESOURCE_ID_INDEX_NAME);
});

test("M8.1-C6.2 empty/null resource ids do not collide under active uniqueness (memory)", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const a = await beginPurchaseOperation(
    {
      operationKey: "admin_buy:n1:+15550000001",
      channel: "admin_buy",
      ownerUserId: "n1",
      requestedE164: "+15550000001",
      workerId: "w1",
    },
    { repo }
  );
  const b = await beginPurchaseOperation(
    {
      operationKey: "admin_buy:n2:+15550000002",
      channel: "admin_buy",
      ownerUserId: "n2",
      requestedE164: "+15550000002",
      workerId: "w2",
    },
    { repo }
  );
  assert.equal(a.operation.telnyxPhoneNumberResourceId ?? null, null);
  assert.equal(b.operation.telnyxPhoneNumberResourceId ?? null, null);
});
