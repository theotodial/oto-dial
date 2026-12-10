# Frontend-only fix deploy: JsSIP Via transport WS. Idempotent.
set -u
cd /var/www/oto-dial
B=$(cat /root/otodial-ops/LAST_FS_BACKUP); echo "pre-fix HEAD $(git rev-parse --short HEAD)" | tee -a $B/notes.txt
git fetch -q /root/otodial-ops/fsfix2.bundle fs-permanent:fs-permanent 2>&1 | tail -2
git merge --ff-only fs-permanent 2>&1 | tail -1; git log --oneline -1 | cut -c1-90
grep -c "max-bundle.*Chrome rejects" frontend/src/context/FsCallContext.jsx
cd frontend; rm -rf dist-next
if timeout 450 npx vite build --outDir dist-next --emptyOutDir > /root/otodial-ops/fe-build-fsfix2.log 2>&1 && grep -lq "via_transport" dist-next/assets/*.js; then
  FTS=$(date +%Y%m%d-%H%M%S); mv dist dist-prev-$FTS && mv dist-next dist && echo "frontend swapped (prev=dist-prev-$FTS)"
else echo "FRONTEND BUILD FAILED/NO MARKER"; tail -5 /root/otodial-ops/fe-build-fsfix2.log; fi
cd ..; echo "index $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/) health $(curl -s -o /dev/null -w '%{http_code}' -m 8 https://otodial.com/api/health)"
timeout 40 git fetch -q origin tenant-isolation; echo "origin $(git rev-parse --short origin/tenant-isolation)"
if git merge-base --is-ancestor origin/tenant-isolation HEAD; then GIT_TERMINAL_PROMPT=0 timeout 60 git push origin HEAD:refs/heads/tenant-isolation 2>&1 | tail -1; else echo "origin moved: NOT pushing"; git log --oneline HEAD..origin/tenant-isolation | head; fi
