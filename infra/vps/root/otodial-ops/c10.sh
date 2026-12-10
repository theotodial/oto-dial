cd /var/www/oto-dial; timeout 60 git fetch -q origin tenant-isolation && git merge -q --ff-only origin/tenant-isolation; pm2 reload oto-dial-backend --update-env >/dev/null 2>&1; sleep 8
cd /var/www/oto-dial
echo "HEAD $(git log --oneline -1)"; echo "health $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health)"
echo "=== previous call (c8) CDR"; tail -n 3 /opt/freeswitch-lab/log/cdr-csv/Master.csv | cut -c1-320
BO=/root/.pm2/logs/oto-dial-backend-out.log; BE=/root/.pm2/logs/oto-dial-backend-error.log
B0=$(wc -l < $BO); E0=$(wc -l < $BE); L0=$(wc -l < /opt/freeswitch-lab/log/freeswitch.log)
U=lab-echo-$(date +%s); echo "=== call uuid=$U start=$(date -u +%T)Z"
docker exec freeswitch-lab fs_cli -x "bgapi originate {origination_uuid=$U,originate_timeout=50,ignore_early_media=true,org_id=lab-test-org,user_id=lab-test-user,execute_on_answer='sched_hangup +65 NORMAL_CLEARING'}loopback/+18334932923/lab_outbound &echo"
for i in $(seq 1 40); do
  sleep 3
  S=$(docker exec freeswitch-lab fs_cli -x "show channels as json" 2>/dev/null | python3 -c 'import sys,json
try:
  d=json.load(sys.stdin); print(" ".join(r.get("callstate","") for r in d.get("rows",[]) if r.get("name","").startswith("sofia/")))
except Exception: pass')
  [ -z "$S" ] && { echo "t=$((i*3))s call ended"; break; }
  [ $((i % 5)) = 1 ] && echo "t=$((i*3))s $S"
done
docker exec freeswitch-lab fs_cli -x "uuid_kill $U" >/dev/null 2>&1; sleep 3
echo "--- CDR (uuid,org,user,dir,chan,cid,dest,e164,start,answer,end,dur,billsec,cause,disposition,rtp_in,rtp_out,rcodec,wcodec,gw)"
tail -n 3 /opt/freeswitch-lab/log/cdr-csv/Master.csv | cut -c1-320
echo "--- backend"; tail -n +$B0 $BO | grep -a -E 'INBOUND PER-USER|"event_type": "call\.(answered|hangup)|"sip_hangup_cause"|"hangup_cause"|"hangup_source"' | uniq | cut -c1-160 | head -20
tail -n +$E0 $BE | grep -a -E "CALL RECORD CREATE FAILED" | head -3
echo "--- DB call rows for +18334932923"; node /root/otodial-ops/q7.mjs 2>&1 | grep -v MONGOOSE | grep -v trace-warn | head -3
echo "--- hangup lines for original leg"; tail -n +$B0 $BO | grep -a -E "call.hangup|transition|no_answer|missed|completed|CALL EVENT" | grep -a -iE "inbound|transition|status" | cut -c1-200 | tail -15
