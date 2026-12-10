cd /var/www/oto-dial
echo "time $(date)"; echo "HEAD $(git log --oneline -1 | cut -c1-60) branch $(git branch --show-current)"
timeout 40 git fetch -q origin tenant-isolation 2>&1 | tail -1; echo "origin $(git rev-parse --short origin/tenant-isolation)"; git log --oneline HEAD..origin/tenant-isolation | cut -c1-100
git status --short | grep -v '^??' | head -5
grep -E '^FREESWITCH_(ENABLED|USER_IDS|DEFAULT_ENGINE|TELNYX_ROLLBACK)' backend/.env
cat /root/otodial-ops/DID_8334932923
python3 /root/otodial-ops/tx.py GET '/v2/phone_numbers?filter[phone_number]=%2B18334932923' | tail -n +2 | python3 -c 'import sys,json;d=json.load(sys.stdin)["data"][0];print("DID conn",d.get("connection_id"),"msg",d.get("messaging_profile_id"))'
nginx -t 2>&1 | tail -1; grep -c fs-ws /etc/nginx/sites-available/otodial
docker exec freeswitch-lab fs_cli -x "sofia status" | grep -E "profile|gateway"
docker exec freeswitch-lab fs_cli -x "sofia_contact webrtc/695fb4573925f8cf08a60ff2@otodial.com"; echo
ls /etc/cron.d/otodial-fs-watchdog; docker ps --format '{{.Names}} {{.Status}}' | grep freeswitch
echo "health $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health) index $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/)"
curl -s -m 5 "http://127.0.0.1:5000/api/internal/freeswitch/status?token=$(cat /opt/freeswitch-lab/secrets/xml_curl_token)"; echo
grep -a "INBOUND" /opt/freeswitch-lab/log/freeswitch.log | tail -5 | cut -c1-200
grep -a "\[FS\]" /root/.pm2/logs/oto-dial-backend-error.log | tail -5 | cut -c1-200
