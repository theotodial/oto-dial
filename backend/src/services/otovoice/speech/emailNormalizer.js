const DOMAIN_HINTS = "gmail|yahoo|outlook|hotmail|icloud|aol|proton|live|msn";

function collapseLetters(part) {
  return String(part || "")
    .replace(/\b(?:underscore|under score)\b/g, "_")
    .replace(/\b(?:dash|hyphen|minus)\b/g, "-")
    .replace(/\bdot\b/g, ".")
    .replace(/\s+/g, "")
    .replace(/[^a-z0-9._+-]/g, "");
}

function spokenEmailToAddress(localRaw, domainRaw) {
  const local = collapseLetters(localRaw);
  let domain = collapseLetters(domainRaw);
  if (!domain.includes(".") && new RegExp(`^(${DOMAIN_HINTS})(com|net|org)$`).test(domain)) {
    domain = domain.replace(/(com|net|org)$/, ".$1");
  }
  if (!local || !domain.includes(".")) return "";
  return `${local}@${domain}`.toLowerCase();
}

/** Turn spoken emails like "john at gmail dot com" into john@gmail.com. */
export function normalizeSpokenEmails(text) {
  let s = String(text || "");
  if (!s.trim()) return s;

  s = s.replace(
    /\b((?:[a-z]\s+){2,}[a-z])\s+(?:at|@)\s+((?:[a-z0-9]+\s+dot\s+)+(?:com|net|org|io))\b/gi,
    (full, local, domain) => spokenEmailToAddress(local, domain) || full,
  );

  s = s.replace(
    /\b([a-z0-9]+(?:\s+(?:dot|underscore|under score|dash|hyphen)\s+[a-z0-9]+)*)\s+(?:at|@)\s+((?:[a-z0-9]+\s+dot\s+)+(?:com|net|org|io|co|us|ai))\b/gi,
    (full, local, domain) => spokenEmailToAddress(local, domain) || full,
  );

  return s.replace(/\s{2,}/g, " ").trim();
}

export const WHISPER_DOMAIN_PROMPT =
  "Email addresses with at and dot com, gmail.com, outlook.com, yahoo.com, appointment booking, phone numbers, names. Yes, sure, okay.";
