#!/usr/bin/env bash
# Add the /fs-ws WebSocket proxy to the otodial.com TLS server block (idempotent, nginx -t gated).
set -euo pipefail
REPO="${1:-/var/www/oto-dial}"
SITE=/etc/nginx/sites-available/otodial
SNIP=/etc/nginx/snippets/otodial-fs-ws.conf
mkdir -p /etc/nginx/snippets
install -m 0644 "$REPO/infra/freeswitch/nginx-fs-ws.conf" "$SNIP"
if ! grep -q "otodial-fs-ws.conf" "$SITE"; then
  cp -a "$SITE" "$SITE.bak-fsws-$(date +%Y%m%d-%H%M%S)"
  # insert after the ssl_certificate_key line of the 443 server block
  python3 - "$SITE" <<'PY'
import sys,re
p=sys.argv[1]; s=open(p).read()
m=re.search(r'listen 443 ssl[^\n]*\n(?:.*\n)*?\s*ssl_certificate_key[^\n]*\n', s)
assert m, "443 block not found"
s=s[:m.end()]+"    include /etc/nginx/snippets/otodial-fs-ws.conf;\n"+s[m.end():]
open(p,'w').write(s)
PY
fi
if nginx -t 2>&1; then
  systemctl reload nginx && echo "nginx reloaded"
else
  echo "nginx -t failed; restoring" >&2
  last=$(ls -t "$SITE".bak-fsws-* | head -1); cp -a "$last" "$SITE"; nginx -t && systemctl reload nginx
  exit 1
fi
