cd /var/www/oto-dial
curl -s -D - -o /dev/null https://otodial.com/ | grep -iE "content-security|permissions-policy|cross-origin"
grep -io '<meta[^>]*Content-Security-Policy[^>]*>' frontend/dist/index.html | cut -c1-600
grep -rn "Content-Security-Policy" /etc/nginx/sites-available/otodial /etc/nginx/snippets/ /etc/nginx/nginx.conf 2>/dev/null | cut -c1-600
cat /etc/nginx/snippets/otodial-fs-ws.conf
ls frontend/dist/assets | grep -iE "jssip|FsCall|index" | head
grep -l "JsSIP" frontend/dist/assets/*.js | head -3
tail -n 30 /var/log/nginx/otodial-error.log | grep -aiE "fs-ws|5066|upstream" | tail -5 | cut -c1-250
grep -a "10:3[2-9]" /var/log/nginx/otodial-access.log | grep -a "103.152.100.71" | awk '{print $4,$6,$7,$9}' | tail -25
