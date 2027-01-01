import { productIntentFromPath, readFirstTouch } from './firstTouchAttribution';

export const AUTH_PRODUCT_KEY = 'otodial_auth_product_v1';
const OAUTH_NEXT_KEY = 'otodial_oauth_next_v1';

export function normalizeProduct(value) {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'otovoice' || v === 'otodial') return v;
  return '';
}

export function productHome(product) {
  return normalizeProduct(product) === 'otodial' ? '/dialer' : '/otovoice';
}

export function productLabel(product) {
  return normalizeProduct(product) === 'otodial' ? 'OTO DIAL' : 'OTO Voice';
}

export function isSafeInternalPath(path) {
  const raw = String(path || '');
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('://') || raw.includes('\\')) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(raw)) return false;
  return !/^\/(login|signup|oauth-success)(\/|\?|#|$)/.test(raw);
}

export function productForPath(pathname) {
  const path = String(pathname || '').split(/[?#]/)[0];
  if (path.startsWith('/adminbobby')) return 'admin';
  return productIntentFromPath(path) || 'otodial';
}

export function pathMatchesProduct(path, product) {
  if (!isSafeInternalPath(path)) return false;
  const pathname = String(path).split(/[?#]/)[0];
  if (pathname.startsWith('/adminbobby')) return true;
  const wanted = normalizeProduct(product);
  if (!wanted) return false;
  return productForPath(pathname) === wanted;
}

export function readStoredAuthProduct(win = typeof window !== 'undefined' ? window : null) {
  try {
    return normalizeProduct(win?.localStorage?.getItem(AUTH_PRODUCT_KEY));
  } catch {
    return '';
  }
}

export function rememberAuthProduct(product, win = typeof window !== 'undefined' ? window : null) {
  const next = normalizeProduct(product);
  if (!next) return next;
  try {
    win?.localStorage?.setItem(AUTH_PRODUCT_KEY, next);
  } catch {
    /* private mode */
  }
  try {
    const touch = readFirstTouch(win);
    if (touch && typeof touch === 'object') {
      win.localStorage.setItem('otodial_first_touch_v1', JSON.stringify({ ...touch, productIntent: next }));
    }
  } catch {
    /* attribution stays readable even if the write fails */
  }
  return next;
}

export function resolveInitialProduct({ search = '', pathname = '/', fallback = '' } = {}) {
  const params = new URLSearchParams(String(search || '').startsWith('?') ? String(search).slice(1) : search);
  const fromQuery = normalizeProduct(params.get('product'));
  if (fromQuery) return fromQuery;
  // A deep link (e.g. /billing -> /login) says more than an older stored choice.
  const fromFallback = normalizeProduct(fallback);
  if (fromFallback) return fromFallback;
  const stored = readStoredAuthProduct();
  if (stored) return stored;
  const touch = readFirstTouch();
  const fromTouch = normalizeProduct(touch?.productIntent);
  if (fromTouch) return fromTouch;
  if (String(pathname || '').startsWith('/dialer')) return 'otodial';
  return 'otovoice';
}

export function resolvePostAuthPath({ product, next, returnTo, from } = {}) {
  const wanted = normalizeProduct(product) || 'otovoice';
  const candidates = [next, returnTo, from].filter(Boolean);
  for (const candidate of candidates) {
    if (pathMatchesProduct(candidate, wanted)) return candidate;
  }
  return productHome(wanted);
}

/** Deep-link targets carried by a /login or /signup location. */
export function authTargets(location) {
  const params = new URLSearchParams(location?.search || '');
  const fromLocation = location?.state?.from;
  const from = fromLocation?.pathname ? `${fromLocation.pathname}${fromLocation.search || ''}` : '';
  return { next: params.get('next') || '', returnTo: params.get('returnTo') || '', from };
}

export function initialProductForLocation(location) {
  const { next, returnTo, from } = authTargets(location);
  const target = [next, returnTo, from].find((t) => t && isSafeInternalPath(t));
  return resolveInitialProduct({
    search: location?.search || '',
    pathname: location?.pathname || '/',
    fallback: target ? productForPath(target) : '',
  });
}

// Keeps PublicRoute from redirecting while the auth form finishes its own post-login steps.
let authRedirectHeld = false;
export function holdAuthRedirect(held) { authRedirectHeld = Boolean(held); }
export function isAuthRedirectHeld() { return authRedirectHeld; }

export function rememberOAuthNext(path) {
  try {
    if (isSafeInternalPath(path)) window.sessionStorage.setItem(OAUTH_NEXT_KEY, path);
    else window.sessionStorage.removeItem(OAUTH_NEXT_KEY);
  } catch { /* private mode */ }
}

export function readOAuthNext() {
  try { return window.sessionStorage.getItem(OAUTH_NEXT_KEY) || ''; } catch { return ''; }
}

export function authHref(page, product) {
  const path = page === 'signup' ? '/signup' : '/login';
  const next = normalizeProduct(product);
  return next ? `${path}?product=${next}` : path;
}
