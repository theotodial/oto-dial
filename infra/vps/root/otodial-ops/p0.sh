set -u
cd /var/www/oto-dial
cat > /root/otodial-ops/bk2.mjs <<'JS'
import { createRequire } from "module";
const require = createRequire("/var/www/oto-dial/backend/package.json");
const dotenv = require("dotenv"); const mongoose = require("mongoose"); const fs = require("fs");
const env = dotenv.parse(fs.readFileSync("/var/www/oto-dial/backend/.env"));
await mongoose.connect(env.MONGODB_URI || env.MONGO_URI, { serverSelectionTimeoutMS: 12000 });
const db = mongoose.connection.db;
const subs = await db.collection("subscriptions").find({}, { projection: { userId: 1, planName: 1, planType: 1, displayUnlimited: 1, remainingCredits: 1, reservedCredits: 1, status: 1, updatedAt: 1 } }).toArray();
fs.writeFileSync(process.argv[2], JSON.stringify({ subs }, null, 1));
const unl = subs.filter(s => s.displayUnlimited || /unlimited/i.test(String(s.planType || s.planName || "")));
console.log("subscriptions", subs.length, "unlimited-like", unl.length, "active-unlimited", unl.filter(s => s.status === "active").length);
console.log("subs with remainingCredits<1.5:", subs.filter(s => Number(s.remainingCredits) < 1.5).length, "of which active:", subs.filter(s => Number(s.remainingCredits) < 1.5 && s.status === "active").length);
console.log("active inbound rows (answered/in-progress):", await db.collection("calls").countDocuments({ direction: "inbound", status: { $in: ["answered", "in-progress"] } }));
console.log("active outbound rows:", await db.collection("calls").countDocuments({ direction: "outbound", status: { $in: ["answered", "in-progress"] } }));
console.log("ledger rows total:", await db.collection("creditledgers").estimatedDocumentCount());
await mongoose.disconnect();
JS
(cd backend && timeout 60 node /root/otodial-ops/bk2.mjs /tmp/p0-subs.json 2>&1 | grep -v MONGOOSE | grep -v trace-warn); rm -f /tmp/p0-subs.json
git log --oneline -1; git branch --show-current; timeout 10 pm2 jlist | python3 -c 'import sys,json;p=[p for p in json.load(sys.stdin) if p["name"]=="oto-dial-backend"][0];print(p["pm2_env"]["status"],p["pm2_env"]["restart_time"])'
