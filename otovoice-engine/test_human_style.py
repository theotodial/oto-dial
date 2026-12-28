import random, sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from human_style import normalize, SpeechStyler, detect_mood, mood_speed, ShortTurnGuard, is_correction, cartesia_emotion, unlisted_topic, is_confirming

def eq(a, b):
    assert a == b, f"{a!r} != {b!r}"

eq(normalize("Hmmmm yuppp! that can workkkk"), "Hmm yup! that can work")
eq(normalize("anddddd i'll beee rightt backkk, okayyyyyyyyyy."), "and i'll be right back, okay.")
# Aura-2 misreads stretched / doubled spellings; they come back as clean words.
eq(normalize("Awwww, perfectt, aahhhh okayy"), "Aww, perfect, ah okay")
eq(normalize("Scott and Glenn will add it at Mann Street"), "Scott and Glenn will add it at Mann Street")
# Cartesia keeps native expressions: laughs become [laughter], SSML tags pass through.
eq(normalize("Haha, totally!", "cartesia"), "[laughter] totally!")
eq(normalize('<emotion value="sympathetic"/> Aww sooo sorry [laughter]', "cartesia"), '<emotion value="sympathetic"/> Aww so sorry [laughter]')
s = SpeechStyler("natural", provider="cartesia")
s.reset(); out = s.style_clause("Haha, sure thing.", user_text="it hurts", mood="pain")
assert "laughter" not in out and "aha" not in out.lower(), out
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

def turn(clauses):
    g = ShortTurnGuard()
    return "".join(g.accept(c) for c in clauses)

# One short sentence per turn: a lead reaction doesn't end it, anything after the sentence is dropped.
eq(turn(["Oh no!", " Tooth pain is the worst—", " let's get you in today.", " We also have parking."]), "Oh no! Tooth pain is the worst— let's get you in today.")
eq(turn(["Sure.", " What day works best for you?", " And what time?"]), "Sure. What day works best for you?")
eq(turn(["Oh, sorry about that!", " Go ahead—"]), "Oh, sorry about that!")
# Hard cut at the first sentence end once 4+ words were spoken: paragraphs never reach TTS.
eq(turn(["Great question!", " Our new patient special is ninety-nine dollars.", " It includes X-rays.", " We also take most insurance."]), "Great question! Our new patient special is ninety-nine dollars.")
eq(turn(["Yeah, we can do that.", " What time works?"]), "Yeah, we can do that.")
# Confirm turns (email / phone / date read-backs) may use a second short sentence.
eq(turn(["So that's sam at gmail dot com.", " And your number is five five five, one two one two?", " Anything else?"]), "So that's sam at gmail dot com. And your number is five five five, one two one two?")
assert is_confirming("my email is sam@x.com") and is_confirming("call me at 555-123-4567") and is_confirming("March 14 at 3") and not is_confirming("how much is a cleaning")
g = ShortTurnGuard(); g.reset(confirm=True)
eq("".join(g.accept(c) for c in ["Got it, January fifth works.", " I'll text you a reminder.", " See you then!"]), "Got it, January fifth works. I'll text you a reminder.")
g = ShortTurnGuard(); g.accept("Our cleaning special is ninety-nine dollars."); g.accept(" More.")
eq(g.spoken, "Our cleaning special is ninety-nine dollars.")
# Run-on past the hard cap ends at the last beat (comma/dash), never mid-phrase.
eq(turn(["Okay,", " so our $99 new patient special covers exam,", " X-rays,", " and cleaning—will you be using insurance or self-pay?"]), "Okay, so our $99 new patient special covers exam, X-rays, and cleaning.")
for clauses in (["Hmm, let's see, we have a ton of options for that and I can walk you through every single one of them right now if you like"],):
    out = turn(clauses)
    assert len(out.split()) <= 15 and out.endswith("."), out
g = ShortTurnGuard()
assert g.max_tokens == 32 and not any(g.token() for _ in range(31)) and g.token()
assert is_correction("No, I said Tuesday") and is_correction("that's not what I said") and not is_correction("No I don't have insurance")
eq(cartesia_emotion("content", "pain"), "sympathetic")
eq(cartesia_emotion("auto", "neutral"), None)
eq(cartesia_emotion("warm-ish", "neutral"), None)
kb = "Services: cleanings, fillings, crowns, emergency visits, nitrous oxide sedation. Insurance: Delta Dental, Aetna."
eq(unlisted_topic("Do you guys also see kids, like my six year old?", kb), "kids, like")
eq(unlisted_topic("Do you do implants?", kb), "implants")
eq(unlisted_topic("Do you take Humana insurance?", kb), "Humana insurance")
eq(unlisted_topic("Do you take Aetna?", kb), None)
eq(unlisted_topic("Is sedation available?", kb), None)
eq(unlisted_topic("Do you have any openings Tuesday?", kb), None)
eq(unlisted_topic("How much is a cleaning?", kb), None)
print("human_style ok")
