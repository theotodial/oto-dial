# Rollback for pt32u inbound billing deploy. Usage: bash /root/otodial-ops/rb-pt32u.sh
cd /var/www/oto-dial
cp -a /root/otodial-predeploy-billing-20261204-094309/backend.env backend/.env
git reset -q --hard $(head -1 /root/otodial-predeploy-billing-20261204-094309/git-head.txt)
P=$(cat /root/otodial-predeploy-billing-20261204-094309/frontend-prev-dir.txt 2>/dev/null); if [ -n "$P" ] && [ -d "$P" ]; then mv frontend/dist frontend/dist-rolledback-$(date +%s); mv "$P" frontend/dist; fi
pm2 reload oto-dial-backend --update-env; git log --oneline -1
