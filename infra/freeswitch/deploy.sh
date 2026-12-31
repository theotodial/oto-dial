#!/usr/bin/env bash
# Apply the Otodial FreeSWITCH production overlay (idempotent). Run as root on the VPS:
#   bash infra/freeswitch/deploy.sh /var/www/oto-dial
# Backs up /opt/freeswitch-lab/conf first; see ROLLBACK in README.md.
set -euo pipefail
REPO="${1:-/var/www/oto-dial}"
SRC="$REPO/infra/freeswitch"
FS=/opt/freeswitch-lab
CONF=$FS/conf
C=freeswitch-lab
TS=$(date +%Y%m%d-%H%M%S)
fscli() { docker exec "$C" fs_cli -x "$1"; }

mkdir -p "$FS/backups"
tar czf "$FS/backups/conf-$TS.tgz" -C "$FS" conf
echo "backup: $FS/backups/conf-$TS.tgz"

umask 077
[ -s "$FS/secrets/xml_curl_token" ] || openssl rand -hex 24 > "$FS/secrets/xml_curl_token"
TOKEN=$(cat "$FS/secrets/xml_curl_token")
umask 022

install -m 0644 "$SRC/conf/sip_profiles/webrtc.xml" "$CONF/sip_profiles/webrtc.xml"
install -m 0644 "$SRC/conf/dialplan/otodial_out.xml" "$CONF/dialplan/otodial_out.xml"
install -m 0644 "$SRC/conf/dialplan/public/01_otodial_did.xml" "$CONF/dialplan/public/01_otodial_did.xml"
mkdir -p "$CONF/scripts"
install -m 0644 "$SRC"/conf/scripts/*.lua "$CONF/scripts/"
sed "s/__XML_CURL_TOKEN__/$TOKEN/" "$SRC/conf/autoload_configs/xml_curl.conf.xml.tmpl" > "$CONF/autoload_configs/xml_curl.conf.xml"
chmod 0640 "$CONF/autoload_configs/xml_curl.conf.xml"

# modules: mod_xml_curl (directory) after mod_event_socket
# Match only an active (uncommented) load line: the stock file ships '<!-- <load module="mod_xml_curl"/> -->',
# which a plain grep treats as present, leaving xml_curl loaded only at runtime until the next restart.
if ! grep -qE '^[[:space:]]*<load module="mod_xml_curl"/>' "$CONF/autoload_configs/modules.conf.xml"; then
  sed -i 's|\(<load module="mod_event_socket"/>\)|\1\n    <load module="mod_xml_curl"/>|' "$CONF/autoload_configs/modules.conf.xml"
fi
# global: SIP domain used by the Lua scripts
if ! grep -q 'otodial_sip_domain=' "$CONF/vars.xml"; then
  sed -i 's|</include>|  <X-PRE-PROCESS cmd="set" data="otodial_sip_domain=otodial.com"/>\n</include>|' "$CONF/vars.xml"
fi

fscli "global_setvar otodial_sip_domain=otodial.com" >/dev/null
fscli reloadxml
if fscli "module_exists mod_xml_curl" | grep -q true; then fscli "reload mod_xml_curl"; else fscli "load mod_xml_curl"; fi
if fscli "sofia status profile webrtc" | grep -q RUNNING; then
  fscli "sofia profile webrtc rescan"
else
  fscli "sofia profile webrtc start"
fi
sleep 3
fscli "sofia status profile webrtc" | grep -E "^(Name|BIND-URL|WS-BIND-URL|EXT-RTP-IP|Context|Dialplan)" || true

# Browser media (DTLS-SRTP) must reach the RTP range from anywhere.
if ! ufw status | grep -q "30000:30200/udp.*ALLOW.*Anywhere"; then
  ufw allow 30000:30200/udp comment 'fs-webrtc-rtp' >/dev/null
  echo "ufw: opened 30000:30200/udp (fs-webrtc-rtp)"
fi

# Watchdog (cron, every 2 min): restart the container after 3 consecutive failed checks.
install -m 0755 "$SRC/watchdog.sh" /usr/local/bin/otodial-fs-watchdog
echo '*/2 * * * * root /usr/local/bin/otodial-fs-watchdog >> /var/log/otodial-fs-watchdog.log 2>&1' > /etc/cron.d/otodial-fs-watchdog
chmod 0644 /etc/cron.d/otodial-fs-watchdog
echo "deploy ok $TS"
