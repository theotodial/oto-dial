echo "=== c10 result"; tail -n 32 /root/otodial-ops/c10.sh.out | cut -c1-260
echo "=== lab profile NAT"; grep -E "ext-rtp-ip|ext-sip-ip|rtp-start|rtp-end|local-network-acl|apply-candidate|inbound-codec|outbound-codec" /opt/freeswitch-lab/conf/sip_profiles/external.xml | head; grep -E "rtp_start_port|rtp_end_port" /opt/freeswitch-lab/conf/autoload_configs/switch.conf.xml
echo "=== firewall rtp"; iptables -S 2>/dev/null | grep -E "30000|5090|fs-lab" | head -12; ufw status 2>/dev/null | grep -E "30000|5090" | head
echo "=== media lines in last call log"; L=/opt/freeswitch-lab/log/freeswitch.log; U=$(grep -o "lab-echo-[0-9]*" /root/otodial-ops/c10.sh.out | head -1); echo "uuid $U"
grep -a -E "AUDIO RTP|Remote SDP|remote_media_ip|Set Codec|c=IN IP4|m=audio|correcting|Auto Changing|rtp_auto_adjust|NAT" $L | tail -n 30 | cut -c1-200
