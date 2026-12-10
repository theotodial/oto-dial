cd /var/www/oto-dial; timeout 60 git fetch -q origin tenant-isolation && git merge -q --ff-only origin/tenant-isolation; pm2 reload oto-dial-backend --update-env >/dev/null 2>&1; sleep 15
echo "HEAD $(git log --oneline -1)"; echo "health $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health)"
pm2 jlist 2>/dev/null | python3 -c 'import sys,json,time;d=json.load(sys.stdin);[print(p["name"],p["pm2_env"]["status"],"restarts",p["pm2_env"]["restart_time"],"uptime_s",int((time.time()*1000-p["pm2_env"]["pm_uptime"])/1000)) for p in d if p["name"]=="oto-dial-backend"]'
sleep 60; echo "health+75s $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health)"
tail -n 1500 /root/.pm2/logs/oto-dial-backend-error.log | grep -a -E "VOICE WEBHOOK ERROR|ReferenceError|SyntaxError|FATAL" | sort | uniq -c | head
grep -c . /root/otodial-ops/LAST_TENANT_BACKUP >/dev/null && echo "backup $(cat /root/otodial-ops/LAST_TENANT_BACKUP)"
