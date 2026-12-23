const ACK = /^(yes|yeah|yep|yup|ok|okay|sure|thanks|thank you|hello|hi|hey|got it|mhm|mm-hmm|uh huh|no|nope|nah|fine|cool|alright|sounds good)\.?$/i;

export function isShortAck(text) {
  const t = String(text || "").trim();
  if (!t) return true;
  return t.length <= 28 && ACK.test(t);
}

export function needsKnowledge(text) {
  if (isShortAck(text)) return false;
  const t = String(text || "");
  if (/\b(price|pricing|cost|how much|service|offer|hours|open|where|address|policy|refund|plan|package|feature|what do you|do you|tell me about|details)\b/i.test(t)) {
    return true;
  }
  return t.split(/\s+/).filter(Boolean).length >= 7;
}

export function needsCalendar(text) {
  return /\b(book|schedule|appointment|available|availability|tomorrow|today|slot|reschedule|calendar|morning|afternoon|evening|monday|tuesday|wednesday|thursday|friday|saturday|sunday|what time|when can)\b/i.test(String(text || ""));
}

export function needsEmail(text) {
  return /\b(e-?mail|send (me )?(a )?(note|confirm|confirmation)|confirm(ation)?)\b/i.test(String(text || ""));
}

export function needsSheets(text) {
  return /\b(price|pricing|cost|how much|sheet|inventory|open slots?|lead|service list|package|hours|offer)\b/i.test(String(text || ""));
}

export function filterToolsForTurn(tools, userText) {
  const list = Array.isArray(tools) ? tools : [];
  if (!list.length || isShortAck(userText)) return [];
  return list.filter((tool) => {
    const name = tool?.function?.name || tool?.name || "";
    if (name.includes("calendar")) return needsCalendar(userText);
    if (name.includes("email")) return needsEmail(userText);
    if (name.includes("sheet")) return needsSheets(userText);
    return true;
  });
}
