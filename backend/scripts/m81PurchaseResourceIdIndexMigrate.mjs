#!/usr/bin/env node
/**
 * M8.1-C6.2/C6.3 — TelnyxNumberPurchaseOperation resource-id index migration.
 *
 * Sole controlled authority for creating/dropping:
 *   telnyxPhoneNumberResourceId_unique_active_isolation
 * Application startup / Mongoose autoIndex must NOT create this index
 * (model intentionally omits schema.index for it).
 *
 * Default: dry-run (no writes). Never runs against production without explicit flags.
 *
 *   node scripts/m81PurchaseResourceIdIndexMigrate.mjs
 *   node scripts/m81PurchaseResourceIdIndexMigrate.mjs --apply-create --confirm
 *   node scripts/m81PurchaseResourceIdIndexMigrate.mjs --apply-create --apply-drop-old --confirm
 *
 * DB: loadEnv.js (backend/.env). Optional M81_FORCE_MONGODB_URI.
 * Non-local apply requires M81_ALLOW_NONLOCAL_INDEX_MIGRATE=1.
 * Optional M81_EXPECTED_DB_NAME must match when set.
 */

import "../loadEnv.js";
import mongoose from "mongoose";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";
import {
  OLD_RESOURCE_ID_INDEX_NAME,
  NEW_RESOURCE_ID_INDEX_NAME,
  applyResourceIdIndexMigration,
  planResourceIdIndexMigration,
} from "../src/services/m81PurchaseResourceIdIndexMigration.js";

function parseArgs(argv) {
  const out = {
    applyCreate: false,
    applyDropOld: false,
    confirm: false,
    help: false,
  };
  for (const a of argv) {
    if (a === "--apply-create") out.applyCreate = true;
    else if (a === "--apply-drop-old") out.applyDropOld = true;
    else if (a === "--confirm") out.confirm = true;
    else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`M8.1-C6.2 purchase resource-id index migration

  Dry-run (default):
    node scripts/m81PurchaseResourceIdIndexMigrate.mjs

  Create new index only (after dry-run clean):
    node scripts/m81PurchaseResourceIdIndexMigrate.mjs --apply-create --confirm

  Drop old index only after new index verified:
    node scripts/m81PurchaseResourceIdIndexMigrate.mjs --apply-create --apply-drop-old --confirm

Old: ${OLD_RESOURCE_ID_INDEX_NAME}
New: ${NEW_RESOURCE_ID_INDEX_NAME}
Never auto-cleans duplicate operations. Never drops unrelated indexes.
`);
  process.exit(0);
}

const forced = String(process.env.M81_FORCE_MONGODB_URI || "").trim();
if (forced) {
  process.env.MONGODB_URI = forced;
  process.env.M81_MONGO_URI_SOURCE = "M81_FORCE_MONGODB_URI";
} else {
  process.env.M81_MONGO_URI_SOURCE = "loadEnv:backend/.env";
}

const identity = describeMongoUriIdentity(
  process.env.MONGODB_URI,
  process.env.M81_MONGO_URI_SOURCE
);

const mutating = args.applyCreate || args.applyDropOld;
if (mutating && !args.confirm) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "confirm_required",
      detail: "Mutating index migration requires --confirm",
      database: identity,
    })
  );
  process.exit(2);
}

if (mutating && identity.looksLocal !== true) {
  if (String(process.env.M81_ALLOW_NONLOCAL_INDEX_MIGRATE || "") !== "1") {
    console.error(
      JSON.stringify({
        ok: false,
        error: "nonlocal_db_refused",
        detail:
          "Refusing index mutation on non-local MongoDB without M81_ALLOW_NONLOCAL_INDEX_MIGRATE=1",
        database: identity,
      })
    );
    process.exit(2);
  }
}

const expectedDb = String(process.env.M81_EXPECTED_DB_NAME || "").trim();
if (expectedDb && identity.databaseName && identity.databaseName !== expectedDb) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "database_identity_mismatch",
      detail: `Expected database ${expectedDb}, got ${identity.databaseName}`,
      database: identity,
    })
  );
  process.exit(2);
}

if (!process.env.MONGODB_URI) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "mongodb_uri_missing",
      database: identity,
    })
  );
  process.exit(2);
}

try {
  await mongoose.connect(process.env.MONGODB_URI, {
    serverSelectionTimeoutMS: 20000,
  });
} catch (err) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "mongodb_unavailable",
      detail: String(err?.message || err).slice(0, 200),
      database: identity,
    })
  );
  process.exit(2);
}

try {
  const collectionName = "telnyxnumberpurchaseoperations";
  const coll = mongoose.connection.db.collection(collectionName);
  if (!mutating) {
    const plan = await planResourceIdIndexMigration(coll, {
      databaseIdentity: identity,
      collectionName,
    });
    console.log(
      JSON.stringify(
        {
          ok: plan.blockers.length === 0,
          mode: "dry_run",
          writes: false,
          database: identity,
          collectionName,
          plan,
        },
        null,
        2
      )
    );
    process.exitCode = plan.blockers.length ? 1 : 0;
  } else {
    const result = await applyResourceIdIndexMigration(coll, {
      applyCreate: args.applyCreate,
      applyDropOld: args.applyDropOld,
      databaseIdentity: identity,
      collectionName,
    });
    console.log(
      JSON.stringify(
        {
          ...result,
          mode: "apply",
          database: identity,
        },
        null,
        2
      )
    );
    process.exitCode = result.ok ? 0 : 1;
  }
} catch (err) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "migration_failed",
      detail: String(err?.message || err).slice(0, 500),
      database: identity,
    })
  );
  process.exitCode = 1;
} finally {
  await mongoose.disconnect().catch(() => {});
}

process.exit(process.exitCode || 0);
