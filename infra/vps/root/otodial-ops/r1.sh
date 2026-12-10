cd /var/www/oto-dial
echo "now $(date -u +%FT%TZ)"
timeout 10 pm2 jlist | python3 -c 'import sys,json,time;[print(p["name"],p["pm2_env"]["status"],"restarts",p["pm2_env"]["restart_time"],"uptime_h",round((time.time()*1000-p["pm2_env"]["pm_uptime"])/3600000,2)) for p in json.load(sys.stdin) if p["name"]=="oto-dial-backend"]'
echo "HEAD $(git log --oneline -1) branch=$(git branch --show-current)"
echo "health $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health)"
grep -E "^(TELNYX_PER_USER_CREDENTIALS|TELNYX_PER_USER_CREDENTIALS_USER_IDS|TELNYX_WEBHOOK_SIGNATURE_MODE|TELECOM_[A-Z0-9_]+|PLAN_CREDITS_[A-Z]+|SMS_COST_RATE|CALL_RATE_PER_MINUTE)=" backend/.env
grep -q VITE_TELNYX_SIP_PASSWORD frontend/.env && echo "VITE pw present in frontend/.env" || echo "VITE pw absent"
O=/root/.pm2/logs/oto-dial-backend-out.log; E=/root/.pm2/logs/oto-dial-backend-error.log
SO=$(grep -a -n "pm2 reloaded\|EVENT TYPE" $O | head -0; grep -a -n "" $O | awk -F: 'NR==1{print 1}')
# lines since deploy: find first line after 16:14Z by timestamp markers in BILLING TRACE 't:' fields
LO=$(grep -a -n "t: '2026-12-03T16:1[4-9]" $O | head -1 | cut -d: -f1); LE=$(grep -a -n "t: '2026-12-03T16:1[4-9]" $E | head -1 | cut -d: -f1)
LO=${LO:-1}; LE=${LE:-1}; echo "out from line $LO, err from line $LE (of $(wc -l < $O)/$(wc -l < $E))"
echo "--- error classes since deploy"; tail -n +$LE $E | grep -a -E "Error|FATAL|Unhandled|ReferenceError|TypeError" | sed -E 's/[0-9a-f]{24}/<id>/g;s/v3:[A-Za-z0-9_-]+/<cc>/g' | cut -c1-150 | sort | uniq -c | sort -rn | head -10
echo "--- isolation/security/signature since deploy"; tail -n +$LO $O | cat - <(tail -n +$LE $E) | grep -a -E "TENANT SECURITY|WEBHOOK SIGNATURE|OUTBOUND CALLER-ID|inbound call rejected|delivery already claimed" | cut -c1-120 | sort | uniq -c | head
echo "--- webhook events since deploy"; tail -n +$LO $O | grep -a "EVENT TYPE" | sort | uniq -c
echo "--- token issues since deploy"; tail -n +$LO $O | grep -a -oE "\[WebRTC token\] ok \{ userId: '[0-9a-f]+'" | sort | uniq -c
tail -n +$LO $O | cat - <(tail -n +$LE $E) | grep -a -iE "per.user|mintLoginToken|TelephonyCredential|login token|credential (create|mint)" | cut -c1-140 | sort | uniq -c | head -8
cat > /root/otodial-ops/r1.mjs <<'JS'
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
JS
cd backend && timeout 90 node /root/otodial-ops/r1.mjs 2>&1 | grep -v MONGOOSE | grep -v trace-warn
