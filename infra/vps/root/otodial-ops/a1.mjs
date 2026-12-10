import { createRequire } from "module";
const require = createRequire("/var/www/oto-dial/backend/package.json");
const dotenv = require("dotenv"); const mongoose = require("mongoose"); const fs = require("fs");
const env = dotenv.parse(fs.readFileSync("/var/www/oto-dial/backend/.env"));
await mongoose.connect(env.MONGODB_URI || env.MONGO_URI, { serverSelectionTimeoutMS: 12000 });
const db = mongoose.connection.db;
const since = new Date(Date.now() - 14*864e5);
console.log("users active:", await db.collection("users").countDocuments({status:"active"}));
const owners = await db.collection("phonenumbers").distinct("userId",{status:"active"});
console.log("users owning active numbers:", owners.length);
const tx = ["+18334932923","+12068646336"];
for (const p of tx) { const n = await db.collection("phonenumbers").find({phoneNumber:p}).project({userId:1,status:1}).toArray(); console.log("telnyx num",p,"db owners",JSON.stringify(n)); }
const agg = await db.collection("calls").aggregate([{ $match: { createdAt: { $gte: since } } }, { $group: { _id: { u: "$user", d: "$direction", s: "$source" }, n: { $sum: 1 }, last: { $max: "$createdAt" }, froms: { $addToSet: "$fromNumber" } } }, { $sort: { last: -1 } }, { $limit: 25 }]).toArray();
console.log("calls last 14d by user/dir/src:"); for (const a of agg) console.log(" ", String(a._id.u), a._id.d, a._id.s, a.n, a.last?.toISOString(), JSON.stringify(a.froms.slice(0,3)));
const sms = await db.collection("messages").aggregate([{ $match: { createdAt: { $gte: since } } }, { $group: { _id: { u: "$user", d: "$direction" }, n: { $sum: 1 }, last: { $max: "$createdAt" } } }, { $sort: { last: -1 } }, { $limit: 15 }]).toArray();
console.log("sms last 14d:"); for (const a of sms) console.log(" ", String(a._id.u), a._id.d, a.n, a.last?.toISOString());
const stuck = await db.collection("calls").find({ status: { $in: ["queued","initiated","dialing","ringing","early-media","answered","in-progress"] }, createdAt: { $lt: new Date(Date.now()-3600e3) } }).project({ user:1,status:1,direction:1,createdAt:1,creditReservationHeld:1 }).limit(20).toArray();
console.log("stuck non-terminal >1h:", stuck.length); for (const s of stuck) console.log(" ", JSON.stringify(s));
console.log("terminal with reservation held:", await db.collection("calls").countDocuments({ status: { $in: ["completed","failed","canceled","busy","no-answer","rejected"] }, creditReservationHeld: { $gt: 0 }, creditReservationReleasedAt: null }));
for (const id of ["6b117dbe908c70d4f5d8bc8d","6b118772908c70d4f5d8bd4f","6b117f20908c70d4f5d8bc97"]) {
  const r = await db.collection("calls").findOne({ _id: new mongoose.Types.ObjectId(id) });
  const pick = {}; for (const k of ["status","callAnsweredAt","callStartedAt","callEndedAt","durationSeconds","billedSeconds","billedMinutes","totalCreditsCharged","durationCreditsCharged","activeCreditsCharged","creditReservationHeld","creditReservationReleasedAt","attemptCharged","usageCountedAt","usageCountedSeconds","telecomAccountingFinalizedAt","cost","finalCharge","billedCallEvents","hangupCause","failReason"]) pick[k]=r?.[k];
  console.log("ROW", id, JSON.stringify(pick));
  const led = await db.listCollections().toArray(); 
  if (id === "6b117dbe908c70d4f5d8bc8d") console.log("collections:", led.map(c=>c.name).filter(n=>/ledger|credit|usage|reserv|transaction/i.test(n)).join(","));
}
const sub = await db.collection("subscriptions").find({ userId: new mongoose.Types.ObjectId("695fb4573925f8cf08a60ff2") }).sort({createdAt:-1}).limit(1).project({remainingCredits:1,reservedCredits:1,creditsLimit:1,minutesRemaining:1,status:1}).toArray();
console.log("oto sub", JSON.stringify(sub));
const creds = await db.collection("usertelephonycredentials").find({}).project({userId:1,status:1,sipUsername:1}).toArray();
console.log("per-user creds:", JSON.stringify(creds.map(c=>({u:String(c.userId),s:c.status}))));
await mongoose.disconnect();
