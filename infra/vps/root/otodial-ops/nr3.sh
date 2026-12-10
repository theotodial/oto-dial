set -u
cd /var/www/oto-dial
TS=$(date +%Y%m%d-%H%M%S); B=/root/otodial-predeploy-numbers-$TS; mkdir -p $B; chmod 700 $B
cp -a backend/.env $B/backend.env
OLD=$(git rev-parse HEAD); echo $OLD > $B/git-head.txt; git branch --show-current >> $B/git-head.txt
echo "$B" > /root/otodial-ops/LAST_NUM_BACKUP; echo "backup=$B old=$OLD"
git status --short | grep -v '^??' | head
git fetch -q /root/otodial-ops/numsync.bundle fs-permanent:numsync 2>&1 | tail -2
git merge --ff-only numsync 2>&1 | tail -2
NEW=$(git rev-parse HEAD); echo "new=$NEW"
git diff --name-only $OLD $NEW > $B/changed-files.txt; cat $B/changed-files.txt
cat > $B/rollback.sh <<RB
#!/bin/bash
# Roll back the number-sync deploy: restore the changed files from $OLD, drop the new ones, reload backend.
cd /var/www/oto-dial
while read f; do
  if git cat-file -e $OLD:\$f 2>/dev/null; then git checkout $OLD -- "\$f"; else rm -f "\$f"; fi
done < $B/changed-files.txt
git reset -q --soft $OLD
cd backend && node --check index.js && pm2 reload oto-dial-backend --update-env
echo rolled-back-to $OLD
RB
chmod +x $B/rollback.sh
cd backend
node --check index.js && node --check src/services/telnyxNumberSyncService.js && echo SYNTAX_OK
cat > /root/otodial-ops/nr_run.mjs <<'JS'
import dotenv from "/var/www/oto-dial/backend/node_modules/dotenv/lib/main.js";
dotenv.config({ path: "/var/www/oto-dial/backend/.env" });
import mongoose from "/var/www/oto-dial/backend/node_modules/mongoose/index.js";
const { reconcileNumbersWithTelnyx } = await import("/var/www/oto-dial/backend/src/services/telnyxNumberSyncService.js");
await mongoose.connect(process.env.MONGODB_URI);
const dryRun = process.env.NR_APPLY !== "1";
const r = await reconcileNumbersWithTelnyx({ dryRun, force: process.env.NR_FORCE === "1", log: (s, e, d) => console.log("LOG", s, e, JSON.stringify(d)) });
console.log("RESULT dryRun=" + dryRun, JSON.stringify({ ...r, released: r.released?.length, releasedList: r.released }));
await mongoose.disconnect(); process.exit(0);
JS
echo "=== dry-run (no mass-cap override)"; node /root/otodial-ops/nr_run.mjs 2>&1 | grep -aE "LOG|RESULT|Error" | cut -c1-400
echo "=== dry-run force"; NR_FORCE=1 node /root/otodial-ops/nr_run.mjs 2>&1 | grep -aE "LOG|RESULT|Error" | cut -c1-3000
