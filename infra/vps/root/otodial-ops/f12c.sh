sed -i -E 's/(name="password" value=")[^"]+/\1***/' /root/otodial-ops/f11.sh.out
grep -a "\[FS\]" /root/.pm2/logs/oto-dial-backend-out.log /root/.pm2/logs/oto-dial-backend-error.log | tail -6 | cut -c1-200
bash /root/otodial-ops/f12.sh check
