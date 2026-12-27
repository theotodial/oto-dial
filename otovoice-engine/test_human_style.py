import random, sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from human_style import normalize, SpeechStyler, detect_mood, mood_speed

def eq(a, b):
    assert a == b, f"{a!r} != {b!r}"

eq(normalize("Hmmmm yuppp! that can workkkk"), "Hmm yup! that can work")
eq(normalize("anddddd i'll beee rightt backkk, okayyyyyyyyyy."), "and i'll be rightt back, okay.")
eq(normalize("Hehe, totally."), "Haha, totally.")
eq(normalize("*laughs* fair enough!"), "Haha, fair enough!")
eq(normalize("Sooo, what day works?"), "So, what day works?")
eq(normalize("Mmhmm, got it"), "Mm-hmm, got it")
eq(normalize("Certainly! I am checking that now."), "Sure, I'm checking that now.")
eq(normalize("what time it is"), "what time it is")
eq(normalize("Perfect -- see you then"), "Perfect\u2014see you then")
s = SpeechStyler("expressive", rng=random.Random(1))
s.reset(); a = s.style_clause("Perfect... see you then... okay?")
assert a.count("...") <= 1, a
eq(detect_mood("my tooth really hurts"), "pain")
eq(detect_mood("haha you're funny", "pain"), "pain")
eq(detect_mood("I'm driving, make it quick"), "rushed")
eq(detect_mood("ok", "rushed"), "rushed")
assert mood_speed(1.08, "pain") < 1.0 and mood_speed(1.08, "rushed") > 1.1
s = SpeechStyler("expressive", rng=random.Random(3))
hits = 0
for i in range(40):
    s.reset(); out = s.style_clause("Our special is ninety-nine dollars.", user_text="how much is a cleaning?")
    hits += out != "Our special is ninety-nine dollars."
assert 8 < hits < 32, hits
s.reset(); out = s.style_clause("Haha, sure thing.", user_text="it hurts", mood="pain")
assert "aha" not in out.lower(), out
print("human_style ok")
