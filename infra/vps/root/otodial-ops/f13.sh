# Pre-test of inbound routing with Oto offline: lab DID -> +18334932923 -> Telnyx IP conn -> FS -> owner lookup -> not registered -> missed.
U=fs-in-pre-$(date +%s); echo "uuid=$U start $(date -u +%T)Z"
docker exec freeswitch-lab fs_cli -x "bgapi originate {origination_uuid=$U,originate_timeout=40,ignore_early_media=true}loopback/+18334932923/lab_outbound &echo"
sleep 25; docker exec freeswitch-lab fs_cli -x "uuid_kill $U" >/dev/null 2>&1; sleep 4
grep -a -E "INBOUND|otodial_inbound" /opt/freeswitch-lab/log/freeswitch.log | tail -4 | cut -c1-220
tail -n 3 /opt/freeswitch-lab/log/cdr-csv/Master.csv | cut -c1-300
grep -a "\[FS\]" /root/.pm2/logs/oto-dial-backend-out.log /root/.pm2/logs/oto-dial-backend-error.log | tail -6 | cut -c1-220
cp /root/otodial-ops/fsq.mjs /var/www/oto-dial/backend/.fsq.mjs; cd /var/www/oto-dial/backend && node .fsq.mjs "$(date -u -d '-15 min' +%Y-%m-%dT%H:%M:%SZ)" 2>&1 | grep -v -E "MONGOOSE|trace-warn" | tail -12; rm -f .fsq.mjs
curl -s -m 5 "http://127.0.0.1:5000/api/internal/freeswitch/status?token=$(cat /opt/freeswitch-lab/secrets/xml_curl_token)"; echo
