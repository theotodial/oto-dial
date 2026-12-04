-- Inbound: Telnyx trunk -> ONLY the DID owner's browser registrations.
-- DID owners live in mod_db realm otodial_did (synced by the backend from Mongo).
package.path = "/etc/freeswitch/scripts/?.lua;" .. package.path
local C = require("otodial_common")
local api = freeswitch.API()
local uuid = session:get_uuid()

local did = C.nanp(session:getVariable("destination_number"))
if not did then session:hangup("UNALLOCATED_NUMBER") return end
local owner = C.trim(api:executeString("db select/otodial_did/" .. did))
if not C.is_oid(owner) then
  C.log("WARNING", "INBOUND-UNOWNED did=" .. did .. " uuid=" .. uuid)
  session:hangup("UNALLOCATED_NUMBER")
  return
end

local cid = C.digits(session:getVariable("caller_id_number"))
local from = C.nanp(cid) or ((cid ~= "") and ("+" .. cid) or "anonymous")

session:setVariable("otodial_leg", "pstn_in")
session:setVariable("otodial_user_id", owner)
session:setVariable("otodial_did", did)
session:setVariable("otodial_from", from)
session:setVariable("otodial_direction", "inbound")
session:execute("verbose_events")
session:execute("event", "Event-Subclass=otodial::inbound_ring,Event-Name=CUSTOM")

local contact = C.trim(api:executeString("sofia_contact webrtc/" .. owner .. "@" .. C.domain()))
if contact == "" or contact:find("error/", 1, true) then
  session:setVariable("otodial_note", "not_registered")
  C.log("NOTICE", "INBOUND-NOT-REGISTERED did=" .. did .. " user=" .. owner .. " uuid=" .. uuid)
  session:hangup("NO_USER_RESPONSE")
  return
end
if not session:ready() then return end

session:setVariable("call_timeout", "45")
session:setVariable("hangup_after_bridge", "true")
session:setVariable("continue_on_fail", "true")
session:execute("export", "nolocal:otodial_leg=browser_in")
session:execute("sched_hangup", "+14400 ALLOTTED_TIMEOUT")
local vars = "{origination_caller_id_number=" .. from .. ",origination_caller_id_name=" .. from ..
  ",sip_h_X-Oto-Did=" .. did .. ",sip_h_X-Oto-Caller=" .. from .. ",leg_timeout=45}"
C.log("NOTICE", "INBOUND did=" .. did .. " user=" .. owner .. " from=" .. from .. " uuid=" .. uuid)
session:execute("bridge", vars .. contact)
if session:ready() and not session:answered() then
  local disp = session:getVariable("originate_disposition") or "NO_ANSWER"
  if disp == "SUCCESS" or disp == "" then disp = "NO_ANSWER" end
  session:hangup(disp)
end
