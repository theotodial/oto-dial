BO=/root/.pm2/logs/oto-dial-backend-out.log; BE=/root/.pm2/logs/oto-dial-backend-error.log
echo "--- per-user token requests"; grep -a -E "WebRTC token\] per-user|per-user credential failed" $BO $BE | tail -3
python3 - <<'PY'
import sys; sys.path.insert(0,'/root/otodial-ops'); from tx import tx
s,d=tx('POST','/v2/credential_connections/3106796611401942740/actions/check_registration_status'); print('regstatus', s, (d.get('data') or {}).get('status'), (d.get('data') or {}).get('last_registration'))
PY
B0=$(wc -l < $BO); L0=$(wc -l < /opt/freeswitch-lab/log/freeswitch.log)
U=lab-real2-$(date +%s); echo "call uuid=$U start=$(date -u +%T)Z"
docker exec freeswitch-lab fs_cli -x "bgapi originate {origination_uuid=$U,originate_timeout=50,org_id=lab-test-org,user_id=lab-test-user}loopback/+18334932923/lab_outbound &playback(tone_stream://%(800,400,440);loops=60)"
LAST=""
for i in $(seq 1 22); do
  sleep 4
  S=$(docker exec freeswitch-lab fs_cli -x "show channels as json" 2>/dev/null | python3 -c 'import sys,json
try:
  d=json.load(sys.stdin); print(" ".join(r["uuid"] for r in d.get("rows",[]) if r.get("name","").startswith("sofia/")))
except Exception: pass')
  [ -z "$S" ] && { echo "t=$((i*4))s no sofia channel"; break; }
  for s in $S; do D=$(docker exec freeswitch-lab fs_cli -x "uuid_dump $s" | grep -E "^(Channel-Call-State|Answer-State|variable_rtp_audio_in_packet_count|variable_rtp_audio_out_packet_count)"); LAST="$D"; echo "t=$((i*4))s $(echo $D | tr '\n' ' ')"; done
done
docker exec freeswitch-lab fs_cli -x "uuid_kill $U" >/dev/null 2>&1; sleep 2
echo "--- FS"; tail -n +$L0 /opt/freeswitch-lab/log/freeswitch.log | grep -a -E "has been answered|Originate Resulted|Hangup sofia|Ring Ready|rtp_audio_(in|out)_packet_count" | cut -c1-200 | head -12
tail -n 3 /opt/freeswitch-lab/log/cdr-csv/Master.csv | cut -c1-300
echo "--- backend"; tail -n +$B0 $BO | grep -a -E 'INBOUND PER-USER|"event_type": "call\.|"sip_hangup_cause"|"hangup_cause"|"to": "sip|start_time|end_time' | cut -c1-200 | head -40
