set -u
B=$(cat /root/otodial-ops/LAST_TENANT_BACKUP); echo "backup=$B"
cd /var/www/oto-dial
OTO_USER=695fb4573925f8cf08a60ff2
# --- A. dedicated per-user credential connection (idempotent)
CONN=$(python3 - "$B" <<'PY'
import sys, json, secrets, string; sys.path.insert(0,'/root/otodial-ops'); from tx import tx
B=sys.argv[1]; NAME='otodial-webrtc-per-user'
s,d=tx('GET','/v2/credential_connections?page[size]=100&filter[connection_name][contains]='+NAME)
ex=[c for c in d.get('data',[]) if c.get('connection_name')==NAME]
if ex: print(ex[0]['id']); sys.exit(0)
s,d=tx('GET','/v2/credential_connections/2879954700558402724'); src=d['data']
ob=dict(src.get('outbound') or {}); ob['ani_override']=''; ob['ani_override_type']='always'; ob['call_parking_enabled']=False
ib=dict(src.get('inbound') or {}); ib['dnis_number_format']='+e164'
for k in ['channel_limit']: ib.pop(k,None); ob.pop(k,None)
pw=''.join(secrets.choice(string.ascii_letters+string.digits) for _ in range(24))
user='otodialpu'+''.join(secrets.choice(string.ascii_lowercase+string.digits) for _ in range(8))
body={'connection_name':NAME,'active':True,'user_name':user,'password':pw,'anchorsite_override':src.get('anchorsite_override') or 'Latency',
 'webhook_event_url':'https://otodial.com/api/webhooks/telnyx/voice','webhook_api_version':'2','sip_uri_calling_preference':'disabled',
 'inbound':{k:v for k,v in ib.items() if k in ['ani_number_format','dnis_number_format','codecs','generate_ringback_tone','prack_enabled','sip_compact_headers_enabled']},
 'outbound':{k:v for k,v in ob.items() if k in ['outbound_voice_profile_id','localization','instant_ringback_enabled','generate_ringback_tone','t38_reinvite_source']}}
s,d=tx('POST','/v2/credential_connections',body)
if s not in (200,201): print('ERR', s, json.dumps(d)[:500], file=sys.stderr); sys.exit(1)
cid=d['data']['id']
open(B+'/new-per-user-connection.json','w').write(json.dumps({'id':cid,'user_name':user,'password':pw},indent=1))
print(cid)
PY
) || { echo "connection create failed"; exit 1; }
echo "per-user connection=$CONN"
# --- B. env (idempotent)
E=backend/.env
setenv(){ if grep -q "^$1=" $E; then sed -i "s|^$1=.*|$1=$2|" $E; else echo "$1=$2" >> $E; fi; }
setenv TELNYX_PER_USER_CREDENTIALS true
setenv TELNYX_PER_USER_CREDENTIALS_USER_IDS $OTO_USER
setenv TELNYX_PER_USER_CREDENTIAL_CONNECTION_ID $CONN
setenv TELNYX_INBOUND_CALL_CONTROL_APP_ID 2862455648522602235
grep -E '^TELNYX_(PER_USER|INBOUND_CALL)' $E
# --- C. code
timeout 60 git fetch -q origin tenant-isolation || { echo fetch failed; exit 1; }
if [ -n "$(timeout 30 git status --porcelain --untracked-files=no)" ]; then echo "tracked changes present, abort"; git status --short --untracked-files=no | head; exit 1; fi
git checkout -q -B tenant-isolation origin/tenant-isolation && git log --oneline -1
# --- D. backend reload
cd backend && node --check src/routes/webrtcRoutes.js && node --check src/routes/webhooks/telnyxVoice.js && cd ..
pm2 reload oto-dial-backend --update-env >/dev/null 2>&1; echo "pm2 reloaded"
# --- E. frontend build + atomic swap
cd frontend
if timeout 400 npx vite build --outDir dist-next --emptyOutDir > /root/otodial-ops/fe-build.log 2>&1; then
  TS=$(date +%Y%m%d-%H%M%S); mv dist dist-prev-$TS && mv dist-next dist && echo "frontend swapped (prev=dist-prev-$TS)"; echo "frontend/dist-prev-$TS" > $B/frontend-prev-dir.txt
else echo "FRONTEND BUILD FAILED"; tail -20 /root/otodial-ops/fe-build.log; fi
cd ..
# --- F. health
for i in 1 2 3 4 5 6; do sleep 5; c=$(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health); echo "health $c"; done
curl -s -o /dev/null -w 'index %{http_code}\n' -m 8 https://otodial.com/
timeout 10 pm2 jlist 2>/dev/null | python3 -c 'import sys,json,time;[print(p["name"],p["pm2_env"]["status"],"restarts",p["pm2_env"]["restart_time"],"up_s",int(time.time()-p["pm2_env"]["pm_uptime"]/1000)) for p in json.load(sys.stdin)]'
tail -n 30 /root/.pm2/logs/oto-dial-backend-error.log | grep -a -iE "error|fatal|cannot|undefined" | grep -v BILLING | tail -8 | cut -c1-250
