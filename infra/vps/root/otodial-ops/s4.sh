cat > /root/otodial-ops/fixrows.mjs <<'JS'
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
JS
cd /var/www/oto-dial/backend && timeout 200 node /root/otodial-ops/fixrows.mjs 2>&1 | grep -v MONGOOSE | grep -v trace-warn
echo "=== signature probe 2 (fictional 555-01xx number, hung up immediately)"
O0=$(wc -l < /root/.pm2/logs/oto-dial-backend-out.log); E0=$(wc -l < /root/.pm2/logs/oto-dial-backend-error.log)
python3 - <<'PY'
import sys,json,time; sys.path.insert(0,'/root/otodial-ops'); from tx import tx
s,d=tx('POST','/v2/calls',{"connection_id":"2862455648522602235","to":"+12025550123","from":"+18334932923","timeout_secs":5})
print("probe dial", s, (d.get('errors') or [{}])[0].get('detail') if isinstance(d,dict) and d.get('errors') else 'ok')
cc=(d.get('data') or {}).get('call_control_id') if isinstance(d,dict) else None
time.sleep(2)
if cc: s2,_=tx('POST',f'/v2/calls/{cc}/actions/hangup',{}); print("hangup", s2)
PY
sleep 15
tail -n +$O0 /root/.pm2/logs/oto-dial-backend-out.log | grep -a -E "WEBHOOK SIGNATURE|EVENT TYPE" | cut -c1-200 | sort | uniq -c
tail -n +$E0 /root/.pm2/logs/oto-dial-backend-error.log | grep -a -A4 "WEBHOOK SIGNATURE" | cut -c1-200 | head -12
echo "=== per-user creds now"; cd /var/www/oto-dial/backend && timeout 40 node -e '
const {createRequire}=require("module");' 2>/dev/null; grep -a -oE "\[WebRTC token\] ok \{ userId: '[0-9a-f]+'" /root/.pm2/logs/oto-dial-backend-out.log | tail -5
grep -a -E "TENANT SECURITY|per_user|mintLoginToken|TelephonyCredential" /root/.pm2/logs/oto-dial-backend-out.log | tail -5 | cut -c1-200
