cd /var/www/oto-dial
IDX=$(grep -o 'assets/index-[A-Za-z0-9_-]*\.js' frontend/dist/index.html | head -1); echo "new bundle $IDX"
grep -a "GET /$IDX" /var/log/nginx/otodial-access.log | awk '{print $1,$4}' | tail -5
if grep -a -q "GET /$IDX" /var/log/nginx/otodial-access.log; then bash /root/otodial-ops/f14.sh; else echo "NEW DIALER NOT LOADED YET - skip test"; docker exec freeswitch-lab fs_cli -x "sofia status profile webrtc reg" | grep -aE "User|Agent|Status|Total"; fi
