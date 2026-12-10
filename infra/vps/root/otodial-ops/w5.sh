set +e
echo "=== patch swap lines"
for f in /root/otodial-ops/gx-sip1.sh /root/otodial-ops/p1.sh /root/otodial-ops/s3.sh; do
  cp -a $f $f.bak-perm
  sed -i 's#mv dist dist-prev-#chmod -R u=rwX,go=rX dist-next; mv dist dist-prev-#' $f
  echo "$f patched lines: $(grep -c 'chmod -R u=rwX,go=rX dist-next' $f)"
done
echo "=== guard script + cron"
cat > /usr/local/bin/otodial-dist-perms-guard.sh <<'EOS'
#!/bin/bash
# Ensure the nginx (www-data) user can read the frontend build. Guards against a build run under umask 077.
D=/var/www/oto-dial/frontend/dist
[ -d "$D" ] || exit 0
if [ -n "$(find "$D" \( -type f ! -perm -o=r \) -o \( -type d ! -perm -o=rx \) -print -quit 2>/dev/null)" ]; then
  chmod -R u=rwX,go=rX "$D" && logger -t otodial-dist-perms "fixed unreadable perms on $D"
fi
EOS
chmod 755 /usr/local/bin/otodial-dist-perms-guard.sh
echo '*/2 * * * * root /usr/local/bin/otodial-dist-perms-guard.sh' > /etc/cron.d/otodial-dist-perms; chmod 644 /etc/cron.d/otodial-dist-perms
/usr/local/bin/otodial-dist-perms-guard.sh; echo guard-noop-exit=$?
# prove guard works on a temp dir copy
T=/tmp/guardtest; rm -rf $T; mkdir -p $T/a; echo x > $T/a/f; chmod 700 $T/a; chmod 600 $T/a/f
sed "s#^D=.*#D=$T#" /usr/local/bin/otodial-dist-perms-guard.sh > /tmp/g.sh; bash /tmp/g.sh; stat -c '%a %n' $T/a $T/a/f; rm -rf $T /tmp/g.sh
echo "=== final verify"
for h in otodial.com www.otodial.com; do curl -s -o /dev/null -w "$h / %{http_code} %{size_download}\n" https://$h/; curl -s -o /dev/null -w "$h /login %{http_code}\n" https://$h/login; curl -s -o /dev/null -w "$h /api/health %{http_code}\n" https://$h/api/health; done
curl -s -o /dev/null -w "api.otodial.com health %{http_code}\n" https://api.otodial.com/api/health
for u in https://api.otodial.com/api/webhooks/telnyx https://otodial.com/api/webhooks/telnyx; do curl -s -o /dev/null -X POST -H 'content-type: application/json' -d '{}' -w "webhook $u %{http_code}\n" $u; done
A=$(grep -o '/assets/[^"]*\.\(js\|css\)' /var/www/oto-dial/frontend/dist/index.html | head -4); for a in $A; do curl -s -o /dev/null -w "$a %{http_code}\n" https://otodial.com$a; done
pm2 ls | grep oto-dial-backend