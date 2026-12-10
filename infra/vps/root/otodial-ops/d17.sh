LOG=/opt/freeswitch-lab/log/freeswitch.log
N=$(grep -a -n "send .* bytes to ws/\[127.0.0.1\]:39954 at 11:24:59" $LOG | head -1 | cut -d: -f1)
echo "line $N"; sed -n "$((N)),$((N+75))p" $LOG | cut -c1-200
echo "=== errors around"; grep -a -E "11:24:(4[89]|5[0-9])|11:25:0[0-3]" $LOG | grep -a -iE "ERR|WARN|crit|dtls|ice|srtp|webrtc|codec|incompat" | head -25 | cut -c1-220
grep -a -E "media_webrtc|rtp_secure|ice" /opt/freeswitch-lab/conf/vars.xml | head
