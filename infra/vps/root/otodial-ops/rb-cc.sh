# Re-enable the Telnyx Call Control app + Telnyx WebRTC logins (used by rollbacks). Idempotent.
cd /var/www/oto-dial
python3 /root/otodial-ops/tx.py PATCH /v2/call_control_applications/2862455648522602235 '{"active":true}' | head -1
sed -i "s|^FREESWITCH_BLOCK_TELNYX_TOKENS=.*|FREESWITCH_BLOCK_TELNYX_TOKENS=false|" backend/.env
