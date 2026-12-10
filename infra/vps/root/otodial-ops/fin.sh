set -u
cd /var/www/oto-dial
timeout 40 git fetch -q origin tenant-isolation; echo "origin $(git rev-parse --short origin/tenant-isolation) head $(git rev-parse --short HEAD)"
if git merge-base --is-ancestor origin/tenant-isolation HEAD; then GIT_TERMINAL_PROMPT=0 timeout 60 git push origin HEAD:refs/heads/tenant-isolation 2>&1 | tail -1; else echo "origin moved: NOT pushing"; fi
cd backend; cat > fin.mjs <<'JS'
import 'dotenv/config'; import mongoose from 'mongoose';
await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI); const db=mongoose.connection.db;
const r = await db.collection('adminnotifications').deleteMany({ message:/example\.invalid/ }); console.log('probe notifications deleted', r.deletedCount);
console.log('probe tickets/users left', await db.collection('supporttickets').countDocuments({email:/example\.invalid/}), await db.collection('users').countDocuments({email:/example\.invalid/}), 'unread support notifs', await db.collection('adminnotifications').countDocuments({type:'support',isRead:false}));
const t = db.collection('supporttickets');
const real = await t.find({email:{$not:/protonmail\.com$/}, status:{$in:['open','in_progress']}}).sort({createdAt:-1}).project({email:1,subject:1,status:1,createdAt:1,replies:1}).toArray();
console.log('real actionable', real.length); for (const x of real.slice(0,12)) console.log(x.createdAt.toISOString().slice(0,10), x.status, x.subject, (x.email||'').replace(/(.{2}).*@/,'$1***@'), 'replies', (x.replies||[]).length);
console.log('attacker-email tickets', await t.countDocuments({email:/protonmail\.com$/}), 'of which open', await t.countDocuments({email:/protonmail\.com$/,status:'open'}));
await mongoose.disconnect();
JS
node fin.mjs 2>&1 | grep -v -E "MONGOOSE|trace-warn|^\[mongo\]"; rm -f fin.mjs
