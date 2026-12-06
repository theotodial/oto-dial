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

local function current_contacts()
  local c = C.trim(api:executeString("sofia_contact webrtc/" .. owner .. "@" .. C.domain()))
  if c == "" or c:find("error/", 1, true) then return "" end
  return c
end
-- The Otodial Android app registers with a Contact user starting "otoapp".
local function has_app(c) return c ~= "" and c:find("otoapp", 1, true) ~= nil end
local function wait_ms(name, default)
  local v = tonumber(C.trim(api:executeString("global_getvar " .. name)) or "")
  return v or default
end

local contact = current_contacts()
-- Native app users (flag synced by the backend): the backend has just sent an FCM push from the
-- otodial::inbound_ring event above; give the phone a moment to wake and register before ringing.
local push = C.trim(api:executeString("db select/otodial_push/" .. owner)) == "1"
if push and not has_app(contact) then
  local max_wait = (contact == "") and wait_ms("otodial_push_wait_ms", 15000) or wait_ms("otodial_push_wait_web_ms", 4000)
  session:execute("ring_ready")
  local waited = 0
  while waited < max_wait and session:ready() do
    session:sleep(500)
    waited = waited + 500
    contact = current_contacts()
    if has_app(contact) then break end
  end
  C.log("NOTICE", "INBOUND-PUSH-WAIT did=" .. did .. " user=" .. owner .. " waited_ms=" .. waited ..
    " app=" .. tostring(has_app(contact)) .. " uuid=" .. uuid)
  if not session:ready() then return end
end
if contact == "" then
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
local t0 = os.time()
session:execute("bridge", vars .. contact)
-- Stale app registration (phone was killed, its WebSocket is gone): the bridge fails at once.
-- For push users, wait for the phone (woken by FCM) to register afresh and try once more.
if push and session:ready() and not session:answered() and (os.time() - t0) <= 3 then
  local before = contact
  local waited = 0
  local max_wait = wait_ms("otodial_push_wait_ms", 15000)
  while waited < max_wait and session:ready() do
    session:sleep(500)
    waited = waited + 500
    local now = current_contacts()
    if now ~= "" and now ~= before and has_app(now) then contact = now break end
  end
  C.log("NOTICE", "INBOUND-PUSH-RETRY did=" .. did .. " user=" .. owner .. " waited_ms=" .. waited .. " uuid=" .. uuid)
  if session:ready() and contact ~= before then
    session:execute("bridge", vars .. contact)
  end
end
if session:ready() and not session:answered() then
  local disp = session:getVariable("originate_disposition") or "NO_ANSWER"
  if disp == "SUCCESS" or disp == "" then disp = "NO_ANSWER" end
  session:hangup(disp)
end
