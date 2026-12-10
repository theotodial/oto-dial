-- Shared helpers for Otodial dialplan scripts.
local M = {}
function M.digits(s) local r = (tostring(s or "")):gsub("[^%d]", "") return r end
-- +1 US/Canada (NANP) only; returns "+1NXXNXXXXXX" or nil
function M.nanp(s)
  local d = M.digits(s)
  if #d == 10 then d = "1" .. d end
  if #d ~= 11 or not d:match("^1[2-9]%d%d[2-9]%d%d%d%d%d%d$") then return nil end
  return "+" .. d
end
function M.trim(s) local r = (tostring(s or "")):gsub("^%s+", "") r = r:gsub("%s+$", "") return r end
function M.is_oid(s) return s ~= nil and #s == 24 and s:match("^%x+$") ~= nil end
function M.domain()
  local d = freeswitch.getGlobalVariable("otodial_sip_domain")
  if d == nil or d == "" then d = "otodial.com" end
  return d
end
function M.log(level, msg) freeswitch.consoleLog(level, "[otodial] " .. msg .. "\n") end
return M
