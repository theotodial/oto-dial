set -u
cd /var/www/oto-dial
git fetch -q /root/otodial-ops/numsync2.bundle fs-permanent:numsync2 2>&1 | tail -2
git merge --ff-only numsync2 2>&1 | tail -2
git log --oneline -3; git diff --name-only bfd4254 HEAD
(cd backend && node --check src/services/telnyxNumberSyncService.js && echo SYNTAX_OK)
echo "=== dry-run force"; NR_FORCE=1 node /root/otodial-ops/nr_run.mjs 2>&1 | grep -aE "LOG|RESULT|Error" | cut -c1-6000
