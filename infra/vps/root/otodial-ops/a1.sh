cd /var/www/oto-dial
echo "=== backend env flags (secrets shown as SET/UNSET only)"
for k in TELNYX_WEBRTC_PARK_OUTBOUND TELNYX_PER_USER_CREDENTIALS TELNYX_PER_USER_CREDENTIALS_USER_IDS TELNYX_PER_USER_CREDENTIAL_CONNECTION_ID TELNYX_CONNECTION_ID TELNYX_INBOUND_CALL_CONTROL_APP_ID TELNYX_CALL_CONTROL_APP_ID TELNYX_SIP_USERNAME TELNYX_MESSAGING_PROFILE_ID RATING_V1 CALL_MINIMAL_MODE NODE_ENV; do v=$(grep -E "^$k=" backend/.env | head -1 | cut -d= -f2-); echo "$k=${v:-<unset>}"; done
for k in TELNYX_SIP_PASSWORD TELNYX_TELEPHONY_CREDENTIAL_ID TELNYX_PUBLIC_KEY TELNYX_WEBHOOK_PUBLIC_KEY JWT_SECRET; do grep -qE "^$k=." backend/.env && echo "$k=SET" || echo "$k=UNSET"; done
echo "frontend env keys:"; grep -oE "^VITE_[A-Z_]+" frontend/.env | tr '\n' ' '; echo
grep -qE "^VITE_TELNYX_SIP_PASSWORD=." frontend/.env && echo "VITE_TELNYX_SIP_PASSWORD=SET (in bundle: $(grep -l -r "$(grep -E '^VITE_TELNYX_SIP_PASSWORD=' frontend/.env | cut -d= -f2- | tr -d '\"')" frontend/dist/assets 2>/dev/null | wc -l) files)"
echo "=== Telnyx credential connections"
python3 /root/otodial-ops/tx.py GET "/v2/credential_connections?page[size]=50" | python3 -c 'import sys,json;d=json.load(sys.stdin)
for c in d.get("data",[]): print(c["id"],c.get("connection_name"),"user="+str(c.get("user_name")),"active",c.get("active"),"ani",(c.get("outbound") or {}).get("ani_override"),(c.get("outbound") or {}).get("ani_override_type"),"ovp",(c.get("outbound") or {}).get("outbound_voice_profile_id"),"call_parking",(c.get("outbound") or {}).get("call_parking_enabled"),"hook",c.get("webhook_event_url"),"api",c.get("webhook_api_version"))'
echo "=== CC apps"
python3 /root/otodial-ops/tx.py GET "/v2/call_control_applications?page[size]=50" | python3 -c 'import sys,json;d=json.load(sys.stdin)
for c in d.get("data",[]): print(c["id"],c.get("application_name"),"active",c.get("active"),"hook",c.get("webhook_event_url"),"ovp",(c.get("outbound") or {}).get("outbound_voice_profile_id"))'
echo "=== numbers"
python3 /root/otodial-ops/tx.py GET "/v2/phone_numbers?page[size]=50" | python3 -c 'import sys,json;d=json.load(sys.stdin)
for n in d.get("data",[]): print(n["phone_number"],n.get("status"),"conn",n.get("connection_id"),n.get("connection_name"),"msg",n.get("messaging_profile_id"))'
echo "=== telephony credentials count"
python3 /root/otodial-ops/tx.py GET "/v2/telephony_credentials?page[size]=50" | python3 -c 'import sys,json;d=json.load(sys.stdin);print(len(d.get("data",[])),[ (c.get("name"),c.get("resource_id"),c.get("expired")) for c in d.get("data",[])][:10])'
echo "=== public key endpoint"
python3 /root/otodial-ops/tx.py GET "/v2/public_key" 2>&1 | head -c 300; echo
cat > /root/otodial-ops/a1.mjs <<'JS'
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
JS
cd backend && timeout 90 node /root/otodial-ops/a1.mjs 2>&1 | grep -v MONGOOSE | grep -v trace-warn
