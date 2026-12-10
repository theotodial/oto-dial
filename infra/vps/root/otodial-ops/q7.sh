BO=/root/.pm2/logs/oto-dial-backend-out.log; BE=/root/.pm2/logs/oto-dial-backend-error.log
grep -a -n -E "CALL RECORD CREATE FAILED|INBOUND\] Duplicate|Call validation|ValidationError|E11000" $BO $BE | tail -6 | cut -c1-300
head -1 /opt/freeswitch-lab/log/cdr-csv/Master.csv 2>/dev/null | cut -c1-400; grep -o 'template name="[^"]*"' /opt/freeswitch-lab/conf/autoload_configs/cdr_csv.conf.xml; grep -A2 'name="otodial' /opt/freeswitch-lab/conf/autoload_configs/cdr_csv.conf.xml | cut -c1-500
cat > /root/otodial-ops/q7.mjs <<'JS'
import { createRequire } from "module";
const require = createRequire("/var/www/oto-dial/backend/package.json");
const dotenv = require("dotenv"); const mongoose = require("mongoose"); const fs = require("fs");
const env = dotenv.parse(fs.readFileSync("/var/www/oto-dial/backend/.env"));
await mongoose.connect(env.MONGODB_URI || env.MONGO_URI, { serverSelectionTimeoutMS: 12000 });
const db = mongoose.connection.db;
const rows = await db.collection("calls").find({ $or: [{ toNumber: "+18334932923" }, { phoneNumber: "+12068646336" }, { fromNumber: "+12068646336" }] }).sort({ _id: -1 }).limit(6).toArray();
for (const r of rows) console.log(JSON.stringify({ id: r._id, user: r.user, dir: r.direction, status: r.status, from: r.fromNumber, to: r.toNumber, phone: r.phoneNumber, src: r.source, fail: r.failReason, hc: r.hangupCause, created: r.createdAt, ccid: String(r.telnyxCallControlId||"").slice(0,20), deleted: r.deleted ?? r.isDeleted, hidden: r.hiddenFromRecents }));
const schema = Object.keys((await db.collection("calls").findOne({ direction: "inbound", user: { $ne: null } }, { sort: { _id: -1 } })) || {}); console.log("sample inbound keys", schema.join(","));
await mongoose.disconnect();
JS
node /root/otodial-ops/q7.mjs 2>&1 | grep -v MONGOOSE | grep -v trace-warn
