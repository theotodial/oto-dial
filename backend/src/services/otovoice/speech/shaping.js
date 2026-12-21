export const DEFAULT_FILLER_PHRASES = ["Just a second...", "Let me check that real quick..."];

export function buildSpeechShapingInstruction(opts = {}) {
  const maxSentences = opts.maxSentences ?? 2;
  return `
SPEECH SHAPING RULES (natural spoken phone delivery):
- Speak all numbers, dates, emails, phone numbers, and currency in natural spoken words (e.g., "fifty dollars", "john at example dot com", "October fifteenth").
- Use natural contractions.
- Keep every response to at most ${maxSentences} short sentences.
- NEVER output markdown, asterisks, bullet lists, numbered lists, or code blocks.
- Speak plainly as if on a live phone call.
`.trim();
}

export function stripMarkdownForSpeech(text) {
  if (typeof text !== 'string') return String(text ?? '');
  let s = text
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/_(.*?)_/g, '$1')
    .replace(/`{3}[\s\S]*?`{3}/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^[\s]*[-*+]\s+/gm, '')
    .replace(/^[\s]*\d+\.\s+/gm, '')
    .replace(/\$(\d+(?:\.\d{1,2})?)/g, (_, amt) => {
      const parts = String(amt).split('.');
      const dollars = parts[0];
      const cents = parts[1] ? ` and ${parts[1]} cents` : '';
      return `${dollars} dollars${cents}`;
    })
    .replace(/%/g, ' percent')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return s;
}

export function pickFillerPhrase(agent) {
  const phrases = agent?.speechShaping?.fillerPhrases || DEFAULT_FILLER_PHRASES;
  const valid = phrases.filter((p) => typeof p === 'string' && p.trim().length > 0);
  if (valid.length === 0) return '';
  return valid[Math.floor(Math.random() * valid.length)];
}
