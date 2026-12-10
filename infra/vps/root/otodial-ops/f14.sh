# Registration check (+diagnostics) then inbound test: lab DID -> +18334932923 -> FS -> Oto browser. Lab A-leg: tone then echo.
set -u
FS(){ docker exec freeswitch-lab fs_cli -x "$1"; }
echo "now $(date -u +%T)Z"
echo "=== webrtc registrations"; FS "sofia status profile webrtc reg" | grep -aE "Call-ID|User|Contact|Agent|Status|Expires|Total" | cut -c1-170
REG=$(FS "sofia_contact webrtc/695fb4573925f8cf08a60ff2@otodial.com"); echo "contact: $REG"
case "$REG" in *error*|"")
  echo "=== NOT REGISTERED: diagnostics"
  grep -a "fs-ws" /var/log/nginx/access.log | tail -8 | cut -c1-220
  grep -a -E "fs-ws|upstream" /var/log/nginx/error.log | tail -5 | cut -c1-220
  grep -a -E "fs-credentials|webrtc/engine" /var/log/nginx/access.log | tail -8 | cut -c1-200
  grep -a -iE "REGISTER|auth|xml_curl|webrtc|wss" /opt/freeswitch-lab/log/freeswitch.log | tail -15 | cut -c1-220
  grep -a -E "\[FS\]|freeswitch" /root/.pm2/logs/oto-dial-backend-error.log | tail -8 | cut -c1-200
  exit 0;;
esac
FS "sofia global siptrace on" >/dev/null
L0=$(wc -l < /opt/freeswitch-lab/log/freeswitch.log)
U=fs-in-test-$(date +%s); T0=$(date +%s); echo "=== inbound test uuid=$U start $(date -u +%T)Z"
FS "bgapi originate {origination_uuid=$U,origination_caller_id_number=+12068646336,originate_timeout=70,ignore_early_media=true,lab_hangup_after=45}loopback/+18334932923/lab_outbound60 &echo"
FS "sched_api +110 none uuid_kill $U" >/dev/null
ANS=""
for i in $(seq 1 45); do sleep 3
  S=$(FS "show channels as json" 2>/dev/null | python3 -c 'import sys,json
try:
  d=json.load(sys.stdin); print(" | ".join(r.get("name","")[:40]+":"+r.get("callstate","") for r in d.get("rows",[]) if r.get("name","").startswith("sofia/")))
except Exception: pass')
  case "$S" in *ACTIVE*) [ -z "$ANS" ] && { ANS=$(( $(date +%s)-T0 )); echo "answered ~${ANS}s after start";};; esac
  [ -z "$S" ] && [ $i -gt 3 ] && { echo "t=$((i*3))s all legs ended"; break; }
  [ $((i % 4)) = 1 ] && echo "t=$((i*3))s $S"
done
FS "uuid_kill $U" >/dev/null 2>&1; sleep 5
FS "sofia global siptrace off" >/dev/null
echo "=== SIP (request/status lines)"
tail -n +$L0 /opt/freeswitch-lab/log/freeswitch.log | awk '/^(recv|send) [0-9]+ bytes/{h=$1" "$4" "$5" "$7; n=3; next} n>0{n--; if ($1 ~ /^(INVITE|ACK|BYE|CANCEL|SIP\/2.0|PRACK|UPDATE|INFO)$/) {print h" | "$0; n=0}}' | grep -v -E "OPTIONS|REGISTER" | sed -E 's/sip:[^ ]*@/sip:..@/' | cut -c1-170 | head -50
grep -o 'name="example"[^<]*' /opt/freeswitch-lab/conf/autoload_configs/cdr_csv.conf.xml | head -1; grep -a -o 'rtp[a-z_]*' /opt/freeswitch-lab/conf/autoload_configs/cdr_csv.conf.xml | sort -u | tr '\n' ' '; echo
echo "=== otodial log"; tail -n +$L0 /opt/freeswitch-lab/log/freeswitch.log | grep -a "\[otodial\]" | cut -c1-200
echo "=== CDR (uuid,org,user,dir,chan,cid,dest,e164,start,answer,end,dur,billsec,cause,disposition,rtp_in,rtp_out,rcodec,wcodec,gw)"
tail -n 6 /opt/freeswitch-lab/log/cdr-csv/Master.csv | cut -c1-340
echo "=== backend"; grep -a "\[FS\]" /root/.pm2/logs/oto-dial-backend-out.log /root/.pm2/logs/oto-dial-backend-error.log | tail -6 | cut -c1-220
cp /root/otodial-ops/fsq.mjs /var/www/oto-dial/backend/.fsq.mjs; cd /var/www/oto-dial/backend && node .fsq.mjs "$(date -u -d '-6 min' +%Y-%m-%dT%H:%M:%SZ)" 2>&1 | grep -v -E "MONGOOSE|trace-warn" | tail -15; rm -f .fsq.mjs
