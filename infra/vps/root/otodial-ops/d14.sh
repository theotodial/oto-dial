cd /var/www/oto-dial
grep -E "access_log|error_log|root " /etc/nginx/sites-available/otodial | head; grep -n "fs-ws\|include" /etc/nginx/sites-available/otodial | head
ls -la /var/log/nginx/ | head -20
for f in /var/log/nginx/*access*.log; do echo "== $f"; grep -a -E "/fs-ws|/api/webrtc/(engine|fs-credentials|token|credentials)" $f | tail -12 | cut -c1-230; done
echo "== dist markers"; grep -l -E "fs-ws|telephonyEngine" frontend/dist/assets/*.js | head -3; grep -o "otodial.telephonyEngine" -r frontend/dist/assets | head -2; ls -la --time-style=+%T frontend/dist/index.html
echo "== engine fn"; cd backend && node --input-type=module -e '
import dotenv from "dotenv"; dotenv.config({path:"/var/www/oto-dial/backend/.env"});
const m = await import("/var/www/oto-dial/backend/src/services/freeswitch/fsSettings.js");
console.log(Object.keys(m)); try { console.log("engine", await m.telephonyEngineForUser?.("695fb4573925f8cf08a60ff2")); console.log("enabled", await m.isFreeswitchEnabledForUser?.("695fb4573925f8cf08a60ff2")); } catch(e){console.log("ERR",e.message)}' 2>&1 | tail -5
echo "== backend recent webrtc lines"; grep -a -iE "fs-cred|engine|FsCall|jssip" /root/.pm2/logs/oto-dial-backend-out.log | tail -5 | cut -c1-200
