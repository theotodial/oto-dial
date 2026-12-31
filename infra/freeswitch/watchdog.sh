#!/usr/bin/env bash
# Otodial FreeSWITCH watchdog: container health + sofia profiles. 3 strikes => docker restart.
C=freeswitch-lab
STATE=/var/run/otodial-fs-watchdog.fails
fails=$(cat "$STATE" 2>/dev/null || echo 0)
ok=1
health=$(docker inspect -f '{{.State.Health.Status}}' "$C" 2>/dev/null || echo missing)
[ "$health" = "healthy" ] || ok=0
if [ $ok = 1 ]; then
  s=$(timeout 10 docker exec "$C" fs_cli -x "sofia status" 2>/dev/null)
  echo "$s" | grep -qE "webrtc.*RUNNING" || ok=0
  echo "$s" | grep -qE "external.*RUNNING" || ok=0
fi
if [ $ok = 1 ]; then
  # SIP auth for WebRTC users (web dialer + Android app) comes from mod_xml_curl. If it is not loaded
  # (e.g. after a container restart with a stale modules.conf.xml), every REGISTER fails with
  # "Can't find user" and all clients show "Line offline". Self-heal by loading it (no restart).
  if ! timeout 10 docker exec "$C" fs_cli -x "module_exists mod_xml_curl" 2>/dev/null | grep -q true; then
    echo "$(date -Is) mod_xml_curl not loaded -> loading"
    timeout 15 docker exec "$C" fs_cli -x "load mod_xml_curl" || true
  fi
  [ "$fails" != 0 ] && echo "$(date -Is) recovered after $fails failed checks"
  echo 0 > "$STATE"
  exit 0
fi
fails=$((fails + 1))
echo $fails > "$STATE"
echo "$(date -Is) check failed ($fails) health=$health"
if [ $fails -ge 3 ]; then
  echo "$(date -Is) restarting $C"
  docker restart "$C" && echo 0 > "$STATE"
fi
