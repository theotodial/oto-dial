const STORAGE_KEY = 'otodial_first_touch_v1';

const clip = (value, max) => String(value || '').trim().slice(0, max);

export function parseReferrerHost(referrer) {
  const raw = String(referrer || '').trim();
  if (!raw) return 'direct';
  try {
    const host = new URL(raw).hostname.replace(/^www\./, '').toLowerCase();
    return host || 'direct';
  } catch {
    return clip(raw, 120) || 'direct';
  }
}

// OTO Voice slugs from pages/compareVoice.js, kept inline so the entry bundle stays small.
const VOICE_COMPARE_SLUGS = new Set([
  'retell-ai', 'vapi', 'bland-ai', 'synthflow', 'air-ai', 'polyai', 'smith-ai', 'ruby-receptionists', 'goodcall',
  'my-ai-front-desk', 'dialzara', 'rosie', 'voiceflow', 'elevenlabs-agents', 'lindy', 'sierra',
  'aircall-ai-voice-agent', 'dialpad-ai', 'bland-vapi-retell', 'ruby-smith-ai',
]);
const NEUTRAL_PATHS = /^\/(login|signup|oauth-success|forgot-password|reset-password|privacy|terms|contact|affiliate|adminbobby)(\/|$)/;

export function productIntentFromPath(pathname, search = '') {
  const path = String(pathname || '/');
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  if (params.get('product') === 'otovoice') return 'otovoice';
  if (params.get('product') === 'otodial') return 'otodial';
  if (NEUTRAL_PATHS.test(path)) return '';
  if (path === '/' || VOICE_COMPARE_SLUGS.has((path.match(/^\/compare\/([^/]+)/) || [])[1])) return 'otovoice';
  if (path.startsWith('/otovoice') || path.startsWith('/oto-voice') || path.startsWith('/ai-') || path.startsWith('/comparisons') || path.startsWith('/features') || path.startsWith('/use-cases') || path.startsWith('/industry')) {
    return 'otovoice';
  }
  return 'otodial';
}

export function captureFirstTouch(win = typeof window !== 'undefined' ? window : null) {
  if (!win?.localStorage) return null;
  try {
    const existing = win.localStorage.getItem(STORAGE_KEY);
    if (existing) return JSON.parse(existing);
  } catch {
    /* ignore corrupt storage */
  }
  // Returning from Google is not a first touch.
  if (String(win.location?.pathname || '').startsWith('/oauth-success')) return null;
  const params = new URLSearchParams(win.location?.search || '');
  const payload = {
    utm_source: clip(params.get('utm_source'), 80),
    utm_medium: clip(params.get('utm_medium'), 80),
    utm_campaign: clip(params.get('utm_campaign'), 120),
    utm_term: clip(params.get('utm_term'), 120),
    referrer: parseReferrerHost(win.document?.referrer),
    landingPath: clip(win.location?.pathname || '/', 240) || '/',
    productIntent: productIntentFromPath(win.location?.pathname, win.location?.search),
    capturedAt: new Date().toISOString(),
  };
  try {
    win.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* private mode */
  }
  return payload;
}

export function readFirstTouch(win = typeof window !== 'undefined' ? window : null) {
  if (!win?.localStorage) return null;
  try {
    const raw = win.localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : captureFirstTouch(win);
  } catch {
    return captureFirstTouch(win);
  }
}

export function withProductIntent(attribution, productIntent) {
  const base = attribution && typeof attribution === 'object' ? { ...attribution } : {};
  if (productIntent === 'otovoice' || productIntent === 'otodial') base.productIntent = productIntent;
  return base;
}

export async function persistFirstTouch(apiPost, productIntent) {
  const touch = readFirstTouch();
  if (!touch) return null;
  const attribution = withProductIntent(touch, productIntent);
  if (typeof apiPost !== 'function') return attribution;
  try {
    await apiPost('/api/auth/attribution', { attribution });
  } catch {
    /* signup still succeeded */
  }
  return attribution;
}
