# Deploy fsfix3 (frontend + small backend route) and raise Telnyx IP-connection inbound 2xx timeout. Idempotent.
set -u
cd /var/www/oto-dial
B=$(cat /root/otodial-ops/LAST_FS_BACKUP); echo "pre-fix3 HEAD $(git rev-parse --short HEAD)" | tee -a $B/notes.txt
git fetch -q /root/otodial-ops/fsfix3.bundle fs-permanent:fs-permanent 2>&1 | tail -2
git merge --ff-only fs-permanent 2>&1 | tail -1; git log --oneline -1 | cut -c1-90
(cd backend && node --check src/routes/webrtcRoutes.js) || { echo SYNTAX FAIL; exit 1; }
echo "=== Telnyx IP connection inbound timeouts"
python3 /root/otodial-ops/tx.py GET /v2/ip_connections/3106732359278397321 | tail -n +2 > $B/ipconn-before-fix3.json
python3 - $B/ipconn-before-fix3.json <<'PY'
import json,sys; d=json.load(open(sys.argv[1]))["data"]; i=d.get("inbound",{})
print({k:i.get(k) for k in ("timeout_1xx_secs","timeout_2xx_secs","channel_limit","sip_subdomain","ani_number_format","dnis_number_format")})
PY
T2=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["data"].get("inbound",{}).get("timeout_2xx_secs") or 0)' $B/ipconn-before-fix3.json)
if [ "${T2:-0}" -lt 60 ]; then python3 /root/otodial-ops/tx.py PATCH /v2/ip_connections/3106732359278397321 '{"inbound":{"timeout_2xx_secs":60}}' | python3 -c 'import sys;l=sys.stdin.read().split("\n",1);print(l[0]);import json;print("now",json.loads(l[1])["data"]["inbound"].get("timeout_2xx_secs"))'; else echo "timeout_2xx_secs already $T2"; fi
echo "=== backend reload (when no live FS calls)"
for i in $(seq 1 20); do C=$(docker exec freeswitch-lab fs_cli -x "show channels count" | grep -o '^[0-9]*'); [ "${C:-0}" = 0 ] && break; sleep 5; done; echo "fs channels=$C"
pm2 reload oto-dial-backend --update-env >/dev/null 2>&1; sleep 15; echo "health $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health)"
cd frontend; rm -rf dist-next
if timeout 450 npx vite build --outDir dist-next --emptyOutDir > /root/otodial-ops/fe-build-fsfix3.log 2>&1 && grep -lq "fs-client-log" dist-next/assets/*.js; then
  FTS=$(date +%Y%m%d-%H%M%S); mv dist dist-prev-$FTS && mv dist-next dist && echo "frontend swapped (prev=dist-prev-$FTS)"
else echo "FRONTEND BUILD FAILED/NO MARKER"; tail -5 /root/otodial-ops/fe-build-fsfix3.log; fi
cd ..; echo "index $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/) health $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health) new bundle $(grep -o 'assets/index-[A-Za-z0-9_-]*\.js' frontend/dist/index.html | head -1)"
curl -s -m 5 "http://127.0.0.1:5000/api/internal/freeswitch/status?token=$(cat /opt/freeswitch-lab/secrets/xml_curl_token)" | cut -c1-120; echo
timeout 40 git fetch -q origin tenant-isolation; echo "origin $(git rev-parse --short origin/tenant-isolation)"
if git merge-base --is-ancestor origin/tenant-isolation HEAD; then GIT_TERMINAL_PROMPT=0 timeout 60 git push origin HEAD:refs/heads/tenant-isolation 2>&1 | tail -1; else echo "origin moved: NOT pushing"; fi
grep -n "call_timeout\|bridge\|timeout" /opt/freeswitch-lab/conf/dialplan/lab_outbound.xml 2>/dev/null | head -5
