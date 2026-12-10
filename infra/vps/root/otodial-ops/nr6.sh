set -u
cd /var/www/oto-dial/backend
CH=$(docker exec freeswitch-lab fs_cli -x 'show channels count' 2>&1 | grep -oE '^[0-9]+' | head -1)
echo "FS channels now: ${CH:-?}"
if [ "${CH:-1}" != "0" ]; then echo "LIVE CALL PRESENT - not reloading"; exit 0; fi
echo "reload $(date -u +%T)Z"; pm2 reload oto-dial-backend --update-env >/dev/null 2>&1
sleep 25
for i in 1 2 3; do echo "health $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health)"; sleep 4; done
pm2 jlist | python3 -c 'import sys,json;[print(p["name"],p["pm2_env"]["status"],"restarts",p["pm2_env"]["restart_time"],"uptime_s",int(__import__("time").time()-p["pm2_env"]["pm_uptime"]/1000)) for p in json.load(sys.stdin) if p["name"]=="oto-dial-backend"]'
echo "--- agent/number logs"
grep -a -E "telnyx-number-reconcile|number_reconcile|number_sync|NUMBER-SYNC|DID owner sync|ESL connected|started" /root/.pm2/logs/oto-dial-backend-out.log | tail -12 | cut -c1-400
grep -a -ciE "TypeError|ReferenceError|Cannot find module" /root/.pm2/logs/oto-dial-backend-error.log | head -1
tail -5 /root/.pm2/logs/oto-dial-backend-error.log | cut -c1-200
echo "--- FS DID map"; docker exec freeswitch-lab fs_cli -x "db list/otodial_did"
echo "--- api"; curl -s -m 8 https://otodial.com/api/health | head -c 200; echo
