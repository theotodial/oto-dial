grep -n -iE "timeout|bridge|codec|lab_outbound|export|set " /opt/freeswitch-lab/conf/dialplan/default.xml | grep -iA0 -E "lab|timeout|bridge|codec" | head -40
echo ---
grep -a "f9b94fdb" /opt/freeswitch-lab/log/freeswitch.log | grep -a -iE "sip/2.0 [0-9]|state change|cancel|ringing|183|180|timeout" | cut -c1-220 | head -30
echo ---
pm2 logs oto-dial-backend --nostream --lines 400 2>/dev/null | grep -a -E "14:3[89]|14:4[0-2]" | grep -a -iE "transfer|inbound|hangup|answered|bridged|timeout|oto_in|call\.|error" | cut -c1-260 | head -60
echo ---
cd /var/www/oto-dial/backend 2>/dev/null || cd /root; node /root/otodial-ops/q7.mjs 2>&1 | tail -8
