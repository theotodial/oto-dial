set +e
D=/var/www/oto-dial/frontend
TS=$(date +%Y%m%d-%H%M%S)
echo "=== backup"; cp -a $D/dist $D/dist-bak-perm-$TS && echo backed-up $D/dist-bak-perm-$TS
echo "=== fix perms"
chmod -R u=rwX,go=rX $D/dist
stat -c '%A %n' $D/dist $D/dist/index.html $D/dist/assets
find $D/dist ! -perm -o=r | head; find $D/dist -type d ! -perm -o=x | head
echo "=== nginx -t"; nginx -t 2>&1
echo "=== test (no reload needed)"
for h in otodial.com www.otodial.com; do for p in / /login /favicon.ico /sw.js /manifest.json /api/health /nonexistent-spa-route; do printf "%s %s -> " $h $p; curl -sk -o /dev/null -w "%{http_code} %{content_type}\n" --resolve $h:443:127.0.0.1 https://$h$p; done; done
echo "=== body"; curl -sk --resolve otodial.com:443:127.0.0.1 https://otodial.com/ | head -c 600
echo; A=$(grep -o '/assets/[^"]*\.js' $D/dist/index.html | head -3); for a in $A; do curl -sk -o /dev/null -w "$a %{http_code} %{size_download}\n" --resolve otodial.com:443:127.0.0.1 https://otodial.com$a; done
echo "=== first 403 in access log"; grep -h '" 403 ' /var/log/nginx/otodial-access.log.1 /var/log/nginx/otodial-access.log 2>/dev/null | head -2
echo "=== umask hunt"; grep -rn "umask" /root/otodial-ops/*.sh /var/www/oto-dial/deploy.sh /etc/profile /root/.bashrc /root/.profile 2>/dev/null | head; echo "root umask: $(umask)"
ls -la --time-style=full-iso /root/otodial-ops | awk '$7 ~ /^16:[45]/ || $7 ~ /^1[67]:/' | grep "2026-12-04" | head -20