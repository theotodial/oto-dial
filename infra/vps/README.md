# Production VPS snapshot (`infra/vps/`)

Read-only capture of the Otodial production VPS (`srv1212922`, 72.62.161.155), taken
**2026-12-10 21:40 PKT**. Paths under this folder mirror the absolute paths on the server,
e.g. `infra/vps/etc/nginx/sites-available/otodial` is `/etc/nginx/sites-available/otodial`.

Nothing here is applied automatically. These are reference copies so GitHub, Oto's local
folder and the server agree. Do not copy them onto the server without a backup.

**Secrets are redacted.** Placeholders such as `__XML_CURL_TOKEN__`, `__FREESWITCH_ESL_PASSWORD__`,
`__FREESWITCH_DEFAULT_PASSWORD__` and `__FS_LAB_TEST_USER_PASSWORD__` stand in for real values.
The real values live only on the server (`/opt/freeswitch-lab/secrets/`, `backend/.env`).

## Contents

| Repo path (`infra/vps/...`) | Server path | What it is |
|---|---|---|
| `usr/local/bin/otodial-dist-perms-guard.sh` | same | Every run, makes `frontend/dist` readable by nginx (`www-data`). Fixes builds made under `umask 077` (the 2026-12-05 website outage). |
| `etc/cron.d/otodial-dist-perms` | same | Runs the perms guard every 2 minutes. |
| `usr/local/bin/otodial-fs-watchdog` | same | FreeSWITCH watchdog: checks container health and the sofia profiles, restarts after 3 failed checks. Same as `infra/freeswitch/watchdog.sh`. |
| `etc/cron.d/otodial-fs-watchdog` | same | Runs the FS watchdog every 2 minutes. |
| `etc/root-crontab.txt` | `crontab -l` | Root has no personal crontab; schedules live in `/etc/cron.d`. |
| `etc/nginx/sites-available/otodial` | same (enabled) | Live otodial.com site. Differs from `deploy/otodial-nginx-site.conf` by one line: `include /etc/nginx/snippets/otodial-fs-ws.conf;`. |
| `etc/nginx/sites-available/otodial.bak-fsws-20261204-095723` | same | nginx site before the FreeSWITCH `/fs-ws` change (rollback copy). Identical to `deploy/otodial-nginx-site.conf`. |
| `etc/nginx/sites-available/otodial.com` | same (not enabled) | Older certbot-managed copy, kept for reference. |
| `etc/nginx/snippets/otodial-fs-ws.conf` | same | `wss://otodial.com/fs-ws` → FreeSWITCH `127.0.0.1:5066`; blocks `/api/internal/`. Same as `infra/freeswitch/nginx-fs-ws.conf`. |
| `etc/nginx/conf.d/00-map-connection-upgrade.conf` | same | `$connection_upgrade` map for WebSocket proxying. |
| `etc/nginx/sites-enabled-LISTING.txt` | `/etc/nginx/sites-enabled/` | Which sites are enabled (symlinks). |
| `etc/systemd/system/pm2-root.service` | same | pm2 startup unit (`pm2 resurrect` on boot). |
| `var/www/oto-dial/ecosystem.config.js` | same | pm2 app definition for `oto-dial-backend`. Identical to the repo root copy. |
| `etc/logrotate.d/LISTING.txt` | `/etc/logrotate.d/` | No Otodial-specific logrotate file. pm2 logs are rotated by the `pm2-logrotate` pm2 module. |
| `etc/ufw-status-verbose.txt` | `ufw status verbose` | Firewall: 22/80/443 open; 5090 SIP only from Telnyx IPs; RTP 30000-30200 from Telnyx media ranges plus WebRTC clients. |
| `opt/freeswitch-lab/docker-inspect-summary.txt` | `docker inspect freeswitch-lab` | Container `freeswitch-lab`, image `safarov/freeswitch:1.11.3`, host network, `--restart unless-stopped`, 512 MB / 0.75 CPU, bind mounts for conf/log/data and read-only `fs_cli.conf`. No compose file is used. |
| `opt/freeswitch-lab/ROLLBACK.md`, `firewall-rollback.sh`, `firewall-rules-added.txt` | same | FreeSWITCH rollback notes and the firewall rules added for it. |
| `opt/freeswitch-lab/conf/**` | `/opt/freeswitch-lab/conf/**` (mounted as `/etc/freeswitch`) | Otodial/lab dialplans, Lua scripts, `webrtc` SIP profile, Telnyx lab gateway, `xml_curl`, `event_socket`, ACL, CDR template, `vars.xml`. Files identical to `infra/freeswitch/conf/**`: `otodial_out.xml`, `public/01_otodial_did.xml`, `otodial_common.lua`, `otodial_inbound.lua`, `otodial_outbound.lua`, `sip_profiles/webrtc.xml`. |
| `root/otodial-ops/**` | `/root/otodial-ops/**` | Ops scripts: deploys, rollbacks, reverts, diagnostics, backup pointers. See below. |
| `env.example` | names from `backend/.env`, `frontend/.env`, `frontend/.env.production` | Environment variable **names only**, no values. |
| `DEPLOYED-CODE-GIT-STATUS.txt` | `git status` in `/var/www/oto-dial` | Drift check of the deployed code (see below). |

Not captured (secret or data): `/opt/freeswitch-lab/secrets/*` (esl_password, sip_default_password,
sip_secret, xml_curl_token, fs_cli.conf), `/opt/freeswitch-lab/conf/tls/*.pem`, all `.env` files,
`/opt/freeswitch-lab/telnyx/*.json`, backup folders containing env copies
(`/root/otodial-predeploy-*`, `/root/otodial-predefault-fs`), `*.bundle`, `*.tgz`, `*.log`, `*.out`.

## `/root/otodial-ops` scripts

- **Deploy:** `deploy-dialer-redesign.sh` (2026-12-10), `deploy-frontend-incall-keypad.sh` (2026-12-06),
  `dep.sh`, `fin.sh`, `gx-sip1.sh`, `p1.sh`, `s3.sh`. The `*.bak-perm` copies of `gx-sip1.sh`, `p1.sh`
  and `s3.sh` are the versions from before the `chmod dist-next` permissions fix.
- **Rollback / revert:** `rb-dialer-redesign.sh`, `rb-incall-keypad.sh`, `rb-cc.sh`, `rb-default.sh`,
  `rb-oto.sh`, `rb-pt32u.sh`, `rb-pt40u.sh`, `revert-fs.sh`, `revert-tenant.sh`.
- **Backup pointers** (small files naming the latest backup folder): `LAST_*_BACKUP`, `last-numbers-backup`, `DID_8334932923`.
- **Diagnostics / one-off checks** (kept for history): `a*`, `b1`, `c*`, `d*`, `f*`, `g*`, `l1`, `m1`, `n1`,
  `nr*`, `p0`, `probe`, `q*`, `r1`, `s1`, `s2`, `s4`, `st1`, `t1`, `v*`, `w*`, `x1`, `dlog.sh`, and the
  `*.mjs` / `tx.py` helpers. They read secrets from `.env` or secret files at runtime and contain no literal secrets.

`MANIFEST-ls.txt` lists everything in `/root/otodial-ops`, including outputs and bundles that were not copied.

## Deployed code drift

At capture time `/var/www/oto-dial` was on `tenant-isolation` at `37885d8`, the same commit as
`origin/tenant-isolation`, with **no modified tracked files**. Untracked items are build backups
(`frontend/dist-prev-*`, `frontend/dist-bak-*`), `backend/uploads/support/`, and an old nested clone
`/var/www/oto-dial/oto-dial/` (branch `main`, `2e11805`). None of these are code changes.

## Restore / apply (manual, with backup first)

```bash
# example: perms guard
cp -a /usr/local/bin/otodial-dist-perms-guard.sh /root/otodial-ops/guard.bak-$(date +%s) 2>/dev/null || true
install -m 755 infra/vps/usr/local/bin/otodial-dist-perms-guard.sh /usr/local/bin/
install -m 644 infra/vps/etc/cron.d/otodial-dist-perms /etc/cron.d/

# example: nginx (always test before reload)
cp -a /etc/nginx/sites-available/otodial /etc/nginx/sites-available/otodial.bak-$(date +%s)
cp infra/vps/etc/nginx/sites-available/otodial /etc/nginx/sites-available/otodial
cp infra/vps/etc/nginx/snippets/otodial-fs-ws.conf /etc/nginx/snippets/
nginx -t && systemctl reload nginx

# example: FreeSWITCH config (replace placeholders with values from /opt/freeswitch-lab/secrets first)
tar -C /opt/freeswitch-lab -czf /opt/freeswitch-lab/backups/conf-$(date +%s).tgz conf
# copy files from infra/vps/opt/freeswitch-lab/conf/ ... then:
docker exec freeswitch-lab fs_cli -x reloadxml
```
