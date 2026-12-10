cd /var/www/oto-dial; timeout 60 git fetch -q origin tenant-isolation && git merge -q --ff-only origin/tenant-isolation; pm2 reload oto-dial-backend --update-env >/dev/null 2>&1; sleep 10
echo "HEAD $(git log --oneline -1)"; echo "health $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health)"
pm2 jlist 2>/dev/null | python3 -c 'import sys,json;d=json.load(sys.stdin);[print(p["name"],p["pm2_env"]["status"],p["pm2_env"]["restart_time"]) for p in d if p["name"]=="oto-dial-backend"]'
echo "=== lab_outbound dialplan"
grep -rln "lab_outbound" /opt/freeswitch-lab/conf/dialplan/ 2>/dev/null
for f in $(grep -rln "lab_outbound" /opt/freeswitch-lab/conf/dialplan/ 2>/dev/null); do echo "## $f"; grep -v "^\s*$" "$f" | sed 's/password[^ ]*/password=***/I' | head -60; done
