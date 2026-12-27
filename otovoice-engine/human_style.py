"""Human speech styling for the OTO Voice engine (pure Python, no Pipecat imports).

Rules come from listening tests against Deepgram Aura-2 (helena, andromeda, thalia):
- Works naturally: "Hmm,", "Mm-hmm", "Uh-huh", "Oh,", "Ooh,", "Aww,", "Oof,", "Ouch,", "Ah,",
  "Haha," (renders as a short laugh), "Yup", "Alrighty", lemme / gonna / wanna / gotcha / gimme,
  em-dashes (~200 ms beat), commas (~150 ms), one "..." (~0.5-1 s thinking pause), tag questions ("okay?").
- Breaks or gets misread: stretched letters ("anddddd" -> "and d, Ed", "Riiight" -> "Rie",
  "Sooo" -> "Sue", "Nooo" -> "Noah"), "Hehe"/"Heh" -> "Hey", a bare "Ha!" -> "Hi", stage directions.
So the styler keeps the human sounds, collapses stretched spellings back to real words, turns
other laughs into "Haha", limits long pauses, and adds an occasional "thinking" filler.
"""

import random
import re

REACTION_START = re.compile(
    r"^\s*(oh|ooh|ah|ahh|aw+|hmm|mm|mm-hmm|um|uh|uh-huh|haha|yeah|yep|yup|okay|ok|sure|totally|gotcha|got it|"
    r"perfect|great|nice|alright|alrighty|oof|ouch|no worries|absolutely|right|so|well|lemme|of course|"
    r"hey|hi|hello|thanks|thank you|aww|sorry|i'm so sorry|yes|no|good|awesome|cool|wonderful)\b",
    re.I,
)
LOOKUP_Q = re.compile(
    r"\b(how much|price|pricing|cost|costs|charge|fee|special|promo|promotion|deal|discount|insurance|accept|"
    r"cover|covered|open|opening|openings|available|availability|slot|appointment|when can|what time|hours|"
    r"tomorrow|today|this week|next week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b",
    re.I,
)

# Spoken only when the LLM is slow to start (masks a rare Groq spike like a person thinking).
WAIT_FILLERS = ["Mm, one sec—", "Hmm, lemme see—", "Okay, gimme one sec—"]
WAIT_FILLERS_CALM = ["Okay, one moment—", "Mm-hmm, one sec—"]

THINKING_FILLERS = ["Hmm, ", "Mm, ", "Okay, so ", "Lemme see, ", "Hmm, lemme see... ", "Oh, okay, "]
CALM_FILLERS = ["Okay, ", "Mm-hmm, ", "Okay, so "]

STAGE_LAUGH = re.compile(r"[\*\(\[]\s*(laughs?|laughing|chuckles?|chuckling|giggles?|giggling)\s*[\*\)\]]", re.I)
STAGE_OTHER = re.compile(r"\*[^*\n]{1,40}\*|\[[^\]\n]{1,40}\]|\((?:sighs?|pauses?|smiles?|clears throat|beat)\)", re.I)
EMOJI = re.compile("[\U0001F300-\U0001FAFF\u2600-\u27BF\uFE0F]")
LAUGHS = re.compile(r"\b(?:ha(?:ha)+h?|hehe+|hihi+|heh|lol|lmao|haha+)\b", re.I)
BARE_HA = re.compile(r"(^|[\s,])ha!", re.I)
HMM = re.compile(r"\b(?:hm+|hmm+|hrm+|hmmm+)\b", re.I)
MMHMM = re.compile(r"\b(?:m+-?h+m+|mm+-?hmm+|mhm+)\b", re.I)
BARE_MM = re.compile(r"\bm{2,}\b", re.I)
UMS = re.compile(r"\bu+m+\b", re.I)
UHS = re.compile(r"\bu+h+\b(?!-)", re.I)
OHS = re.compile(r"\bo+h+\b", re.I)
AHS = re.compile(r"\ba+h+\b", re.I)
AWS = re.compile(r"\ba+w+\b", re.I)
OOHS = re.compile(r"\bo{2,}h+\b", re.I)
STRETCH = re.compile(r"([A-Za-z])\1{2,}")
DASHES = re.compile(r"\s*(?:--|\u2013|\s-\s)\s*")
ELLIPSIS = re.compile(r"\s*(?:\u2026|\.{2,})\s*")

CONTRACTIONS = [
    (re.compile(r"\bI am (?=[a-z])"), "I'm "),
    (re.compile(r"\bI will (?=[a-z])"), "I'll "),
    (re.compile(r"\b([Ww])e are (?=[a-z])"), r"\1e're "),
    (re.compile(r"\b([Yy])ou are (?=[a-z])"), r"\1ou're "),
    (re.compile(r"\b([Yy])ou will (?=[a-z])"), r"\1ou'll "),
    (re.compile(r"\b([Ww])e will (?=[a-z])"), r"\1e'll "),
    (re.compile(r"\b([Ii])t is (?=[a-z])"), r"\1t's "),
    (re.compile(r"\b([Tt])hat is (?=[a-z])"), r"\1hat's "),
    (re.compile(r"\b([Tt])here is (?=[a-z])"), r"\1here's "),
    (re.compile(r"\b([Dd])o not\b"), r"\1on't"),
    (re.compile(r"\b([Dd])oes not\b"), r"\1oesn't"),
    (re.compile(r"\b([Cc])annot\b"), r"\1an't"),
    (re.compile(r"\b([Ll])et us\b"), r"\1et's"),
]
ROBOTIC = [
    (re.compile(r"\bcertainly[!,.]?\s*", re.I), "Sure, "),
    (re.compile(r"\bI(?:'d| would) be (?:happy|glad) to (?:assist|help)(?: you)?(?: with that)?[!.,]?\s*", re.I), ""),
    (re.compile(r"\bhow (?:may|can) I assist you(?: today)?\??", re.I), "how can I help?"),
    (re.compile(r"\bI apologi[sz]e for (?:any|the) inconvenience\b", re.I), "sorry about that"),
    (re.compile(r"\bthank you for your patience\b", re.I), "thanks for hanging in there"),
]


def _case_like(src: str, word: str) -> str:
    return word[:1].upper() + word[1:] if src[:1].isupper() else word


def normalize(text: str) -> str:
    """Make one clause sound right on Aura-2 without changing its meaning."""
    if not text:
        return text
    t = text
    t = STAGE_LAUGH.sub("Haha,", t)
    t = STAGE_OTHER.sub("", t)
    t = EMOJI.sub("", t)
    t = t.replace("**", "").replace("__", "").replace("#", "")
    t = t.replace("‑", "-").replace("‐", "-").replace(" ", " ").replace(" ", " ")
    t = MMHMM.sub(lambda m: _case_like(m.group(0), "mm-hmm"), t)
    t = LAUGHS.sub(lambda m: _case_like(m.group(0), "haha"), t)
    t = BARE_HA.sub(lambda m: m.group(1) + "Haha!", t)
    t = HMM.sub(lambda m: _case_like(m.group(0), "hmm"), t)
    t = BARE_MM.sub(lambda m: _case_like(m.group(0), "mm"), t)
    t = UMS.sub(lambda m: _case_like(m.group(0), "um"), t)
    t = UHS.sub(lambda m: _case_like(m.group(0), "uh"), t)
    t = OOHS.sub(lambda m: _case_like(m.group(0), "ooh"), t)
    t = OHS.sub(lambda m: _case_like(m.group(0), "oh"), t)
    t = AHS.sub(lambda m: _case_like(m.group(0), "ah"), t)
    t = AWS.sub(lambda m: _case_like(m.group(0), "aww"), t)
    # Stretched spellings ("okayyyy", "sooo", "anddddd", "workkk") -> the real word.
    t = STRETCH.sub(lambda m: m.group(1), t)
    t = DASHES.sub("\u2014", t)
    for rx, rep in CONTRACTIONS:
        t = rx.sub(rep, t)
    for rx, rep in ROBOTIC:
        t = rx.sub(rep, t)
    t = re.sub(r"\s{2,}", " ", t)
    t = re.sub(r"\s+([,.!?])", r"\1", t)
    t = re.sub(r",\s*,", ",", t)
    return t


class SpeechStyler:
    """Per-response state: at most one long pause, occasional thinking filler, no repeats."""

    def __init__(self, style: str = "natural", rng: random.Random | None = None):
        self.style = style if style in ("subtle", "natural", "expressive") else "natural"
        self.rng = rng or random.Random()
        self.last_filler = ""
        self.turns = 0
        self.reset()

    def reset(self):
        self.ellipses = 0
        self.first = True

    def _limit_pauses(self, clause: str) -> str:
        def repl(m):
            before = clause[: m.start()].strip()
            short_lead = len(before.split()) <= 3
            if self.ellipses == 0 and short_lead and m.end() < len(clause):
                self.ellipses += 1
                return "... "
            return ", " if m.end() < len(clause) else "."
        return ELLIPSIS.sub(repl, clause)

    def style_clause(self, clause: str, user_text: str = "", mood: str = "neutral") -> str:
        out = normalize(clause)
        out = self._limit_pauses(out)
        if self.first and out.strip():
            self.first = False
            self.turns += 1
            if mood in ("upset", "rushed") or self.style == "subtle":
                out = re.sub(r"^\s*haha,?\s*", "", out, flags=re.I) if mood == "upset" else out
            elif not REACTION_START.match(out) and user_text and LOOKUP_Q.search(user_text):
                chance = 0.5 if self.style == "expressive" else 0.3
                if self.turns > 1 and self.rng.random() < chance:
                    pool = CALM_FILLERS if mood in ("pain", "anxious") else THINKING_FILLERS
                    choices = [f for f in pool if f != self.last_filler] or pool
                    filler = self.rng.choice(choices)
                    if "..." in filler:
                        self.ellipses += 1
                    self.last_filler = filler
                    body = out.lstrip()
                    if body[:2] != "I " and body[:2] != "I'":
                        body = body[:1].lower() + body[1:]
                    out = filler + body
            if mood in ("pain", "anxious", "upset"):
                out = re.sub(r"\bhaha[,!.]?\s*", "", out, flags=re.I)
                out = out[:1].upper() + out[1:]
        return out


MOOD_PATTERNS = [
    ("pain", re.compile(r"\b(pain|painful|hurts?|hurting|aches?|aching|toothache|swollen|swelling|bleed\w*|broke|broken|chipped|cracked|throbbing|killing me|emergency|abscess|infect\w*|knocked out|sensitive)\b", re.I)),
    ("anxious", re.compile(r"\b(scared|nervous|anxious|anxiety|afraid|terrified|fear|panic\w*|worried|freak\w* out|hate (?:the )?dentists?)\b", re.I)),
    ("upset", re.compile(r"\b(angry|furious|frustrat\w*|ridiculous|unacceptable|terrible|complain\w*|rude|waited forever|annoyed|upset|pissed)\b", re.I)),
    ("rushed", re.compile(r"\b(in a (?:rush|hurry)|hurry|busy|short on time|driving|at work|asap|make it (?:fast|quick)|real quick|no time|gotta go|quickly)\b", re.I)),
    ("playful", re.compile(r"(\b(haha+|lol|lmao|hehe|kidding|joking|funny|hilarious)\b|\U0001F602)", re.I)),
]
SERIOUS = ("pain", "anxious", "upset")

MOOD_HINTS = {
    "pain": "Caller mood update: they're in pain or hurt. Be extra gentle and calm, slightly slower, lead with real empathy (like \"Oh no, tooth pain is the worst\u2014let's get you seen fast.\"), then move quickly toward the soonest visit. No jokes, no laughing.",
    "anxious": "Caller mood update: they're nervous or scared. Be soft and reassuring, mention gentle or comfortable options when relevant, never rush them. No jokes.",
    "upset": "Caller mood update: they're upset. One sincere apology, calm and steady, no humor, focus on fixing it.",
    "rushed": "Caller mood update: they're busy or rushed. Be crisp and direct, skip small talk and fillers, get to the point fast.",
    "playful": "Caller mood update: they're friendly and joking. Smile through your words, match their energy; a light tasteful joke or a quick \"Haha,\" is welcome.",
}
MOOD_SPEED = {"pain": -0.1, "anxious": -0.08, "upset": -0.06, "rushed": 0.06, "playful": 0.02, "neutral": 0.0}


def detect_mood(text: str, current: str = "neutral") -> str:
    found = None
    for name, rx in MOOD_PATTERNS:
        if rx.search(text or ""):
            found = name
            break
    if not found:
        return current
    if current in SERIOUS and found == "playful":
        return current
    return found


def mood_speed(base: float, mood: str) -> float:
    return round(max(0.9, min(1.2, base + MOOD_SPEED.get(mood, 0.0))), 2)
