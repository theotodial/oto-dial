for _, f in ipairs({"otodial_common","otodial_outbound","otodial_inbound"}) do
  local fn, err = loadfile("/etc/freeswitch/scripts/" .. f .. ".lua")
  stream:write(f .. ": " .. (fn and "OK" or ("ERR " .. tostring(err))) .. "\n")
end
