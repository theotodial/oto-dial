ls -la /opt/freeswitch-lab/evidence | tail -20
cat /opt/freeswitch-lab/ROLLBACK.md | head -40
grep -a -h "originate" /opt/freeswitch-lab/log/freeswitch.log | tail -n 8 | cut -c1-400
ls /opt/freeswitch-lab/conf/sip_profiles/*/ /opt/freeswitch-lab/conf/sip_profiles
docker exec freeswitch-lab fs_cli -x "sofia status" 2>&1 | head -20
