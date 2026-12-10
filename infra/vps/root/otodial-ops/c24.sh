grep -a -n -A8 "reading 'callStartedAt'" /root/.pm2/logs/oto-dial-backend-error.log | tail -30 | cut -c1-200
