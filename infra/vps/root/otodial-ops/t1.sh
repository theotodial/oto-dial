cd /root/otodial-ops
cat > tx.py <<'PY'
import sys, json, urllib.request, re
env = open('/var/www/oto-dial/backend/.env').read()
key = re.search(r'^TELNYX_API_KEY=(.*)$', env, re.M).group(1).strip().strip('"').strip("'")
def tx(method, path, body=None):
    req = urllib.request.Request('https://api.telnyx.com'+path, method=method, data=json.dumps(body).encode() if body is not None else None,
        headers={'Authorization':'Bearer '+key,'Content-Type':'application/json','Accept':'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=20) as r: return r.status, json.loads(r.read() or b'{}')
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b'{}')
if __name__ == '__main__':
    m, p = sys.argv[1], sys.argv[2]; b = json.loads(sys.argv[3]) if len(sys.argv) > 3 else None
    s, d = tx(m, p, b); print(s); print(json.dumps(d, indent=1)[:int(sys.argv[4]) if len(sys.argv)>4 else 6000])
PY
python3 - <<'PY'
import json, sys
sys.path.insert(0,'/root/otodial-ops'); from tx import tx
s,d = tx('GET','/v2/credential_connections/2879954700558402724'); c=d.get('data',{})
print('cred conn', s, {k:c.get(k) for k in ['connection_name','active','user_name','webhook_event_url','webhook_api_version','updated_at']})
print(' inbound', json.dumps(c.get('inbound'))); print(' outbound', json.dumps(c.get('outbound')))
s,d = tx('GET','/v2/call_control_applications/2862455648522602235'); c=d.get('data',{})
print('cc app', s, {k:c.get(k) for k in ['application_name','active','webhook_event_url','webhook_api_version','updated_at']}); print(' inbound', json.dumps(c.get('inbound')))
s,d = tx('GET','/v2/audit_events?page[size]=30'); 
for e in d.get('data',[])[:30]:
    print('audit', e.get('created_at'), e.get('alternate_resource_id') or e.get('resource_id'), e.get('event_name'), json.dumps(e.get('change_made_by')) [:60], json.dumps(e.get('changes'))[:300])
s,d = tx('GET','/v2/phone_numbers?filter[phone_number]=%2B18334932923'); 
for n in d.get('data',[]): print('did', n.get('phone_number'), n.get('connection_id'), n.get('connection_name'), n.get('messaging_profile_id'), n.get('updated_at'))
s,d = tx('GET','/v2/telephony_credentials?page[size]=50'); print('telephony creds', s, d.get('meta'), [(x.get('id'),x.get('name'),x.get('resource_id'),x.get('sip_username')) for x in d.get('data',[])][:20])
PY
