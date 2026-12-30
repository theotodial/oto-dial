#!/usr/bin/env node
/**
 * OTO DIAL plan cleanup: keep exactly Basic ($19.99) + Super ($29.99), retire every other plan doc,
 * and initialize fair-use state for active Basic/Super subscriptions.
 *
 *   node scripts/dialerPlansCleanup.mjs                 # dry run (default): prints what would change
 *   node scripts/dialerPlansCleanup.mjs --apply --backup-dir /root/backups/dialer-plans-<ts>
 *
 * Safety:
 *  - --apply refuses to run without --backup-dir; it first writes a full EJSON backup of plans and
 *    addonplans plus every document it will touch, and a restore.mjs next to it.
 *  - Idempotent: a second run finds nothing to do.
 *  - No user data is deleted. References to retired plans (subscriptions.planId, users.currentPlanId,
 *    stripeinvoices.planId, subscriptionactivationfailures.planId) are re-pointed to Basic/Super and the
 *    old id is kept in legacyPlanId / legacyCurrentPlanId. planName / stripePriceId snapshots are kept.
 *  - Nothing in Stripe is touched, and no OTO Voice collection is read or written.
 */
import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import mongoose from "mongoose";
import { DIALER_PLAN_SPECS, planDocFieldsFor, resolveDialerPlanKey } from "../src/config/dialerPlans.js";

dotenv.config({ path: path.resolve(path.dirname(new URL(import.meta.url).pathname), "../.env") });

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const bdIdx = args.indexOf("--backup-dir");
const BACKUP_DIR = bdIdx >= 0 ? args[bdIdx + 1] : null;
const EJSON = mongoose.mongo.BSON.EJSON;
const { ObjectId } = mongoose.Types;

export const KEEP_IDS = {
  basic: "698475c86808debd81feed9b",
  super: "698475c96808debd81feed9e",
};

const log = (...a) => console.log(...a);

function targetFor(plan) {
  // Duplicate/legacy "basic" docs map to Basic; every other retired plan maps to Super (closest).
  const k = resolveDialerPlanKey({ name: plan.name, planName: plan.planName });
  return k === "basic" ? KEEP_IDS.basic : KEEP_IDS.super;
}

function writeJson(file, data) {
  fs.writeFileSync(path.join(BACKUP_DIR, file), EJSON.stringify(data, null, 1, { relaxed: false }));
}

const RESTORE_SRC = `#!/usr/bin/env node
// Restore OTO DIAL plan docs + plan references from this backup (written by dialerPlansCleanup.mjs).
// Usage: cd /var/www/oto-dial/backend && node <this dir>/restore.mjs [--yes]
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(path.join(process.cwd(), "package.json"));
const dotenv = require("dotenv");
const mongoose = require("mongoose");
dotenv.config({ path: path.join(process.cwd(), ".env") });
const DIR = path.dirname(new URL(import.meta.url).pathname);
const EJSON = mongoose.mongo.BSON.EJSON;
const load = (f) => EJSON.parse(fs.readFileSync(path.join(DIR, f), "utf8"), { relaxed: false });
const yes = process.argv.includes("--yes");
await mongoose.connect(process.env.MONGODB_URI);
const db = mongoose.connection.db;
const plans = load("plans.json");
const subs = load("subscriptions_touched.json");
const users = load("users_touched.json");
const invoices = load("stripeinvoices_touched.json");
const failures = load("activationfailures_touched.json");
console.log("restore plan docs:", plans.length, "subs:", subs.length, "users:", users.length, "invoices:", invoices.length, "failures:", failures.length);
if (!yes) { console.log("dry run; pass --yes to restore"); process.exit(0); }
for (const p of plans) await db.collection("plans").replaceOne({ _id: p._id }, p, { upsert: true });
for (const s of subs) {
  const set = { planId: s.planId ?? null };
  const unset = { legacyPlanId: "" };
  if (s.fairUse !== undefined) set.fairUse = s.fairUse; else unset.fairUse = "";
  await db.collection("subscriptions").updateOne({ _id: s._id }, { $set: set, $unset: unset });
}
for (const u of users) await db.collection("users").updateOne({ _id: u._id }, { $set: { currentPlanId: u.currentPlanId ?? null }, $unset: { legacyCurrentPlanId: "" } });
for (const i of invoices) await db.collection("stripeinvoices").updateOne({ _id: i._id }, { $set: { planId: i.planId ?? null }, $unset: { legacyPlanId: "" } });
for (const f of failures) await db.collection("subscriptionactivationfailures").updateOne({ _id: f._id }, { $set: { planId: f.planId ?? null }, $unset: { legacyPlanId: "" } });
console.log("restore complete");
await mongoose.disconnect();
`;

async function main() {
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is not set");
  if (APPLY && !BACKUP_DIR) throw new Error("--apply requires --backup-dir");
  await mongoose.connect(process.env.MONGODB_URI);
  const db = mongoose.connection.db;
  const Plans = db.collection("plans");

  const plans = await Plans.find({}).toArray();
  const keep = plans.filter((p) => Object.values(KEEP_IDS).includes(String(p._id)));
  if (keep.length !== 2) throw new Error(`expected both Basic/Super docs, found ${keep.length}`);
  for (const p of keep) {
    const key = String(p._id) === KEEP_IDS.basic ? "basic" : "super";
    if (p.stripePriceId !== DIALER_PLAN_SPECS[key].stripePriceId) throw new Error(`${p.name} Stripe price mismatch`);
  }
  const remove = plans.filter((p) => !Object.values(KEEP_IDS).includes(String(p._id)));
  const removeIds = remove.map((p) => p._id);
  const mapping = new Map(remove.map((p) => [String(p._id), new ObjectId(targetFor(p))]));

  const [subs, users, invoices, failures, activeSubs] = await Promise.all([
    db.collection("subscriptions").find({ planId: { $in: removeIds } }).project({ _id: 1, planId: 1, status: 1, stripePriceId: 1, planName: 1, fairUse: 1 }).toArray(),
    db.collection("users").find({ currentPlanId: { $in: removeIds } }).project({ _id: 1, currentPlanId: 1 }).toArray(),
    db.collection("stripeinvoices").find({ planId: { $in: removeIds } }).project({ _id: 1, planId: 1 }).toArray(),
    db.collection("subscriptionactivationfailures").find({ planId: { $in: removeIds } }).project({ _id: 1, planId: 1 }).toArray(),
    db.collection("subscriptions").find({ status: "active", planId: { $in: keep.map((p) => p._id) } }).project({ _id: 1, planId: 1, fairUse: 1, stripeSubscriptionId: 1 }).toArray(),
  ]);

  log("=== OTO DIAL plan cleanup", APPLY ? "(APPLY)" : "(DRY RUN)", "===");
  log("KEEP:", keep.map((p) => `${p._id} ${p.name} $${p.price} ${p.stripePriceId}`).join(" | "));
  log("REMOVE:", remove.length ? "" : "(none)");
  for (const p of remove) log(`  ${p._id} "${p.name}" price=${p.price ?? ""} stripe=${p.stripePriceId || "-"} -> refs to ${mapping.get(String(p._id))}`);
  const activeOnRemoved = subs.filter((s) => ["active", "pending_activation", "past_due", "trialing"].includes(s.status));
  log(`refs: subscriptions=${subs.length} (active-ish ${activeOnRemoved.length}) users.currentPlanId=${users.length} stripeinvoices=${invoices.length} activationFailures=${failures.length}`);
  for (const s of activeOnRemoved) log(`  ACTIVE sub on retired plan: ${s._id} stripePrice=${s.stripePriceId} (DB reference only; Stripe price unchanged)`);
  const needInit = activeSubs.filter((s) => !s.fairUse?.initializedAt);
  log(`fair-use init needed: ${needInit.length} of ${activeSubs.length} active Basic/Super subscriptions`);

  if (!APPLY) {
    log("dry run complete; nothing changed");
    await mongoose.disconnect();
    return;
  }

  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  writeJson("plans.json", plans);
  writeJson("addonplans.json", await db.collection("addonplans").find({}).toArray());
  const fullSubsTouched = await db.collection("subscriptions").find({ _id: { $in: [...subs, ...activeSubs].map((s) => s._id) } }).toArray();
  writeJson("subscriptions_touched.json", fullSubsTouched);
  writeJson("users_touched.json", users);
  writeJson("stripeinvoices_touched.json", invoices);
  writeJson("activationfailures_touched.json", failures);
  fs.writeFileSync(path.join(BACKUP_DIR, "restore.mjs"), RESTORE_SRC);
  fs.writeFileSync(
    path.join(BACKUP_DIR, "README.txt"),
    `OTO DIAL plan cleanup backup ${new Date().toISOString()}\nRestore: cd /var/www/oto-dial/backend && node ${BACKUP_DIR}/restore.mjs --yes\n`
  );
  log("backup written:", BACKUP_DIR);

  let n = 0;
  for (const s of subs) {
    const r = await db.collection("subscriptions").updateOne(
      { _id: s._id, planId: s.planId },
      { $set: { planId: mapping.get(String(s.planId)), legacyPlanId: s.planId } }
    );
    n += r.modifiedCount;
  }
  log("subscriptions re-pointed:", n);
  n = 0;
  for (const u of users) {
    const r = await db.collection("users").updateOne(
      { _id: u._id, currentPlanId: u.currentPlanId },
      { $set: { currentPlanId: mapping.get(String(u.currentPlanId)), legacyCurrentPlanId: u.currentPlanId } }
    );
    n += r.modifiedCount;
  }
  log("users re-pointed:", n);
  for (const [coll, rows] of [["stripeinvoices", invoices], ["subscriptionactivationfailures", failures]]) {
    n = 0;
    for (const d of rows) {
      const r = await db.collection(coll).updateOne({ _id: d._id, planId: d.planId }, { $set: { planId: mapping.get(String(d.planId)), legacyPlanId: d.planId } });
      n += r.modifiedCount;
    }
    log(`${coll} re-pointed:`, n);
  }

  const leftover = await db.collection("subscriptions").countDocuments({ planId: { $in: removeIds } });
  const leftoverUsers = await db.collection("users").countDocuments({ currentPlanId: { $in: removeIds } });
  if (leftover || leftoverUsers) throw new Error(`refs still point at retired plans (subs ${leftover}, users ${leftoverUsers}); not deleting`);
  const del = removeIds.length ? await Plans.deleteMany({ _id: { $in: removeIds } }) : { deletedCount: 0 };
  log("plan docs deleted:", del.deletedCount);

  for (const p of keep) {
    const key = String(p._id) === KEEP_IDS.basic ? "basic" : "super";
    const r = await Plans.updateOne({ _id: p._id }, { $set: planDocFieldsFor(key) });
    log(`${p.name} terms synced:`, r.modifiedCount);
  }

  const { ensureFairUseState } = await import("../src/services/dialerFairUseService.js");
  const { ensureDialerWalletIndexes } = await import("../src/services/dialerWalletService.js");
  await ensureDialerWalletIndexes();
  for (const s of needInit) {
    const full = await db.collection("subscriptions").findOne({ _id: s._id });
    const st = await ensureFairUseState(full);
    const f = st?.fairUse || {};
    log(`fair-use init ${s._id}: minutes=${f.monthlyMinutesUsed} today=${f.dailyOutboundCalls} smsLeft=${f.includedSmsSegmentsRemaining} window=${f.usageWindowStart?.toISOString?.() || f.usageWindowStart}`);
  }
  log("apply complete");
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error("FAILED:", err.message);
  try { await mongoose.disconnect(); } catch {}
  process.exit(1);
});
