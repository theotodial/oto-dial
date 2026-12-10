FS(){ docker exec freeswitch-lab fs_cli -x "$1"; }
L0=$(wc -l < /opt/freeswitch-lab/log/freeswitch.log)
FS "sofia profile webrtc siptrace on"; FS "sofia tracelevel debug" >/dev/null; FS "sofia loglevel all 5" >/dev/null
sleep 45
FS "sofia profile webrtc siptrace off"; FS "sofia loglevel all 0" >/dev/null
echo "lines $(( $(wc -l < /opt/freeswitch-lab/log/freeswitch.log) - L0 ))"
tail -n +$L0 /opt/freeswitch-lab/log/freeswitch.log | grep -a -v -E "^\s*$" | grep -a -iE "ws|wss|REGISTER|recv|send|tport|5066|webrtc|SIP/2.0|auth|xml_curl|error|warn" | head -80 | cut -c1-220
echo "=== profile params"; FS "sofia status profile webrtc" | head -40
cat /opt/freeswitch-lab/conf/sip_profiles/webrtc.xml
ss -tnp | grep -E ":5066" | head
docker exec freeswitch-lab fs_cli -x "sofia status profile webrtc reg"
