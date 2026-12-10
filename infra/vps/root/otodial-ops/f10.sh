# Stage 1: deploy FreeSWITCH engine code + infra (inert: no user on the FS engine yet).
set -u
cd /var/www/oto-dial
TS=$(date +%Y%m%d-%H%M%S); B=/root/otodial-predeploy-fs-$TS; mkdir -p $B; chmod 700 $B
cp -a backend/.env $B/backend.env; cp -a frontend/.env $B/frontend.env
git rev-parse HEAD > $B/git-head.txt; git branch --show-current >> $B/git-head.txt
cp -a /etc/nginx/sites-available/otodial $B/nginx-otodial
tar czf $B/fs-conf.tgz -C /opt/freeswitch-lab conf
python3 /root/otodial-ops/tx.py GET '/v2/phone_numbers?filter[phone_number]=%2B18334932923' | tail -n +2 > $B/did-18334932923.json
echo "$B" > /root/otodial-ops/LAST_FS_BACKUP; echo "backup=$B"
echo "=== git"
git status --short | grep -v '^??' | head
git fetch -q /root/otodial-ops/fsperm.bundle fs-permanent:fs-permanent 2>&1 | tail -2
git merge --ff-only fs-permanent 2>&1 | tail -2
git log --oneline -3
(cd backend && node --check index.js && node --check src/services/freeswitch/fsTelephonyService.js) || { echo "SYNTAX FAIL"; exit 1; }
echo "=== secrets + env"
S=/opt/freeswitch-lab/secrets
umask 077; [ -s $S/sip_secret ] || openssl rand -hex 32 > $S/sip_secret; [ -s $S/xml_curl_token ] || openssl rand -hex 24 > $S/xml_curl_token; umask 022
ESLPW=$(grep -oP 'name="password" value="\K[^"]+' /opt/freeswitch-lab/conf/autoload_configs/event_socket.conf.xml)
E=backend/.env
setenv(){ if grep -q "^$1=" $E; then sed -i "s|^$1=.*|$1=$2|" $E; else echo "$1=$2" >> $E; fi; }
setenv FREESWITCH_ENABLED true
setenv FREESWITCH_USER_IDS ''
setenv FREESWITCH_DEFAULT_ENGINE telnyx
setenv FREESWITCH_ESL_PASSWORD "$ESLPW"
setenv FREESWITCH_SIP_SECRET "$(cat $S/sip_secret)"
setenv FREESWITCH_XML_CURL_TOKEN "$(cat $S/xml_curl_token)"
setenv FREESWITCH_WSS_URL wss://otodial.com/fs-ws
setenv FREESWITCH_SIP_DOMAIN otodial.com
grep -E '^FREESWITCH_' $E | sed -E 's/(PASSWORD|SECRET|TOKEN)=.*/\1=***/'
echo "=== FreeSWITCH overlay"
bash infra/freeswitch/deploy.sh /var/www/oto-dial 2>&1 | tail -25
cat > /opt/freeswitch-lab/conf/scripts/otodial_syncheck.lua <<'LUA'
for _, f in ipairs({"otodial_common","otodial_outbound","otodial_inbound"}) do
  local fn, err = loadfile("/etc/freeswitch/scripts/" .. f .. ".lua")
  stream:write(f .. ": " .. (fn and "OK" or ("ERR " .. tostring(err))) .. "\n")
end
LUA
docker exec freeswitch-lab fs_cli -x "lua /etc/freeswitch/scripts/otodial_syncheck.lua"
docker exec freeswitch-lab fs_cli -x "sofia status" 
docker exec freeswitch-lab fs_cli -x "module_exists mod_xml_curl"
echo "=== nginx"
bash infra/freeswitch/nginx-apply.sh /var/www/oto-dial 2>&1 | tail -4
echo "=== backend reload"
pm2 reload oto-dial-backend --update-env >/dev/null 2>&1; echo "reloaded $(date -u +%T)Z"
sleep 20
for i in 1 2 3; do echo "health $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health)"; sleep 5; done
grep -a "\[FS\]" /root/.pm2/logs/oto-dial-backend-out.log /root/.pm2/logs/oto-dial-backend-error.log | tail -8 | cut -c1-220
TOK=$(cat $S/xml_curl_token)
echo "--- status"; curl -s -m 5 "http://127.0.0.1:5000/api/internal/freeswitch/status?token=$TOK"; echo
echo "--- status via nginx (must be 404)"; curl -s -o /dev/null -w '%{http_code}\n' -m 5 "https://otodial.com/api/internal/freeswitch/status?token=$TOK"
echo "--- directory for a non-FS user (expect not found)"; curl -s -m 5 -X POST "http://127.0.0.1:5000/api/internal/freeswitch/directory?token=$TOK" -d section=directory -d user=695fb4573925f8cf08a60ff2 -d domain=otodial.com | head -c 200; echo
echo "--- did db"; docker exec freeswitch-lab fs_cli -x "db list/otodial_did"; docker exec freeswitch-lab fs_cli -x "db select/otodial_did/+18334932923"
echo "--- wss handshake"; curl -s -i -m 8 --http1.1 -H "Connection: Upgrade" -H "Upgrade: websocket" -H "Sec-WebSocket-Version: 13" -H "Sec-WebSocket-Key: x3JJHMbDL1EzLkh9GBhXDw==" -H "Sec-WebSocket-Protocol: sip" https://otodial.com/fs-ws 2>&1 | head -5
echo "=== frontend build"
cd frontend
ls package-lock.json 2>/dev/null; timeout 240 npm install --no-audit --no-fund --no-save jssip@3.14.0 > /root/otodial-ops/fe-jssip.log 2>&1; echo "npm exit $?"; tail -3 /root/otodial-ops/fe-jssip.log
rm -rf dist-next
if timeout 450 npx vite build --outDir dist-next --emptyOutDir > /root/otodial-ops/fe-build-fs.log 2>&1; then
  FTS=$(date +%Y%m%d-%H%M%S); mv dist dist-prev-$FTS && mv dist-next dist && echo "frontend swapped (prev=dist-prev-$FTS)"; echo "frontend/dist-prev-$FTS" > $B/frontend-prev-dir.txt
else echo "FRONTEND BUILD FAILED"; tail -20 /root/otodial-ops/fe-build-fs.log; fi
cd ..
echo "index $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/) health $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health)"
timeout 10 pm2 jlist | python3 -c 'import sys,json;[print(p["name"],p["pm2_env"]["status"],"restarts",p["pm2_env"]["restart_time"]) for p in json.load(sys.stdin) if p["name"]=="oto-dial-backend"]'
docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}' freeswitch-lab
