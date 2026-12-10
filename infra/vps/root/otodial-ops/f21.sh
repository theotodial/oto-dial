set -u
cd /var/www/oto-dial; TOK=$(cat /opt/freeswitch-lab/secrets/xml_curl_token)
st(){ curl -s -m 5 "http://127.0.0.1:5000/api/internal/freeswitch/status?token=$TOK"; }
(cd backend && cp /root/otodial-ops/fixheld.mjs .fixheld.mjs && timeout 120 node .fixheld.mjs 2>&1 | grep -a -E "^(HELD|SUB|remaining|sync)" | cut -c1-400; rm -f .fixheld.mjs)
for i in $(seq 1 30); do sleep 10; st | grep -q '"eslConnected":true' && break; done
echo "$(date -u +%H:%M:%SZ) ESL: $(st | cut -c1-140)"; grep -a "oto-dial-backend:0\] exited" /root/.pm2/pm2.log | tail -1
st | grep -q '"eslConnected":true' || { echo "STILL NOT UP"; exit 1; }
echo "=== deploy fsfix5 (billing lock retry)"
git fetch -q /root/otodial-ops/fsfix5.bundle fs-permanent:fs-permanent 2>&1 | tail -1; git merge --ff-only fs-permanent 2>&1 | tail -1; git log --oneline -1 | cut -c1-80
(cd backend && node --check src/services/freeswitch/fsTelephonyService.js) || exit 1
for i in $(seq 1 24); do C=$(docker exec freeswitch-lab fs_cli -x "show channels count" | grep -o '^[0-9]*'); [ "${C:-0}" = 0 ] && break; sleep 5; done; echo "fs channels=$C"
pm2 reload oto-dial-backend --update-env >/dev/null 2>&1
for i in $(seq 1 30); do sleep 10; st | grep -q '"eslConnected":true' && break; done
echo "$(date -u +%H:%M:%SZ) after fix5 ESL: $(st | cut -c1-140)"; grep -a "oto-dial-backend:0\] exited" /root/.pm2/pm2.log | tail -2
sleep 40; pm2 jlist | python3 -c 'import sys,json,time;[print("uptime_s",int(time.time()-p["pm2_env"]["pm_uptime"]/1000),"restarts",p["pm2_env"]["restart_time"]) for p in json.load(sys.stdin) if p["name"]=="oto-dial-backend"]'
timeout 40 git fetch -q origin tenant-isolation; if git merge-base --is-ancestor origin/tenant-isolation HEAD; then GIT_TERMINAL_PROMPT=0 timeout 60 git push origin HEAD:refs/heads/tenant-isolation 2>&1 | tail -1; else echo "origin moved: NOT pushing"; fi
