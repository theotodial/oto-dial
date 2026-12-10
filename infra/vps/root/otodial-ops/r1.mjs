import { createRequire } from "module";
const require = createRequire("/var/www/oto-dial/backend/package.json");
const dotenv = require("dotenv"); const mongoose = require("mongoose"); const fs = require("fs");
const env = dotenv.parse(fs.readFileSync("/var/www/oto-dial/backend/.env"));
await mongoose.connect(env.MONGODB_URI || env.MONGO_URI, { serverSelectionTimeoutMS: 12000 });
const db = mongoose.connection.db; const since = new Date("2026-12-03T16:14:00Z");
const calls = await db.collection("calls").find({ createdAt: { $gte: since } }).project({ user:1,direction:1,status:1,source:1,fromNumber:1,toNumber:1,durationSeconds:1,totalCreditsCharged:1,createdAt:1 }).toArray();
console.log("calls since deploy:", calls.length); for (const c of calls) console.log(" ", JSON.stringify(c));
console.log("sms since deploy:", await db.collection("sms").countDocuments({ createdAt: { $gte: since } }), "messages:", await db.collection("messages").countDocuments({ createdAt: { $gte: since } }).catch(()=>"n/a"));
const creds = await db.collection("usertelephonycredentials").find({}).project({ userId:1,status:1,createdAt:1,updatedAt:1 }).toArray();
console.log("per-user creds:", JSON.stringify(creds.map(c=>({u:String(c.userId),s:c.status,c:c.createdAt,up:c.updatedAt}))));
const id = new mongoose.Types.ObjectId("6b118772908c70d4f5d8bd4f");
const led = await db.collection("creditledgers").find({ $or: [{ callId: id }, { "metadata.callId": "6b118772908c70d4f5d8bd4f" }, { refId: id }] }).toArray();
console.log("ledger rows for 8:14 call:", led.length); for (const l of led) console.log(" ", JSON.stringify({ amt: l.amount, type: l.type, reason: l.reason, md: l.metadata && { iv: l.metadata.intervalIndex ?? l.metadata.bucket, sec: l.metadata.seconds ?? l.metadata.intervalSeconds, ev: l.metadata.event ?? l.metadata.eventType }, at: l.createdAt }));
if (!led.length) { const any = await db.collection("creditledgers").find({}).sort({_id:-1}).limit(1).toArray(); console.log("ledger sample keys", Object.keys(any[0]||{}).join(",")); }
const sub = await db.collection("subscriptions").find({ userId: new mongoose.Types.ObjectId("695fb4573925f8cf08a60ff2") }).sort({createdAt:-1}).limit(1).project({remainingCredits:1,reservedCredits:1,planName:1,planType:1,plan:1}).toArray();
console.log("oto sub", JSON.stringify(sub));
await mongoose.disconnect();
