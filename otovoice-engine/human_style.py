"""Human speech styling for the OTO Voice engine (pure Python, no Pipecat imports).

Rules come from listening tests against Deepgram Aura-2 (helena, andromeda, thalia):
- Works naturally: "Hmm,", "Mm-hmm", "Uh-huh", "Oh,", "Ooh,", "Aww,", "Oof,", "Ouch,", "Ah,",
  "Haha," (renders as a short laugh), "Yup", "Alrighty", lemme / gonna / wanna / gotcha / gimme,
  em-dashes (~200 ms beat), commas (~150 ms), one "..." (~0.5-1 s thinking pause), tag questions ("okay?").
- Breaks or gets misread: stretched letters ("anddddd" -> "and d, Ed", "Riiight" -> "Rie",
  "Sooo" -> "Sue", "Nooo" -> "Noah"), "Hehe"/"Heh" -> "Hey", a bare "Ha!" -> "Hi", stage directions.
So the styler keeps the human sounds, collapses stretched spellings back to real words, turns
other laughs into "Haha", limits long pauses, and adds an occasional "thinking" filler.

Cartesia Sonic (provider="cartesia") renders real non-verbals: laughs become Cartesia's native
"[laughter]" tag and its SSML tags (<emotion/>, <break/>, <speed/>, <volume/>) pass through untouched.

ShortTurnGuard keeps every reply to phone length: one short sentence (a leading "Oh no!" style
reaction doesn't count as the sentence), a soft word cap at a clause boundary, a hard word cap,
and a spoken-token ceiling.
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
# "perfectt", "rightt", "backk", "workk", "okayy": a doubled final letter after a consonant is never real English
# (real words/names like "Scott", "Glenn", "Mann", "butt", "add" keep theirs).
DOUBLE_TAIL = re.compile(r"\b([A-Za-z]*[b-df-hj-np-tv-xzB-DF-HJ-NP-TV-XZ])([b-dg-hj-kmnp-rtv-xB-DG-HJ-KMNP-RTV-X])\2\b")
DOUBLE_Y = re.compile(r"\b([A-Za-z]{2,})[yY]{2,}\b")
DOUBLE_TAIL_KEEP = {"butt", "watt", "mitt", "putt", "mutt", "matt", "jinn", "nutt", "pitt", "witt", "kidd", "todd", "dodd", "budd", "redd", "rudd", "webb", "lamm", "hamm"}
CARTESIA_TAG = re.compile(r"\[laughter\]|<\s*/?\s*(?:emotion|break|speed|volume|spell)\b[^>]*>", re.I)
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


def _collapse_double_tail(m):
    word = m.group(0)
    if word.lower() in DOUBLE_TAIL_KEEP or len(word) < 4:
        return word
    return word[:-1]


def collapse_stretches(t: str) -> str:
    """Stretched spellings -> real words: "okayyyy" -> "okay", "perfectt" -> "perfect", "workkk" -> "work"."""
    t = STRETCH.sub(lambda m: m.group(1), t)
    t = DOUBLE_Y.sub(lambda m: m.group(1) + "y", t)
    t = DOUBLE_TAIL.sub(_collapse_double_tail, t)
    return t


def normalize(text: str, provider: str = "deepgram") -> str:
    """Make one clause sound right on the active TTS without changing its meaning."""
    if not text:
        return text
    cartesia = provider == "cartesia"
    t = text
    tags = []
    if cartesia:
        # Protect Cartesia's native expressions so nothing below rewrites them.
        def _keep(m):
            tags.append(m.group(0))
            return f"\u0001{len(tags) - 1}\u0001"
        t = CARTESIA_TAG.sub(_keep, t)
    t = STAGE_LAUGH.sub("[laughter]" if cartesia else "Haha,", t)
    if cartesia:
        t = t.replace("[laughter]", "\u0002")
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
    # Stretched spellings ("okayyyy", "sooo", "anddddd", "workkk", "perfectt") -> the real word.
    t = collapse_stretches(t)
    if cartesia:
        # Cartesia laughs for real: "Haha," -> its native [laughter] non-verbal.
        t = re.sub(r"\bhaha[,!.]?", "\u0002", t, flags=re.I)
    t = DASHES.sub("\u2014", t)
    for rx, rep in CONTRACTIONS:
        t = rx.sub(rep, t)
    for rx, rep in ROBOTIC:
        t = rx.sub(rep, t)
    t = re.sub(r"\s{2,}", " ", t)
    t = re.sub(r"\s+([,.!?])", r"\1", t)
    t = re.sub(r",\s*,", ",", t)
    if cartesia:
        t = t.replace("\u0002", "[laughter]")
        t = re.sub(r"\u0001(\d+)\u0001", lambda m: tags[int(m.group(1))], t)
    return t


class SpeechStyler:
    """Per-response state: at most one long pause, occasional thinking filler, no repeats."""

    def __init__(self, style: str = "natural", rng: random.Random | None = None, provider: str = "deepgram"):
        self.style = style if style in ("subtle", "natural", "expressive") else "natural"
        self.provider = provider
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

    def style_clause(self, clause: str, user_text: str = "", mood: str = "neutral", provider: str | None = None) -> str:
        prov = provider or self.provider
        out = normalize(clause, prov)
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
                out = re.sub(r"\bhaha[,!.]?\s*|\[laughter\]\s*", "", out, flags=re.I)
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


# ---------------------------------------------------------------------------------------------
# Phone-length turns

SENTENCE_END = re.compile(r"[.!?](?=\s|$)")


# Turns that read back an email, phone number or date may need a second short sentence.
CONFIRM_RE = re.compile(
    r"@|\b\w+\s+at\s+\w+\s+dot\s+(com|net|org|co|io|edu|us)\b|\bdot\s+com\b|\bemail\b|e-mail|"
    r"\b\d{3}[\s.-]?\d{3}[\s.-]?\d{4}\b|\bphone\s+number\b|\bnumber\s+is\b|"
    r"(\b(zero|oh|one|two|three|four|five|six|seven|eight|nine)\b[\s,-]+){5,}|"
    r"\b(jan(uary)?|feb(ruary)?|march|april|june|july|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?)\s+\d{1,2}|"
    r"\b\d{1,2}/\d{1,2}(/\d{2,4})?\b|\bdate of birth\b|\bbirthday\b",
    re.I,
)


def is_confirming(*texts: str) -> bool:
    """True when this turn is about reading back / confirming an email, phone number or date."""
    return any(t and CONFIRM_RE.search(t) for t in texts)


class ShortTurnGuard:
    """Code-level hard cap: one short sentence per turn, then stop (prompt rules alone get ignored).

    - Streaming cut at the FIRST sentence end (. ? !) once >= min_words words were emitted, so a quick
      reaction ("Oh no!", "Yup!") stays attached to the sentence that follows it.
    - Confirm turns (email / phone / date read-backs) may use up to confirm_sentences sentences.
    - Soft cap: at a clause boundary past soft_words, the turn ends. Hard cap: a run-on is cut at hard_words.
    - Token ceiling: max_tokens streamed spoken tokens (gpt-oss hidden reasoning is not counted).
    """

    def __init__(self, min_words: int = 4, soft_words: int = 12, hard_words: int = 15, max_tokens: int = 32,
                 confirm_sentences: int = 2, confirm_hard_words: int = 30):
        self.min_words = min_words
        self.soft_words = soft_words
        self.hard_words = hard_words
        self.max_tokens = max_tokens
        self.confirm_sentences = confirm_sentences
        self.confirm_hard_words = confirm_hard_words
        self.reset()

    def reset(self, confirm: bool = False):
        self.words = 0
        self.tokens = 0
        self.sentences = 0
        self.capped = False
        self.trimmed = False
        self.confirm = bool(confirm)
        self.spoken = ""

    def _limits(self):
        if self.confirm:
            return self.confirm_sentences, self.confirm_hard_words, self.confirm_hard_words
        return 1, self.soft_words, self.hard_words

    def token(self) -> bool:
        """Count one streamed token; True once the spoken budget is used up."""
        self.tokens += 1
        budget = self.max_tokens * (2 if self.confirm else 1)
        return self.tokens >= budget

    def accept(self, clause: str) -> str:
        """Returns the part of this clause to speak ("" once the turn is complete)."""
        if self.capped or not clause or not clause.strip():
            return ""
        if not self.confirm and is_confirming(clause):
            self.confirm = True
        max_sent, soft_words, hard_words = self._limits()
        # An em-dash is a spoken beat: let it be a cut point too ("cleaning\u2014will" -> "cleaning\u2014 will").
        clause = re.sub(r"\u2014(?=\S)", "\u2014 ", clause)
        parts = clause.split(" ")
        out = []
        count = self.words
        for i, part in enumerate(parts):
            out.append(part)
            if part.strip():
                count += 1
            if part.strip() and SENTENCE_END.search(part) and part.rstrip()[-1:] in ".!?" and count >= self.min_words:
                self.sentences += 1
                if self.sentences >= max_sent:
                    self.capped = True
                    self.trimmed = i < len(parts) - 1 and any(p.strip() for p in parts[i + 1:])
                    break
            if count >= hard_words:
                # Run-on: end at the last comma/dash beat inside this clause when there is one.
                c = self.words
                cut = None
                for j, p in enumerate(out):
                    if p.strip():
                        c += 1
                    if j < len(out) - 1 and c >= self.min_words and re.search(r"[,;:\u2014]$", p.strip()):
                        cut = (j, c)
                if cut:
                    out = out[: cut[0] + 1]
                    count = cut[1]
                self.capped = True
                self.trimmed = True
                break
        self.words = count
        text = " ".join(out).replace("\u2014 ", "\u2014")
        if not self.capped and self.words >= soft_words and re.search(r"[,.!?;:\u2014]$", text.rstrip()):
            self.capped = True
        if self.capped:
            text = re.sub(r"[\s,;:\u2014-]+$", "", text.rstrip())
            if text and text[-1] not in ".!?":
                text += "."
        if text.strip():
            self.spoken = (self.spoken + (" " if self.spoken and not text[:1].isspace() else "") + text).strip() if self.spoken else text.strip()
        return text

    def finish_text(self, text: str) -> str:
        """Final flush when the model's stream ends."""
        return self.accept(text)


CORRECTION_RE = re.compile(
    r"\b(i said|i meant|that'?s not what i (?:said|meant)|you got (?:it|that) wrong|that'?s (?:wrong|not right|incorrect)|"
    r"no,? (?:it'?s|it was|i said|my name|not)|not (?:that|what i)|actually,? (?:it'?s|my|i said|i meant)|you misheard)\b",
    re.I,
)


def is_correction(text: str) -> bool:
    return bool(CORRECTION_RE.search(text or ""))


# Cartesia Sonic emotions (docs.cartesia.ai, generation_config.emotion). "auto" lets the model read the text.
CARTESIA_EMOTIONS = {
    "neutral", "happy", "excited", "enthusiastic", "elated", "euphoric", "triumphant", "amazed", "surprised",
    "flirtatious", "curious", "content", "peaceful", "serene", "calm", "grateful", "affectionate", "trust",
    "sympathetic", "anticipation", "mysterious", "angry", "mad", "outraged", "frustrated", "agitated", "threatened",
    "disgusted", "contempt", "envious", "sarcastic", "ironic", "sad", "dejected", "melancholic", "disappointed",
    "hurt", "guilty", "bored", "tired", "rejected", "nostalgic", "wistful", "apologetic", "hesitant", "insecure",
    "confused", "resigned", "anxious", "panicked", "alarmed", "scared", "proud", "confident", "distant", "skeptical",
    "contemplative", "determined",
}
# The caller's mood steers the voice's emotion; neutral uses the agent's chosen base emotion.
MOOD_EMOTION = {"pain": "sympathetic", "anxious": "calm", "upset": "apologetic", "rushed": "confident", "playful": "happy"}


def cartesia_emotion(base: str, mood: str = "neutral"):
    """Emotion for this turn, or None to let Cartesia infer it from the words."""
    if mood in MOOD_EMOTION:
        return MOOD_EMOTION[mood]
    base = (base or "").strip().lower()
    return base if base in CARTESIA_EMOTIONS else None


# ---------------------------------------------------------------------------------------------
# Knowledge grounding: "Do you see kids?" when kids aren't in the clinic KB -> explicit no-guess nudge.

ASK_SERVICE = [
    re.compile(r"\b(?:do|does|can|could|will|would)\s+(?:you|y'?all|you guys|your (?:office|clinic|practice|team|doctors?|dentists?))\s+"
               r"(?:also\s+|guys\s+|even\s+|still\s+)?(?:see|treat|take|accept|do|offer|have|work with|handle|perform|provide|cover|bill|fix|place|carry|deal with)\s+"
               r"(?P<topic>[^?.!]{2,60})", re.I),
    re.compile(r"\b(?:is|are)\s+(?P<topic>[^?.!]{2,40}?)\s+(?:covered|included|available|offered|an option)\b", re.I),
    re.compile(r"\bwhat about\s+(?P<topic>[^?.!]{2,40})", re.I),
]
TOPIC_STOP = set("""a an the any some like for my our your also kind kinds of type types people patients patient me him her them
with and or too as well here there that this it on in at to year years old age aged month months guys you y'all do does
really even still just maybe please little small young who what is are be been being i we he she they their his its one
two three four five six seven eight nine ten eleven twelve couple few lot lots stuff things thing work done get kinda
sort right now insurance insurances plan plans dental dentistry tooth teeth care service services treatment
treatments procedure procedures coverage policy policies option options visit visits accept""".split())
SCHEDULING = re.compile(r"\b(opening|openings|appointment|appointments|slot|slots|availab\w*|time|times|today|tonight|tomorrow|"
                        r"monday|tuesday|wednesday|thursday|friday|saturday|sunday|morning|afternoon|evening|week|weekend|"
                        r"parking|hours|address|location|question|minute|second|moment|room|space|spot)\b", re.I)
SYNONYMS = {
    "kid": ("kid", "child", "children", "pediatric", "paediatric", "family", "families", "minor", "teen"),
    "child": ("kid", "child", "children", "pediatric", "paediatric", "family", "families"),
    "son": ("kid", "child", "children", "pediatric", "family"),
    "daughter": ("kid", "child", "children", "pediatric", "family"),
    "toddler": ("toddler", "kid", "child", "children", "pediatric"),
    "baby": ("baby", "infant", "toddler", "pediatric"),
    "teen": ("teen", "adolescent", "kid", "child", "children"),
    "senior": ("senior", "elderly", "older adult", "geriatric"),
    "sedation": ("sedation", "sedat", "nitrous", "laughing gas", "sleep dentistry", "iv "),
    "implant": ("implant",),
    "invisalign": ("invisalign", "clear aligner", "aligner"),
    "brace": ("brace", "orthodont", "invisalign", "aligner"),
    "whitening": ("whiten",),
    "medicaid": ("medicaid",),
    "medicare": ("medicare",),
}


def _stem(w: str) -> str:
    w = w.lower().strip("'\"")
    if w.endswith("ies") and len(w) > 4:
        return w[:-3] + "y"
    if w.endswith("ren") and w.startswith("child"):
        return "child"
    if w.endswith("s") and not w.endswith("ss") and len(w) > 3:
        return w[:-1]
    return w


def unlisted_topic(question: str, kb_text: str):
    """The asked-about service/group if none of its words (or synonyms) appear in the KB, else None."""
    if not question or not kb_text:
        return None
    kb = kb_text.lower()
    for rx in ASK_SERVICE:
        m = rx.search(question)
        if not m:
            continue
        topic = m.group("topic").strip(" ,;:-")
        topic = re.split(r"\b(?:because|since|cause|cuz|my|so|but)\b", topic, maxsplit=1, flags=re.I)[0].strip(" ,;:-") or topic
        if SCHEDULING.search(topic):
            return None
        words = [_stem(w) for w in re.findall(r"[A-Za-z][A-Za-z'\-]+", topic)]
        words = [w for w in words if w not in TOPIC_STOP and len(w) > 2]
        if not words:
            return None
        for w in words:
            for s in SYNONYMS.get(w, (w,)):
                if s in kb:
                    return None
        return topic[:60]
    return None
