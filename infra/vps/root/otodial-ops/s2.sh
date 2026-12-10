set -u
cd /var/www/oto-dial/backend
echo "=== nginx conf (site)"; nginx -T 2>/dev/null | grep -nE "server_name|access_log|proxy_cache|expires|add_header Cache|location|proxy_pass|limit_req|error_page" | head -70
echo "=== log coverage"
for f in /var/log/nginx/access.log*; do echo "$f first: $(zcat -f $f | head -1 | awk '{print $4}') last: $(zcat -f $f | tail -1 | awk '{print $4}') lines: $(zcat -f $f | wc -l)"; done
echo "=== support-related requests by file"
for f in /var/log/nginx/access.log*; do echo "$f api/support: $(zcat -f $f | grep -ac 'api/support') admin/support: $(zcat -f $f | grep -ac 'api/admin/support') /support page: $(zcat -f $f | grep -a -c ' /support')  adminbobby/support: $(zcat -f $f | grep -ac 'adminbobby/support')"; done
echo "=== sample support lines"
zcat -f /var/log/nginx/access.log* | grep -aE "api/support|api/admin/support|/support" | tail -12 | cut -c1-300
echo "=== top paths today"
zcat -f /var/log/nginx/access.log | awk '{print $7}' | sed 's/?.*//;s/[0-9a-f]\{24\}/ID/g' | sort | uniq -c | sort -rn | head -15
echo "=== pm2 logs support"
for f in /root/.pm2/logs/oto-dial-backend-out.log /root/.pm2/logs/oto-dial-backend-error.log; do ls -la $f; grep -a -iE "support ticket|Create ticket error|Admin support error|api/support|api/admin/support" $f | tail -15 | cut -c1-300; done
ls /root/.pm2/logs | head -20
echo "=== headers admin support"
curl -s -D- -o /dev/null -m 8 https://otodial.com/api/admin/support | head -20
curl -s -D- -o /dev/null -m 8 https://otodial.com/adminbobby/support | head -20
curl -s -D- -o /dev/null -m 8 https://otodial.com/support | head -12
cat > s2tmp.mjs <<'JS'
import 'dotenv/config';
import mongoose from 'mongoose';
await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
const db = mongoose.connection.db;
const u = db.collection('users');
console.log('users total', await u.countDocuments());
console.log('signups per day PKT', JSON.stringify(await u.aggregate([{$match:{createdAt:{$gte:new Date(Date.now()-45*864e5)}}},{$group:{_id:{$dateToString:{format:'%Y-%m-%d',date:'$createdAt',timezone:'Asia/Karachi'}},n:{$sum:1}}},{$sort:{_id:-1}}]).toArray()));
const an = db.collection('adminnotifications');
console.log('notif types', JSON.stringify(await an.aggregate([{$group:{_id:'$type',n:{$sum:1},last:{$max:'$createdAt'}}}]).toArray()));
const t = db.collection('supporttickets');
console.log('ticket status', JSON.stringify(await t.aggregate([{$group:{_id:'$status',n:{$sum:1}}}]).toArray()));
console.log('Sep13 burst sample', JSON.stringify(await t.find({createdAt:{$gte:new Date('2026-09-13T08:00:00Z'),$lt:new Date('2026-09-13T08:10:00Z')}}).project({email:1,message:1,subject:1}).limit(2).toArray()).slice(0,600));
console.log('indexes', JSON.stringify(await t.indexes()));
const dis = await db.collection('users').find({email:/ooyycallcenter/i}).project({email:1,createdAt:1}).toArray(); console.log(JSON.stringify(dis));
await mongoose.disconnect();
JS
node s2tmp.mjs 2>&1 | cut -c1-1800; rm -f s2tmp.mjs
