set -u
cd /var/www/oto-dial/backend
echo "now $(date) ; git:"; (cd /var/www/oto-dial && git log --oneline | head -3; git status --short | head -5)
cat > /tmp/s1.mjs <<'JS'
import 'dotenv/config';
import mongoose from 'mongoose';
await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
const db = mongoose.connection.db;
const colls = (await db.listCollections().toArray()).map(c=>c.name).filter(n=>/support|ticket|contact|notif|chat/i.test(n));
console.log('collections', colls);
for (const n of colls) {
  const c = db.collection(n);
  const cnt = await c.countDocuments();
  const last = await c.find({}).sort({createdAt:-1}).limit(3).project({createdAt:1,status:1,email:1,subject:1,type:1,title:1}).toArray();
  console.log(n, cnt, JSON.stringify(last));
}
const t = db.collection('supporttickets');
const pipe = [{$group:{_id:{$dateToString:{format:'%Y-%m-%d',date:'$createdAt',timezone:'Asia/Karachi'}},n:{$sum:1}}},{$sort:{_id:-1}},{$limit:30}];
console.log('per-day PKT', JSON.stringify(await t.aggregate(pipe).toArray()));
console.log('recent', JSON.stringify(await t.find({}).sort({createdAt:-1}).limit(8).project({createdAt:1,updatedAt:1,status:1,email:1,subject:1,user:1,'replies.createdAt':1}).toArray()));
console.log('recent by updatedAt', JSON.stringify(await t.find({}).sort({updatedAt:-1}).limit(3).project({createdAt:1,updatedAt:1,status:1,email:1}).toArray()));
await mongoose.disconnect();
JS
cp /tmp/s1.mjs ./s1tmp.mjs; node s1tmp.mjs 2>&1 | cut -c1-2500; rm -f s1tmp.mjs
echo "=== nginx support requests"
for f in /var/log/nginx/access.log /var/log/nginx/access.log.1; do [ -f $f ] && echo "$f $(head -1 $f | awk '{print $4}') .. $(tail -1 $f | awk '{print $4}')"; done
ls /var/log/nginx | head -20
zcat -f /var/log/nginx/access.log* 2>/dev/null | grep -a "/api/support" | awk '{print $6,$7,$9}' | sed 's/[0-9a-f]\{24\}/ID/g;s/?.*//' | sort | uniq -c | sort -rn | head -30
echo "=== POST tickets"
zcat -f /var/log/nginx/access.log* 2>/dev/null | grep -a "POST /api/support" | tail -30 | cut -c1-260
echo "=== adminbobby support / admin support api"
zcat -f /var/log/nginx/access.log* 2>/dev/null | grep -a "api/admin/support" | tail -15 | cut -c1-260
