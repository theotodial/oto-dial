// usage: node fsq.mjs <sinceISO>  (run with cwd=/var/www/oto-dial/backend)
import dotenv from "dotenv"; dotenv.config({ path: "/var/www/oto-dial/backend/.env" });
import mongoose from "mongoose";
const since = new Date(process.argv[2] || Date.now() - 3600e3);
await mongoose.connect(process.env.MONGODB_URI);
const db = mongoose.connection.db;
const calls = await db.collection("calls").find({ provider: "freeswitch", createdAt: { $gte: since } }).sort({ createdAt: 1 }).toArray();
for (const c of calls) {
  console.log("CALL", String(c._id), "user", String(c.user), c.direction, c.status, "from", c.fromNumber ?? c.from, "to", c.toNumber ?? c.to, "dur", c.durationSeconds, "billedSec", c.billedSeconds, "credits", c.totalCreditsCharged, "cost", c.cost, "ans", c.callAnsweredAt?.toISOString?.(), "fs", c.fsCallUuid, "cause", c.fsHangupCause, "fail", c.failReason ?? "");
  const led = await db.collection("creditledgers").find({ callId: c._id }).sort({ createdAt: 1 }).toArray();
  for (const l of led) console.log("   LEDGER", l.type, l.amount, l.balanceBefore, "->", l.balanceAfter, l.reason ?? "");
}
if (!calls.length) console.log("no FS call rows since", since.toISOString());
await mongoose.disconnect();
