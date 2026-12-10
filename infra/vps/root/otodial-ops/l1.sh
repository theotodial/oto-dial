L=$(pm2 jlist 2>/dev/null | python3 -c 'import sys,json;[print(p["pm2_env"]["pm_out_log_path"],p["pm2_env"]["pm_err_log_path"]) for p in json.load(sys.stdin) if p["name"]=="oto-dial-backend"]')
echo "$L"
OUT=$(echo $L | cut -d' ' -f1); ERR=$(echo $L | cut -d' ' -f2)
echo "--- token calls (last 30)"; grep -a -E "webrtc/token|WebRTC token|WebRTC\]" $OUT | tail -n 30
echo "--- errors last 40"; tail -n 40 $ERR | cut -c1-300
echo "--- inbound recent"; grep -a -E "INBOUND CALL|INBOUND ROUTING|TENANT SECURITY|tenant_client" $OUT | tail -n 20 | cut -c1-400
