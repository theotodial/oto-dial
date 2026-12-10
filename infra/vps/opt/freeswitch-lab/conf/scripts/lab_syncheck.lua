local fn, err = loadfile("/etc/freeswitch/scripts/lab_tone_echo.lua"); stream:write("lab_tone_echo: " .. (fn and "OK" or tostring(err)) .. "\n")
