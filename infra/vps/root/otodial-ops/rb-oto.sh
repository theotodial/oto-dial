# Roll Oto's account + +18334932923 back to the Telnyx path (CC app + per-user Telnyx WebRTC). Idempotent.
python3 /root/otodial-ops/tx.py PATCH /v2/call_control_applications/2862455648522602235 '{"active":true}' | head -1
set -u
cd /var/www/oto-dial
B=$(cat /root/otodial-ops/LAST_FS_BACKUP); cp -a backend/.env $B/backend.env.pre-rb-oto-$(date +%H%M%S)
read DID_ID OLDCONN < /root/otodial-ops/DID_8334932923
python3 /root/otodial-ops/tx.py PATCH "/v2/phone_numbers/$DID_ID" "{\"connection_id\":\"$OLDCONN\"}" | python3 -c 'import sys,json;l=sys.stdin.read().split("\n",1);print(l[0],"conn now",json.loads(l[1])["data"].get("connection_id"))'
E=backend/.env
if grep -q '^FREESWITCH_TELNYX_ROLLBACK_USER_IDS=' $E; then sed -i 's/^FREESWITCH_TELNYX_ROLLBACK_USER_IDS=.*/FREESWITCH_TELNYX_ROLLBACK_USER_IDS=695fb4573925f8cf08a60ff2/' $E; else echo 'FREESWITCH_TELNYX_ROLLBACK_USER_IDS=695fb4573925f8cf08a60ff2' >> $E; fi
grep -E '^FREESWITCH_(USER_IDS|TELNYX_ROLLBACK_USER_IDS|DEFAULT_ENGINE)=' $E
pm2 reload oto-dial-backend --update-env >/dev/null 2>&1; sleep 15
echo "health $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health)"
cd backend && node --input-type=module -e '
import dotenv from "dotenv"; dotenv.config({path:"/var/www/oto-dial/backend/.env"});
const m = await import("/var/www/oto-dial/backend/src/services/freeswitch/fsSettings.js");
console.log("engine for Oto:", await m.telephonyEngineForUser("695fb4573925f8cf08a60ff2"));' 2>&1 | tail -1
python3 /root/otodial-ops/tx.py GET /v2/connections/2862455648522602235 2>/dev/null | head -1
