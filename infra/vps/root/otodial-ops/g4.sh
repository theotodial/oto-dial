# Make FreeSWITCH the default engine for all users (rollback-ready, idempotent).
set -u
cd /var/www/oto-dial
TS=$(date +%Y%m%d-%H%M%S); B=/root/otodial-predefault-fs; mkdir -p $B
[ -f $B/env.before ] || cp backend/.env $B/env.before
TX=/root/otodial-ops/tx.py; IPC=3106732359278397321
[ -f $B/ipconn.before.json ] || python3 $TX GET /v2/ip_connections/$IPC | tail -n +2 > $B/ipconn.before.json
[ -f $B/numbers.before.json ] || cp /root/otodial-ops/numbers-snapshot.json $B/numbers.before.json
echo "backup dir $B (created/kept $TS)"
echo "=== Telnyx IP connection: prod OVP + no lab channel cap"
python3 $TX PATCH /v2/ip_connections/$IPC '{"inbound":{"channel_limit":null},"outbound":{"channel_limit":null,"outbound_voice_profile_id":"2857454046992664455"}}' | python3 -c 'import sys,json;l=sys.stdin.read().split("\n",1);print(l[0]);d=json.loads(l[1])["data"];print("in",d["inbound"].get("channel_limit"),"out",d["outbound"].get("channel_limit"),d["outbound"].get("outbound_voice_profile_id"))'
echo "=== env"
setenv(){ if grep -q "^$1=" backend/.env; then sed -i "s|^$1=.*|$1=$2|" backend/.env; else echo "$1=$2" >> backend/.env; fi; }
setenv FREESWITCH_DEFAULT_ENGINE freeswitch
grep -q "^FREESWITCH_TELNYX_ROLLBACK_USER_IDS=" backend/.env || echo "FREESWITCH_TELNYX_ROLLBACK_USER_IDS=" >> backend/.env
grep -E "^FREESWITCH_(ENABLED|USER_IDS|DEFAULT_ENGINE|TELNYX_ROLLBACK_USER_IDS|BLOCK_TELNYX_TOKENS)=" backend/.env
for i in $(seq 1 24); do C=$(docker exec freeswitch-lab fs_cli -x "show channels count" | grep -o '^[0-9]*'); [ "${C:-0}" = 0 ] && break; sleep 5; done; echo "fs channels=$C"
pm2 reload oto-dial-backend --update-env >/dev/null 2>&1; sleep 15; echo "health $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health) $(date -u +%H:%M:%SZ)"
date -u +%Y-%m-%dT%H:%M:%SZ > $B/switched_at
echo "=== verify engine + directory (incl. a user with no number)"
TOK=$(cat /opt/freeswitch-lab/secrets/xml_curl_token)
(cd backend && node --input-type=module -e '
import dotenv from "dotenv"; dotenv.config({path:"/var/www/oto-dial/backend/.env"}); import mongoose from "mongoose";
const { telephonyEngineForUser } = await import("./src/services/freeswitch/fsSettings.js");
await mongoose.connect(process.env.MONGODB_URI); const db=mongoose.connection.db;
const owners=(await db.collection("phonenumbers").distinct("userId",{status:"active"})).map(String);
const u=await db.collection("users").find({status:"active",mode:{$ne:"campaign"}}).project({_id:1}).limit(400).toArray();
const nonum=u.map(x=>String(x._id)).filter(x=>!owners.includes(x));
const tally={}; for (const x of u){const e=telephonyEngineForUser(String(x._id)); tally[e]=(tally[e]||0)+1;} console.log("engine tally (active users)", JSON.stringify(tally));
console.log("oto", telephonyEngineForUser("695fb4573925f8cf08a60ff2")); console.log("NONUM", nonum[0]||"");
await mongoose.disconnect();' 2>&1 | grep -v -E "MONGOOSE|trace-warn|\[mongo\]") | tee /tmp/g4eng.txt
NN=$(grep -o 'NONUM [0-9a-f]*' /tmp/g4eng.txt | cut -d' ' -f2)
if [ -n "$NN" ]; then echo "no-number user ...${NN: -6}: directory $(curl -s -m 5 -X POST http://127.0.0.1:5000/api/internal/freeswitch/directory -H "x-otodial-fs-token: $TOK" --data "section=directory&user=$NN&domain=otodial.com" | grep -c '<user id=') entry(ies); (password not printed)"; fi
curl -s -m 5 "http://127.0.0.1:5000/api/internal/freeswitch/status?token=$TOK" | cut -c1-160; echo
docker exec freeswitch-lab fs_cli -x "show registrations" | tail -3
