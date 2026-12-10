# Rollback for the FreeSWITCH engine deploy. Usage: bash revert-fs.sh
B=$(cat /root/otodial-ops/LAST_FS_BACKUP); cd /var/www/oto-dial
cp -a $B/backend.env backend/.env
git reset -q --hard $(head -1 $B/git-head.txt)
P=$(cat $B/frontend-prev-dir.txt 2>/dev/null); if [ -n "$P" ] && [ -d "$P" ]; then mv frontend/dist frontend/dist-rolledback-$(date +%s); mv "$P" frontend/dist; fi
cp -a $B/nginx-otodial /etc/nginx/sites-available/otodial && nginx -t && systemctl reload nginx
docker exec freeswitch-lab fs_cli -x "sofia profile webrtc stop"
tar xzf $B/fs-conf.tgz -C /opt/freeswitch-lab && docker exec freeswitch-lab fs_cli -x reloadxml
rm -f /etc/cron.d/otodial-fs-watchdog
pm2 reload oto-dial-backend --update-env
# Telnyx: move +18334932923 back to Call Control: python3 /root/otodial-ops/tx.py PATCH /v2/phone_numbers/<id> '{"connection_id":"2862455648522602235"}'
# Stage-2 only rollback (keep FS deployed, put Oto + DID back on Telnyx):
#   read DID_ID OLDCONN < /root/otodial-ops/DID_8334932923; python3 /root/otodial-ops/tx.py PATCH /v2/phone_numbers/$DID_ID "{\"connection_id\":\"$OLDCONN\"}"
#   sed -i 's/^FREESWITCH_USER_IDS=.*/FREESWITCH_USER_IDS=/' backend/.env && pm2 reload oto-dial-backend --update-env
