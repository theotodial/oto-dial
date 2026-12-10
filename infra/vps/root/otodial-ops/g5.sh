set -u
cd /var/www/oto-dial; TOK=$(cat /opt/freeswitch-lab/secrets/xml_curl_token); TX=/root/otodial-ops/tx.py
st(){ curl -s -m 5 "http://127.0.0.1:5000/api/internal/freeswitch/status?token=$TOK"; }
echo "=== diag"; echo "tx.py key source: $(grep -o -E 'TELNYX_[A-Z_]+|\.env' $TX | sort -u | tr '\n' ' ')"
python3 $TX GET "/v2/phone_numbers?page[size]=250" | tail -n +2 | python3 -c 'import sys,json;d=json.load(sys.stdin);print("telnyx total_results",d.get("meta",{}).get("total_results"))'
python3 $TX GET "/v2/call_control_applications/2862455648522602235" | tail -n +2 > /root/otodial-ops/ccapp.json; python3 -c 'import json;d=json.load(open("/root/otodial-ops/ccapp.json")).get("data",{});print("CCAPP",d.get("application_name"),"active",d.get("active"),"webhook",d.get("webhook_event_url"))'
python3 $TX GET "/v2/phone_numbers?filter[connection_id]=2862455648522602235" | tail -n +2 | python3 -c 'import sys,json;print("numbers on CC app:",len(json.load(sys.stdin).get("data",[])))'
for i in $(seq 1 12); do st | grep -q '"eslConnected":true' && break; sleep 5; done; echo "ESL: $(st | cut -c1-150)"
st | grep -q '"eslConnected":true' || { echo "ABORT: ESL not connected; not switching"; exit 1; }
grep -q "call_control_applications" /root/otodial-ops/rb-oto.sh || sed -i "1a python3 /root/otodial-ops/tx.py PATCH /v2/call_control_applications/2862455648522602235 '{\"active\":true}' | head -1" /root/otodial-ops/rb-oto.sh; sed -n 2p /root/otodial-ops/rb-oto.sh
echo "=== SWITCH"; bash /root/otodial-ops/g4.sh
for i in $(seq 1 12); do st | grep -q '"eslConnected":true' && break; sleep 5; done; echo "ESL after switch: $(st | cut -c1-120)"
st | grep -q '"eslConnected":true' || { echo "ABORT: ESL down after switch -> run rb-default.sh"; exit 1; }
grep -q '"freeswitch":' /tmp/g4eng.txt && ! grep -q '"telnyx":' /tmp/g4eng.txt || { echo "ABORT: engine tally not all freeswitch"; exit 1; }
echo "=== DISABLE Telnyx Call Control path (default switch verified)"
B=/root/otodial-predefault-fs; [ -f $B/ccapp.before.json ] || cp /root/otodial-ops/ccapp.json $B/ccapp.before.json
sed -i "s|^FREESWITCH_BLOCK_TELNYX_TOKENS=.*|FREESWITCH_BLOCK_TELNYX_TOKENS=true|" backend/.env; grep -q "^FREESWITCH_BLOCK_TELNYX_TOKENS=" backend/.env || echo "FREESWITCH_BLOCK_TELNYX_TOKENS=true" >> backend/.env
python3 $TX PATCH /v2/call_control_applications/2862455648522602235 '{"active":false}' | python3 -c 'import sys,json;l=sys.stdin.read().split("\n",1);print(l[0]);print("CC app active now",json.loads(l[1]).get("data",{}).get("active"))'
for i in $(seq 1 24); do C=$(docker exec freeswitch-lab fs_cli -x "show channels count" | grep -o '^[0-9]*'); [ "${C:-0}" = 0 ] && break; sleep 5; done
pm2 reload oto-dial-backend --update-env >/dev/null 2>&1; sleep 15; date -u +%Y-%m-%dT%H:%M:%SZ > $B/cc_disabled_at
echo "health $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health) $(date -u +%H:%M:%SZ)"
echo "=== 5-minute watch"
E0=$(cat /root/.pm2/logs/oto-dial-backend-error.log 2>/dev/null | wc -l); L0=$(cat /root/.pm2/logs/oto-dial-backend-out.log | wc -l)
for i in 1 2 3 4 5 6; do
  H=$(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health); S=$(st | grep -o '"eslConnected":[a-z]*\|"eventsHandled":[0-9]*' | tr '\n' ' ')
  CH=$(docker exec freeswitch-lab fs_cli -x "show channels count" | grep -o '^[0-9]* total'); RG=$(docker exec freeswitch-lab fs_cli -x "show registrations" | grep -o '^[0-9]* total')
  E1=$(cat /root/.pm2/logs/oto-dial-backend-error.log 2>/dev/null | wc -l); NEWOUT=$(tail -n +$((L0+1)) /root/.pm2/logs/oto-dial-backend-out.log)
  echo "$(date -u +%H:%M:%SZ) health=$H $S channels=$CH regs=$RG new_err_lines=$((E1-E0)) fs_client_err=$(echo "$NEWOUT" | grep -a '\[FS-CLIENT\]' | grep -a -c -E 'failed|error') fs_warn=$(echo "$NEWOUT" | grep -a -c -E '\[FS\].*(fail|error)') token409=$(echo "$NEWOUT" | grep -a -c 'Calling moved to the new dialer')"
  [ $i -lt 6 ] && sleep 60
done
echo "new error-log lines (sample):"; tail -n +$((E0+1)) /root/.pm2/logs/oto-dial-backend-error.log 2>/dev/null | grep -a -v -E "MONGOOSE|trace-warn" | cut -c1-200 | sort | uniq -c | sort -rn | head -8
grep -E "^FREESWITCH_(ENABLED|USER_IDS|DEFAULT_ENGINE|TELNYX_ROLLBACK_USER_IDS|BLOCK_TELNYX_TOKENS)=" backend/.env
