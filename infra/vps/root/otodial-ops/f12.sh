# Stage 2 tests: needs Oto's dialer open (registered on FS). Inbound test: lab DID -> +18334932923 -> FS -> Oto browser; A-leg = echo.
set -u
cp /root/otodial-ops/fsq.mjs /var/www/oto-dial/backend/.fsq.mjs 2>/dev/null
SINCE=$(date -u +%Y-%m-%dT%H:%M:%SZ)
echo "=== registrations on webrtc"; docker exec freeswitch-lab fs_cli -x "sofia status profile webrtc reg" | grep -aE "Call-ID|User|Contact|Agent|Status|Total" | cut -c1-160
REG=$(docker exec freeswitch-lab fs_cli -x "sofia_contact webrtc/695fb4573925f8cf08a60ff2@otodial.com")
echo "contact: $REG"
case "$REG" in *error*|"") echo "OTO NOT REGISTERED - skip inbound test"; exit 0;; esac
MODE=${1:-inbound}
if [ "$MODE" = inbound ]; then
U=fs-in-test-$(date +%s); echo "=== inbound test uuid=$U start $(date +%T)"
docker exec freeswitch-lab fs_cli -x "bgapi originate {origination_uuid=$U,originate_timeout=60,ignore_early_media=true,execute_on_answer='sched_hangup +90 NORMAL_CLEARING'}loopback/+18334932923/lab_outbound &echo"
for i in $(seq 1 45); do sleep 3
  S=$(docker exec freeswitch-lab fs_cli -x "show channels as json" 2>/dev/null | python3 -c 'import sys,json
try:
  d=json.load(sys.stdin); print(" | ".join(r.get("name","")+":"+r.get("callstate","") for r in d.get("rows",[]) if r.get("name","").startswith("sofia/")))
except Exception: pass')
  [ -z "$S" ] && [ $i -gt 3 ] && { echo "t=$((i*3))s ended"; break; }
  [ $((i % 4)) = 1 ] && echo "t=$((i*3))s $S"
done
docker exec freeswitch-lab fs_cli -x "uuid_kill $U" >/dev/null 2>&1
fi
sleep 5
echo "--- CDR tail"; tail -n 4 /opt/freeswitch-lab/log/cdr-csv/Master.csv | cut -c1-330
echo "--- backend FS log"; grep -a "\[FS\]" /root/.pm2/logs/oto-dial-backend-out.log /root/.pm2/logs/oto-dial-backend-error.log | tail -12 | cut -c1-240
echo "--- DB"; cd /var/www/oto-dial/backend && node .fsq.mjs "$(date -u -d '-30 min' +%Y-%m-%dT%H:%M:%SZ)" 2>&1 | grep -v -E "MONGOOSE|trace-warn" | tail -30; rm -f .fsq.mjs
echo "--- status"; curl -s -m 5 "http://127.0.0.1:5000/api/internal/freeswitch/status?token=$(cat /opt/freeswitch-lab/secrets/xml_curl_token)"; echo
