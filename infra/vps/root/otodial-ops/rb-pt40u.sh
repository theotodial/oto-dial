cd /var/www/oto-dial
git reset -q --hard $(head -1 /root/otodial-predeploy-supfix-20261205-111538/git-head.txt)
P=$(cat /root/otodial-predeploy-supfix-20261205-111538/frontend-prev-dir.txt 2>/dev/null); if [ -n "$P" ] && [ -d "$P" ]; then mv frontend/dist frontend/dist-rolledback-$(date +%s); mv "$P" frontend/dist; fi
pm2 reload oto-dial-backend --update-env; git log --oneline -1
