#!/usr/bin/env bash
# Rollback for the dialer redesign: restores previous dist + git HEAD, reloads backend.
set -euo pipefail
cd /var/www/oto-dial
PREV=$(cat /root/otodial-ops/predeploy-dialer-20261210-163121/frontend-prev-dir.txt)
if [[ -d "$PREV" ]]; then
  [[ -d frontend/dist ]] && mv frontend/dist "frontend/dist-rolledback-$(date +%s)"
  cp -a "$PREV" frontend/dist; chmod -R u=rwX,go=rX frontend/dist
  echo "restored $PREV -> frontend/dist"
fi
git reset --hard "$(head -1 /root/otodial-ops/predeploy-dialer-20261210-163121/git-head.txt)"; echo "git HEAD=$(git rev-parse --short HEAD)"
pm2 reload oto-dial-backend --update-env >/dev/null 2>&1 || pm2 restart oto-dial-backend --update-env >/dev/null 2>&1 || true
sleep 6
curl -s -o /dev/null -w "site=%{http_code} " -m 8 https://otodial.com/; curl -s -o /dev/null -w "health=%{http_code}\n" -m 8 https://otodial.com/api/health
