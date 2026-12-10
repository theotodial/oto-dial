set -e
cd /var/www/oto-dial/backend
getenv(){ node -e 'const d=require("dotenv").parse(require("fs").readFileSync(".env"));process.stdout.write(d[process.argv[1]]||"")' "$1"; }
export MONGODB_URI="$(getenv MONGODB_URI)"
export TELNYX_API_KEY="$(getenv TELNYX_API_KEY)"
TS=$(date +%Y%m%d-%H%M%S)
B=/root/otodial-backup-numbers-$TS
mkdir -p $B
mongoexport --uri="$MONGODB_URI" --collection=phonenumbers --out=$B/phonenumbers.json 2>&1 | tail -2
mongoexport --uri="$MONGODB_URI" --collection=users --fields=_id,email,messagingProfileId --out=$B/users-min.json 2>&1 | tail -1
wc -l $B/*.json
echo $B > /root/otodial-ops/last-numbers-backup
cat > /root/otodial-ops/nr2.mjs <<'JS'
import mongoose from "/var/www/oto-dial/backend/node_modules/mongoose/index.js";
await mongoose.connect(process.env.MONGODB_URI);
const col = mongoose.connection.db.collection("phonenumbers");
const users = mongoose.connection.db.collection("users");
const key = process.env.TELNYX_API_KEY;
const tel = new Map(); let page = 1, total = 1;
while (page <= total && page < 50) {
  const r = await fetch(`https://api.telnyx.com/v2/phone_numbers?page%5Bnumber%5D=${page}&page%5Bsize%5D=250`, { headers: { Authorization: `Bearer ${key}` } });
  if (!r.ok) { console.log("TELNYX_ERR", r.status, await r.text()); process.exit(2); }
  const j = await r.json();
  total = j.meta?.total_pages || 1;
  for (const n of j.data || []) tel.set(n.phone_number, { id: n.id, status: n.status, conn: n.connection_id });
  page++;
}
console.log("telnyx numbers:", tel.size, [...tel.entries()].map(([k,v])=>k+":"+v.status).join(" "));
const rows = await col.find({}).toArray();
const by = {}; for (const r of rows) by[r.status] = (by[r.status]||0)+1;
console.log("db total", rows.length, JSON.stringify(by), "isActive true:", rows.filter(r=>r.isActive).length);
const active = rows.filter(r => r.status === "active" || r.isActive === true);
const missing = active.filter(r => !tel.has(r.phoneNumber));
console.log("active in db:", active.length, "missing on telnyx:", missing.length);
for (const m of missing) {
  const u = await users.findOne({ _id: m.userId }, { projection: { email: 1 } });
  console.log("MISSING", m.phoneNumber, String(m._id), String(m.userId), u?.email || "(no user)", m.status, m.isActive, m.purchaseDate?.toISOString?.().slice(0,10), "monthlyCost", m.monthlyCost);
}
const present = active.filter(r => tel.has(r.phoneNumber));
for (const p of present) console.log("PRESENT", p.phoneNumber, String(p.userId), p.status, p.isActive);
const dbSet = new Set(rows.map(r=>r.phoneNumber));
for (const k of tel.keys()) if (!dbSet.has(k)) console.log("TELNYX_ONLY", k);
// users' other references
const refUsers = await users.find({ $or:[{phoneNumber:{$exists:true}},{assignedNumber:{$exists:true}},{telnyxNumber:{$exists:true}}] }, {projection:{email:1,phoneNumber:1,assignedNumber:1,telnyxNumber:1}}).limit(5).toArray();
console.log("user refs sample", JSON.stringify(refUsers));
const subs = mongoose.connection.db.collection("subscriptions");
const one = await subs.findOne({}, { projection: { numbers:1, limits:1, status:1 } });
console.log("sub sample keys", Object.keys(one||{}), JSON.stringify(one?.numbers)?.slice(0,200));
await mongoose.disconnect();
JS
node /root/otodial-ops/nr2.mjs
echo; echo "--- active calls"; mongosh "$MONGODB_URI" --quiet --eval 'db.calls.countDocuments({status:{$in:["initiated","ringing","answered","in-progress","active","connecting","dialing","ringing_destination"]}, createdAt:{$gt:new Date(Date.now()-3600*1000)}})' 2>&1 | tail -2
pm2 logs oto-dial-backend --nostream --lines 400 2>/dev/null | grep -aiE "listening|ready|agents|shutdown|startup" | tail -5
