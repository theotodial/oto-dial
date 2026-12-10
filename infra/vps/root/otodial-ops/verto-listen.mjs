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
