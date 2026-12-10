# Stage 2: Oto's account + +18334932923 onto FreeSWITCH (flag) — reversible.
set -u
cd /var/www/oto-dial
B=$(cat /root/otodial-ops/LAST_FS_BACKUP); TS=$(date +%Y%m%d-%H%M%S)
cp -a backend/.env $B/backend.env.pre-stage2-$TS
python3 /root/otodial-ops/tx.py GET '/v2/phone_numbers?filter[phone_number]=%2B18334932923' | tail -n +2 > $B/did-18334932923.pre-stage2.json
python3 - "$B/did-18334932923.pre-stage2.json" <<'PY'
import json,sys; d=json.load(open(sys.argv[1]))["data"][0]; print("DID id",d["id"],"conn",d.get("connection_id"),"msg",d.get("messaging_profile_id"))
open("/root/otodial-ops/DID_8334932923","w").write(d["id"]+" "+str(d.get("connection_id"))+"\n")
PY
E=backend/.env
setenv(){ if grep -q "^$1=" $E; then sed -i "s|^$1=.*|$1=$2|" $E; else echo "$1=$2" >> $E; fi; }
setenv FREESWITCH_USER_IDS 695fb4573925f8cf08a60ff2
pm2 reload oto-dial-backend --update-env >/dev/null 2>&1; echo "reloaded $(date +%T)"
sleep 20; echo "health $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health)"
TOK=$(cat /opt/freeswitch-lab/secrets/xml_curl_token)
echo "--- directory for Oto (expect user, password masked)"
curl -s -m 5 -X POST "http://127.0.0.1:5000/api/internal/freeswitch/directory?token=$TOK" -d section=directory -d user=695fb4573925f8cf08a60ff2 -d domain=otodial.com | sed -E 's/value="[0-9a-f]{20,}"/value="***"/g' | head -c 900; echo
curl -s -m 5 "http://127.0.0.1:5000/api/internal/freeswitch/status?token=$TOK"; echo
read DID_ID OLDCONN < /root/otodial-ops/DID_8334932923
echo "--- move +18334932923 voice: $OLDCONN -> 3106732359278397321 (FS IP connection)"
python3 /root/otodial-ops/tx.py PATCH "/v2/phone_numbers/$DID_ID" '{"connection_id":"3106732359278397321"}' | python3 -c 'import sys;l=sys.stdin.read().split("\n",1);print(l[0]);import json;d=json.loads(l[1])["data"];print("now conn",d.get("connection_id"),"msg",d.get("messaging_profile_id"),"status",d.get("status"))'
docker exec freeswitch-lab fs_cli -x "db select/otodial_did/+18334932923"
docker exec freeswitch-lab fs_cli -x "sofia status profile webrtc reg" | tail -5
