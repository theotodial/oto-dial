ls -la /opt/freeswitch-lab /opt/freeswitch-lab/* 2>/dev/null | head -60
docker ps --format '{{.Names}} {{.Status}}' | head
grep -rl "originate" /opt/freeswitch-lab 2>/dev/null | head
