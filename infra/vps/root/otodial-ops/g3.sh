# Deploy fsfix4 (frontend + small backend route) and raise Telnyx IP-connection inbound 2xx timeout. Idempotent.
set -u
cd /var/www/oto-dial
B=$(cat /root/otodial-ops/LAST_FS_BACKUP); echo "pre-fix4 HEAD $(git rev-parse --short HEAD)" | tee -a $B/notes.txt
git fetch -q /root/otodial-ops/fsfix4.bundle fs-permanent:fs-permanent 2>&1 | tail -2
git merge --ff-only fs-permanent 2>&1 | tail -1; git log --oneline -1 | cut -c1-90
(cd backend && node --check src/routes/webrtcRoutes.js && grep -q FREESWITCH_BLOCK_TELNYX_TOKENS src/routes/webrtcRoutes.js) || { echo SYNTAX FAIL; exit 1; }
echo "=== backend reload (when no live FS calls)"
for i in $(seq 1 20); do C=$(docker exec freeswitch-lab fs_cli -x "show channels count" | grep -o '^[0-9]*'); [ "${C:-0}" = 0 ] && break; sleep 5; done; echo "fs channels=$C"
pm2 reload oto-dial-backend --update-env >/dev/null 2>&1; sleep 15; echo "health $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health)"
cd frontend; rm -rf dist-next
if timeout 450 npx vite build --outDir dist-next --emptyOutDir > /root/otodial-ops/fe-build-fsfix4.log 2>&1 && grep -lq "__otodialCallActive" dist-next/assets/*.js; then
  FTS=$(date +%Y%m%d-%H%M%S); mv dist dist-prev-$FTS && mv dist-next dist && echo "frontend swapped (prev=dist-prev-$FTS)"
else echo "FRONTEND BUILD FAILED/NO MARKER"; tail -5 /root/otodial-ops/fe-build-fsfix4.log; fi
cd ..; echo "index $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/) health $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health) new bundle $(grep -o 'assets/index-[A-Za-z0-9_-]*\.js' frontend/dist/index.html | head -1)"
curl -s -m 5 "http://127.0.0.1:5000/api/internal/freeswitch/status?token=$(cat /opt/freeswitch-lab/secrets/xml_curl_token)" | cut -c1-120; echo
timeout 40 git fetch -q origin tenant-isolation; echo "origin $(git rev-parse --short origin/tenant-isolation)"
if git merge-base --is-ancestor origin/tenant-isolation HEAD; then GIT_TERMINAL_PROMPT=0 timeout 60 git push origin HEAD:refs/heads/tenant-isolation 2>&1 | tail -1; else echo "origin moved: NOT pushing"; fi

echo "=== outbound billing logs"; grep -a -h "6b12c7ef6f57b0bcbaa2258b" /root/.pm2/logs/oto-dial-backend-*.log 2>/dev/null | grep -a -i -E "bill|credit|interval|settle|reserv|insufficient|fail|error" | cut -c1-260 | tail -25
echo "=== env flags"; grep -E "^(FREESWITCH_ENABLED|FREESWITCH_USER_IDS|FREESWITCH_DEFAULT_ENGINE|FREESWITCH_TELNYX_ROLLBACK_USER_IDS|FREESWITCH_BLOCK_TELNYX_TOKENS|INBOUND_BILLING[A-Z_]*|RATING_V1[A-Z_]*)=" backend/.env
echo "=== DB numbers vs Telnyx"; (cd backend && node --input-type=module -e '
import dotenv from "dotenv"; dotenv.config({path:"/var/www/oto-dial/backend/.env"}); import mongoose from "mongoose"; import fs from "fs";
const tx=JSON.parse(fs.readFileSync("/root/otodial-ops/numbers-snapshot.json")); const txs=new Set(tx.map(n=>n.e164));
await mongoose.connect(process.env.MONGODB_URI); const db=mongoose.connection.db;
const nums=await db.collection("phonenumbers").find({status:"active"}).project({phoneNumber:1,userId:1,telnyxPhoneNumberId:1,provider:1,createdAt:1}).toArray();
const users=await db.collection("users").find({_id:{$in:nums.map(n=>n.userId).filter(Boolean)}}).project({email:1,lastLoginAt:1,lastActiveAt:1}).toArray(); const um=new Map(users.map(u=>[String(u._id),u]));
let on=0; for (const n of nums){const ok=txs.has(n.phoneNumber); if(ok)on++; const u=um.get(String(n.userId)); console.log(ok?"ON_TELNYX":"not_on_telnyx", n.phoneNumber, String(n.userId).slice(-6), (u?.email||"").replace(/(.).*@/,"$1***@"), u?.lastLoginAt?new Date(u.lastLoginAt).toISOString().slice(0,10):"-");}
console.log("active DB numbers", nums.length, "on this Telnyx account", on); console.log("telnyx numbers", JSON.stringify(tx.map(n=>[n.e164,n.conn,n.status])));
const nonum=await db.collection("users").countDocuments({_id:{$nin:nums.map(n=>n.userId).filter(Boolean)}}); console.log("users without active number", nonum);
await mongoose.disconnect();' 2>&1 | grep -v -E "MONGOOSE|trace-warn|\[mongo\]")
