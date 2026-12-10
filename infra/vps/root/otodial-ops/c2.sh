BO=/root/.pm2/logs/oto-dial-backend-out.log
N=$(grep -a -n '"event_type": "call.hangup"' $BO | tail -1 | cut -d: -f1)
sed -n "$((N-5)),$((N+45))p" $BO | grep -a -v -E "custom_headers|sip_headers" | cut -c1-200
N2=$(grep -a -n '"event_type": "call.initiated"' $BO | tail -1 | cut -d: -f1)
echo "=== initiated"; sed -n "$((N2-3)),$((N2+35))p" $BO | cut -c1-200
grep -a -E "recv_refuse|sip_term_status|Received.*(4[0-9]{2}|6[0-9]{2})|proto_specific_hangup_cause|sip_hangup_disposition" /opt/freeswitch-lab/log/freeswitch.log | tail -5 | cut -c1-250
