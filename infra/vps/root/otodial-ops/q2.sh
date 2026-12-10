set -u
cd /var/www/oto-dial
git log --oneline -1; git status --short | head -5
pm2 jlist 2>/dev/null | python3 -c 'import sys,json;[print(p["name"],p["pm2_env"]["status"],p["pm2_env"]["restart_time"],p["pm2_env"].get("PORT")) for p in json.load(sys.stdin)]'
echo "--- backend env keys"; grep -oE '^(TELNYX_[A-Z_]+|PORT|BACKEND_URL|FRONTEND_URL)=' backend/.env | tr '\n' ' '; echo
grep -E '^(BACKEND_URL|TELNYX_VOICE_WEBHOOK_URL|PORT)=' backend/.env
echo "--- nginx server_names"; nginx -T 2>/dev/null | grep -nE 'server_name|listen|proxy_pass|root |include .*sites|# configuration file' | head -80
echo "--- docker"; docker ps --format '{{.Names}} {{.Ports}}' 2>/dev/null
echo "--- curl"; for u in https://api.otodial.com/api/health https://otodial.com/api/health https://api.otodial.com/; do echo "$u $(curl -s -o /tmp/b -w '%{http_code}' -m 10 $u) $(head -c 120 /tmp/b)"; done
dig +short api.otodial.com otodial.com 2>/dev/null || getent hosts api.otodial.com otodial.com
