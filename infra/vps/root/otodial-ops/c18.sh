F=$(ls -1t /root/.pm2/logs/oto-dial-backend-out*.log | head -1)
S=$(grep -a -n "IrpGx40HbPmN0ydXd" $F | head -1 | cut -d: -f1)
A=$((S-5+2117-1))
sed -n "$A,$((A+260))p" $F | grep -a -v "^\[mongo" | grep -a -E '^\S|^  [a-zA-Z]' | cut -c1-170 | head -90
