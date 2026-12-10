set -u
cd /var/www/oto-dial; TX=/root/otodial-ops/tx.py; CID=2879954700558402724; B=/root/otodial-predefault-fs; mkdir -p $B; umask 077
TOK=$(cat /opt/freeswitch-lab/secrets/xml_curl_token); st(){ curl -s -m 5 "http://127.0.0.1:5000/api/internal/freeswitch/status?token=$TOK"; }
echo "now $(date -u +%H:%M:%SZ)  per-user flags: $(grep -E '^TELNYX_PER_USER_CREDENTIALS(_USER_IDS)?=' backend/.env | tr '\n' ' ')"
echo "=== registration status on $CID"
python3 $TX POST /v2/credential_connections/$CID/actions/check_registration_status '{}' > /tmp/gxreg.txt 2>&1
head -1 /tmp/gxreg.txt; REG=$(tail -n +2 /tmp/gxreg.txt | python3 -c 'import sys,json
try:
  d=json.load(sys.stdin).get("data",{}); print(str(d.get("status")),"|",{k:d.get(k) for k in ("sip_username","last_registration","user_agent","ip_address","transport") if k in d})
except Exception as e: print("UNKNOWN |",e)')
echo "reg: $REG" | sed 's/ip_address[^,}]*/ip_address: <hidden>/'
case "$(echo "$REG" | cut -d'|' -f1 | tr 'A-Z' 'a-z' | xargs)" in
  "not registered"|"not_registered"|"unregistered") echo "no client registered -> proceed";;
  *) echo "STOP: a client is registered or status unknown; not rotating"; exit 2;;
esac
echo "=== backup + rotate"
[ -f $B/sipconn-$CID.before.json ] || python3 $TX GET /v2/credential_connections/$CID | tail -n +2 > $B/sipconn-$CID.before.json
python3 - $B/sipconn-$CID.before.json <<'PY'
import json,sys; d=json.load(open(sys.argv[1]))["data"]; o=d.get("outbound",{})
print("name",d.get("connection_name"),"user",d.get("user_name"),"active",d.get("active"),"ani_override",o.get("ani_override"),"type",o.get("ani_override_type"),"ovp",o.get("outbound_voice_profile_id"))
PY
[ -f $B/sip-new-password ] || python3 -c 'import secrets,string;a=string.ascii_letters+string.digits;print("".join(secrets.choice(a) for _ in range(32)))' > $B/sip-new-password
python3 - $TX $CID $B/sip-new-password <<'PY'
import json,subprocess,sys; tx,cid,pf=sys.argv[1:]; pw=open(pf).read().strip()
def patch(b):
  o=subprocess.run(["python3",tx,"PATCH",f"/v2/credential_connections/{cid}",json.dumps(b)],capture_output=True,text=True).stdout.split("\n",1)
  d=json.loads(o[1]) if len(o)>1 and o[1].strip().startswith("{") else {}
  return o[0], d.get("data",{}), [e.get("detail") for e in d.get("errors",[])]
s,_,e=patch({"password":pw}); print("password PATCH",s,e)
s,d,e=patch({"outbound":{"ani_override":""}}); print("ani PATCH",s,e)
print("ani_override now", repr(d.get("outbound",{}).get("ani_override")), "type", d.get("outbound",{}).get("ani_override_type"))
PY
OLD=$(python3 -c 'import json;print(json.load(open("'$B'/sipconn-'$CID'.before.json"))["data"].get("password") or "")')
NEW=$(cat $B/sip-new-password)
echo "=== env: shared password removed from backend/frontend env"
[ -f $B/env.before-sip ] || cp backend/.env $B/env.before-sip
sed -i 's|^TELNYX_SIP_PASSWORD=.*|TELNYX_SIP_PASSWORD=|' backend/.env
for f in frontend/.env frontend/.env.production frontend/.env.local; do [ -f $f ] && { [ -f $B/$(basename $f).before-sip ] || cp $f $B/$(basename $f).before-sip; sed -i 's|^VITE_TELNYX_SIP_PASSWORD=.*|VITE_TELNYX_SIP_PASSWORD=|' $f; echo "$f cleared"; }; done
echo "=== deploy fsfix6"
git fetch -q /root/otodial-ops/fsfix6.bundle fs-permanent:fs-permanent 2>&1|tail -1; git merge --ff-only fs-permanent 2>&1|tail -1; git log --oneline -1|cut -c1-70
(cd backend && node --check src/routes/webrtcRoutes.js) || exit 1
cd frontend; rm -rf dist-next
if timeout 450 npx vite build --outDir dist-next --emptyOutDir > /root/otodial-ops/fe-build-fsfix6.log 2>&1; then
  FTS=$(date +%Y%m%d-%H%M%S); chmod -R u=rwX,go=rX dist-next; mv dist dist-prev-$FTS && mv dist-next dist && echo "frontend swapped (prev=dist-prev-$FTS)"
else echo "FRONTEND BUILD FAILED"; tail -5 /root/otodial-ops/fe-build-fsfix6.log; fi; cd ..
echo "bundle contains old pw: $( [ -n "$OLD" ] && grep -rlF -- "$OLD" frontend/dist | wc -l || echo n/a) new pw: $(grep -rlF -- "$NEW" frontend/dist | wc -l) VITE_TELNYX_SIP_PASSWORD refs: $(grep -rl VITE_TELNYX_SIP_PASSWORD frontend/dist | wc -l)"
for i in $(seq 1 24); do C=$(docker exec freeswitch-lab fs_cli -x "show channels count" | grep -o '^[0-9]*'); [ "${C:-0}" = 0 ] && break; sleep 5; done
pm2 reload oto-dial-backend --update-env >/dev/null 2>&1
for i in $(seq 1 18); do sleep 10; st | grep -q '"eslConnected":true' && break; done
echo "token route code: sipPassword in response possible? $(grep -c 'sipPassword: sipPasswordServer' backend/src/routes/webrtcRoutes.js) (sipPasswordServer=null); unauth token HTTP $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/webrtc/token)"
timeout 40 git fetch -q origin tenant-isolation; if git merge-base --is-ancestor origin/tenant-isolation HEAD; then GIT_TERMINAL_PROMPT=0 timeout 60 git push origin HEAD:refs/heads/tenant-isolation 2>&1|tail -1; else echo "origin moved: NOT pushing"; fi
echo "branch $(git rev-parse --abbrev-ref HEAD)"
echo "=== watch"
for i in 1 2 3 4 5 6; do
  echo "$(date -u +%H:%M:%SZ) health=$(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health) $(st | grep -o '"eslConnected":[a-z]*' ) $(pm2 jlist | python3 -c 'import sys,json,time;[print("up",int(time.time()-p["pm2_env"]["pm_uptime"]/1000),"restarts",p["pm2_env"]["restart_time"]) for p in json.load(sys.stdin) if p["name"]=="oto-dial-backend"]') regs=$(docker exec freeswitch-lab fs_cli -x 'show registrations' | grep -o '^[0-9]* total')"
  [ $i -lt 6 ] && sleep 50
done
