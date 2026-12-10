cat /opt/freeswitch-lab/conf/dialplan/lab_outbound.xml
grep -a -h "lab-out3" /opt/freeswitch-lab/log/freeswitch.log | head -5 | cut -c1-500
ls -la /root/.fs_cli_history /opt/freeswitch-lab/*history* 2>/dev/null; grep -rh "originate" /root/.bash_history 2>/dev/null | tail -5
echo "--- backend inbound since nginx fix"; grep -a -n -E "INBOUND CALL|inbound call rejected|INBOUND ROUTING" /root/.pm2/logs/oto-dial-backend-out.log /root/.pm2/logs/oto-dial-backend-error.log | tail -n 10 | cut -c1-300
