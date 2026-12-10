/**
 * pt62u: one browser push endpoint may belong to only one account.
 * Keeps the most recently updated row per endpoint, deletes the older accounts' rows.
 * Dry run by default. Usage: node scripts/pt62uDedupePushEndpoints.mjs [--apply] [--backup=/path.json]
 */
import "../loadEnv.js";
import fs from "fs";
import mongoose from "mongoose";

const apply = process.argv.includes("--apply");
const backupArg = process.argv.find((a) => a.startsWith("--backup="));
import connectDB from "../config/db.js";
await connectDB();
const col = mongoose.connection.db.collection("pushsubscriptions");
const all = await col.find({}).toArray();
if (backupArg) fs.writeFileSync(backupArg.split("=")[1], JSON.stringify(all), { mode: 0o600 });
const byEp = new Map();
for (const r of all) {
  if (!byEp.has(r.endpoint)) byEp.set(r.endpoint, []);
  byEp.get(r.endpoint).push(r);
}
const ts = (r) => new Date(r.updatedAt || r.createdAt || 0).getTime();
const toDelete = [];
for (const rows of byEp.values()) {
  if (new Set(rows.map((r) => String(r.user))).size < 2) continue;
  rows.sort((a, b) => ts(b) - ts(a));
  toDelete.push(...rows.slice(1).map((r) => r._id));
}
console.log(JSON.stringify({ total: all.length, sharedEndpointsRowsToDelete: toDelete.length, apply }));
if (apply && toDelete.length) {
  const r = await col.deleteMany({ _id: { $in: toDelete } });
  console.log(JSON.stringify({ deleted: r.deletedCount }));
}
await mongoose.disconnect();
process.exit(0);
