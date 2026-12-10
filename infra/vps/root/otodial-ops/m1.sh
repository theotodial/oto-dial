set -u
B=$(cat /root/otodial-ops/LAST_TENANT_BACKUP)
cd /var/www/oto-dial/backend
cat > /root/otodial-ops/backfill.mjs <<'JS'
import { createRequire } from "module";
const require = createRequire("/var/www/oto-dial/backend/package.json");
const dotenv = require("dotenv"); const fs = require("fs");
Object.assign(process.env, dotenv.parse(fs.readFileSync("/var/www/oto-dial/backend/.env")));
const mongoose = require("mongoose");
await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI, { serverSelectionTimeoutMS: 12000 });
const svc = await import("/var/www/oto-dial/backend/src/services/userTelephonyCredentialService.js");
for (const uid of process.argv.slice(2)) {
  try { const d = await svc.ensureUserTelephonyCredential(uid); console.log("cred", uid, d.status, d.telnyxCredentialId, d.sipUsername, d.connectionId); }
  catch (e) { console.log("cred FAIL", uid, e.code, e.message, e.cause?.response?.data ? JSON.stringify(e.cause.response.data).slice(0,300) : ""); }
}
await mongoose.disconnect(); process.exit(0);
JS
node /root/otodial-ops/backfill.mjs 695fb4573925f8cf08a60ff2 2>&1 | grep -v MONGOOSE | grep -v trace-warnings
python3 - "$B" <<'PY'
import sys, json; sys.path.insert(0,'/root/otodial-ops'); from tx import tx
B=sys.argv[1]
s,d=tx('GET','/v2/phone_numbers?filter[phone_number]=%2B18334932923'); n=d['data'][0]
moves=B+'/did-moves.json'
try: rec=json.load(open(moves))
except Exception: rec=[]
if n['connection_id']!='2862455648522602235':
    rec.append({'id':n['id'],'phone_number':n['phone_number'],'previous_connection_id':n['connection_id'],'previous_messaging_profile_id':n.get('messaging_profile_id')})
    json.dump(rec,open(moves,'w'),indent=1)
    s,d=tx('PATCH','/v2/phone_numbers/'+n['id'],{'connection_id':'2862455648522602235'})
    print('moved', s, d.get('data',{}).get('connection_id'), d.get('data',{}).get('messaging_profile_id'))
else: print('already on CC app')
s,d=tx('GET','/v2/phone_numbers?filter[phone_number]=%2B18334932923'); n=d['data'][0]; print('now', n['phone_number'], n['connection_id'], n.get('connection_name'), n.get('messaging_profile_id'))
PY
echo "--- token logs since deploy"; grep -a -E "WebRTC token\] (per-user|ok)|per-user credential failed" /root/.pm2/logs/oto-dial-backend-out.log /root/.pm2/logs/oto-dial-backend-error.log | tail -5
