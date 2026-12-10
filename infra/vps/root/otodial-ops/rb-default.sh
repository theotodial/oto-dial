# ROLLBACK the all-users default (keeps Oto/pilot list as-is). Idempotent.
bash /root/otodial-ops/rb-cc.sh
cd /var/www/oto-dial; B=/root/otodial-predefault-fs
sed -i "s|^FREESWITCH_DEFAULT_ENGINE=.*|FREESWITCH_DEFAULT_ENGINE=telnyx|; s|^FREESWITCH_BLOCK_TELNYX_TOKENS=.*|FREESWITCH_BLOCK_TELNYX_TOKENS=false|" backend/.env
pm2 reload oto-dial-backend --update-env >/dev/null 2>&1; sleep 12
python3 /root/otodial-ops/tx.py PATCH /v2/ip_connections/3106732359278397321 "$(python3 -c 'import json;d=json.load(open("/root/otodial-predefault-fs/ipconn.before.json"))["data"];print(json.dumps({"inbound":{"channel_limit":d["inbound"].get("channel_limit")},"outbound":{"channel_limit":d["outbound"].get("channel_limit"),"outbound_voice_profile_id":d["outbound"].get("outbound_voice_profile_id")}}))')" | head -1
grep -E "^FREESWITCH_" backend/.env | grep -v -E "SECRET|PASSWORD|TOKEN=" ; echo "health $(curl -s -o /dev/null -w '%{http_code}' https://otodial.com/api/health)"
