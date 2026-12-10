BO=/root/.pm2/logs/oto-dial-backend-out.log; BE=/root/.pm2/logs/oto-dial-backend-error.log
echo "--- recent token requests"; grep -a -E "WebRTC token\] per-user|per-user credential failed" $BO $BE | tail -3
B0=$(wc -l < $BO); L0=$(wc -l < /opt/freeswitch-lab/log/freeswitch.log)
U=lab-real-$(date +%s); echo "call uuid=$U at $(date -u +%T)Z"
docker exec freeswitch-lab fs_cli -x "bgapi originate {origination_uuid=$U,org_id=lab-test-org,user_id=lab-test-user}loopback/+18334932923/lab_outbound &playback(tone_stream://%(800,400,440);loops=60)"
sleep 55
docker exec freeswitch-lab fs_cli -x "uuid_kill $U" >/dev/null 2>&1
echo "--- FS"; tail -n +$L0 /opt/freeswitch-lab/log/freeswitch.log | grep -a -E "has been answered|Originate Resulted|Hangup sofia|Ring Ready|RTP|codec" | grep -av DEBUG | cut -c1-200 | head -12
tail -n +$L0 /opt/freeswitch-lab/log/freeswitch.log | grep -a -E "Originate Resulted" | cut -c1-200 | head -3
tail -n 3 /opt/freeswitch-lab/log/cdr-csv/Master.csv | cut -c1-300
echo "--- backend events"; tail -n +$B0 $BO | grep -a -E '"event_type": "call\.|"sip_hangup_cause"|"hangup_cause"|INBOUND PER-USER|"to": "sip' | cut -c1-200 | head -30
