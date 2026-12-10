#!/usr/bin/env bash
# Frontend-only deploy for the in-call keypad (pt44u / f4f26ca).
# Run on the VPS as root. Does NOT pull main, does NOT reload pm2/backend,
# does NOT force-push. Expects these files already in /root/otodial-ops/:
#   incall-keypad.bundle
#   dist-incall-keypad.tgz  (optional; VPS builds if missing)
set -euo pipefail

OTODIAL_ROOT="${OTODIAL_ROOT:-/var/www/oto-dial}"
OTODIAL_URL="${OTODIAL_URL:-https://otodial.com}"
OPS=/root/otodial-ops
FE="$OTODIAL_ROOT/frontend"
TS=$(date +%Y%m%d-%H%M%S)
B="$OPS/predeploy-incall-keypad-$TS"
COMMIT_EXPECT="f4f26ca612872df253aae57009e1ca1baf8909e7"
JS_ASSET="assets/index-m6kQED8C.js"
CSS_ASSET="assets/index-B5cXe6lL.css"

mkdir -p "$B"
chmod 700 "$B"
umask 022

cd "$OTODIAL_ROOT"
git rev-parse HEAD > "$B/git-head.txt"
git branch --show-current > "$B/git-branch.txt"
echo "backup=$B HEAD=$(git rev-parse --short HEAD) branch=$(git branch --show-current)"

# Keep the live dist byte-for-byte so rollback does not need a rebuild.
if [[ ! -d "$FE/dist" ]]; then
  echo "ERROR: missing $FE/dist" >&2
  exit 1
fi
cp -a "$FE/dist" "$FE/dist-bak-keypad-$TS"
echo "$FE/dist-bak-keypad-$TS" > "$B/frontend-prev-dir.txt"
echo "dist backup=$FE/dist-bak-keypad-$TS"

# Rollback script (frontend only; does not touch backend)
cat > "$OPS/rb-incall-keypad.sh" <<RB
#!/usr/bin/env bash
set -euo pipefail
cd /var/www/oto-dial
PREV=\$(cat $B/frontend-prev-dir.txt)
if [[ -d "\$PREV" ]]; then
  TS=\$(date +%s)
  if [[ -d frontend/dist ]]; then mv frontend/dist "frontend/dist-rolledback-\$TS"; fi
  cp -a "\$PREV" frontend/dist
  chmod -R u=rwX,go=rX frontend/dist
  echo "restored \$PREV -> frontend/dist"
fi
if [[ -f $B/git-head.txt ]]; then
  git reset --hard "\$(head -1 $B/git-head.txt)"
  echo "git HEAD=\$(git rev-parse --short HEAD)"
fi
curl -s -o /dev/null -w "site=%{http_code}\\n" -m 8 https://otodial.com/
RB
chmod 700 "$OPS/rb-incall-keypad.sh"

# Fast-forward tenant-isolation with the keypad commit only. Never checkout main.
branch=$(git branch --show-current)
if [[ "$branch" != "tenant-isolation" ]]; then
  echo "ERROR: VPS repo is on '$branch', expected tenant-isolation. Aborting." >&2
  exit 1
fi
git fetch --quiet "$OPS/incall-keypad.bundle" tenant-isolation
git merge --ff-only FETCH_HEAD
HEAD_NOW=$(git rev-parse HEAD)
echo "git now $HEAD_NOW $(git log -1 --oneline)"
if [[ "$HEAD_NOW" != "$COMMIT_EXPECT" ]]; then
  echo "ERROR: HEAD is $HEAD_NOW, expected $COMMIT_EXPECT" >&2
  exit 1
fi

# Best-effort push of tenant-isolation (never force, never main).
set +e
git push origin tenant-isolation > "$B/git-push.out" 2>&1
PUSH_RC=$?
set -e
echo "git push origin tenant-isolation rc=$PUSH_RC"
tail -20 "$B/git-push.out" || true

# Stage frontend dist-next. Prefer a pre-verified tarball if present; otherwise
# build on the VPS from the just-merged tenant-isolation tree (frontend only).
rm -rf "$FE/dist-next"
if [[ -f "$OPS/dist-incall-keypad.tgz" ]]; then
  echo "staging prebuilt dist tarball"
  mkdir -p "$FE/dist-next"
  tar -xzf "$OPS/dist-incall-keypad.tgz" -C "$FE/dist-next" --strip-components=1
else
  echo "no tarball; building frontend on VPS"
  cd "$FE"
  # jssip is required by the FreeSWITCH dialer; install if the tree is stale.
  if [[ ! -d node_modules/jssip ]]; then
    echo "installing missing frontend deps (jssip)"
    npm install --no-audit --no-fund
  fi
  if ! timeout 450 npx vite build --outDir dist-next --emptyOutDir > "$OPS/fe-build-incall-keypad.log" 2>&1; then
    echo "ERROR: vite build failed; old dist kept" >&2
    tail -40 "$OPS/fe-build-incall-keypad.log" >&2
    exit 1
  fi
  cd "$OTODIAL_ROOT"
fi
chmod -R u=rwX,go=rX "$FE/dist-next"
if [[ ! -f "$FE/dist-next/index.html" ]]; then
  echo "ERROR: dist-next/index.html missing" >&2
  exit 1
fi
# Asset hashes change if we build on the VPS; prefer the known hashes when
# present, otherwise accept any hashed index JS/CSS and record them.
if grep -q "$JS_ASSET" "$FE/dist-next/index.html" && grep -q "$CSS_ASSET" "$FE/dist-next/index.html"; then
  echo "staged expected assets $JS_ASSET $CSS_ASSET"
else
  JS_ASSET=$(grep -oE 'assets/index-[^"]+\.js' "$FE/dist-next/index.html" | head -1)
  CSS_ASSET=$(grep -oE 'assets/index-[^"]+\.css' "$FE/dist-next/index.html" | head -1)
  echo "staged VPS-built assets JS=$JS_ASSET CSS=$CSS_ASSET"
  if [[ -z "$JS_ASSET" || -z "$CSS_ASSET" ]]; then
    echo "ERROR: could not find index JS/CSS in dist-next/index.html" >&2
    exit 1
  fi
fi

# Confirm www-data can read before swapping (umask 077 caused a 403 outage before).
if ! su -s /bin/sh www-data -c "test -r $FE/dist-next/index.html"; then
  echo "ERROR: www-data cannot read dist-next/index.html; NOT swapped" >&2
  exit 1
fi
# Also check a hashed asset
ASSET_FILE=$(ls "$FE/dist-next/assets"/index-*.js | head -1)
if ! su -s /bin/sh www-data -c "test -r '$ASSET_FILE'"; then
  echo "ERROR: www-data cannot read $ASSET_FILE; NOT swapped" >&2
  exit 1
fi

# Atomic swap. Previous tree already copied to dist-bak-keypad-$TS.
mv "$FE/dist" "$FE/dist-prev-$TS"
mv "$FE/dist-next" "$FE/dist"
chmod -R u=rwX,go=rX "$FE/dist"
echo "swapped (live=frontend/dist prev=$FE/dist-prev-$TS bak=$FE/dist-bak-keypad-$TS)"

# nginx already serves frontend/dist; no backend reload.
ls -ld "$FE/dist" "$FE/dist/index.html"
echo "index.html assets:"
grep -oE 'assets/[^"]+' "$FE/dist/index.html" | head

SITE=$(curl -s -o /tmp/otodial-home.html -w '%{http_code}' -m 15 -H 'Cache-Control: no-cache' "$OTODIAL_URL/")
echo "site=$SITE"
if [[ "$SITE" != "200" ]]; then
  echo "ERROR: $OTODIAL_URL returned $SITE — rolling back" >&2
  bash "$OPS/rb-incall-keypad.sh"
  exit 1
fi
if grep -q "$JS_ASSET" /tmp/otodial-home.html && grep -q "$CSS_ASSET" /tmp/otodial-home.html; then
  echo "new assets present in live HTML"
else
  echo "ERROR: live HTML missing expected keypad build assets — rolling back" >&2
  echo "live html snippet:" >&2
  head -c 2000 /tmp/otodial-home.html >&2
  bash "$OPS/rb-incall-keypad.sh"
  exit 1
fi
JS_CODE=$(curl -s -o /dev/null -w '%{http_code}' -m 15 -H 'Cache-Control: no-cache' "$OTODIAL_URL/$JS_ASSET")
CSS_CODE=$(curl -s -o /dev/null -w '%{http_code}' -m 15 -H 'Cache-Control: no-cache' "$OTODIAL_URL/$CSS_ASSET")
echo "js=$JS_CODE css=$CSS_CODE"
if [[ "$JS_CODE" != "200" || "$CSS_CODE" != "200" ]]; then
  echo "ERROR: new assets did not return 200 — rolling back" >&2
  bash "$OPS/rb-incall-keypad.sh"
  exit 1
fi

# Confirm InCallKeypad landed in the JS bundle
if ! grep -q "Enter extension" "$FE/dist/$JS_ASSET"; then
  echo "WARN: 'Enter extension' not found in $JS_ASSET (minification may have inlined it)"
else
  echo "keypad copy present in bundle"
fi

echo "DEPLOY OK ts=$TS head=$(git rev-parse --short HEAD)"
echo "rollback: bash $OPS/rb-incall-keypad.sh"
echo "backup: $FE/dist-bak-keypad-$TS"
