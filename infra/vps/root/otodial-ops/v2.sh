# Local-verification support (lab only): temporary static FS user fslabtest@otodial.com (cannot place calls:
# no Otodial user id, context lab_blocked), lab tone+echo script, then one test INVITE to its WSS registration.
set -u
FS(){ docker exec freeswitch-lab fs_cli -x "$1"; }
C=/opt/freeswitch-lab/conf
cat > $C/directory/zz_fslabtest.xml <<'XML'
<include>
  <domain name="otodial.com">
    <params>
      <param name="dial-string" value="{^^:sip_invite_domain=${dialed_domain}:presence_id=${dialed_user}@${dialed_domain}}${sofia_contact(webrtc/${dialed_user}@${dialed_domain})}"/>
    </params>
    <user id="fslabtest">
      <params><param name="password" value="__FS_LAB_TEST_USER_PASSWORD__"/></params>
      <variables><variable name="user_context" value="lab_blocked"/></variables>
    </user>
  </domain>
</include>
XML
cat > $C/scripts/lab_tone_echo.lua <<'LUA'
-- Lab test far end: answer, two short 800 Hz tones, then echo the caller's audio back.
session:answer()
session:execute("sched_hangup", "+" .. (session:getVariable("lab_hangup_after") or "45") .. " NORMAL_CLEARING")
session:execute("playback", "tone_stream://%(1500,500,800);loops=2")
session:execute("echo")
LUA
FS reloadxml
for i in $(seq 1 80); do R=$(FS "sofia_contact webrtc/fslabtest@otodial.com"); case "$R" in *error*|"") sleep 3;; *) break;; esac; done
echo "contact: $R  ($(date -u +%T)Z)"
case "$R" in *error*|"") echo "harness never registered"; rm -f $C/directory/zz_fslabtest.xml; FS reloadxml; exit 0;; esac
L0=$(wc -l < /opt/freeswitch-lab/log/freeswitch.log)
FS "sofia profile webrtc siptrace on" >/dev/null
U=fs-local-verify-$(date +%s)
FS "bgapi originate {^^:origination_uuid=$U:absolute_codec_string=PCMU,PCMA,G722:origination_caller_id_number=+12068646336:origination_caller_id_name=+12068646336:sip_h_X-Oto-Caller=+12068646336:sip_h_X-Oto-Did=+18334932923:ignore_early_media=true:originate_timeout=45:lab_hangup_after=25}$R &echo"
FS "sched_api +25 none uuid_kill $U" >/dev/null
sleep 45
FS "sofia profile webrtc siptrace off" >/dev/null
cat > $C/scripts/lab_syncheck.lua <<'LUA'
local fn, err = loadfile("/etc/freeswitch/scripts/lab_tone_echo.lua"); stream:write("lab_tone_echo: " .. (fn and "OK" or tostring(err)) .. "\n")
LUA
FS "lua lab_syncheck.lua"
echo "=== SIP"
tail -n +$L0 /opt/freeswitch-lab/log/freeswitch.log | awk '/^(recv|send) [0-9]+ bytes/{h=$1" "$4" "$5" "$7; n=3; next} n>0{n--; if ($1 ~ /^(INVITE|ACK|BYE|CANCEL|SIP\/2.0|UPDATE|INFO)$/) {print h" | "$0; n=0}}' | grep -v -E "OPTIONS|REGISTER" | cut -c1-150
tail -n +$L0 /opt/freeswitch-lab/log/freeswitch.log | grep -a -iE "dtls|ice|srtp|MEDIA_TIMEOUT|INCOMPAT|ERR\]" | grep -av "DEBUG" | head -12 | cut -c1-200
echo "=== CDR (..,dur,billsec,cause,disposition,rtp_in_pkts,rtp_out_pkts,rcodec,wcodec,..)"
grep -a "$U\|fslabtest" /opt/freeswitch-lab/log/cdr-csv/Master.csv | tail -3 | cut -c1-330
tail -n 2 /opt/freeswitch-lab/log/cdr-csv/Master.csv | cut -c1-330
rm -f $C/directory/zz_fslabtest.xml; FS reloadxml >/dev/null; FS "sofia profile webrtc flush_inbound_reg fslabtest@otodial.com" >/dev/null; echo "test user removed"
