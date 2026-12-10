F=$(ls -1t /root/.pm2/logs/oto-dial-backend-out*.log | head -1)
S=$(grep -a -n "IrpGx40HbPmN0ydXd" $F | head -1 | cut -d: -f1)
E=$(grep -a -n "IrpGx40HbPmN0ydXd" $F | tail -1 | cut -d: -f1)
echo "lines $S-$E in $F"
sed -n "$((S-30)),$((E+40))p" $F | grep -a -E 'event_type|occurred_at|hangup_cause|hangup_source|sip_hangup_cause|"state"|"to":|"from":|PER-USER|TENANT|transfer|answer|bridg|error|Error|client_state' | cut -c1-200 | uniq | head -120
