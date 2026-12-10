set +e
cd /var/www/oto-dial/backend
grep -rnE "app\.use\(['\"][^'\"]*webhook|router\.(post|use)\(['\"][^'\"]*(webhook|telnyx)" src 2>/dev/null | head -12
grep -rn "webhooks" src --include=*.ts --include=*.js -l 2>/dev/null | head -5
echo "--- nginx webhook locations"; sed -n 220,262p /etc/nginx/sites-enabled/otobot-api | head -50
echo "--- probe candidates"; for p in /webhooks/telnyx /api/webhooks/telnyx/sms /api/webhooks/telnyx/voice /api/webhooks/telnyx/messaging /api/webhooks/sms /api/telnyx/webhook /api/webhooks/telnyx-sms; do printf "%s api=" $p; curl -s -o /dev/null -X POST -H 'content-type: application/json' -d '{}' -w "%{http_code}" https://api.otodial.com$p; printf " otodial="; curl -s -o /dev/null -X POST -H 'content-type: application/json' -d '{}' -w "%{http_code}\n" https://otodial.com$p; done