FS="docker exec freeswitch-lab fs_cli -x"
BO=/root/.pm2/logs/oto-dial-backend-out.log; BE=/root/.pm2/logs/oto-dial-backend-error.log
B0=$(wc -l < $BO); E0=$(wc -l < $BE)
U=lab-te-$(date +%s); T0=$(date +%s); echo "=== call uuid=$U start=$(date -u +%T)Z"
$FS "bgapi originate {origination_uuid=$U,ignore_early_media=true,org_id=lab-test-org,user_id=lab-test-user,execute_on_answer='sched_hangup +62 NORMAL_CLEARING'}loopback/+18334932923/lab_outbound &echo"
SU=""; ANS=""; DONE=""
for i in $(seq 1 110); do
  sleep 1
  J=$($FS "show channels as json" 2>/dev/null)
  R=$(echo "$J" | python3 -c 'import sys,json
try:
  d=json.load(sys.stdin)
  for r in d.get("rows",[]) or []:
    if r.get("name","").startswith("sofia/"): print(r.get("uuid",""), r.get("callstate",""))
except Exception: pass' | head -1)
  if [ -z "$R" ]; then [ -n "$SU" ] && { echo "t=$(( $(date +%s)-T0 ))s sofia leg gone"; break; }; continue; fi
  SU=${R% *}; ST=${R#* }
  if [ "$ST" = "ACTIVE" ] && [ -z "$ANS" ]; then
    ANS=$(date +%s); echo "t=$((ANS-T0))s ANSWERED sofia=$SU at $(date -u +%T)Z"
    $FS "uuid_broadcast $U tone_stream://%(400,200,800);loops=6 aleg" | head -1
    D=$($FS "uuid_dump $SU" 2>/dev/null)
    for k in variable_local_media_ip variable_local_media_port variable_remote_media_ip variable_remote_media_port variable_rtp_use_codec_name variable_read_codec variable_write_codec variable_ext_rtp_ip; do echo "$D" | grep -a "^$k:" ; done
    LP=$(echo "$D" | grep -a "^variable_local_media_port:" | awk '{print $2}')
    RIP=$(echo "$D" | grep -a "^variable_remote_media_ip:" | awk '{print $2}')
    if command -v tcpdump >/dev/null && [ -n "$LP" ]; then
      ( sleep 6; timeout 15 tcpdump -n -i any -q "udp port $LP" 2>/dev/null > /tmp/lab-rtp-$U.txt ) &
    fi
  fi
  [ $((i % 15)) = 0 ] && echo "t=$(( $(date +%s)-T0 ))s state=$ST"
done
$FS "uuid_kill $U" >/dev/null 2>&1; sleep 4
if [ -f /tmp/lab-rtp-$U.txt ]; then
  echo "--- tcpdump 15s window on FS RTP port $LP (remote $RIP)"
  echo "from Telnyx->FS: $(grep -a -c "$RIP.* > .*\.$LP:" /tmp/lab-rtp-$U.txt)  FS->Telnyx: $(grep -a -c "\.$LP > $RIP" /tmp/lab-rtp-$U.txt)  total: $(wc -l < /tmp/lab-rtp-$U.txt)"
  head -2 /tmp/lab-rtp-$U.txt | cut -c1-140; rm -f /tmp/lab-rtp-$U.txt
fi
echo "--- CDR (uuid,org,user,dir,chan,cid,dest,e164,start,answer,end,dur,billsec,cause,disposition,rtp_in,rtp_out,rcodec,wcodec,gw)"
grep -a "$U\|$SU" /opt/freeswitch-lab/log/cdr-csv/Master.csv | cut -c1-330
tail -n 2 /opt/freeswitch-lab/log/cdr-csv/Master.csv | cut -c1-330
echo "--- backend events"
tail -n +$B0 $BO | grep -a -E '^    "event_type"|^    "occurred_at"|"hangup_cause"|"hangup_source"|"sip_hangup_cause"|INBOUND PER-USER|CALL ENDED|^      "to": "sip' | awk '!seen[$0]++' | cut -c1-150 | head -50
echo "--- backend errors"; tail -n +$E0 $BE | grep -a -E "VOICE WEBHOOK ERROR|ReferenceError|TypeError|CALL RECORD CREATE FAILED" | sort | uniq -c | head
echo "--- DB rows"; cd /var/www/oto-dial/backend; node /root/otodial-ops/q7.mjs 2>&1 | grep -a '"dir":"inbound"' | head -3
