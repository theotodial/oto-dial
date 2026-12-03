/**
 * M8.1-C6.3: resource-id index empty-string semantics + startup/migration authority.
 * Mocked / in-memory only — does NOT prove live MongoDB partial-index engine behavior.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import TelnyxNumberPurchaseOperation from "../src/models/TelnyxNumberPurchaseOperation.js";
import {
  createMemoryPurchaseOperationRepo,
  beginPurchaseOperation,
  markProviderOrderAccepted,
  advanceWithVerifiedResourceId,
} from "../src/services/telnyxNumberPurchaseOperationService.js";
import {
  RESOURCE_ID_ACTIVE_PARTIAL_FILTER,
  NEW_RESOURCE_ID_INDEX_NAME,
  OLD_RESOURCE_ID_INDEX_NAME,
  NEW_RESOURCE_ID_INDEX_SPEC,
  RESOURCE_ID_INDEXED_STATUSES,
  isInvalidStoredResourceId,
  findInvalidResourceIdValues,
  findActiveDuplicateResourceIds,
  planResourceIdIndexMigration,
  applyResourceIdIndexMigration,
  newIndexMatchesSpec,
} from "../src/services/m81PurchaseResourceIdIndexMigration.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MODEL = join(__dirname, "../src/models/TelnyxNumberPurchaseOperation.js");
const INDEX_JS = join(__dirname, "../index.js");
const MIGRATE = join(__dirname, "../scripts/m81PurchaseResourceIdIndexMigrate.mjs");
const MIGRATE_SVC = join(
  __dirname,
  "../src/services/m81PurchaseResourceIdIndexMigration.js"
);

function fakeCollection({ indexes = [], docs = [] } = {}) {
  let idx = indexes.map((i) => ({ ...i }));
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
      return {
        async toArray() {
          return matched.slice(0, opts.limit || matched.length);
        },
      };
    },
    async createIndex(key, options = {}) {
      if (idx.some((i) => i.name === options.name)) {
        throw new Error(`Index already exists with name ${options.name}`);
      }
      const dups = await findActiveDuplicateResourceIds(
        {
          aggregate: () => ({
            async toArray() {
              const map = new Map();
              for (const r of rows) {
                if (
                  typeof r.telnyxPhoneNumberResourceId === "string" &&
                  r.telnyxPhoneNumberResourceId > "" &&
                  r.status !== "completed"
                ) {
                  const k = r.telnyxPhoneNumberResourceId;
                  if (!map.has(k)) map.set(k, []);
                  map.get(k).push(r);
                }
              }
              return [...map.entries()]
                .filter(([, v]) => v.length > 1)
                .map(([id, v]) => ({
                  _id: id,
                  count: v.length,
                  statuses: v.map((x) => x.status),
                  operationKeys: v.map((x) => x.operationKey),
                  ids: v.map((x) => x._id),
                }));
            },
          }),
        },
        5
      );
      if (dups.length) throw new Error("E11000 duplicate key error");
      idx.push({ key, ...options, name: options.name });
      return options.name;
    },
    async dropIndex(name) {
      const before = idx.length;
      idx = idx.filter((i) => i.name !== name);
      if (idx.length === before) throw new Error(`index not found ${name}`);
    },
    aggregate(pipeline) {
      const match = pipeline[0]?.$match || {};
      let filtered = rows.filter((r) => {
        const rid = r.telnyxPhoneNumberResourceId;
        if (match.telnyxPhoneNumberResourceId) {
          if (typeof rid !== "string") return false;
          if (match.telnyxPhoneNumberResourceId.$gt === "" && !(rid > "")) return false;
        }
        if (match.status === "completed" && r.status !== "completed") return false;
        if (match.status?.$ne === "completed" && r.status === "completed") return false;
        if (match.status?.$in && !match.status.$in.includes(r.status)) return false;
        return true;
      });
      const group = pipeline[1]?.$group;
      const map = new Map();
      for (const r of filtered) {
        const id = r.telnyxPhoneNumberResourceId;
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
        .map((g) => ({ ...g, statuses: [...g.statuses] }));
      const limit = pipeline.find((p) => p.$limit)?.$limit || matched.length;
      return {
        async toArray() {
          return matched.slice(0, limit);
        },
      };
    },
  };
}

test("M8.1-C6.3 mocked: corrected partial filter excludes empty string", () => {
  assert.equal(RESOURCE_ID_ACTIVE_PARTIAL_FILTER.telnyxPhoneNumberResourceId.$gt, "");
  assert.ok(Array.isArray(RESOURCE_ID_ACTIVE_PARTIAL_FILTER.status.$in));
  assert.equal(RESOURCE_ID_ACTIVE_PARTIAL_FILTER.status.$in.includes("completed"), false);
  assert.deepEqual(
    NEW_RESOURCE_ID_INDEX_SPEC.options.partialFilterExpression,
    RESOURCE_ID_ACTIVE_PARTIAL_FILTER
  );
});

test("M8.1-C6.3 mocked: isInvalidStoredResourceId for empty/whitespace/null", () => {
  assert.equal(isInvalidStoredResourceId(null), false);
  assert.equal(isInvalidStoredResourceId(undefined), false);
  assert.equal(isInvalidStoredResourceId(""), true);
  assert.equal(isInvalidStoredResourceId("   "), true);
  assert.equal(isInvalidStoredResourceId("\t"), true);
  assert.equal(isInvalidStoredResourceId("3045828740757063451"), false);
});

test("M8.1-C6.3 mocked: invalid ID scanner finds empty and whitespace", async () => {
  const coll = fakeCollection({
    docs: [
      { _id: "1", operationKey: "a", status: "submitting", telnyxPhoneNumberResourceId: "" },
      { _id: "2", operationKey: "b", status: "completed", telnyxPhoneNumberResourceId: "  " },
      { _id: "3", operationKey: "c", status: "submitting", telnyxPhoneNumberResourceId: null },
      {
        _id: "4",
        operationKey: "d",
        status: "submitting",
        telnyxPhoneNumberResourceId: "RID-OK",
      },
    ],
  });
  const invalid = await findInvalidResourceIdValues(coll, 20);
  assert.equal(invalid.length, 2);
  assert.ok(invalid.some((r) => r.kind === "empty_string"));
  assert.ok(invalid.some((r) => r.kind === "whitespace_only"));
});

test("M8.1-C6.3 mocked: empty strings are not active duplicates under $gt filter", async () => {
  const coll = fakeCollection({
    docs: [
      { _id: "1", operationKey: "a", status: "submitting", telnyxPhoneNumberResourceId: "" },
      { _id: "2", operationKey: "b", status: "failed_retryable", telnyxPhoneNumberResourceId: "" },
      {
        _id: "3",
        operationKey: "c",
        status: "submitting",
        telnyxPhoneNumberResourceId: "RID-1",
      },
    ],
  });
  const dups = await findActiveDuplicateResourceIds(coll);
  assert.equal(dups.length, 0);
  const plan = await planResourceIdIndexMigration(coll);
  assert.equal(plan.canCreateNewIndex, false);
  assert.equal(plan.invalidResourceIds.length, 2);
  assert.ok(
    plan.blockers.some((w) => w.code === "invalid_empty_or_whitespace_resource_ids")
  );
});

test("M8.1-C6.3 mocked: duplicate valid IDs still block create", async () => {
  const coll = fakeCollection({
    indexes: [{ name: OLD_RESOURCE_ID_INDEX_NAME, key: { telnyxPhoneNumberResourceId: 1 }, unique: true, sparse: true }],
    docs: [
      {
        _id: "1",
        operationKey: "a",
        status: "awaiting_phone_number_resource",
        telnyxPhoneNumberResourceId: "RID-DUP",
      },
      {
        _id: "2",
        operationKey: "b",
        status: "provider_order_accepted",
        telnyxPhoneNumberResourceId: "RID-DUP",
      },
    ],
  });
  const applied = await applyResourceIdIndexMigration(coll, {
    applyCreate: true,
    applyDropOld: true,
  });
  assert.equal(applied.ok, false);
  assert.equal(applied.droppedOld, false);
});

test("M8.1-C6.3 mocked: memory writers coerce empty/whitespace via normalize path", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const began = await beginPurchaseOperation(
    {
      operationKey: "admin_buy:c63:+15550009999",
      channel: "admin_buy",
      ownerUserId: "c63",
      requestedE164: "+15550009999",
      workerId: "w1",
    },
    { repo }
  );
  await assert.rejects(
    () => markProviderOrderAccepted(began.operation, { orderId: "  ", repo }),
    (err) => err.code === "missing_order_id"
  );
  let op = await markProviderOrderAccepted(began.operation, { orderId: "ORD-C63", repo });
  await assert.rejects(
    () => advanceWithVerifiedResourceId(op, { resourceId: "   ", repo }),
    (err) => err.code === "missing_phone_number_resource_id"
  );
});

test("M8.1-C6.3 mocked: direct bypass empty string does not unique-collide in memory repo", async () => {
  const repo = createMemoryPurchaseOperationRepo();
  const a = await beginPurchaseOperation(
    {
      operationKey: "admin_buy:bypass-a:+15550001111",
      channel: "admin_buy",
      ownerUserId: "ba",
      requestedE164: "+15550001111",
      workerId: "w1",
    },
    { repo }
  );
  const b = await beginPurchaseOperation(
    {
      operationKey: "admin_buy:bypass-b:+15550002222",
      channel: "admin_buy",
      ownerUserId: "bb",
      requestedE164: "+15550002222",
      workerId: "w2",
    },
    { repo }
  );
  // Simulate direct update bypassing setters (raw empty string on both).
  await repo.findOneAndUpdate(
    { _id: a.operation._id, version: a.operation.version },
    { $set: { telnyxPhoneNumberResourceId: "" }, $inc: { version: 1 } },
    { new: true }
  );
  await repo.findOneAndUpdate(
    { _id: b.operation._id, version: b.operation.version },
    { $set: { telnyxPhoneNumberResourceId: "" }, $inc: { version: 1 } },
    { new: true }
  );
  const a2 = await repo.findOne({ _id: a.operation._id });
  const b2 = await repo.findOne({ _id: b.operation._id });
  assert.equal(a2.telnyxPhoneNumberResourceId, "");
  assert.equal(b2.telnyxPhoneNumberResourceId, "");
});

test("M8.1-C6.3 mocked: Mongoose schema does not register unique active isolation index", () => {
  const registered = TelnyxNumberPurchaseOperation.schema.indexes();
  const uniqueActive = registered.filter((entry) => {
    const opts = entry[1] || {};
    return opts.name === NEW_RESOURCE_ID_INDEX_NAME || opts.unique === true && entry[0]?.telnyxPhoneNumberResourceId;
  });
  assert.equal(
    uniqueActive.filter((e) => (e[1] || {}).name === NEW_RESOURCE_ID_INDEX_NAME).length,
    0
  );
  const modelSrc = readFileSync(MODEL, "utf8");
  assert.match(modelSrc, /Do NOT register/);
  assert.match(modelSrc, /m81PurchaseResourceIdIndexMigrate/);
});

test("M8.1-C6.3 mocked: startup ensurePerformanceIndexes does not touch purchase resource-id index", () => {
  const indexJs = readFileSync(INDEX_JS, "utf8");
  assert.match(indexJs, /ensurePerformanceIndexes/);
  assert.doesNotMatch(indexJs, /telnyxPhoneNumberResourceId_unique/);
  assert.doesNotMatch(indexJs, /TelnyxNumberPurchaseOperation/);
  assert.doesNotMatch(indexJs, /syncIndexes/);
});

test("M8.1-C6.3 mocked: migration CLI is sole create/drop authority for unique active index", () => {
  const cli = readFileSync(MIGRATE, "utf8");
  const svc = readFileSync(MIGRATE_SVC, "utf8");
  assert.match(cli, /Sole controlled authority/);
  assert.match(svc, /\$gt:\s*""/);
  assert.match(svc, /findInvalidResourceIdValues/);
});

test("M8.1-C6.3 mocked: startup with old-only / new-only / both indexes — plan is safe", async () => {
  const oldOnly = fakeCollection({
    indexes: [
      {
        name: OLD_RESOURCE_ID_INDEX_NAME,
        key: { telnyxPhoneNumberResourceId: 1 },
        unique: true,
        sparse: true,
      },
    ],
  });
  const newOnly = fakeCollection({
    indexes: [
      {
        name: NEW_RESOURCE_ID_INDEX_NAME,
        key: { telnyxPhoneNumberResourceId: 1 },
        unique: true,
        partialFilterExpression: {
          telnyxPhoneNumberResourceId: { $type: "string", $gt: "" },
          status: { $in: [...RESOURCE_ID_INDEXED_STATUSES] },
        },
      },
    ],
  });
  const both = fakeCollection({
    indexes: [
      {
        name: OLD_RESOURCE_ID_INDEX_NAME,
        key: { telnyxPhoneNumberResourceId: 1 },
        unique: true,
        sparse: true,
      },
      {
        name: NEW_RESOURCE_ID_INDEX_NAME,
        key: { telnyxPhoneNumberResourceId: 1 },
        unique: true,
        partialFilterExpression: {
          telnyxPhoneNumberResourceId: { $type: "string", $gt: "" },
          status: { $in: [...RESOURCE_ID_INDEXED_STATUSES] },
        },
      },
      { name: "_id_", key: { _id: 1 } },
    ],
  });

  const pOld = await planResourceIdIndexMigration(oldOnly);
  assert.equal(pOld.newIndexVerified, false);
  assert.equal(pOld.canCreateNewIndex, true);

  const pNew = await planResourceIdIndexMigration(newOnly);
  assert.equal(pNew.newIndexVerified, true);
  assert.equal(newIndexMatchesSpec(pNew.inspection.newIndex), true);

  const pBoth = await planResourceIdIndexMigration(both);
  assert.equal(pBoth.newIndexVerified, true);
  assert.equal(pBoth.canDropOldIndex, true);
});

test("M8.1-C6.3 mocked: interrupted migration — create then fail verify preserves old", async () => {
  const coll = fakeCollection({
    indexes: [
      {
        name: OLD_RESOURCE_ID_INDEX_NAME,
        key: { telnyxPhoneNumberResourceId: 1 },
        unique: true,
        sparse: true,
      },
    ],
  });
  const created = await applyResourceIdIndexMigration(coll, {
    applyCreate: true,
    applyDropOld: false,
  });
  assert.equal(created.ok, true);
  assert.equal(
    (await coll.indexes()).some((i) => i.name === OLD_RESOURCE_ID_INDEX_NAME),
    true
  );

  // Replace new index with a wrong partial filter (simulates interrupted/bad create).
  await coll.dropIndex(NEW_RESOURCE_ID_INDEX_NAME);
  await coll.createIndex(
    { telnyxPhoneNumberResourceId: 1 },
    {
      unique: true,
      name: NEW_RESOURCE_ID_INDEX_NAME,
      partialFilterExpression: {
        telnyxPhoneNumberResourceId: { $type: "string" },
      },
    }
  );
  const refuse = await applyResourceIdIndexMigration(coll, {
    applyCreate: false,
    applyDropOld: true,
  });
  assert.equal(refuse.ok, false);
  assert.equal(refuse.droppedOld, false);
  assert.equal(refuse.reason, "new_index_not_verified");
  assert.equal(
    (await coll.indexes()).some((i) => i.name === OLD_RESOURCE_ID_INDEX_NAME),
    true
  );
});

test("M8.1-C6.3 mocked: create failure preserves old; rerun after clean is idempotent", async () => {
  const blocked = fakeCollection({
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
        telnyxPhoneNumberResourceId: "SAME",
      },
      {
        _id: "2",
        operationKey: "b",
        status: "submitting",
        telnyxPhoneNumberResourceId: "SAME",
      },
    ],
  });
  const fail = await applyResourceIdIndexMigration(blocked, {
    applyCreate: true,
    applyDropOld: true,
  });
  assert.equal(fail.ok, false);
  assert.equal(fail.droppedOld, false);

  const clean = fakeCollection({
    indexes: [
      {
        name: OLD_RESOURCE_ID_INDEX_NAME,
        key: { telnyxPhoneNumberResourceId: 1 },
        unique: true,
        sparse: true,
      },
      { name: "telnyxPhoneNumberResourceId_1", key: { telnyxPhoneNumberResourceId: 1 } },
    ],
  });
  const ok1 = await applyResourceIdIndexMigration(clean, {
    applyCreate: true,
    applyDropOld: true,
  });
  assert.equal(ok1.ok, true);
  assert.equal(ok1.droppedOld, true);
  assert.equal(
    (await clean.indexes()).some((i) => i.name === "telnyxPhoneNumberResourceId_1"),
    true
  );
  const ok2 = await applyResourceIdIndexMigration(clean, {
    applyCreate: true,
    applyDropOld: true,
  });
  assert.equal(ok2.ok, true);
});

test("M8.1-C6.3 mocked: scanner and index partial filter stay consistent", async () => {
  assert.deepEqual(
    NEW_RESOURCE_ID_INDEX_SPEC.options.partialFilterExpression,
    RESOURCE_ID_ACTIVE_PARTIAL_FILTER
  );
  const coll = fakeCollection({
    docs: [
      {
        _id: "1",
        operationKey: "a",
        status: "submitting",
        telnyxPhoneNumberResourceId: "X",
      },
      {
        _id: "2",
        operationKey: "b",
        status: "submitting",
        telnyxPhoneNumberResourceId: "X",
      },
      {
        _id: "3",
        operationKey: "c",
        status: "submitting",
        telnyxPhoneNumberResourceId: "",
      },
    ],
  });
  const dups = await findActiveDuplicateResourceIds(coll);
  assert.equal(dups.length, 1);
  assert.equal(dups[0].telnyxPhoneNumberResourceId, "X");
});
