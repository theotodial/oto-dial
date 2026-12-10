F=$(ls -1t /root/.pm2/logs/oto-dial-backend-out*.log | head -1)
S=$(grep -a -n "IrpGx40HbPmN0ydXd" $F | head -1 | cut -d: -f1)
E=$(grep -a -n "IrpGx40HbPmN0ydXd" $F | tail -1 | cut -d: -f1)
sed -n "$((S-30)),$((E+60))p" $F | grep -a -E '^    "event_type"|^    "occurred_at"|"hangup_cause"|"hangup_source"|"sip_hangup_cause"|^      "to"|"call_control_id"' | awk '!seen[$0]++' | cut -c1-160 | head -80
echo ---c8
S=$(grep -a -n "iW3kmju3dIj1RIBXY" $F | head -1 | cut -d: -f1)
E=$(grep -a -n "iW3kmju3dIj1RIBXY" $F | tail -1 | cut -d: -f1)
sed -n "$((S-30)),$((E+60))p" $F | grep -a -E '^    "event_type"|^    "occurred_at"|"hangup_cause"|"hangup_source"|PER-USER\] transferred' | awk '!seen[$0]++' | cut -c1-160 | head -40
