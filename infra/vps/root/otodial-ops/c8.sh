cd /var/www/oto-dial
timeout 60 git fetch -q origin tenant-isolation && git merge -q --ff-only origin/tenant-isolation && git log --oneline -1
pm2 reload oto-dial-backend --update-env >/dev/null 2>&1; sleep 8
echo "health $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health)"
BO=/root/.pm2/logs/oto-dial-backend-out.log; BE=/root/.pm2/logs/oto-dial-backend-error.log
grep -a -E "WebRTC token\] per-user" $BO | tail -1
B0=$(wc -l < $BO); E0=$(wc -l < $BE); L0=$(wc -l < /opt/freeswitch-lab/log/freeswitch.log)
U=lab-real3-$(date +%s); echo "call uuid=$U start=$(date -u +%T)Z"
docker exec freeswitch-lab fs_cli -x "bgapi originate {origination_uuid=$U,originate_timeout=50,ignore_early_media=true,org_id=lab-test-org,user_id=lab-test-user}loopback/+18334932923/lab_outbound &park"
ANS=0
for i in $(seq 1 25); do
  sleep 3
  S=$(docker exec freeswitch-lab fs_cli -x "show channels as json" 2>/dev/null | python3 -c 'import sys,json
try:
  d=json.load(sys.stdin); print(" ".join(r["uuid"]+"|"+r.get("callstate","") for r in d.get("rows",[]) if r.get("name","").startswith("sofia/")))
except Exception: pass')
  [ -z "$S" ] && { echo "t=$((i*3))s no sofia channel (call ended)"; break; }
  echo "t=$((i*3))s $S"
  if echo "$S" | grep -q ACTIVE && [ $ANS = 0 ]; then ANS=1; echo "ANSWERED at t=$((i*3))s -> playing tone"; docker exec freeswitch-lab fs_cli -x "uuid_broadcast $U tone_stream://L=20;%(800,400,440) both" >/dev/null; docker exec freeswitch-lab fs_cli -x "sched_hangup +20 $U" >/dev/null 2>&1 || docker exec freeswitch-lab fs_cli -x "sched_api +20 none uuid_kill $U" >/dev/null; fi
done
sleep 25; docker exec freeswitch-lab fs_cli -x "uuid_kill $U" >/dev/null 2>&1; sleep 2
echo "--- CDR (uuid,org,user,dir,chan,cid,dest,e164,start,answer,end,dur,billsec,cause,disposition,rtp_in,rtp_out,rcodec,wcodec,gw)"
tail -n 3 /opt/freeswitch-lab/log/cdr-csv/Master.csv | cut -c1-320
echo "--- FS"; tail -n +$L0 /opt/freeswitch-lab/log/freeswitch.log | grep -a -E "has been answered|Originate Resulted|Hangup sofia|Ring Ready" | cut -c1-200 | head -8
echo "--- backend"; tail -n +$B0 $BO | grep -a -E 'INBOUND PER-USER|inbound_per_user_destination|"event_type": "call\.(answered|hangup|bridged)|"sip_hangup_cause"|"hangup_cause"|"hangup_source"' | uniq | cut -c1-200 | head -30
tail -n +$E0 $BE | grep -a -E "CALL RECORD CREATE FAILED|INBOUND PER-USER" | head -3
node /root/otodial-ops/q7.mjs 2>&1 | grep -v MONGOOSE | grep -v trace-warn | head -2
