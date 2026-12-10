-- Lab test far end: answer, two short 800 Hz tones, then echo the caller's audio back.
session:answer()
session:execute("sched_hangup", "+" .. (session:getVariable("lab_hangup_after") or "45") .. " NORMAL_CLEARING")
session:execute("playback", "tone_stream://%(1500,500,800);loops=2")
session:execute("echo")
