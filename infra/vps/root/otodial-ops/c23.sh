echo "=== c22 output"; cat /root/otodial-ops/c22.sh.out 2>/dev/null | cut -c1-330
echo "=== last CDR rows"; tail -n 3 /opt/freeswitch-lab/log/cdr-csv/Master.csv | cut -c1-330
echo "=== DB rows"; cd /var/www/oto-dial/backend; node /root/otodial-ops/q7.mjs 2>&1 | grep -a '"dir":"inbound"' | head -4
echo "=== health $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health)"
pm2 jlist 2>/dev/null | python3 -c 'import sys,json;d=json.load(sys.stdin);[print(p["name"],p["pm2_env"]["status"],"restarts",p["pm2_env"]["restart_time"],"uptime_s",int((__import__("time").time()*1000-p["pm2_env"]["pm_uptime"])/1000)) for p in d if p["name"]=="oto-dial-backend"]'
cd /var/www/oto-dial; echo "HEAD $(git log --oneline -1)"
echo "errors since deploy:"; tail -n 3000 /root/.pm2/logs/oto-dial-backend-error.log | grep -a -E "VOICE WEBHOOK ERROR|ReferenceError|TypeError|FATAL|Unhandled" | sort | uniq -c | head
