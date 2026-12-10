python3 /root/otodial-ops/tx.py PATCH /v2/credential_connections/3106796611401942740 '{"sip_uri_calling_preference":"internal"}' 400 | head -3; python3 -c "
import sys; sys.path.insert(0,\"/root/otodial-ops\"); from tx import tx
s,d=tx(\"GET\",\"/v2/credential_connections/3106796611401942740\"); print(\"pref now\", d[\"data\"].get(\"sip_uri_calling_preference\"))"
cat > iso-listen.mjs <<'JS'
import { createRequire } from "module";
const require = createRequire("/var/www/oto-dial/backend/package.json");
const dotenv = require("dotenv"); const WebSocket = require("ws"); const fs = require("fs");
const env = dotenv.parse(fs.readFileSync("/var/www/oto-dial/backend/.env"));
const clean = (s) => String(s||"").trim().replace(/^["']|["']$/g, "");
const [label, mode, arg] = process.argv.slice(2);
const params = mode === "jwt" ? { login_token: fs.readFileSync(arg, "utf8").trim() } : { login: clean(env.TELNYX_SIP_USERNAME), passwd: clean(env.TELNYX_SIP_PASSWORD) };
const ws = new WebSocket("wss://rtc.telnyx.com");
setTimeout(() => { console.log(label, "end"); ws.close(); process.exit(0); }, 28000);
ws.on("open", () => ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "login", params: { ...params, userVariables: {}, loginParams: {} } })));
ws.on("message", (m) => { const j = JSON.parse(String(m)); const p = j.params || {};
  if (j.id === 1) console.log(label, "login:", j.result?.message || JSON.stringify(j.error));
  if (j.method === "telnyx_rtc.invite") console.log(label, "INVITE", JSON.stringify({ caller: p.caller_id_number, callee: p.callee_id_number, headers: p.dialogParams?.custom_headers || p.custom_headers || null }));
  if (j.id && j.method) ws.send(JSON.stringify({ jsonrpc: "2.0", id: j.id, result: { method: j.method } }));
});
JS
python3 - <<'PY'
import sys; sys.path.insert(0,'/root/otodial-ops'); from tx import tx
import urllib.request, json, re
env=open('/var/www/oto-dial/backend/.env').read(); key=re.search(r'^TELNYX_API_KEY=(.*)$',env,re.M).group(1).strip().strip('"')
req=urllib.request.Request('https://api.telnyx.com/v2/telephony_credentials/e508789a-39b4-41bf-aab7-539a940fac6b/token',method='POST',data=b'{}',headers={'Authorization':'Bearer '+key,'Content-Type':'application/json'})
tok=urllib.request.urlopen(req,timeout=15).read().decode()
open('/root/otodial-ops/oto.jwt','w').write(tok); print('jwt minted len', len(tok))
PY
chmod 600 /root/otodial-ops/oto.jwt
BO=/root/.pm2/logs/oto-dial-backend-out.log; B0=$(wc -l < $BO)
node iso-listen.mjs "A[owner Oto per-user cred]" jwt /root/otodial-ops/oto.jwt &
node iso-listen.mjs "B[shared UBumair = other tenants' dialers]" shared &
sleep 5
U=lab-iso-$(date +%s); echo "call uuid=$U at $(date -u +%T)Z"
docker exec freeswitch-lab fs_cli -x "bgapi originate {origination_uuid=$U,org_id=lab-test-org,user_id=lab-test-user}loopback/+18334932923/lab_outbound &park"
wait
docker exec freeswitch-lab fs_cli -x "uuid_kill $U" >/dev/null 2>&1
rm -f /root/otodial-ops/oto.jwt
echo "--- backend"; tail -n +$B0 $BO | grep -a -E "INBOUND PER-USER|inbound_per_user_destination|TENANT SECURITY|accepted|sip_hangup_cause|hangup_cause\"|transfer|\"to\": \"sip" | cut -c1-250 | head -30
