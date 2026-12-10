set +e
D=/var/www/oto-dial/frontend
echo "=== dist"; stat -c '%A %U %a %y %n' $D/dist $D/dist/*; ls -la $D/dist | head -30; ls $D/dist/assets 2>/dev/null | wc -l
echo "=== prev"; stat -c '%A %U %a %y %n' $D/dist-prev-20261204-165151 $D/dist-prev-20261204-141453; ls $D/dist-prev-20261204-165151
echo "=== nginx user"; grep -nE "^user" /etc/nginx/nginx.conf; ps -eo user,pid,lstart,cmd | grep -E "nginx" | grep -v grep
echo "=== err log"; ls -la /var/log/nginx/; tail -20 /var/log/nginx/*error* 2>/dev/null
echo "=== nginx otodial conf head"; sed -n 1,20p /etc/nginx/sites-enabled/otodial; ls -la /etc/nginx/sites-enabled /etc/nginx/sites-available
echo "=== curl"; curl -sk -o /dev/null -w "%{http_code}\n" https://127.0.0.1/ -H "Host: otodial.com"
echo "=== namei"; namei -l $D/dist/index.html
echo "=== who changed"; last -n 15 | head -15; ls -la --time-style=full-iso /var/www/oto-dial/frontend | grep dist$; ls -la --time-style=full-iso /root/*.sh /var/www/oto-dial/deploy.sh 2>/dev/null
echo "=== cron"; crontab -l 2>/dev/null; ls /etc/cron.d
echo "=== journal nginx"; journalctl -u nginx --since "2026-12-04 10:00" --no-pager | tail -30