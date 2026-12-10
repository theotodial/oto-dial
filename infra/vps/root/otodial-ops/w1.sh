set +e
date; uptime; df -h /; free -m
echo "=== nginx sites"; nginx -T 2>/dev/null | grep -nE "server_name|root |^# configuration file|listen|try_files|location" | head -80
echo "=== pm2"; pm2 ls 2>&1 | head -20
echo "=== app dir"; ls -la /var/www/oto-dial /var/www/oto-dial/frontend | head -80
echo "=== nginx err"; tail -30 /var/log/nginx/error.log