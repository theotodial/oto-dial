# Rollback for tenant-isolation deploy. Usage: bash revert-tenant.sh
B=$(cat /root/otodial-ops/LAST_TENANT_BACKUP); cd /var/www/oto-dial
cp -a $B/backend.env backend/.env
git checkout -q fs-migration-isolation && git reset -q --hard $(head -1 $B/git-head.txt)
P=$(cat $B/frontend-prev-dir.txt 2>/dev/null); if [ -n "$P" ] && [ -d "$P" ]; then mv frontend/dist frontend/dist-rolledback-$(date +%s); mv "$P" frontend/dist; fi
pm2 reload oto-dial-backend --update-env
# Telnyx: move DID back (see $B/did-moves.json) via: python3 /root/otodial-ops/tx.py PATCH /v2/phone_numbers/<id> '{"connection_id":"<previous>"}'
