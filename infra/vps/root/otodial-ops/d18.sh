LOG=/opt/freeswitch-lab/log/freeswitch.log
N=$(grep -a -n "bytes to ws/\[127.0.0.1\]:39954 at 11:24:49.534" $LOG | head -1 | cut -d: -f1)
echo "line $N"; sed -n "$((N)),$((N+70))p" $LOG | grep -a -vE "^\s*$" | grep -a -vE "^[0-9a-f-]{36} " | cut -c1-200 | head -60
echo "=== 180 from browser"; N2=$(grep -a -n "bytes from ws/\[127.0.0.1\]:39954 at 11:24:59.0615" $LOG | head -1 | cut -d: -f1); sed -n "$N2,$((N2+16))p" $LOG | cut -c1-200
docker exec freeswitch-lab sh -c 'ls /usr/lib/freeswitch/mod/ 2>/dev/null | grep -i opus; ls /etc/freeswitch/tls 2>/dev/null'
docker exec freeswitch-lab fs_cli -x "module_exists mod_opus"
