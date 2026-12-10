#!/usr/bin/env bash
# Dialer redesign + audit fixes (pt53u). Run on the VPS as root.
# tenant-isolation fast-forward only (never main, never force). Backs up dist + git HEAD first,
# writes rb-dialer-redesign.sh, swaps dist atomically, reloads backend (route fixes), verifies, auto-rolls back.
set -euo pipefail
ROOT=/var/www/oto-dial; FE="$ROOT/frontend"; OPS=/root/otodial-ops; URL=https://otodial.com
TS=$(date +%Y%m%d-%H%M%S); B="$OPS/predeploy-dialer-$TS"
EXPECT="37885d8f6bc8253489c4890cd05c07f4c185f584"
JS=assets/index-DJ7V9M7O.js; CSS=assets/index-AkMlUC9v.css
mkdir -p "$B"; chmod 700 "$B"; umask 022
cd "$ROOT"
[[ "$(git branch --show-current)" == "tenant-isolation" ]] || { echo "ERROR: not on tenant-isolation" >&2; exit 1; }
git rev-parse HEAD > "$B/git-head.txt"; git status --porcelain > "$B/git-status.txt" || true
echo "backup=$B HEAD=$(git rev-parse --short HEAD)"
[[ -d "$FE/dist" ]] || { echo "ERROR: no $FE/dist" >&2; exit 1; }
cp -a "$FE/dist" "$FE/dist-bak-dialer-$TS"; echo "$FE/dist-bak-dialer-$TS" > "$B/frontend-prev-dir.txt"
cp -a backend/src/routes/callRoutes.js "$B/callRoutes.js.bak"; cp -a backend/src/routes/contactRoutes.js "$B/contactRoutes.js.bak"

cat > "$OPS/rb-dialer-redesign.sh" <<RB
#!/usr/bin/env bash
# Rollback for the dialer redesign: restores previous dist + git HEAD, reloads backend.
set -euo pipefail
cd $ROOT
PREV=\$(cat $B/frontend-prev-dir.txt)
if [[ -d "\$PREV" ]]; then
  [[ -d frontend/dist ]] && mv frontend/dist "frontend/dist-rolledback-\$(date +%s)"
  cp -a "\$PREV" frontend/dist; chmod -R u=rwX,go=rX frontend/dist
  echo "restored \$PREV -> frontend/dist"
fi
git reset --hard "\$(head -1 $B/git-head.txt)"; echo "git HEAD=\$(git rev-parse --short HEAD)"
pm2 reload oto-dial-backend --update-env >/dev/null 2>&1 || pm2 restart oto-dial-backend --update-env >/dev/null 2>&1 || true
sleep 6
curl -s -o /dev/null -w "site=%{http_code} " -m 8 $URL/; curl -s -o /dev/null -w "health=%{http_code}\n" -m 8 $URL/api/health
RB
chmod 700 "$OPS/rb-dialer-redesign.sh"
echo "rollback script: $OPS/rb-dialer-redesign.sh"
rb() { echo "$1 — rolling back" >&2; bash "$OPS/rb-dialer-redesign.sh"; exit 1; }

git fetch --quiet "$OPS/dialer-redesign.bundle" tenant-isolation
git merge --ff-only FETCH_HEAD
NOW=$(git rev-parse HEAD); echo "git now $(git log -1 --oneline)"
[[ "$NOW" == "$EXPECT" ]] || { echo "ERROR: HEAD $NOW != $EXPECT" >&2; git reset --hard "$(head -1 $B/git-head.txt)"; exit 1; }

set +e; git push origin tenant-isolation > "$B/git-push.out" 2>&1; echo "git push rc=$?"; tail -5 "$B/git-push.out"; set -e

rm -rf "$FE/dist-next"; mkdir -p "$FE/dist-next"
tar -xzf "$OPS/dist-dialer-redesign.tgz" -C "$FE/dist-next" --strip-components=1
# Large static face-api models are excluded from the tarball; carry them over from the live dist.
if [[ ! -d "$FE/dist-next/face-api-model" && -d "$FE/dist/face-api-model" ]]; then cp -a "$FE/dist/face-api-model" "$FE/dist-next/face-api-model"; fi
chmod -R u=rwX,go=rX "$FE/dist-next"
grep -q "$JS" "$FE/dist-next/index.html" && grep -q "$CSS" "$FE/dist-next/index.html" || rb "ERROR: staged dist lacks expected assets"
su -s /bin/sh www-data -c "test -r $FE/dist-next/index.html" && su -s /bin/sh www-data -c "test -r $FE/dist-next/$JS" || rb "ERROR: www-data cannot read dist-next"
mv "$FE/dist" "$FE/dist-prev-$TS"; mv "$FE/dist-next" "$FE/dist"; chmod -R u=rwX,go=rX "$FE/dist"
echo "swapped dist (prev=$FE/dist-prev-$TS bak=$FE/dist-bak-dialer-$TS)"; ls -ld "$FE/dist" "$FE/dist/index.html"

pm2 reload oto-dial-backend --update-env >/dev/null 2>&1 || pm2 restart oto-dial-backend --update-env >/dev/null 2>&1 || true
OK=0; h=000; for i in $(seq 1 20); do sleep 3; h=$(curl -s -o /dev/null -w '%{http_code}' -m 8 "$URL/api/health" || true); [[ "$h" == "200" ]] && { OK=1; break; }; done
pm2 list 2>/dev/null | grep -E "oto-dial-backend" || true
echo "api health via site=$h"
[[ "$OK" == 1 ]] || rb "ERROR: backend unhealthy"

SITE=$(curl -s -o /tmp/otodial-home.html -w '%{http_code}' -m 15 -H 'Cache-Control: no-cache' "$URL/"); echo "site=$SITE"
[[ "$SITE" == "200" ]] || rb "ERROR: site $SITE"
grep -q "$JS" /tmp/otodial-home.html && grep -q "$CSS" /tmp/otodial-home.html || rb "ERROR: live HTML lacks new assets"
J=$(curl -s -o /dev/null -w '%{http_code}' -m 15 "$URL/$JS"); C=$(curl -s -o /dev/null -w '%{http_code}' -m 15 "$URL/$CSS"); R=$(curl -s -o /dev/null -w '%{http_code}' -m 15 "$URL/recents"); echo "js=$J css=$C recents=$R"
[[ "$J" == 200 && "$C" == 200 && "$R" == 200 ]] || rb "ERROR: asset/route check failed"
grep -q "otodial.callerId" "$FE/dist/$JS" && echo "new dialer code present in bundle" || echo "WARN: marker not found in bundle"
grep -c "/import" backend/src/routes/contactRoutes.js | sed 's/^/import-route-lines=/'
echo "DEPLOY OK ts=$TS head=$(git rev-parse --short HEAD)"
echo "rollback: bash $OPS/rb-dialer-redesign.sh"; echo "backup: $FE/dist-bak-dialer-$TS  meta: $B"
