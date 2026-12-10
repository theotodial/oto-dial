L=$(ls -1 /root/.pm2/logs/oto-dial-backend-out*.log | head -3)
for id in IrpGx40HbPmN0ydXd iW3kmju3dIj1RIBXY; do echo "=== $id"; grep -a -h "$id" $L /root/.pm2/logs/oto-dial-backend-error*.log 2>/dev/null | cut -c1-300 | tail -40; done
echo ---
grep -a "6b117dbe\|c8\b" /dev/null
grep -a "lab-.*1796308\|uuid" /dev/null
grep -a "5b0e\|Pre-Answer\|Channel answered\|entering state \[completed\]\|entering state \[ready\]" /opt/freeswitch-lab/log/freeswitch.log | grep -a "2026-12-03 14:3[3-4]" | cut -c1-200 | head
