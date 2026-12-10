#!/usr/bin/env bash
L=/root/.pm2/logs
echo "== FS-CLIENT stages (all retained logs) =="
{ cat $L/oto-dial-backend-out.log; zcat $L/oto-dial-backend-out__*.gz 2>/dev/null; } | grep -F '[FS-CLIENT]' | grep -oE '"stage":"[a-z_]+"[^}]{0,80}' | sed -E 's/[0-9a-f]{24}/<id>/g; s/\+?[0-9]{10,13}/<num>/g; s/"t":"[^"]*"//g; s/"expiresAt":"[^"]*"//g; s/"callId":"[^"]*"//g' | sort | uniq -c | sort -rn | head -60
echo "== sample request log lines for /api/calls =="
{ cat $L/oto-dial-backend-out.log; } | grep -E '/api/(calls|contacts)' | tail -5 | cut -c1-200
echo "== nginx 4xx/5xx for dialer APIs =="
for f in /var/log/nginx/access.log /var/log/nginx/access.log.1; do [ -f $f ] && awk '$9>=400 && $7 ~ /\/api\/(calls|contacts|webrtc|numbers|messages|sms|call-notes|recordings)/ {split($7,a,"?"); print $6, a[1], $9}' $f; done | sed -E 's/[0-9a-f]{24}/<id>/g' | sort | uniq -c | sort -rn | head -40
echo "== backend error lines mentioning calls/contacts routes =="
grep -hE 'Error|error' $L/oto-dial-backend-error.log | grep -iE 'contact|call|dial|recent' | sed -E 's/[0-9a-f]{24}/<id>/g' | cut -c1-200 | sort | uniq -c | sort -rn | head -20
