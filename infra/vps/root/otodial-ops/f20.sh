cd /var/www/oto-dial/backend && cp /root/otodial-ops/relheld.mjs .relheld.mjs && timeout 150 node .relheld.mjs 2>&1 | grep -a -E "^(attempt|release|remaining)" | cut -c1-400; rm -f .relheld.mjs
TOK=$(cat /opt/freeswitch-lab/secrets/xml_curl_token)
for i in $(seq 1 24); do sleep 10; S=$(curl -s -m 5 "http://127.0.0.1:5000/api/internal/freeswitch/status?token=$TOK"); echo "$S" | grep -q '"eslConnected":true' && break; done
echo "$(date -u +%H:%M:%SZ) status: $(echo $S | cut -c1-150)"
grep -a "oto-dial-backend:0\] exited" /root/.pm2/pm2.log | tail -2
pm2 jlist | python3 -c 'import sys,json;[print("uptime_s",int(__import__("time").time()-p["pm2_env"]["pm_uptime"]/1000),"restarts",p["pm2_env"]["restart_time"]) for p in json.load(sys.stdin) if p["name"]=="oto-dial-backend"]'
