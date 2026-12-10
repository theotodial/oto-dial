set -u
TS=$(date +%Y%m%d-%H%M%S); B=/root/otodial-predeploy-tenant-$TS; mkdir -p $B; chmod 700 $B
echo "backup=$B"; echo $B > /root/otodial-ops/LAST_TENANT_BACKUP
cd /var/www/oto-dial
git rev-parse HEAD > $B/git-head.txt; git branch --show-current >> $B/git-head.txt
cp -a backend/.env $B/backend.env; cp -a frontend/.env $B/frontend.env 2>/dev/null
tar --exclude='node_modules' --exclude='backend/test-results' -czf $B/app-dir.tgz -C /var/www oto-dial 2>/dev/null; ls -la $B/app-dir.tgz
pm2 save --force >/dev/null 2>&1; cp -a /root/.pm2/dump.pm2 $B/pm2-dump.pm2
cat > /root/otodial-ops/dbexport.mjs <<'JS'
import { createRequire } from "module";
const require = createRequire("/var/www/oto-dial/backend/package.json");
const dotenv = require("dotenv"); const mongoose = require("mongoose"); const fs = require("fs");
const env = dotenv.parse(fs.readFileSync("/var/www/oto-dial/backend/.env"));
await mongoose.connect(env.MONGODB_URI || env.MONGO_URI, { serverSelectionTimeoutMS: 12000 });
const db = mongoose.connection.db; const out = process.argv[2];
const pn = await db.collection("phonenumbers").find({}).toArray();
fs.writeFileSync(out + "/db-phonenumbers.json", JSON.stringify(pn, null, 1));
fs.writeFileSync(out + "/db-usertelephonycredentials.json", JSON.stringify(await db.collection("usertelephonycredentials").find({}).toArray(), null, 1));
const ids = [...new Set(pn.map(p => String(p.userId)))].filter(Boolean).map(i => new mongoose.Types.ObjectId(i));
fs.writeFileSync(out + "/db-users-owning-numbers.json", JSON.stringify(await db.collection("users").find({ _id: { $in: ids } }, { projection: { email: 1, status: 1, role: 1, mode: 1 } }).toArray(), null, 1));
console.log("db export: phonenumbers", pn.length, "users", ids.length, "creds", await db.collection("usertelephonycredentials").countDocuments());
await mongoose.disconnect();
JS
node /root/otodial-ops/dbexport.mjs $B
python3 - "$B" <<'PY'
import sys, json; sys.path.insert(0,'/root/otodial-ops'); from tx import tx
B=sys.argv[1]; nums=[]; page=1
while True:
    s,d=tx('GET',f'/v2/phone_numbers?page[size]=250&page[number]={page}')
    nums+= d.get('data',[])
    if page >= (d.get('meta',{}).get('total_pages') or 1): break
    page+=1
rows=[{k:n.get(k) for k in ['id','phone_number','connection_id','connection_name','messaging_profile_id','messaging_profile_name','status']} for n in nums]
json.dump(rows, open(B+'/telnyx-numbers.json','w'), indent=1)
from collections import Counter
print('telnyx numbers', len(rows), Counter((r['connection_id'],r['connection_name']) for r in rows))
conns={}
for path,key in [('/v2/credential_connections?page[size]=100','cred'),('/v2/call_control_applications?page[size]=100','cc'),('/v2/ip_connections?page[size]=100','ip'),('/v2/messaging_profiles?page[size]=100','msg')]:
    s,d=tx('GET',path); conns[key]=d.get('data',[])
    for c in d.get('data',[]):
        print(key, c.get('id'), c.get('connection_name') or c.get('application_name') or c.get('name'), c.get('webhook_event_url') or c.get('webhook_url'), c.get('webhook_failover_url'), 'ovp=', (c.get('outbound') or {}).get('outbound_voice_profile_id'), 'ani=', (c.get('outbound') or {}).get('ani_override'))
json.dump(conns, open(B+'/telnyx-connections.json','w'), indent=1)
s,d=tx('GET','/v2/outbound_voice_profiles/2857454046992664455'); o=d.get('data',{})
print('ovp', o.get('name'), o.get('whitelisted_destinations'), o.get('service_plan'), o.get('daily_spend_limit'), o.get('daily_spend_limit_enabled'))
PY
chmod -R go-rwx $B; ls $B
cd frontend; ls node_modules >/dev/null 2>&1 && echo "frontend node_modules present"; grep '"build"' package.json
