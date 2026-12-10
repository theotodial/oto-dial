cd /var/www/oto-dial
echo "--- pm2"; timeout 10 pm2 jlist 2>/dev/null | python3 -c 'import sys,json;[print(p["name"],p["pm2_env"]["status"],p["pm2_env"]["restart_time"]) for p in json.load(sys.stdin)]'
echo "--- env"; grep -E '^(BACKEND_URL|TELNYX_VOICE_WEBHOOK_URL|PORT|TELNYX_CONNECTION_ID|TELNYX_SIP_USERNAME|TELNYX_USE_TELEPHONY_JWT)=' backend/.env; grep -cE '^TELNYX_SIP_PASSWORD=.+' backend/.env; grep -cE '^TELNYX_TELEPHONY_CREDENTIAL_ID=.+' backend/.env
echo "--- nginx"; timeout 10 nginx -T 2>/dev/null | grep -nE 'server_name|listen |proxy_pass|root |# configuration file' | head -80
echo "--- docker"; timeout 10 docker ps --format '{{.Names}} {{.Ports}}'
echo "--- curl"; for u in https://api.otodial.com/api/health https://otodial.com/api/health; do echo "$u $(curl -s -o /tmp/b -w '%{http_code}' -m 10 $u) $(head -c 120 /tmp/b)"; done
getent hosts api.otodial.com otodial.com
echo DONE
