import { createRequire } from "module";
const require = createRequire("/var/www/oto-dial/backend/package.json");
const dotenv = require("dotenv"); const mongoose = require("mongoose"); const fs = require("fs");
const env = dotenv.parse(fs.readFileSync("/var/www/oto-dial/backend/.env"));
await mongoose.connect(env.MONGODB_URI || env.MONGO_URI, { serverSelectionTimeoutMS: 12000 });
const db = mongoose.connection.db; const U = new mongoose.Types.ObjectId("695fb4573925f8cf08a60ff2");
const oid = (s) => new mongoose.Types.ObjectId(s);
const snap = async (tag) => {
  const sub = await db.collection("subscriptions").find({ userId: U }).sort({ createdAt: -1 }).limit(1).project({ remainingCredits: 1, reservedCredits: 1, creditsLimit: 1, minutesLimit: 1, minutesRemaining: 1, smsRemaining: 1 }).toArray();
  const led = await db.collection("creditledgers").countDocuments({ $or: [{ userId: U }, { user: U }] });
  const wal = await db.collection("wallets").find({ $or: [{ userId: U }, { user: U }] }).project({ balance: 1 }).toArray();
  console.log(tag, JSON.stringify({ sub: sub[0], ledgerRows: led, wallet: wal }));
  return JSON.stringify({ r: sub[0]?.remainingCredits, rs: sub[0]?.reservedCredits, led, wal });
};
const before = await snap("BEFORE");
const now = new Date();
const r1 = await db.collection("calls").updateOne(
  { _id: oid("6b117dbe908c70d4f5d8bc8d"), user: U, status: "in-progress" },
  { $set: { status: "completed", callEndedAt: new Date("2026-12-03T14:34:14.369Z"), durationSeconds: 21, answeredDuration: 21, ringingDuration: 22, hangupCause: "normal_clearing", terminationSource: "manual_fix_tenant_audit", telecomAccountingFinalizedAt: now, durationBillingStoppedAt: now, orphanRootCause: "answered_webhook_crash_recordUserTelecomSignal", lastEventSource: "manual_fix", updatedAt: now } }
);
const r2 = await db.collection("calls").updateOne(
  { _id: oid("6b118772908c70d4f5d8bd4f"), user: U, status: "failed" },
  { $set: { status: "completed", callAnsweredAt: new Date("2026-12-03T15:15:19.118Z"), failReason: null, terminationSource: "manual_fix_tenant_audit", orphanRootCause: "answered_webhook_null_row", lastEventSource: "manual_fix", updatedAt: now } }
);
const r3 = await db.collection("calls").updateOne(
  { _id: oid("6b117f20908c70d4f5d8bc97"), user: U, status: "failed", hangupCause: "agent_stale_call_cleanup" },
  { $set: { status: "no-answer", hangupCause: "originator_cancel", failReason: null, callEndedAt: new Date("2026-12-03T14:39:51.056Z"), terminationSource: "manual_fix_tenant_audit", lastEventSource: "manual_fix", updatedAt: now } }
);
console.log("updated", r1.modifiedCount, r2.modifiedCount, r3.modifiedCount);
await new Promise((r) => setTimeout(r, 90000));
const after = await snap("AFTER+90s");
console.log("balance unchanged:", before === after);
for (const id of ["6b117dbe908c70d4f5d8bc8d", "6b118772908c70d4f5d8bd4f", "6b117f20908c70d4f5d8bc97"]) {
  const r = await db.collection("calls").findOne({ _id: oid(id) }, { projection: { status: 1, durationSeconds: 1, callAnsweredAt: 1, totalCreditsCharged: 1, hangupCause: 1, createdAt: 1 } });
  console.log("ROW", JSON.stringify(r));
}
await mongoose.disconnect();
