/**
 * M6: backfill Call.activeSlot and create unique partial indexes.
 *
 * Usage:
 *   node scripts/migrateCallActiveSlot.mjs              # dry-run report
 *   node scripts/migrateCallActiveSlot.mjs --apply      # apply if no multi-active conflicts
 *   node scripts/migrateCallActiveSlot.mjs --apply --force-keep-newest
 *       # on conflicts: keep newest Call's slot, clear others (does NOT delete Calls)
 *
 * Rollback notes:
 *   - Drop indexes: calls_user_activeSlot_unique, calls_user_clientRequestId_unique
 *   - Optionally $set activeSlot:false on all Calls
 *   - Code rollback must ship with index drop or creates will fail on old path
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const mongoUri = process.env.MONGO_URI || process.env.MONGODB_URI;
const APPLY = process.argv.includes("--apply");
const FORCE_KEEP_NEWEST = process.argv.includes("--force-keep-newest");

const ACTIVE_STATUSES = [
  "queued",
  "initiated",
  "dialing",
  "ringing",
  "early-media",
  "in-progress",
  "answered",
];
const ACTIVE_CALL_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const INDEX_ACTIVE = "calls_user_activeSlot_unique";
const INDEX_IDEMP = "calls_user_clientRequestId_unique";
/** Keep in sync with Call.js + callLifecycle.CLIENT_REQUEST_ID_PARTIAL_FILTER */
const CLIENT_REQUEST_ID_PARTIAL_FILTER = {
  clientRequestId: { $exists: true, $type: "string", $ne: "" },
};

if (!mongoUri) {
  console.error("[migrate-active-slot] Missing MONGO_URI / MONGODB_URI");
  process.exit(1);
}

async function run() {
  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 20_000 });
  const db = mongoose.connection.db;
  const coll = db.collection("calls");
  const since = new Date(Date.now() - ACTIVE_CALL_MAX_AGE_MS);

  console.log("[migrate-active-slot] mode=", APPLY ? "APPLY" : "DRY-RUN");
  console.log("[migrate-active-slot] recency since=", since.toISOString());

  // 1) Clear all slots first (safe default).
  const clearAll = await coll.countDocuments({ activeSlot: true });
  console.log("[migrate-active-slot] existing activeSlot:true count=", clearAll);

  // 2) Find users with multiple recent active-status Calls.
  const conflicts = await coll
    .aggregate([
      {
        $match: {
          user: { $ne: null },
          status: { $in: ACTIVE_STATUSES },
          updatedAt: { $gte: since },
        },
      },
      { $sort: { createdAt: -1 } },
      {
        $group: {
          _id: "$user",
          count: { $sum: 1 },
          callIds: { $push: "$_id" },
          statuses: { $push: "$status" },
          newestId: { $first: "$_id" },
        },
      },
      { $match: { count: { $gt: 1 } } },
    ])
    .toArray();

  console.log("[migrate-active-slot] multi-active user conflicts=", conflicts.length);
  for (const c of conflicts.slice(0, 50)) {
    console.log("  user=", String(c._id), "count=", c.count, "calls=", c.callIds.map(String));
  }
  if (conflicts.length > 50) {
    console.log("  ... truncated");
  }

  if (conflicts.length > 0 && APPLY && !FORCE_KEEP_NEWEST) {
    console.error(
      "[migrate-active-slot] REFUSING to apply: resolve conflicts or pass --force-keep-newest"
    );
    await mongoose.disconnect();
    process.exit(2);
  }

  const singles = await coll
    .aggregate([
      {
        $match: {
          user: { $ne: null },
          status: { $in: ACTIVE_STATUSES },
          updatedAt: { $gte: since },
        },
      },
      { $sort: { createdAt: -1 } },
      {
        $group: {
          _id: "$user",
          count: { $sum: 1 },
          newestId: { $first: "$_id" },
        },
      },
      { $match: { count: 1 } },
    ])
    .toArray();

  console.log("[migrate-active-slot] single recent-active users=", singles.length);

  if (!APPLY) {
    console.log("[migrate-active-slot] dry-run complete — no writes");
    await mongoose.disconnect();
    return;
  }

  // Clear every activeSlot, then claim one per eligible user.
  await coll.updateMany({ activeSlot: true }, { $set: { activeSlot: false } });

  const winners = [
    ...singles.map((s) => s.newestId),
    ...(FORCE_KEEP_NEWEST ? conflicts.map((c) => c.newestId) : []),
  ];

  let claimed = 0;
  for (const id of winners) {
    const r = await coll.updateOne(
      { _id: id, user: { $ne: null } },
      { $set: { activeSlot: true } }
    );
    claimed += r.modifiedCount || 0;
  }
  console.log("[migrate-active-slot] claimed slots=", claimed);

  // Create indexes (idempotent).
  await coll.createIndex(
    { user: 1 },
    {
      unique: true,
      name: INDEX_ACTIVE,
      partialFilterExpression: { activeSlot: true },
      background: true,
    }
  );
  await coll.createIndex(
    { user: 1, clientRequestId: 1 },
    {
      unique: true,
      name: INDEX_IDEMP,
      partialFilterExpression: CLIENT_REQUEST_ID_PARTIAL_FILTER,
      background: true,
    }
  );

  const indexes = await coll.indexes();
  const names = indexes.map((i) => i.name);
  console.log("[migrate-active-slot] index present activeSlot=", names.includes(INDEX_ACTIVE));
  console.log("[migrate-active-slot] index present clientRequestId=", names.includes(INDEX_IDEMP));

  // Verify no duplicate activeSlot holders.
  const dupSlots = await coll
    .aggregate([
      { $match: { activeSlot: true, user: { $ne: null } } },
      { $group: { _id: "$user", n: { $sum: 1 } } },
      { $match: { n: { $gt: 1 } } },
    ])
    .toArray();
  if (dupSlots.length) {
    console.error("[migrate-active-slot] VERIFY FAILED duplicate slots", dupSlots);
    await mongoose.disconnect();
    process.exit(3);
  }

  console.log("[migrate-active-slot] Done");
  await mongoose.disconnect();
}

run().catch(async (err) => {
  console.error("[migrate-active-slot] Failed:", err?.message || err);
  try {
    await mongoose.disconnect();
  } catch {
    /* ignore */
  }
  process.exit(1);
});
