F=$(ls -1t /root/.pm2/logs/oto-dial-backend-out*.log | head -1)
G=$(ls -1t /root/.pm2/logs/oto-dial-backend-error*.log | head -1)
grep -a -n -E "CALL ENDED|hangup — no call row|hangup ignored|CALL ANSWER CHECK" $F | tail -15
echo ---err-around
N=$(grep -a -n "2026-12-03T14:39:5" $G | head -1 | cut -d: -f1); echo "N=$N"
sed -n "$((N-200)),$((N+400))p" $G | grep -a -E "❌|Error|error|rror:|at .*telnyxVoice|Cast|Validation|E11000|conflict|call.hangup" | awk '!seen[$0]++' | cut -c1-220 | head -40
