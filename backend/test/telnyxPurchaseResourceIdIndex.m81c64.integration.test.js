/**
 * M8.1-C6.4: Real MongoDB verification of purchase resource-id index + migration.
 *
 * Requires an isolated mongod (not Atlas/production):
 *   M81_C64_REAL_MONGO=1 M81_C64_MONGODB_URI=mongodb://127.0.0.1:27017/otodial-m81c64-tmp \
 *     node --test test/telnyxPurchaseResourceIdIndex.m81c64.integration.test.js
 *
 * Prefer ephemeral local mongod. Never point at shared/production URIs.
 */
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import mongoose from "mongoose";
import { MongoClient } from "mongodb";
import TelnyxNumberPurchaseOperation from "../src/models/TelnyxNumberPurchaseOperation.js";
import {
  OLD_RESOURCE_ID_INDEX_NAME,
  NEW_RESOURCE_ID_INDEX_NAME,
  NEW_RESOURCE_ID_INDEX_SPEC,
  RESOURCE_ID_ACTIVE_PARTIAL_FILTER,
  planResourceIdIndexMigration,
  applyResourceIdIndexMigration,
  newIndexMatchesSpec,
  findInvalidResourceIdValues,
} from "../src/services/m81PurchaseResourceIdIndexMigration.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";
import { normalizeOptionalId } from "../src/services/telnyxNumberPurchaseOperationService.js";

const ENABLED = String(process.env.M81_C64_REAL_MONGO || "") === "1";
const URI = String(process.env.M81_C64_MONGODB_URI || "").trim();
const COLLECTION = "telnyxnumberpurchaseoperations";

function skipUnlessEnabled(t) {
  if (!ENABLED || !URI) {
    t.skip(
      "Set M81_C64_REAL_MONGO=1 and M81_C64_MONGODB_URI to an isolated local mongod"
    );
    return true;
  }
  const identity = describeMongoUriIdentity(URI, "M81_C64_MONGODB_URI");
  if (!identity.looksLocal) {
    t.skip("Refusing non-local MongoDB URI for C6.4 real verification");
    return true;
  }
  return false;
}

/** @type {import('mongodb').Db | null} */
let db = null;
/** @type {MongoClient | null} */
let client = null;

before(async () => {
  if (!ENABLED || !URI) return;
  const identity = describeMongoUriIdentity(URI, "M81_C64_MONGODB_URI");
  if (!identity.looksLocal) return;
  client = new MongoClient(URI, { serverSelectionTimeoutMS: 10000 });
  await client.connect();
  db = client.db();
  // Ephemeral: drop collection so each run starts clean.
  await db.collection(COLLECTION).drop().catch(() => {});
});

after(async () => {
  if (db) {
    await db.collection(COLLECTION).drop().catch(() => {});
  }
  if (client) await client.close().catch(() => {});
  if (mongoose.connection.readyState === 1) {
    await mongoose.disconnect().catch(() => {});
  }
});

async function listIndexNames(coll) {
  return (await coll.indexes()).map((i) => i.name).sort();
}

test("M8.1-C6.4 real: environment versions", async (t) => {
  if (skipUnlessEnabled(t)) return;
  const info = await db.admin().serverInfo();
  console.log(
    JSON.stringify(
      {
        mongodbServerVersion: info.version,
        mongooseVersion: mongoose.version,
        mongodbDriverPackage: "mongodb (via mongoose dependency)",
        database: describeMongoUriIdentity(URI, "M81_C64_MONGODB_URI"),
      },
      null,
      2
    )
  );
  assert.ok(info.version);
});

test("M8.1-C6.4 real: partial-index membership and uniqueness", async (t) => {
  if (skipUnlessEnabled(t)) return;
  const coll = db.collection(COLLECTION);
  await coll.drop().catch(() => {});

  await coll.createIndex(
    NEW_RESOURCE_ID_INDEX_SPEC.key,
    NEW_RESOURCE_ID_INDEX_SPEC.options
  );
  const idx = (await coll.indexes()).find((i) => i.name === NEW_RESOURCE_ID_INDEX_NAME);
  assert.ok(newIndexMatchesSpec(idx));
  assert.deepEqual(idx.partialFilterExpression, RESOURCE_ID_ACTIVE_PARTIAL_FILTER);

  // Missing / null / empty do not collide
  await coll.insertOne({
    operationKey: "k-missing",
    status: "submitting",
  });
  await coll.insertOne({
    operationKey: "k-null",
    status: "submitting",
    telnyxPhoneNumberResourceId: null,
  });
  await coll.insertOne({
    operationKey: "k-empty-1",
    status: "submitting",
    telnyxPhoneNumberResourceId: "",
  });
  await coll.insertOne({
    operationKey: "k-empty-2",
    status: "failed_retryable",
    telnyxPhoneNumberResourceId: "",
  });

  // Valid unique active
  await coll.insertOne({
    operationKey: "k-valid-1",
    status: "submitting",
    telnyxPhoneNumberResourceId: "RID-VALID",
  });

  // Duplicate valid active → rejected
  let dupErr = null;
  try {
    await coll.insertOne({
      operationKey: "k-valid-dup",
      status: "provider_order_accepted",
      telnyxPhoneNumberResourceId: "RID-VALID",
    });
  } catch (err) {
    dupErr = err;
  }
  assert.ok(dupErr);
  assert.equal(dupErr.code, 11000);

  // Completed + active same id coexist
  await coll.insertOne({
    operationKey: "k-completed-1",
    status: "completed",
    telnyxPhoneNumberResourceId: "RID-SHARED",
  });
  await coll.insertOne({
    operationKey: "k-active-shared",
    status: "awaiting_phone_number_resource",
    telnyxPhoneNumberResourceId: "RID-SHARED",
  });

  // Two completed same id coexist
  await coll.insertOne({
    operationKey: "k-completed-2",
    status: "completed",
    telnyxPhoneNumberResourceId: "RID-SHARED",
  });

  // Whitespace-only is indexed by $gt:"" and duplicates collide
  await coll.insertOne({
    operationKey: "k-ws-1",
    status: "submitting",
    telnyxPhoneNumberResourceId: "   ",
  });
  let wsDup = null;
  try {
    await coll.insertOne({
      operationKey: "k-ws-2",
      status: "submitting",
      telnyxPhoneNumberResourceId: "   ",
    });
  } catch (err) {
    wsDup = err;
  }
  assert.ok(wsDup);
  assert.equal(wsDup.code, 11000);

  // Active → completed releases constraint for new active same id
  await coll.updateOne(
    { operationKey: "k-valid-1" },
    { $set: { status: "completed" } }
  );
  await coll.insertOne({
    operationKey: "k-valid-after-complete",
    status: "submitting",
    telnyxPhoneNumberResourceId: "RID-VALID",
  });

  // Completed → active conflicts with existing active
  let reactivateErr = null;
  try {
    await coll.updateOne(
      { operationKey: "k-completed-1" },
      { $set: { status: "submitting" } }
    );
  } catch (err) {
    reactivateErr = err;
  }
  // RID-SHARED already has an active row (k-active-shared)
  assert.ok(reactivateErr);
  assert.equal(reactivateErr.code, 11000);
});

test("M8.1-C6.4 real: normalizeOptionalId rejects whitespace", () => {
  assert.equal(normalizeOptionalId(null), null);
  assert.equal(normalizeOptionalId(""), null);
  assert.equal(normalizeOptionalId("   "), null);
  assert.equal(normalizeOptionalId("\t\n"), null);
  assert.equal(normalizeOptionalId(" RID "), "RID");
});

test("M8.1-C6.4 real: migration sequence old→new with listIndexes evidence", async (t) => {
  if (skipUnlessEnabled(t)) return;
  const coll = db.collection(COLLECTION);
  await coll.drop().catch(() => {});

  // 1) Old sparse unique only
  await coll.createIndex(
    { telnyxPhoneNumberResourceId: 1 },
    { unique: true, sparse: true, name: OLD_RESOURCE_ID_INDEX_NAME }
  );
  await coll.createIndex({ operationKey: 1 }, { unique: true, name: "operationKey_1" });
  console.log("indexes_old_only", await listIndexNames(coll));

  // 2) Dry-run clean
  let plan = await planResourceIdIndexMigration(coll, {
    databaseIdentity: describeMongoUriIdentity(URI, "M81_C64"),
    collectionName: COLLECTION,
  });
  assert.equal(plan.canCreateNewIndex, true);

  // 3) Dry-run with active duplicates (drop old unique temporarily to insert collision)
  await coll.dropIndex(OLD_RESOURCE_ID_INDEX_NAME);
  await coll.insertOne({
    operationKey: "dup-a",
    status: "submitting",
    telnyxPhoneNumberResourceId: "DUP",
  });
  await coll.insertOne({
    operationKey: "dup-c",
    status: "provider_order_accepted",
    telnyxPhoneNumberResourceId: "DUP",
  });
  plan = await planResourceIdIndexMigration(coll);
  assert.equal(plan.canCreateNewIndex, false);
  assert.ok(plan.blockers.some((b) => b.code === "active_duplicate_resource_ids"));

  // Clean dups; add invalid whitespace as blocker (no unique old index yet)
  await coll.deleteMany({ operationKey: { $in: ["dup-a", "dup-c"] } });
  await coll.insertOne({
    operationKey: "bad-ws",
    status: "submitting",
    telnyxPhoneNumberResourceId: "  ",
  });
  plan = await planResourceIdIndexMigration(coll);
  assert.ok(
    plan.blockers.some((b) => b.code === "invalid_empty_or_whitespace_resource_ids")
  );
  const invalid = await findInvalidResourceIdValues(coll);
  assert.ok(invalid.length >= 1);

  // Remediate manually (operator procedure): set to null after review
  await coll.updateOne(
    { operationKey: "bad-ws" },
    { $set: { telnyxPhoneNumberResourceId: null } }
  );

  // Recreate clean old index state for create path
  await coll.drop().catch(() => {});
  await coll.createIndex(
    { telnyxPhoneNumberResourceId: 1 },
    { unique: true, sparse: true, name: OLD_RESOURCE_ID_INDEX_NAME }
  );
  await coll.createIndex({ unrelated_field: 1 }, { name: "unrelated_field_1" });

  // 5–7 create + verify + drop old
  const created = await applyResourceIdIndexMigration(coll, {
    applyCreate: true,
    applyDropOld: false,
    databaseIdentity: describeMongoUriIdentity(URI, "M81_C64"),
  });
  assert.equal(created.ok, true);
  console.log("indexes_after_create", await listIndexNames(coll));
  assert.ok((await coll.indexes()).some((i) => i.name === OLD_RESOURCE_ID_INDEX_NAME));
  assert.ok(newIndexMatchesSpec((await coll.indexes()).find((i) => i.name === NEW_RESOURCE_ID_INDEX_NAME)));

  // 10 interruption window: both indexes coexist
  assert.ok((await coll.indexes()).some((i) => i.name === OLD_RESOURCE_ID_INDEX_NAME));
  assert.ok((await coll.indexes()).some((i) => i.name === NEW_RESOURCE_ID_INDEX_NAME));

  const dropped = await applyResourceIdIndexMigration(coll, {
    applyCreate: true,
    applyDropOld: true,
  });
  assert.equal(dropped.ok, true);
  assert.equal(dropped.droppedOld, true);
  console.log("indexes_after_drop_old", await listIndexNames(coll));
  assert.equal(
    (await coll.indexes()).some((i) => i.name === OLD_RESOURCE_ID_INDEX_NAME),
    false
  );
  assert.equal(
    (await coll.indexes()).some((i) => i.name === "unrelated_field_1"),
    true
  );

  // 9 rerun idempotent
  const rerun = await applyResourceIdIndexMigration(coll, {
    applyCreate: true,
    applyDropOld: true,
  });
  assert.equal(rerun.ok, true);

  // 12 failed/blocked create preserves old: whitespace invalid resource id blocks create+drop
  await coll.drop().catch(() => {});
  await coll.createIndex(
    { telnyxPhoneNumberResourceId: 1 },
    { unique: true, sparse: true, name: OLD_RESOURCE_ID_INDEX_NAME }
  );
  await coll.insertOne({
    operationKey: "y1",
    status: "submitting",
    telnyxPhoneNumberResourceId: "ONLY",
  });
  // sparse indexes "" / whitespace (skips only null/missing). One whitespace is unique under old index
  // but is an invalid stored resource id → migration blocker; old index must remain.
  await coll.insertOne({
    operationKey: "y-ws",
    status: "submitting",
    telnyxPhoneNumberResourceId: " ",
  });
  const blocked = await applyResourceIdIndexMigration(coll, {
    applyCreate: true,
    applyDropOld: true,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.droppedOld, false);
  assert.ok(blocked.plan.blockers.some((b) => b.code === "invalid_empty_or_whitespace_resource_ids"));
  assert.ok((await coll.indexes()).some((i) => i.name === OLD_RESOURCE_ID_INDEX_NAME));
  assert.equal(
    (await coll.indexes()).some((i) => i.name === NEW_RESOURCE_ID_INDEX_NAME),
    false
  );
});

test("M8.1-C6.4 real: Mongoose startup does not register/drop migration-managed index", async (t) => {
  if (skipUnlessEnabled(t)) return;
  const coll = db.collection(COLLECTION);
  await coll.drop().catch(() => {});
  await coll.createIndex(
    { telnyxPhoneNumberResourceId: 1 },
    { unique: true, sparse: true, name: OLD_RESOURCE_ID_INDEX_NAME }
  );
  await coll.createIndex(
    NEW_RESOURCE_ID_INDEX_SPEC.key,
    NEW_RESOURCE_ID_INDEX_SPEC.options
  );

  const before = await listIndexNames(coll);

  // Init model against isolated DB (autoIndex may create schema indexes, but NOT unique active)
  await mongoose.connect(URI, { serverSelectionTimeoutMS: 10000 });
  // Touch model
  assert.ok(TelnyxNumberPurchaseOperation.modelName);
  const schemaIdx = TelnyxNumberPurchaseOperation.schema.indexes();
  assert.equal(
    schemaIdx.filter((e) => (e[1] || {}).name === NEW_RESOURCE_ID_INDEX_NAME).length,
    0
  );

  // Allow brief autoIndex activity for other schema indexes
  await new Promise((r) => setTimeout(r, 1500));
  const after = await listIndexNames(coll);
  assert.ok(after.includes(OLD_RESOURCE_ID_INDEX_NAME));
  assert.ok(after.includes(NEW_RESOURCE_ID_INDEX_NAME));
  assert.ok(before.includes(OLD_RESOURCE_ID_INDEX_NAME));
  assert.ok(before.includes(NEW_RESOURCE_ID_INDEX_NAME));
});

test("M8.1-C6.4 real: wrong DB identity gate (CLI contract unit)", () => {
  const identity = describeMongoUriIdentity(
    "mongodb://127.0.0.1:27017/otodial-m81c64-tmp",
    "test"
  );
  assert.equal(identity.looksLocal, true);
  assert.equal(identity.databaseName, "otodial-m81c64-tmp");
  const atlas = describeMongoUriIdentity(
    "mongodb+srv://u:p@cluster.example.net/prod",
    "test"
  );
  assert.equal(atlas.looksLocal, false);
});
