cd /var/www/oto-dial 2>/dev/null && pwd
git status | head -5; git log --oneline | head -5
ls; ls backend | head -30
pm2 jlist 2>/dev/null | python3 -c "import sys,json;[print(p['name'],p['pm2_env']['status'],p['pm2_env'].get('pm_cwd'),p['pm2_env'].get('pm_exec_path'),p['pid']) for p in json.load(sys.stdin)]"
ls backend/.env* 2>&1; ls /root | head -40
which mongoexport mongosh mongo; ls /root/otodial-backup* -d 2>/dev/null | tail -5
grep -rIl -i freeswitch backend/src backend/*.js 2>/dev/null | head
grep -E "^(MONGO|DB_|TELNYX_API|FREESWITCH|FS_)" backend/.env | sed -E 's/(=.{12}).*/\1.../'
