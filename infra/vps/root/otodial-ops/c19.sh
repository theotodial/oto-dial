F=$(ls -1t /root/.pm2/logs/oto-dial-backend-out*.log | head -1)
G=$(ls -1t /root/.pm2/logs/oto-dial-backend-error*.log | head -1)
for id in 6b117f20908c70d4f5d8bc97 6b117dbe908c70d4f5d8bc8d; do
echo "=== $id"
grep -a -n -B2 -A3 "$id" $F | grep -a -v "^\S*-\[mongo\|^\S*:\[mongo" | grep -a -E "CALL ENDED|ANSWER CHECK|terminal|transition|phase|targetStatus|rejected|reason|status|eventType|event:" | awk '!seen[substr($0,index($0,"-")+1)]++' | cut -c1-180 | head -40
echo "--- err"
grep -a -n -B3 -A6 "$id" $G | cut -c1-200 | head -30
done
