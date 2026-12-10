set -e
TS=$(date +%Y%m%d-%H%M%S)
B=/root/otodial-predeploy-nginx-$TS; mkdir -p $B
cp -a /etc/nginx/sites-available/otobot-api /etc/nginx/sites-available/otodial $B/
echo "backup=$B"
echo "--- otobot paths using webhooks:"
curl -s -m 5 http://127.0.0.1:8004/openapi.json | python3 -c 'import sys,json; d=json.load(sys.stdin); print([p for p in d.get("paths",{}) if "webhook" in p.lower() or p.startswith("/api/webrtc")])' || echo "openapi unavailable"
F=/etc/nginx/sites-available/otobot-api
if grep -q "OTODIAL_WEBHOOK_PROXY" $F; then echo "already patched"; exit 0; fi
python3 - "$F" <<'PY'
import sys,re
f=sys.argv[1]; s=open(f).read()
block='''    # OTODIAL_WEBHOOK_PROXY: Telnyx/Stripe webhooks for otodial (BACKEND_URL=api.otodial.com) -> Node backend
    location ^~ /api/webhooks/ {
        proxy_pass http://127.0.0.1:5000;
        proxy_http_version 1.1;
        proxy_set_header Host otodial.com;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_read_timeout 60s;
    }
    location ^~ /webhooks/ {
        proxy_pass http://127.0.0.1:5000;
        proxy_http_version 1.1;
        proxy_set_header Host otodial.com;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_read_timeout 60s;
    }

'''
anchor='    location = /docs { return 404; }'
assert s.count(anchor)==1
s=s.replace(anchor, block+anchor)
open(f,'w').write(s)
PY
client_max=$(grep -c client_max_body_size $F)
if nginx -t 2>&1; then systemctl reload nginx; echo RELOADED; else cp $B/otobot-api $F; echo "nginx -t failed, restored"; exit 1; fi
sleep 2
echo "--- tests"
curl -s -o /tmp/b -w '%{http_code} ' -m 8 -X POST -H 'Content-Type: application/json' -d '{}' https://api.otodial.com/api/webhooks/telnyx/voice; head -c 200 /tmp/b; echo
curl -s -o /tmp/b -w '%{http_code} ' -m 8 https://otodial.com/api/health; head -c 80 /tmp/b; echo
curl -s -o /tmp/b -w '%{http_code} ' -m 8 https://api.otodial.com/; head -c 80 /tmp/b; echo
tail -n 5 /var/log/nginx/error.log
