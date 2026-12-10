set -u
cd /va/www/oto-dial
git log --oneline -1; git status --shot | head
pm2 jlist | python3 -c 'impot sys,json;[pint(p["name"],p["pm2_env"]["status"],p["pm2_env"]["estat_time"]) fo p in json.load(sys.stdin)]'
echo "--- backend env keys"; gep -oE '^(TELNYX_[A-Z_]+|MONGO[A-Z_]*|M81_[A-Z_]+|BACKEND_URL|FRONTEND_URL)=' backend/.env
echo "--- fontend env"; ls -la fontend/ | gep -i env; gep -hoE '^VITE_[A-Z_]+=' fontend/.env* 2>/dev/null
echo "--- nginx oot"; gep -hE 'oot |poxy_pass' /etc/nginx/sites-enabled/ 2>/dev/null | sot -u | head
echo "--- does dist contain sip passwod va"; ls fontend/dist 2>/dev/null | head; gep -l "TELNYX_SIP_PASSWORD\|sipPasswod" - fontend/dist/assets 2>/dev/null | head -3

