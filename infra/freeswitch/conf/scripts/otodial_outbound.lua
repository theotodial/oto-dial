-- Outbound: authenticated browser (SIP user = Otodial userId) -> Telnyx trunk.
-- The backend pre-authorizes each call (POST /api/calls) with a one-shot mod_hash record:
--   hash otodial_auth/<callId> = "<userId>|<to E.164>|<from E.164>|<expires epoch>"
-- Anything that does not match exactly is rejected before a single trunk minute is used.
package.path = "/etc/freeswitch/scripts/?.lua;" .. package.path
local C = require("otodial_common")
local api = freeswitch.API()
local uuid = session:get_uuid()

local function reject(reason, cause, call_id)
  session:setVariable("otodial_leg", "browser_out")
  session:setVariable("otodial_reject_reason", reason)
  if call_id then session:setVariable("otodial_call_id", call_id) end
  C.log("WARNING", "OUTBOUND-REJECT reason=" .. reason .. " uuid=" .. uuid .. " user=" .. tostring(session:getVariable("otodial_user_id")))
  session:hangup(cause or "CALL_REJECTED")
end

local uid = session:getVariable("otodial_user_id")
if not C.is_oid(uid) then return reject("unauthenticated", "CALL_REJECTED") end

local call_id = C.trim(session:getVariable("sip_h_X-Oto-Call-Id"))
local to = C.nanp(session:getVariable("destination_number"))
local from = C.nanp(session:getVariable("sip_h_X-Oto-From"))
if not to then return reject("non_nanp_destination", "CALL_REJECTED") end
if not C.is_oid(call_id) then return reject("missing_call_id", "CALL_REJECTED") end

local rec = C.trim(api:executeString("hash select/otodial_auth/" .. call_id))
local r_uid, r_to, r_from, r_exp, r_lim = rec:match("^(%x+)|([^|]+)|([^|]+)|(%d+)|(%d+)$")
if r_uid == nil then
  r_uid, r_to, r_from, r_exp = rec:match("^(%x+)|([^|]+)|([^|]+)|(%d+)$")
end
if r_uid == nil or r_uid ~= uid then
  -- Unknown call id or another tenant's call id: never touch that record.
  return reject("no_authorization", "CALL_REJECTED")
end
api:executeString("hash delete/otodial_auth/" .. call_id)
if tonumber(r_exp) < os.time() then return reject("authorization_expired", "CALL_REJECTED", call_id) end
if r_to ~= to then return reject("destination_mismatch", "CALL_REJECTED", call_id) end
if from == nil or r_from ~= from then return reject("caller_id_mismatch", "CALL_REJECTED", call_id) end

-- Per-user concurrency guard (protects the trunk + credits).
-- Per-user channel limit from the backend authorization (plan concurrency incl. seats, 1..10); default 10.
local chan_limit = tonumber(r_lim) or 10
if chan_limit < 1 then chan_limit = 1 end
if chan_limit > 10 then chan_limit = 10 end
session:execute("limit", "hash otodial_out " .. uid .. " " .. chan_limit .. " !USER_BUSY")
if not session:ready() then return end

session:setVariable("otodial_leg", "browser_out")
session:setVariable("otodial_call_id", call_id)
session:setVariable("otodial_direction", "outbound")
session:setVariable("otodial_to", to)
session:setVariable("otodial_from", from)
session:execute("export", "otodial_call_id=" .. call_id)
session:execute("export", "otodial_user_id=" .. uid)
session:execute("export", "otodial_direction=outbound")
session:execute("export", "nolocal:otodial_leg=pstn_out")
session:execute("export", "nolocal:absolute_codec_string=PCMU,PCMA")
session:setVariable("effective_caller_id_number", from)
session:setVariable("effective_caller_id_name", from)
session:setVariable("call_timeout", "60")
session:setVariable("hangup_after_bridge", "true")
session:setVariable("continue_on_fail", "false")
session:execute("sched_hangup", "+14400 ALLOTTED_TIMEOUT")
session:execute("verbose_events")
session:execute("event", "Event-Subclass=otodial::outbound_start,Event-Name=CUSTOM")
C.log("NOTICE", "OUTBOUND call_id=" .. call_id .. " user=" .. uid .. " to=" .. to .. " from=" .. from .. " uuid=" .. uuid)
session:execute("bridge", "sofia/gateway/telnyx/" .. to)
