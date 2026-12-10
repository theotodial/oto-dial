# FreeSWITCH lab rollback (created 2026-12-03)
Snapshot of pre-change state: /root/pre-freeswitch-snapshot/
1. Remove FreeSWITCH container:   docker rm -f freeswitch-lab   (optional: docker rmi safarov/freeswitch:1.11.3)
2. Remove firewall rules added:    bash /opt/freeswitch-lab/firewall-rollback.sh   (list: firewall-rules-added.txt; all tagged comment 'fs-lab')
3. Restore stopped containers (original restart policy was unless-stopped):
   for c in otobot_mt5_demo_1 otobot_mt5_demo_2 mt5_engine_v2 mt5_engine_v3; do docker update --restart=unless-stopped $c && docker start $c; done
   docker update --restart=unless-stopped gold_mt5_engine   # was already exited before; leave stopped
4. Optional: rm -rf /opt/freeswitch-lab
Secrets (root-only): /opt/freeswitch-lab/secrets/{esl_password,sip_default_password,fs_cli.conf}

## Telnyx lab trunk + DID (added 2026-12-03)
Created (NEVER touched pre-existing objects):
- OVP 3106731905823803239 "otodial-fs-lab" (US,CA; $5/day; 2 concurrent)
- IP connection 3106732359278397321 "otodial-fs-lab"; IP entry 3106732361451046795 (72.62.161.155:5090)
- Number +12068646336 (phone_number id 3106733228195579840, order e1588f2c-8be8-42fa-a54d-244d965fbd49) -> lab connection only, no messaging profile
Rollback (run from /opt/freeswitch-lab/telnyx):
  ./tx.sh DELETE /v2/phone_numbers/3106733228195579840     # releases DID (stops $1/mo)
  ./tx.sh DELETE /v2/ips/3106732361451046795
  ./tx.sh DELETE /v2/ip_connections/3106732359278397321
  ./tx.sh DELETE /v2/outbound_voice_profiles/3106731905823803239
FreeSWITCH files to remove: conf/sip_profiles/external/telnyx-lab.xml, conf/dialplan/lab_outbound.xml,
  conf/dialplan/public/00_otodial_lab_did.xml; restore cdr_csv.conf.xml from /opt/freeswitch-lab/cdr_csv.conf.xml.bak-*;
  then: docker exec freeswitch-lab fs_cli -x reloadxml; fs_cli -x "sofia profile external killgw telnyx"
