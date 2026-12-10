cd /var/www/oto-dial
echo "--- dist"; ls -la --time-style=full-iso frontend/dist/index.html; ls frontend/dist/assets | wc -l
grep -l "inbound_wrong_tenant" frontend/dist/assets/*.js 2>/dev/null | head -2
grep -o "authSessionMode\|oto_session_mode\|localStorage.getItem(\"token\")" frontend/dist/assets/*.js 2>/dev/null | sort | uniq -c | head
grep -c "VITE_TELNYX_SIP_PASSWORD" frontend/.env* 2>/dev/null
cat > /root/otodial-ops/verto-listen.mjs <<'JS'
import { createRequire } from "module";
const require = createRequire("/var/www/oto-dial/backend/package.json");
const dotenv = require("dotenv"); const WebSocket = require("ws");
const env = dotenv.parse(require("fs").readFileSync("/var/www/oto-dial/backend/.env"));
const clean = (s) => String(s||"").trim().replace(/^["']|["']$/g, "");
const ws = new WebSocket("wss://rtc.telnyx.com");
const end = () => { try { ws.close(); } catch {} ; setTimeout(()=>process.exit(0), 300); };
setTimeout(end, 25000);
ws.on("open", () => ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "login", params: { login: clean(env.TELNYX_SIP_USERNAME), passwd: clean(env.TELNYX_SIP_PASSWORD), userVariables: {}, loginParams: {} } })));
ws.on("message", (m) => { const j = JSON.parse(String(m)); const p = j.params || {};
  console.log(new Date().toISOString(), "<<", j.method || ("result id=" + j.id), j.method === "telnyx_rtc.invite" ? JSON.stringify({ caller: p.caller_id_number, callee: p.callee_id_number, dest: p.destination_number, telnyx_call_control_id: p.telnyx_call_control_id }) : JSON.stringify(j.result||{}).slice(0,120));
  if (j.method === "telnyx_rtc.invite") { setTimeout(end, 1500); }
  if (j.id && j.method) ws.send(JSON.stringify({ jsonrpc: "2.0", id: j.id, result: { method: j.method } }));
});
JS
node /root/otodial-ops/verto-listen.mjs &
sleep 4
python3 -c "
import sys; sys.path.insert(0,'/root/otodial-ops'); from tx import tx
s,d=tx('POST','/v2/credential_connections/2879954700558402724/actions/check_registration_status'); print('regstatus', s, d.get('data',{}).get('status'), d.get('data',{}).get('last_registration'))"
U=lab-probe-$(date +%s)
docker exec freeswitch-lab fs_cli -x "bgapi originate {origination_uuid=$U,org_id=lab-test-org,user_id=lab-test-user}loopback/+18334932923/lab_outbound &park"
wait
sleep 2
docker exec freeswitch-lab fs_cli -x "uuid_kill $U" >/dev/null 2>&1
grep -a "$U\|Originate Resulted" /opt/freeswitch-lab/log/freeswitch.log | grep -a -E "Originate Resulted|Hangup" | tail -3 | cut -c1-200
