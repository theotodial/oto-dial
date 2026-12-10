cd /var/www/oto-dial/backend
cat > /root/otodial-ops/d1.mjs <<'JS'
import { createRequire } from "module";
const require = createRequire("/var/www/oto-dial/backend/package.json");
const dotenv = require("dotenv"); const mongoose = require("mongoose");
const env = dotenv.parse(require("fs").readFileSync("/var/www/oto-dial/backend/.env"));
const uri = env.MONGODB_URI || env.MONGO_URI;
await mongoose.connect(uri, { serverSelectionTimeoutMS: 12000 });
const db = mongoose.connection.db;
const pn = db.collection("phonenumbers");
for (const n of ["+14795984057", "+18334932923"]) {
  const rows = await pn.find({ phoneNumber: n }).project({ phoneNumber:1,userId:1,status:1,telnyxConnectionId:1,messagingProfileId:1,updatedAt:1 }).toArray();
  console.log(n, JSON.stringify(rows));
  for (const r of rows) { const u = await db.collection("users").findOne({ _id: r.userId }, { projection: { email:1, role:1, status:1 } }); console.log("  owner", JSON.stringify(u)); }
}
const u = await db.collection("users").findOne({ _id: new mongoose.Types.ObjectId("695fb4573925f8cf08a60ff2") }, { projection: { email:1, role:1, status:1, name:1 } });
console.log("695fb owner", JSON.stringify(u));
const owned = await pn.find({ userId: new mongoose.Types.ObjectId("695fb4573925f8cf08a60ff2") }).project({phoneNumber:1,status:1}).toArray(); console.log("695fb numbers", JSON.stringify(owned));
console.log("active numbers", await pn.countDocuments({ status: "active" }), "dup phoneNumbers:", JSON.stringify(await pn.aggregate([{ $match:{status:"active"}},{ $group: { _id: "$phoneNumber", c: { $sum: 1 } } }, { $match: { c: { $gt: 1 } } }]).toArray()));
console.log("users with active numbers", (await pn.distinct("userId", { status: "active" })).length);
// recent calls where outbound placed from other users' DIDs (fromNumber) and inbound to +14795984057
const calls = db.collection("calls");
console.log("inbound to +14795984057 last 7d:", await calls.countDocuments({ direction: "inbound", toNumber: "+14795984057", createdAt: { $gt: new Date(Date.now()-7*864e5) } }));
console.log("outbound calls last 7d by distinct users:", (await calls.distinct("user", { direction: "outbound", createdAt: { $gt: new Date(Date.now()-7*864e5) } })).length);
const sms = db.collection("sms");
const cols = (await db.listCollections().toArray()).map(c=>c.name).filter(n=>/sms|call|cred/i.test(n)); console.log("collections", cols.join(","));
await mongoose.disconnect();
JS
node /root/otodial-ops/d1.mjs
