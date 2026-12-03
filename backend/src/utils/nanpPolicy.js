/**
 * Server-side +1 (US/Canada NANP) destination gate.
 *
 * Otodial routes only +1 US/CA traffic. This is enforced on the server so a
 * modified client cannot dial 011 / non-+1 / raw SIP URIs. Enabled by default;
 * set TELECOM_NANP_ONLY=false to disable (emergency escape hatch only).
 */

/** Strict NANP E.164: +1, NPA 2-9xx, NXX 2-9xx, 4-digit line. */
const NANP_E164_RE = /^\+1[2-9]\d{2}[2-9]\d{6}$/;

export function isNanpOnlyEnabled() {
  const raw = String(process.env.TELECOM_NANP_ONLY ?? "").trim().toLowerCase();
  return !(raw === "false" || raw === "0" || raw === "off" || raw === "no");
}

/**
 * Normalize a dial string to +1XXXXXXXXXX when it is a valid NANP number.
 * Accepts "+1XXXXXXXXXX", "1XXXXXXXXXX", "XXXXXXXXXX" (with spacing/punctuation).
 * Returns null for anything else (international, short codes, sip: URIs, 011...).
 */
export function normalizeNanpE164(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s || /^sips?:/i.test(s)) return null;
  if (/^(\+?011|00)/.test(s.replace(/[\s().-]/g, ""))) return null;
  const digits = s.replace(/\D/g, "");
  let e164 = null;
  if (digits.length === 11 && digits.startsWith("1")) e164 = `+${digits}`;
  else if (digits.length === 10 && !s.startsWith("+")) e164 = `+1${digits}`;
  return e164 && NANP_E164_RE.test(e164) ? e164 : null;
}

export function isNanpE164(value) {
  return NANP_E164_RE.test(String(value ?? "").trim());
}

export const NANP_ONLY_ERROR =
  "Only US and Canada (+1) destinations are supported.";

/**
 * @returns {{ allowed: true, e164: string } | { allowed: false, error: string, countryRestricted: true }}
 */
export function checkNanpDestination(destination) {
  if (!isNanpOnlyEnabled()) {
    return { allowed: true, e164: destination == null ? null : String(destination) };
  }
  const e164 = normalizeNanpE164(destination);
  if (!e164) {
    return { allowed: false, error: NANP_ONLY_ERROR, countryRestricted: true };
  }
  return { allowed: true, e164 };
}
