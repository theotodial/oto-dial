U=lab-out4-$(date +%s)
LOG=/opt/freeswitch-lab/log/freeswitch.log
BO=/root/.pm2/logs/oto-dial-backend-out.log
L0=$(wc -l < $LOG); B0=$(wc -l < $BO)
echo "uuid=$U start=$(date -u +%FT%TZ)"
docker exec freeswitch-lab fs_cli -x "bgapi originate {origination_uuid=$U,org_id=lab-test-org,user_id=lab-test-user,origination_caller_id_number=+12068646336}loopback/+18334932923/lab_outbound &playback(tone_stream://%(800,400,440);loops=60)"
sleep 50
echo "--- FS log (filtered)"
tail -n +$L0 $LOG | grep -a -E "LAB-OUTBOUND|Originate Resulted|Hangup|hangup|Ring|answered|Callstate Change|ANSWER|EARLY|sofia.c.*Received|Channel .* has been answered|Remote SDP|RTP" | grep -v DEBUG | cut -c1-260 | head -40
tail -n +$L0 $LOG | grep -a -E "Originate Resulted|NORMAL_CLEARING|USER_BUSY|NO_ANSWER|CALL_REJECTED|has been answered|State Change CS_HANGUP" | cut -c1-260 | head -20
echo "--- CDR"; tail -n 3 /opt/freeswitch-lab/log/cdr-csv/Master.csv 2>/dev/null | cut -c1-400
echo "--- backend log"; tail -n +$B0 $BO | grep -a -E "INBOUND|TENANT|call\.initiated|call\.answered|call\.hangup|webhooks/telnyx/voice|CALL EVENT|18334932923" | cut -c1-300 | head -40
