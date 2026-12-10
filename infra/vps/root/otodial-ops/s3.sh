set -u
cd /var/www/oto-dial/backend
ls -la /var/log/nginx/ | grep -i otodial
echo "=== coverage"
for f in /var/log/nginx/otodial-access.log*; do echo "$f first: $(zcat -f $f | head -1 | awk '{print $4}') last: $(zcat -f $f | tail -1 | awk '{print $4}') lines: $(zcat -f $f | wc -l)"; done
echo "=== support by file"
for f in /var/log/nginx/otodial-access.log*; do echo "$f api/support: $(zcat -f $f | grep -ac 'api/support') POST tickets: $(zcat -f $f | grep -ac 'POST /api/support/tickets') admin/support: $(zcat -f $f | grep -ac 'api/admin/support')"; done
echo "=== POST /api/support all (status)"
zcat -f /var/log/nginx/otodial-access.log* | grep -a "POST /api/support" | awk '{print $4,$7,$9}' | tail -40
echo "=== GET /api/support/tickets statuses"
zcat -f /var/log/nginx/otodial-access.log* | grep -a "/api/support" | awk '{print $9}' | sort | uniq -c
echo "=== /support page hits per day"
zcat -f /var/log/nginx/otodial-access.log* | grep -aE 'GET /support|GET /adminbobby/support' | awk '{print substr($4,2,11)}' | sort | uniq -c | tail -20
echo "=== admin support api last 10"
zcat -f /var/log/nginx/otodial-access.log* | grep -a "api/admin/support" | tail -10 | cut -c1-220
echo "=== full XSS ticket payload"
cat > s3tmp.mjs <<'JS'
import 'dotenv/config';
import mongoose from 'mongoose';
await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI);
const t = mongoose.connection.db.collection('supporttickets');
const xs = await t.find({$or:[{message:/<img|<script|onerror|javascript:/i},{subject:/<img|<script|onerror/i},{name:/<img|<script|onerror/i}]}).project({email:1,createdAt:1,status:1,user:1}).toArray();
console.log('xss-like tickets', xs.length, JSON.stringify(xs.slice(0,3)));
const emails = [...new Set(xs.map(x=>x.email))]; console.log('emails', JSON.stringify(emails));
const one = await t.findOne({message:/onerror/i}); console.log((one?.message||'').slice(0,1500));
const users = await mongoose.connection.db.collection('users').find({email:{$in:emails}}).project({email:1,status:1,createdAt:1}).toArray(); console.log('users', JSON.stringify(users));
await mongoose.disconnect();
JS
node s3tmp.mjs 2>&1 | cut -c1-2000; rm -f s3tmp.mjs
