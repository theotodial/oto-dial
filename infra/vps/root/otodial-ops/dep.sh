set -u
cd /var/www/oto-dial
TS=$(date +%Y%m%d-%H%M%S); B=/root/otodial-predeploy-supfix-$TS; mkdir -p $B; chmod 700 $B
git rev-parse HEAD > $B/git-head.txt; cp -a backend/.env $B/backend.env
echo "backup=$B  HEAD=$(git rev-parse --short HEAD) branch=$(git branch --show-current) dirty=$(git status --porcelain | grep -v '^??' | wc -l)"
git fetch -q /root/otodial-ops/supfix.bundle HEAD && git merge --ff-only FETCH_HEAD 2>&1 | tail -1; git log --oneline -1 | cut -c1-100
git diff --name-only HEAD~1 HEAD
(cd backend && node --check src/routes/admin/adminSupport.js) || { echo SYNTAX FAIL; git reset -q --hard $(cat $B/git-head.txt); exit 1; }
cat > /root/otodial-ops/rb-pt40u.sh <<RB
cd /var/www/oto-dial
git reset -q --hard \$(head -1 $B/git-head.txt)
P=\$(cat $B/frontend-prev-dir.txt 2>/dev/null); if [ -n "\$P" ] && [ -d "\$P" ]; then mv frontend/dist frontend/dist-rolledback-\$(date +%s); mv "\$P" frontend/dist; fi
pm2 reload oto-dial-backend --update-env; git log --oneline -1
RB
echo "=== frontend build (atomic, readable perms)"
cd frontend; rm -rf dist-next
if timeout 450 npx vite build --outDir dist-next --emptyOutDir > /root/otodial-ops/fe-build-pt40u.log 2>&1 && grep -rlq "Updated " dist-next/assets/ ; then
  chmod -R u=rwX,go=rX dist-next
  if sudo -n -u www-data test -r dist-next/index.html 2>/dev/null || su -s /bin/sh www-data -c 'test -r dist-next/index.html'; then
    FTS=$(date +%Y%m%d-%H%M%S); mv dist dist-prev-$FTS && mv dist-next dist && echo "swapped (prev=dist-prev-$FTS)"; echo "/var/www/oto-dial/frontend/dist-prev-$FTS" > $B/frontend-prev-dir.txt
  else echo "www-data cannot read new build; NOT swapped"; fi
else echo "BUILD FAILED; old dist kept"; tail -5 /root/otodial-ops/fe-build-pt40u.log; fi
cd ..
ls -ld frontend/dist frontend/dist/index.html; echo "site $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/) admin $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/adminbobby/support) api $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health)"
echo "=== backend reload only when no live FS calls"
C=1; for i in $(seq 1 12); do C=$(docker exec freeswitch-lab fs_cli -x "show channels count" 2>/dev/null | grep -o '^[0-9]*' | head -1); [ "${C:-1}" = 0 ] && break; sleep 5; done; echo "fs channels=${C:-?}"
if [ "${C:-1}" = 0 ]; then pm2 reload oto-dial-backend --update-env >/dev/null 2>&1; sleep 25; for i in 1 2 3; do echo "health $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health)"; sleep 3; done; pm2 jlist | python3 -c 'import sys,json;[print(p["name"],p["pm2_env"]["status"],"restarts",p["pm2_env"]["restart_time"]) for p in json.load(sys.stdin) if p["name"]=="oto-dial-backend"]'; echo RELOADED > $B/backend-reloaded; else echo "LIVE CALL PRESENT - backend reload deferred (header-only change, frontend already live)"; fi
echo "=== leftover probe notifications"; 
cd backend; cat > lo.mjs <<'JS'
import 'dotenv/config'; import mongoose from 'mongoose';
await mongoose.connect(process.env.MONGODB_URI || process.env.MONGO_URI); const db=mongoose.connection.db;
const r = await db.collection('adminnotifications').find({ $or:[{message:/example\.invalid/},{'data.userEmail':/example\.invalid/}] }).project({_id:1,message:1}).toArray(); console.log('found', JSON.stringify(r));
if (r.length) console.log('deleted', (await db.collection('adminnotifications').deleteMany({_id:{$in:r.map(x=>x._id)}})).deletedCount);
console.log('tickets total', await db.collection('supporttickets').countDocuments(), 'probe tickets left', await db.collection('supporttickets').countDocuments({email:/example\.invalid/}), 'probe users left', await db.collection('users').countDocuments({email:/example\.invalid/}));
await mongoose.disconnect();
JS
node lo.mjs 2>&1 | grep -v -E "MONGOOSE|trace-warn|^\[mongo\]"; rm -f lo.mjs
