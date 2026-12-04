# Otodial FreeSWITCH (production telephony engine)

Every call for an FS-enabled user goes **browser → FreeSWITCH → Telnyx Elastic SIP trunk** (IP
auth). No Telnyx Voice API / Call Control and no Telnyx WebRTC on that path.

```
Browser (JsSIP, wss://otodial.com/fs-ws) ──nginx TLS──> FS profile "webrtc" (127.0.0.1:5066 ws, 5070)
   outbound: context otodial_out -> scripts/otodial_outbound.lua -> sofia/gateway/telnyx (+1 only)
Telnyx IP connection (72.62.161.155:5090, Telnyx IPs only) -> FS profile "external", context public
   inbound: dialplan/public/01_otodial_did.xml -> scripts/otodial_inbound.lua -> DID owner's registrations
FS events (ESL 127.0.0.1:8021) -> backend src/services/freeswitch/fsTelephonyService.js -> Call rows + billing
FS directory (mod_xml_curl) -> backend POST /api/internal/freeswitch/directory (loopback + token)
```

## Tenant isolation
* SIP username = Otodial userId; password = HMAC(FREESWITCH_SIP_SECRET, userId:window), 12 h windows.
  The directory re-checks the engine flag, user status and campaign mode on every challenge.
* Outbound: each INVITE needs a one-shot backend authorization (`hash otodial_auth/<callId>` =
  user|to|from|expiry) created by `POST /api/calls {engine:"freeswitch"}` after policy + credit
  reservation. The caller ID must be one of the user's active numbers. +1 US/CA only.
* Inbound: DID → owner from `mod_db` realm `otodial_did` (synced from Mongo every 2 min and on ESL
  connect; ambiguous owners are never routed). FS bridges only to `sofia_contact webrtc/<owner>`.
  The backend re-resolves the owner from Mongo on `otodial::inbound_ring` and kills mismatches.

## Service
Container `freeswitch-lab` (image safarov/freeswitch:1.11.3, host network, `--restart unless-stopped`,
512 MB / 0.75 CPU, Docker healthcheck). Watchdog: `/usr/local/bin/otodial-fs-watchdog` (cron every
2 min, restarts after 3 failed checks; log `/var/log/otodial-fs-watchdog.log`).
Backend status: `curl -s "http://127.0.0.1:5000/api/internal/freeswitch/status?token=$(cat /opt/freeswitch-lab/secrets/xml_curl_token)"`.

## Deploy
```
bash infra/freeswitch/deploy.sh /var/www/oto-dial      # FS overlay, xml_curl, webrtc profile, ufw RTP, watchdog
bash infra/freeswitch/nginx-apply.sh /var/www/oto-dial # wss://otodial.com/fs-ws
```
Backend env (backend/.env):
```
FREESWITCH_ENABLED=true
FREESWITCH_USER_IDS=<pilot user ids>          # or FREESWITCH_DEFAULT_ENGINE=freeswitch for everyone
FREESWITCH_TELNYX_ROLLBACK_USER_IDS=          # per-user rollback to Telnyx WebRTC
FREESWITCH_ESL_PASSWORD=<secrets/esl_password>
FREESWITCH_SIP_SECRET=<random>
FREESWITCH_XML_CURL_TOKEN=<secrets/xml_curl_token>
FREESWITCH_WSS_URL=wss://otodial.com/fs-ws
FREESWITCH_SIP_DOMAIN=otodial.com
```
Telnyx: point a DID at IP connection 3106732359278397321 (`connection_id`) to route it through FS.

## Rollback
* One user: add the id to `FREESWITCH_TELNYX_ROLLBACK_USER_IDS`, `pm2 reload oto-dial-backend --update-env`,
  move the user's DIDs back to Call Control app 2862455648522602235. The dialer switches engines on next load/focus.
* Everyone: `FREESWITCH_ENABLED=false` (+ move DIDs back).
* FS config: restore `/opt/freeswitch-lab/backups/conf-<ts>.tgz`, `fs_cli -x reloadxml`, `sofia profile webrtc stop`.
* nginx: restore `/etc/nginx/sites-available/otodial.bak-fsws-*`, `nginx -t && systemctl reload nginx`.
