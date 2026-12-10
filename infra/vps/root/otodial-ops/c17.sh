F=$(ls -1t /root/.pm2/logs/oto-dial-backend-out*.log | head -1)
G=$(ls -1t /root/.pm2/logs/oto-dial-backend-error*.log | head -1)
for id in iW3kmju3dIj1RIBXY IrpGx40HbPmN0ydXd; do
S=$(grep -a -n "$id" $F | head -1 | cut -d: -f1); E=$(grep -a -n "$id" $F | tail -1 | cut -d: -f1)
echo "=== $id $S-$E"
sed -n "$((S-5)),$((E+80))p" $F | grep -a -n -E 'CALL ENDED|no call row|already terminal|TRANSITION|transition|rejected|CALL ANSWER CHECK|INBOUND PER-USER|TENANT SECURITY|OWNERSHIP|ownership|📡 EVENT TYPE|Error|error|WARN|guard' | awk '!seen[substr($0,index($0,":")+1)]++' | cut -c1-200 | head -50
done
echo ---err
grep -a -n -E "14:3[3-9]|14:4[0-1]" $G | cut -c1-220 | tail -30
grep -a -c "" $G
