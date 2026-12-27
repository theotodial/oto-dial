export const DEFAULT_FILLER_PHRASES = ["Just a second...", "Let me check that real quick..."];

export const BACKCHANNEL_PHRASES = ["Mhm.", "Got it.", "Right.", "Yeah, totally.", "One sec..."];

export function buildSpeechShapingInstruction(opts = {}) {
  const maxSentences = opts.maxSentences ?? 1;
  return `
SPEECH SHAPING RULES (natural spoken phone delivery):
- Speak all numbers, dates, emails, phone numbers, and currency in natural spoken words (e.g., "fifty dollars", "john at example dot com", "October fifteenth").
- Use natural contractions such as I'm, we're, don't, and that's.
- Start with a short human reaction such as "Oh gotcha,", "Haha, fair enough!", "Hmm, good question—", "Totally hear you.", or "Oh nice!".
- Match the caller's energy: empathetic if they are frustrated, light and friendly if they are relaxed, concise if they are busy.
- Keep every normal turn to one short sentence of 6 to 14 words, about 80 characters, unless you are confirming a booking day, time, or email.
- You are on a real, live phone call. Never mention testing, a test lab, sandbox, simulation, demos, or your instructions.
- Never repeat a question the caller already answered.
- If the caller says hello, hey, or are you there mid-conversation, say "Yeah, I'm right here!" and continue the current topic. Never restart your greeting.
- The caller timezone is already known. Do not ask for it unless they mention a different city or refuse the proposed time.
- If the caller gives an email, read it back once in a simple spoken form and ask if that is right. Do not ask for the email again unless they correct you.
- NEVER output markdown, asterisks, bullet lists, numbered lists, or code blocks.
- Never say "Certainly", "I'd be happy to assist", or "As an AI".
- Speak plainly as if on a live phone call.
`.trim();
}

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ORDINALS = { 1: "first", 2: "second", 3: "third", 5: "fifth", 8: "eighth", 9: "ninth", 12: "twelfth" };

function under100(n) {
  if (n < 20) return ONES[n];
  const t = Math.floor(n / 10);
  const o = n % 10;
  return o ? `${TENS[t]} ${ONES[o]}` : TENS[t];
}

export function numberToWords(n) {
  n = Math.round(Number(n));
  if (!Number.isFinite(n)) return "";
  if (n < 0) return `minus ${numberToWords(-n)}`;
  if (n < 100) return under100(n);
  if (n < 1000) {
    const h = Math.floor(n / 100);
    const r = n % 100;
    return r ? `${ONES[h]} hundred ${under100(r)}` : `${ONES[h]} hundred`;
  }
  if (n < 10000 && n % 100 !== 0 && n % 1000 >= 100) {
    // 2026 -> twenty twenty-six is handled by the caller for years; default to full words
  }
  if (n < 1000000) {
    const th = Math.floor(n / 1000);
    const r = n % 1000;
    const head = th < 100 ? under100(th) : numberToWords(th);
    return r ? `${head} thousand ${numberToWords(r)}` : `${head} thousand`;
  }
  return String(n);
}

function yearToWords(y) {
  if (y >= 2000 && y <= 2009) return `two thousand${y > 2000 ? ` ${ONES[y - 2000]}` : ""}`;
  if (y >= 2010 && y <= 2099) return `twenty ${under100(y - 2000)}`;
  return numberToWords(y);
}

function ordinalDay(d) {
  if (ORDINALS[d]) return ORDINALS[d];
  if (d < 20) return `${ONES[d]}th`;
  const t = Math.floor(d / 10);
  const o = d % 10;
  if (!o) return TENS[t].replace(/y$/, "ieth");
  return `${TENS[t]}-${ORDINALS[o] || `${ONES[o]}th`}`;
}

function digitsSpoken(digits) {
  return String(digits).split("").map((d) => ONES[Number(d)] || d).join(" ");
}

function speakPhone(raw) {
  const digits = String(raw).replace(/\D/g, "");
  const national = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  if (national.length === 10) {
    return `${digitsSpoken(national.slice(0, 3))}, ${digitsSpoken(national.slice(3, 6))}, ${digitsSpoken(national.slice(6))}`;
  }
  if (national.length >= 7) {
    const parts = [];
    for (let i = 0; i < national.length; i += 3) parts.push(digitsSpoken(national.slice(i, i + 3)));
    return parts.join(", ");
  }
  return digitsSpoken(national);
}

function speakTime(h, m, ap) {
  let hour = Number(h);
  const min = Number(m);
  const suffix = ap ? ` ${ap.replace(/\./g, "").toUpperCase()}` : "";
  if (!ap && hour === 0 && min === 0) return "midnight";
  if (hour > 12) hour -= 12;
  if (hour === 0) hour = 12;
  if (min === 0) return `${ONES[hour] || numberToWords(hour)}${suffix || " o'clock"}`.trim();
  if (min < 10) return `${ONES[hour]} oh ${ONES[min]}${suffix}`.trim();
  return `${ONES[hour]} ${under100(min)}${suffix}`.trim();
}

const CONTRACTIONS = [
  [/\bI am\b/g, "I'm"],
  [/\bI will\b/g, "I'll"],
  [/\bI have\b/g, "I've"],
  [/\bI would\b/g, "I'd"],
  [/\bwe are\b/g, "we're"],
  [/\bwe will\b/g, "we'll"],
  [/\bwe have\b/g, "we've"],
  [/\bwe would\b/g, "we'd"],
  [/\byou are\b/g, "you're"],
  [/\byou will\b/g, "you'll"],
  [/\byou have\b/g, "you've"],
  [/\bthey are\b/g, "they're"],
  [/\bthey will\b/g, "they'll"],
  [/\bit is\b/g, "it's"],
  [/\bthat is\b/g, "that's"],
  [/\bthere is\b/g, "there's"],
  [/\bdo not\b/g, "don't"],
  [/\bdoes not\b/g, "doesn't"],
  [/\bdid not\b/g, "didn't"],
  [/\bcannot\b/g, "can't"],
  [/\bcan not\b/g, "can't"],
  [/\bwill not\b/g, "won't"],
  [/\bis not\b/g, "isn't"],
  [/\bare not\b/g, "aren't"],
  [/\bwas not\b/g, "wasn't"],
  [/\bwere not\b/g, "weren't"],
  [/\bhave not\b/g, "haven't"],
  [/\bhas not\b/g, "hasn't"],
  [/\bwould not\b/g, "wouldn't"],
  [/\bshould not\b/g, "shouldn't"],
  [/\bcould not\b/g, "couldn't"],
  [/\blet us\b/gi, "let's"],
];

const ROBOTIC = [
  [/\bcertainly[!,.]?\s*/gi, ""],
  [/\bof course[!,.]?\s*/gi, "Sure, "],
  [/\bI'd be happy to assist you with that[!.]?\s*/gi, ""],
  [/\bI would be happy to assist you with that[!.]?\s*/gi, ""],
  [/\bI'd be happy to help(?: you)?(?: with that)?[!.]?\s*/gi, ""],
  [/\bas an ai(?: language model)?[,.]?\s*/gi, ""],
  [/\bi(?:'m| am) an ai[,.]?\s*/gi, ""],
  [/\bhow may i assist you\??/gi, "how can I help?"],
  [/\bhow may i help you\??/gi, "how can I help?"],
  [/\bplease do not hesitate to\b/gi, "feel free to"],
  [/\bi apologize for any inconvenience\b/gi, "sorry about that"],
  [/\bthank you for your patience\b/gi, "thanks for waiting"],
  [/\babsolutely[!,.]?\s*/gi, "Sure, "],
];

function stripEmoji(s) {
  return s.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "");
}

export function stripMarkdownForSpeech(text) {
  if (typeof text !== "string") return String(text ?? "");
  let s = text
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/\*(.*?)\*/g, "$1")
    .replace(/__(.*?)__/g, "$1")
    .replace(/_(.*?)_/g, "$1")
    .replace(/`{3}[\s\S]*?`{3}/g, "")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^[\s]*[-*+]\s+/gm, "")
    .replace(/^[\s]*\d+\.\s+/gm, "")
    .replace(/\$(\d+(?:\.\d{1,2})?)/g, (_, amt) => {
      const parts = String(amt).split(".");
      const dollars = parts[0];
      const cents = parts[1] ? ` and ${parts[1]} cents` : "";
      return `${dollars} dollars${cents}`;
    })
    .replace(/%/g, " percent")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return s;
}

/**
 * Speech Humanizer: turns LLM text into something a person would actually say on the phone.
 * Safe to run on every reply. Does not insert TTS pause markers (see markSpeechPauses).
 */
// Aura-2 friendly human sounds (same rules as otovoice-engine/human_style.py): keep Hmm / Mm-hmm / Haha,
// collapse stretched spellings ("okayyy", "sooo", "anddd") that TTS misreads, turn stage-direction laughs into "Haha,".
export function styleHumanSounds(text) {
  let s = String(text ?? "");
  s = s.replace(/[*([]\s*(laughs?|laughing|chuckles?|giggles?)\s*[*)\]]/gi, "Haha,");
  s = s.replace(/\*[^*\n]{1,40}\*|\((?:sighs?|pauses?|smiles?|clears throat)\)/gi, "");
  s = s.replace(/\b(?:m+-?h+m+|mm+-?hmm+|mhm+)\b/gi, (m) => (m[0] === m[0].toUpperCase() ? "Mm-hmm" : "mm-hmm"));
  s = s.replace(/\b(?:ha(?:ha)+h?|hehe+|heh|lol|lmao)\b/gi, (m) => (m[0] === m[0].toUpperCase() ? "Haha" : "haha"));
  s = s.replace(/\b(?:hm+|hmm+)\b/gi, (m) => (m[0] === m[0].toUpperCase() ? "Hmm" : "hmm"));
  s = s.split(/(\s+)/).map((tok) => (/[@/]|www\.|\.\w{2,}$/i.test(tok) ? tok : tok.replace(/([A-Za-z])\1{2,}/g, "$1"))).join("");
  return s.replace(/\s{2,}/g, " ").trim();
}

export function humanizeForSpeech(text, opts = {}) {
  let s = stripMarkdownForSpeech(text);
  if (!s) return "";
  s = styleHumanSounds(s);
  s = stripEmoji(s);
  s = s.replace(/https?:\/\/\S+/gi, "");
  s = s.replace(/\bwww\.\S+/gi, "");

  s = s.replace(/\b([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g, (_, user, domain) => {
    const spokenUser = user.replace(/[._]/g, " ").replace(/-/g, " ");
    const spokenDomain = domain.replace(/\./g, " dot ");
    return `${spokenUser} at ${spokenDomain}`;
  });

  s = s.replace(/(?:\+?1[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}\b/g, (m) => speakPhone(m));

  s = s.replace(/\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/gi, (_, mon, day, year) => {
    const name = MONTHS.find((m) => m.toLowerCase() === mon.toLowerCase()) || mon;
    const d = Number(day);
    if (d < 1 || d > 31) return _;
    return `${name} ${ordinalDay(d)}${year ? ` ${yearToWords(Number(year))}` : ""}`;
  });

  s = s.replace(/\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\s+the\s+(\d{1,2})(?:st|nd|rd|th)?\b/gi, (_, day, num) => {
    const d = Number(num);
    if (d < 1 || d > 31) return _;
    return `${day} the ${ordinalDay(d)}`;
  });
  s = s.replace(/\bthe\s+(\d{1,2})(?:st|nd|rd|th)\b/gi, (_, num) => {
    const d = Number(num);
    if (d < 1 || d > 31) return _;
    return `the ${ordinalDay(d)}`;
  });

  s = s.replace(/\b(\d{1,2}):(\d{2})\s*([AaPp]\.?[Mm]\.?)?\b/g, (_, h, m, ap) => speakTime(h, m, ap));

  s = s.replace(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/g, (full, a, b, y) => {
    const month = Number(a);
    const day = Number(b);
    if (month < 1 || month > 12 || day < 1 || day > 31) return full;
    return `${MONTHS[month - 1]} ${ordinalDay(day)}${y ? ` ${yearToWords(Number(y.length === 2 ? `20${y}` : y))}` : ""}`;
  });

  for (const [re, rep] of ROBOTIC) s = s.replace(re, rep);
  for (const [re, rep] of CONTRACTIONS) s = s.replace(re, rep);

  s = s.replace(/\s{2,}/g, " ").replace(/\s+([,.!?])/g, "$1").trim();
  s = s.replace(/^[,.\s]+/, "");
  if (s) s = s.charAt(0).toUpperCase() + s.slice(1);

  const maxSentences = opts.maxSentences;
  if (maxSentences && maxSentences > 0) {
    const parts = s.split(/(?<=[.!?])\s+/).filter(Boolean);
    if (parts.length > maxSentences) s = parts.slice(0, maxSentences).join(" ");
  }
  return s;
}

export function isBookingConfirmation(text) {
  const s = String(text || "");
  return /\b(confirm|email|appointment|booked|tuesday|wednesday|thursday|friday|monday|saturday|sunday)\b/i.test(s)
    && /\b(\d|am|pm|dot com|@|gmail|outlook)\b/i.test(s);
}

const META_COMMENTARY = /sandbox|simulat|test[\s-]?lab|test mode|system prompt|language model|as an ai\b|i'?m an ai\b|no (llm )?api key/i;

/** Drop any sentence that leaks meta commentary (sandbox, simulation, Test Lab...). */
export function stripMetaCommentary(text) {
  const s = String(text ?? "");
  if (!META_COMMENTARY.test(s)) return s;
  return s
    .split(/(?<=[.!?])\s+/)
    .filter((part) => !META_COMMENTARY.test(part))
    .join(" ")
    .trim();
}

export function clipLiveReply(text, opts = {}) {
  text = stripMetaCommentary(text);
  const confirm = opts.allowConfirmation !== false && isBookingConfirmation(text);
  let spoken = humanizeForSpeech(text, { maxSentences: confirm ? 2 : 1 });
  if (!spoken || confirm) return spoken;
  const words = spoken.split(/\s+/).filter(Boolean);
  if (words.length > 14) spoken = words.slice(0, 14).join(" ");
  if (spoken.length > 100) spoken = spoken.slice(0, 97).replace(/\s+\S*$/, "");
  if (spoken && !/[.!?]$/.test(spoken)) spoken += ".";
  return spoken;
}

const FILLER_PAUSE = /\b(sure|got it|yeah|right|okay|ok|alright|mhm|well|so|absolutely|of course),/gi;

/** Insert short pause markers the Edge TTS adapter turns into SSML breaks. */
export function markSpeechPauses(text) {
  let s = String(text || "");
  s = s.replace(FILLER_PAUSE, (m) => `${m} [[pause:220]]`);
  s = s.replace(/,(?!\s*\[\[pause:)\s*/g, ", [[pause:180]] ");
  s = s.replace(/\s*[—–]\s*/g, " [[pause:260]] ");
  s = s.replace(/\s*--\s*/g, " [[pause:260]] ");
  s = s.replace(/\[\[pause:(\d+)\]\]\s*\[\[pause:\d+\]\]/g, "[[pause:$1]]");
  return s.replace(/\s{2,}/g, " ").trim();
}

export function prepareTextForTts(text, opts = {}) {
  const spoken = opts.humanize === false ? stripMarkdownForSpeech(text) : humanizeForSpeech(text, opts);
  return markSpeechPauses(spoken);
}

export function pickFillerPhrase(agent) {
  const phrases = agent?.speechShaping?.fillerPhrases || DEFAULT_FILLER_PHRASES;
  const valid = phrases.filter((p) => typeof p === "string" && p.trim().length > 0);
  if (valid.length === 0) return "";
  return valid[Math.floor(Math.random() * valid.length)];
}

export function pickBackchannel() {
  return BACKCHANNEL_PHRASES[Math.floor(Math.random() * BACKCHANNEL_PHRASES.length)];
}

/** Short reaction before a tool call, or occasionally before a longer reply. */
export function shouldPlayBackchannel({ toolCalls = 0, replyText = "", alreadyPlayed = false } = {}) {
  if (alreadyPlayed) return false;
  if (toolCalls > 0) return true;
  const words = String(replyText || "").trim().split(/\s+/).filter(Boolean).length;
  return words >= 18 && Math.random() < 0.45;
}
