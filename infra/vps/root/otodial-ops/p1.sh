set -u
cd /var/www/oto-dial
TS=$(date +%Y%m%d-%H%M%S); B=/root/otodial-predeploy-billing-$TS; mkdir -p $B; chmod 700 $B
cp -a backend/.env $B/backend.env; cp -a frontend/.env $B/frontend.env; git rev-parse HEAD > $B/git-head.txt; git branch --show-current >> $B/git-head.txt
timeout 20 pm2 save >/dev/null 2>&1; cp -a /root/.pm2/dump.pm2 $B/pm2-dump.pm2 2>/dev/null
cat > /root/otodial-ops/bk2.mjs <<'JS'
import { createRequire } from "module";
const require = createRequire("/var/www/oto-dial/backend/package.json");
const dotenv = require("dotenv"); const mongoose = require("mongoose"); const fs = require("fs");
const env = dotenv.parse(fs.readFileSync("/var/www/oto-dial/backend/.env"));
await mongoose.connect(env.MONGODB_URI || env.MONGO_URI, { serverSelectionTimeoutMS: 12000 });
const db = mongoose.connection.db;
const subs = await db.collection("subscriptions").find({}, { projection: { userId: 1, planName: 1, planType: 1, displayUnlimited: 1, remainingCredits: 1, reservedCredits: 1, status: 1, updatedAt: 1 } }).toArray();
fs.writeFileSync(process.argv[2], JSON.stringify({ subs }, null, 1));
const unl = subs.filter(s => s.displayUnlimited || /unlimited/i.test(String(s.planType || s.planName || "")));
console.log("subscriptions", subs.length, "unlimited-like", unl.length, "active-unlimited", unl.filter(s => s.status === "active").length);
console.log("subs with remainingCredits<1.5:", subs.filter(s => Number(s.remainingCredits) < 1.5).length, "of which active:", subs.filter(s => Number(s.remainingCredits) < 1.5 && s.status === "active").length);
console.log("active inbound rows (answered/in-progress):", await db.collection("calls").countDocuments({ direction: "inbound", status: { $in: ["answered", "in-progress"] } }));
console.log("active outbound rows:", await db.collection("calls").countDocuments({ direction: "outbound", status: { $in: ["answered", "in-progress"] } }));
console.log("ledger rows total:", await db.collection("creditledgers").estimatedDocumentCount());
await mongoose.disconnect();
JS
(cd backend && timeout 60 node /root/otodial-ops/bk2.mjs $B/db-subs.json 2>&1 | grep -v MONGOOSE | grep -v trace-warn)
chmod -R go-rwx $B; echo "$B" > /root/otodial-ops/LAST_BILLING_BACKUP; echo "backup=$B"; ls $B
cat > /root/otodial-ops/rb-pt32u.sh <<RB
# Rollback for pt32u inbound billing deploy. Usage: bash /root/otodial-ops/rb-pt32u.sh
cd /var/www/oto-dial
cp -a $B/backend.env backend/.env
git reset -q --hard \$(head -1 $B/git-head.txt)
P=\$(cat $B/frontend-prev-dir.txt 2>/dev/null); if [ -n "\$P" ] && [ -d "\$P" ]; then mv frontend/dist frontend/dist-rolledback-\$(date +%s); mv "\$P" frontend/dist; fi
pm2 reload oto-dial-backend --update-env; git log --oneline -1
RB
echo "=== code"
timeout 60 git fetch -q origin tenant-isolation && git merge -q --ff-only origin/tenant-isolation || { echo "merge failed"; exit 1; }
git log --oneline -1
(cd backend && node --check index.js && node --check src/services/inboundBillingPolicy.js && node --check src/services/economicSerializationService.js) || { echo "syntax fail"; cp -a $B/backend.env backend/.env; git reset -q --hard $(head -1 $B/git-head.txt); exit 1; }
E=backend/.env
setenv(){ if grep -q "^$1=" $E; then sed -i "s|^$1=.*|$1=$2|" $E; else echo "$1=$2" >> $E; fi; }
START=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
setenv TELECOM_INBOUND_BILLING_START "$START"
grep -E '^TELECOM_' $E
pm2 reload oto-dial-backend --update-env >/dev/null 2>&1; echo "pm2 reloaded $(date -u +%T)Z"
echo "=== frontend rebuild (pricing text), atomic swap"
cd frontend; rm -rf dist-next
if timeout 450 npx vite build --outDir dist-next --emptyOutDir > /root/otodial-ops/fe-build3.log 2>&1; then
  C=$(grep -rlF "no connect fee on inbound" dist-next 2>/dev/null | wc -l); echo "new text files: $C"
  FTS=$(date +%Y%m%d-%H%M%S); chmod -R u=rwX,go=rX dist-next; mv dist dist-prev-$FTS && mv dist-next dist && echo "frontend swapped (prev=dist-prev-$FTS)"; echo "frontend/dist-prev-$FTS" > $B/frontend-prev-dir.txt
else echo "FRONTEND BUILD FAILED (old dist kept)"; tail -20 /root/otodial-ops/fe-build3.log; fi
cd ..
echo "=== 5-minute watch"
E0=$(wc -l < /root/.pm2/logs/oto-dial-backend-error.log); O0=$(wc -l < /root/.pm2/logs/oto-dial-backend-out.log)
R0=$(timeout 10 pm2 jlist | python3 -c 'import sys,json;print([p["pm2_env"]["restart_time"] for p in json.load(sys.stdin) if p["name"]=="oto-dial-backend"][0])')
for i in $(seq 1 10); do sleep 30; h=$(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health); ix=$(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/); r=$(timeout 10 pm2 jlist | python3 -c 'import sys,json;p=[p for p in json.load(sys.stdin) if p["name"]=="oto-dial-backend"][0];print(p["pm2_env"]["status"],p["pm2_env"]["restart_time"])'); echo "t=$((i*30))s health=$h index=$ix pm2=$r"; done
R1=$(timeout 10 pm2 jlist | python3 -c 'import sys,json;print([p["pm2_env"]["restart_time"] for p in json.load(sys.stdin) if p["name"]=="oto-dial-backend"][0])'); echo "restarts during watch: $((R1-R0))"
echo "--- new errors"; tail -n +$E0 /root/.pm2/logs/oto-dial-backend-error.log | grep -a -E "Error|FATAL|Unhandled|inboundBilling|callCreditIntervalWorker" | sed -E 's/[0-9a-f]{24}/<id>/g' | cut -c1-200 | sort | uniq -c | sort -rn | head -12
echo "--- worker / billing logs"; tail -n +$O0 /root/.pm2/logs/oto-dial-backend-out.log | grep -a -E "active_call_scan|INBOUND BILLING|SMS BILLING|insufficient" | sed -E 's/t: .*//' | cut -c1-160 | sort | uniq -c | sort -rn | head -10
echo "--- calls/sms since start"; (cd backend && cat > /root/otodial-ops/q8.mjs <<'JS'
import { createRequire } from "module";
const require = createRequire("/var/www/oto-dial/backend/package.json");
const dotenv = require("dotenv"); const mongoose = require("mongoose"); const fs = require("fs");
const env = dotenv.parse(fs.readFileSync("/var/www/oto-dial/backend/.env"));
await mongoose.connect(env.MONGODB_URI || env.MONGO_URI, { serverSelectionTimeoutMS: 12000 });
const db = mongoose.connection.db; const since = new Date(process.argv[2]);
console.log("calls", await db.collection("calls").countDocuments({ createdAt: { $gte: since } }), "sms", await db.collection("sms").countDocuments({ createdAt: { $gte: since } }).catch(()=>"?"), "ledger", await db.collection("creditledgers").countDocuments({ createdAt: { $gte: since } }));
await mongoose.disconnect();
JS
timeout 60 node /root/otodial-ops/q8.mjs "$START" 2>&1 | grep -v MONGOOSE | grep -v trace-warn)
