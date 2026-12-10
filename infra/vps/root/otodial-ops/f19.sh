# Inbound test after fsfix3. Idempotent. Requires Oto's tab on the new bundle.
set -u
cd /var/www/oto-dial
IDX=$(grep -o 'assets/index-[A-Za-z0-9_-]*\.js' frontend/dist/index.html | head -1); echo "new bundle $IDX"
grep -a "GET /$IDX" /var/log/nginx/otodial-access.log | awk '{print $1,$4}' | tail -3
grep -a "FS-CLIENT\] 695fb4573925f8cf08a60ff2" /root/.pm2/logs/oto-dial-backend-out.log | grep -a -q ua_ready || { echo "NEW DIALER NOT LOADED YET - skip test"; docker exec freeswitch-lab fs_cli -x "sofia status profile webrtc reg" | grep -aE "User|Status|Total"; exit 0; }
# lab-only 60 s variant of the lab outbound context (the lab context gives up after 30 s)
CL0=$(wc -l < /root/.pm2/logs/oto-dial-backend-out.log)
bash /root/otodial-ops/f14.sh
echo "=== client timeline [FS-CLIENT]"; tail -n +$CL0 /root/.pm2/logs/oto-dial-backend-out.log | grep -a "\[FS-CLIENT\]" | cut -c1-230 | tail -40
