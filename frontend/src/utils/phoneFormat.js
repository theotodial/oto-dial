/**
 * Phone helpers shared by the web dialer (and mirrored by the Android app).
 * Pure functions, no React.
 */

export const digitsOf = (value) => String(value || '').replace(/\D/g, '');

/**
 * Turn whatever the user typed / picked (contact "12068646336", "(206) 864-6336",
 * "+1 206-864-6336", "0012068646336") into E.164 using the selected country code.
 * Returns '' when nothing dialable is left.
 */
export function toDialE164(raw, countryCode = '+1') {
  const s = String(raw || '').trim();
  if (!s) return '';
  const cc = digitsOf(countryCode) || '1';
  if (s.startsWith('+')) {
    const d = digitsOf(s);
    return d ? `+${d}` : '';
  }
  let d = digitsOf(s);
  if (!d) return '';
  if (d.startsWith('00')) return `+${d.slice(2)}`;
  if (cc === '1') {
    // NANP: 10 digits = national, 11 starting with 1 = already has the country code.
    if (d.length === 11 && d.startsWith('1')) return `+${d}`;
    return `+1${d}`;
  }
  if (d.startsWith(cc) && d.length > cc.length + 6) return `+${d}`;
  if (d.startsWith('0')) d = d.replace(/^0+/, '');
  return `+${cc}${d}`;
}

/** Two numbers refer to the same line (tolerates a missing +1 / country code). */
export function samePhone(a, b) {
  const x = digitsOf(a);
  const y = digitsOf(b);
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.length >= 10 && y.length >= 10) return x.slice(-10) === y.slice(-10);
  return false;
}

const TWO_DIGIT_CC = new Set([
  '20', '27', '30', '31', '32', '33', '34', '36', '39', '40', '41', '43', '44', '45', '46', '47', '48', '49',
  '51', '52', '53', '54', '55', '56', '57', '58', '60', '61', '62', '63', '64', '65', '66', '81', '82', '84',
  '86', '90', '91', '92', '93', '94', '95', '98',
]);
function ccLengthOf(d) {
  if (d.startsWith('1') || d.startsWith('7')) return 1;
  if (TWO_DIGIT_CC.has(d.slice(0, 2))) return 2;
  return 3;
}

/** Pretty print an E.164 / raw number: +1 (206) 864-6336, +44 7700 900123 */
export function formatPhonePretty(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  const d = digitsOf(s);
  if (!d) return s;
  if ((d.length === 11 && d.startsWith('1')) || (d.length === 10 && !s.startsWith('+'))) {
    const ten = d.length === 11 ? d.slice(1) : d;
    return `+1 (${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}`;
  }
  if (!s.startsWith('+') && d.length < 10) return s;
  // International: split the country code, then group the rest in threes.
  const ccLen = ccLengthOf(d);
  const cc = d.slice(0, ccLen);
  const rest = d.slice(ccLen).replace(/(\d{3})(?=\d{3,})/g, '$1 ');
  return `+${cc} ${rest}`.trim();
}

/** As-you-type formatting for the dialer display (keeps *, #, + as typed). */
export function formatAsYouType(value, countryCode = '+1') {
  const s = String(value || '');
  if (!s || /[*#]/.test(s)) return s;
  if (s.startsWith('+')) {
    const d = digitsOf(s);
    if (d.startsWith('1') && d.length > 1) {
      const n = d.slice(1);
      if (n.length <= 3) return `+1 ${n}`;
      if (n.length <= 6) return `+1 (${n.slice(0, 3)}) ${n.slice(3)}`;
      return `+1 (${n.slice(0, 3)}) ${n.slice(3, 6)}-${n.slice(6, 10)}${n.slice(10)}`;
    }
    return `+${d}`;
  }
  if (digitsOf(countryCode) !== '1') return s;
  const d = digitsOf(s);
  if (d.length === 11 && d.startsWith('1')) return formatPhonePretty(d);
  if (d.length < 4) return d;
  if (d.length <= 6) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
  if (d.length <= 10) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  return d;
}

/** Initials for an avatar; numbers get '' so callers can show a person glyph. */
export function initialsFor(name) {
  const n = String(name || '').trim();
  if (!n || /^[+\d\s()-]+$/.test(n)) return '';
  const parts = n.split(/\s+/).filter(Boolean);
  const a = parts[0]?.[0] || '';
  const b = parts.length > 1 ? parts[parts.length - 1][0] : '';
  return `${a}${b}`.toUpperCase();
}

const T9 = { 2: 'abc', 3: 'def', 4: 'ghi', 5: 'jkl', 6: 'mno', 7: 'pqrs', 8: 'tuv', 9: 'wxyz' };
/** Name → keypad digits ("Sarah" → "72724") for T9 contact search. */
export function nameToT9(name) {
  return String(name || '')
    .toLowerCase()
    .split('')
    .map((ch) => {
      for (const [k, letters] of Object.entries(T9)) if (letters.includes(ch)) return k;
      return /\d/.test(ch) ? ch : '';
    })
    .join('');
}

/**
 * Contact / recent suggestions for what's on the dialer display.
 * Matches by number digits (anywhere) or T9 name prefix of any word.
 */
export function matchDialSuggestions(query, people, limit = 4) {
  const q = digitsOf(query);
  if (!q) return [];
  const seen = new Set();
  const out = [];
  for (const p of people) {
    const num = p?.phoneNumber || '';
    const key = digitsOf(num).slice(-10);
    if (!key || seen.has(key)) continue;
    const byNumber = digitsOf(num).includes(q);
    const words = String(p?.name || '').split(/\s+/);
    const byName = q.length >= 2 && words.some((w) => nameToT9(w).startsWith(q));
    if (byNumber || byName) {
      seen.add(key);
      out.push({ ...p, matchedBy: byNumber ? 'number' : 'name' });
      if (out.length >= limit) break;
    }
  }
  return out;
}
