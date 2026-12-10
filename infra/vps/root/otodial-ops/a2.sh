J() { python3 /root/otodial-ops/tx.py GET "$1" | tail -n +2; }
echo "=== credential connections"
J "/v2/credential_connections?page[size]=50" | python3 -c 'import sys,json;d=json.load(sys.stdin)
for c in d.get("data",[]): o=c.get("outbound") or {}; print(c["id"],c.get("connection_name"),"user="+str(c.get("user_name")),"active",c.get("active"),"ani",o.get("ani_override"),o.get("ani_override_type"),"ovp",o.get("outbound_voice_profile_id"),"park",o.get("call_parking_enabled"),"hook",c.get("webhook_event_url"),"sipuri",(c.get("inbound") or {}).get("sip_uri_calling_preference") if False else c.get("sip_uri_calling_preference"))'
echo "=== CC apps"
J "/v2/call_control_applications?page[size]=50" | python3 -c 'import sys,json;d=json.load(sys.stdin)
for c in d.get("data",[]): print(c["id"],c.get("application_name"),"active",c.get("active"),"hook",c.get("webhook_event_url"),"ovp",(c.get("outbound") or {}).get("outbound_voice_profile_id"))'
echo "=== numbers"
J "/v2/phone_numbers?page[size]=50" | python3 -c 'import sys,json;d=json.load(sys.stdin)
for n in d.get("data",[]): print(n["phone_number"],n.get("status"),"conn",n.get("connection_id"),n.get("connection_name"),"msg",n.get("messaging_profile_id"))'
echo "=== messaging profiles"
J "/v2/messaging_profiles?page[size]=50" | python3 -c 'import sys,json;d=json.load(sys.stdin)
for m in d.get("data",[]): print(m["id"],m.get("name"),"hook",m.get("webhook_url"),"enabled",m.get("enabled"))'
echo "=== OVP"
J "/v2/outbound_voice_profiles?page[size]=50" | python3 -c 'import sys,json;d=json.load(sys.stdin)
for m in d.get("data",[]): print(m["id"],m.get("name"),"enabled",m.get("enabled"),"whitelist",m.get("whitelisted_destinations"),"limit",m.get("max_destination_rate"),m.get("daily_spend_limit"),m.get("daily_spend_limit_enabled"),"concurrent",m.get("concurrent_call_limit"))'
echo "=== balance"; J "/v2/balance" | python3 -c 'import sys,json;d=json.load(sys.stdin)["data"];print(d.get("balance"),d.get("credit_limit"),d.get("available_credit"))'
echo "=== recent CDR-ish: last outbound calls on shared connection (detail records)"
J "/v2/detail_records?filter[record_type]=sip-trunking&filter[date_range]=last_7_days&page[size]=20" | python3 -c 'import sys,json
try:
  d=json.load(sys.stdin)
  for r in d.get("data",[]): print(r.get("started_at"),r.get("direction"),r.get("cli"),r.get("cld"),r.get("connection_id"),r.get("call_sec"),r.get("cost"))
except Exception as e: print("n/a",e)' | head -25
echo "=== ops files"; ls /root/otodial-ops/; sed -n 1,80p /root/otodial-ops/verto-test.mjs
