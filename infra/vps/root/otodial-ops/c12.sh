grep -a "f9b94fdb\|lab-echo-1796308761" /opt/freeswitch-lab/log/cdr-csv/Master.csv | cut -c1-330
ufw status | grep -E "30000|RTP|rtp" ; iptables -S | grep -E "dport 30000|ESTABLISHED" | head -4
ls /opt/freeswitch-lab/conf/dialplan/default/ 2>/dev/null | head; grep -l "9196\|echo" /opt/freeswitch-lab/conf/dialplan/*.xml /opt/freeswitch-lab/conf/dialplan/*/*.xml 2>/dev/null | head
grep -a "f9b94fdb" /opt/freeswitch-lab/log/freeswitch.log | grep -a -iE "hangup|answered|echo|bye" | grep -av DEBUG | cut -c1-200 | head
