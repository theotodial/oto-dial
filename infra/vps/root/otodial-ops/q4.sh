cat /etc/nginx/sites-enabled/otobot-api; ls -la /etc/nginx/sites-enabled/
grep -n "upstream oto_dial_node" -A4 -r /etc/nginx/
sed -n 300,370p /etc/nginx/sites-enabled/otodial
ss -ltnp | grep -E ':8004|:5000' 
for u in https://api.otodial.com/api/health https://otodial.com/api/health; do echo "$u $(curl -s -o /tmp/b -w '%{http_code}' -m 8 $u) $(head -c 120 /tmp/b)"; done
echo DONE
