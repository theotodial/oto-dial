set +e
echo "=== 403 timeline (UTC) for / by hour"; for f in /var/log/nginx/otodial-access.log.1 /var/log/nginx/otodial-access.log; do awk '$9==403{split($4,a,":"); print substr(a[1],2) " " a[2]}' $f; done | sort | uniq -c | head -30
echo "=== 200 on / after build"; grep -h 'GET / HTTP' /var/log/nginx/otodial-access.log.1 /var/log/nginx/otodial-access.log | awk '{split($4,a,":"); print substr(a[1],2)" "a[2]" "$9}' | sort | uniq -c | tail -15
echo "=== build script"; grep -ln "fe-build-fsfix6" /root/otodial-ops/* 2>/dev/null | head; ls /root/otodial-ops | grep -i -E "fe-|build|fsfix" | head
echo "=== build log head"; head -12 /root/otodial-ops/fe-build-fsfix6.log
echo "=== fsfix6.bundle / build commands"; grep -n -E "npm run build|vite build|dist" /root/otodial-ops/*.sh 2>/dev/null | grep -v w3.sh | tail -20
echo "=== deploy.sh"; grep -n -E "build|dist|chmod|chown" /var/www/oto-dial/deploy.sh
echo "=== now"; stat -c '%A %n' /var/www/oto-dial/frontend/dist/index.html; curl -sk -o /dev/null -w "%{http_code}\n" --resolve otodial.com:443:127.0.0.1 https://otodial.com/