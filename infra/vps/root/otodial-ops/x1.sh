cd /var/www/oto-dial
echo "now $(date -u +%FT%TZ)"
git log --oneline -3; git branch --show-current; git status --short | head
pm2 jlist | python3 -c 'import sys,json,time;[print(p["name"],p["pm2_env"]["status"],"restarts",p["pm2_env"]["restart_time"]) for p in json.load(sys.stdin)]'
docker ps --format '{{.Names}} {{.Image}} {{.Status}}'
ls /opt/freeswitch-lab; cat /opt/freeswitch-lab/docker-compose.y*ml 2>/dev/null
ls /opt/freeswitch-lab/telnyx; 
free -m; nproc; df -h / | tail -1
ls /etc/nginx/sites-enabled; 
