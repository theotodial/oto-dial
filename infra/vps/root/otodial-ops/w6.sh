set +e
echo "=== recent webhook hits (otodial)"; grep -h -i webhook /var/log/nginx/otodial-access.log /var/log/nginx/access.log 2>/dev/null | awk '{print $6,$7,$9}' | sort | uniq -c | tail -10
echo "=== backend routes"; grep -rn "webhooks" /var/www/oto-dial/backend/src/app.* /var/www/oto-dial/backend/src/index.* /var/www/oto-dial/backend/src/server.* 2>/dev/null | head
grep -rhn "webhook" /var/www/oto-dial/backend/src/routes/index.* 2>/dev/null | head
echo "=== api.otodial.com"; curl -s -o /dev/null -w "api / %{http_code}\n" https://api.otodial.com/; curl -s -o /dev/null -w "api /api/health %{http_code}\n" https://api.otodial.com/api/health; sed -n 198,264p /etc/nginx/sites-enabled/otobot-api | grep -nE "proxy_pass|location"
echo "=== webhook url used by telnyx numbers"; grep -hE "TELNYX_WEBHOOK|WEBHOOK_BASE|PUBLIC_API|BACKEND_URL" /var/www/oto-dial/backend/.env 2>/dev/null | sed 's/=.*key.*/=.../' | head
pm2 logs oto-dial-backend --lines 200 --nostream 2>/dev/null | grep -i -E "webhook" | tail -5