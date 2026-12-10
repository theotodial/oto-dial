#!/usr/bin/env bash
set -euo pipefail
cd /var/www/oto-dial
PREV=$(cat /root/otodial-ops/predeploy-incall-keypad-20261206-125641/frontend-prev-dir.txt)
if [[ -d "$PREV" ]]; then
  TS=$(date +%s)
  if [[ -d frontend/dist ]]; then mv frontend/dist "frontend/dist-rolledback-$TS"; fi
  cp -a "$PREV" frontend/dist
  chmod -R u=rwX,go=rX frontend/dist
  echo "restored $PREV -> frontend/dist"
fi
if [[ -f /root/otodial-ops/predeploy-incall-keypad-20261206-125641/git-head.txt ]]; then
  git reset --hard "$(head -1 /root/otodial-ops/predeploy-incall-keypad-20261206-125641/git-head.txt)"
  echo "git HEAD=$(git rev-parse --short HEAD)"
fi
curl -s -o /dev/null -w "site=%{http_code}\n" -m 8 https://otodial.com/
