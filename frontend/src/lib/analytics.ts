/**
 * OTO Voice activation funnel analytics (PostHog), plus small marketing helpers.
 *
 * Safe no-op unless VITE_POSTHOG_PROJECT_TOKEN is set at build time. Never throws,
 * never blocks navigation. Events are sent with the PostHog capture HTTP API, so no
 * extra dependency is needed.
 *
 * Funnel events:
 *   demo_started      homepage AI voice demo CTA / OTO Voice Test Lab session start
 *   signup_completed  after a successful signup (product=otovoice|otodial, source, utm_*)
 *   first_test_call   first OTO Voice Test Lab or real call per user (once, backend flag)
 *   checkout_started  OTO Voice plan/top-up checkout, OTO DIAL plan checkout (product prop)
 */

type Props = Record<string, unknown>;

const env = (import.meta as any).env || {};
const TOKEN: string = String(env.VITE_POSTHOG_PROJECT_TOKEN || '').trim();
const HOST: string = String(env.VITE_POSTHOG_HOST || 'https://us.i.posthog.com').replace(/\/+$/, '');

const ANON_KEY = 'oto_ph_distinct_id';
const ATTR_KEY = 'oto_signup_attribution';

export function isPostHogEnabled(): boolean {
  return Boolean(TOKEN) && typeof window !== 'undefined';
}

function uuid(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch { /* fall through */ }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function distinctId(): string {
  try {
    let id = localStorage.getItem(ANON_KEY);
    if (!id) {
      id = uuid();
      localStorage.setItem(ANON_KEY, id);
    }
    return id;
  } catch {
    return uuid();
  }
}

/** Link the anonymous visitor to the signed-in user id (kept locally for later events). */
export function identifyAnalyticsUser(userId?: string | null): void {
  if (!userId) return;
  try { localStorage.setItem(ANON_KEY, String(userId)); } catch { /* ignore */ }
}

export function captureEvent(event: string, props: Props = {}): void {
  if (!isPostHogEnabled()) return;
  try {
    const body = JSON.stringify({
      api_key: TOKEN,
      event,
      distinct_id: distinctId(),
      properties: {
        ...props,
        $current_url: window.location.href,
        $pathname: window.location.pathname,
        $lib: 'otodial-web',
      },
      timestamp: new Date().toISOString(),
    });
    const url = HOST + '/i/v0/e/';
    if (navigator.sendBeacon) {
      const ok = navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }));
      if (ok) return;
    }
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
  } catch {
    /* analytics must never break the page */
  }
}

/** Remember UTM params, referrer and product intent for the later signup_completed event. */
export function rememberAttribution(product?: 'otovoice' | 'otodial'): void {
  if (typeof window === 'undefined') return;
  try {
    const q = new URLSearchParams(window.location.search);
    const prev = readAttribution();
    const next: Record<string, string> = { ...prev };
    for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']) {
      const v = q.get(k);
      if (v) next[k] = v.slice(0, 120);
    }
    const p = product || (q.get('product') as any);
    if (p === 'otovoice' || p === 'otodial') next.product = p;
    if (!next.landing_page) next.landing_page = window.location.pathname;
    if (!next.referrer && document.referrer && !document.referrer.includes(window.location.host)) next.referrer = document.referrer.slice(0, 200);
    sessionStorage.setItem(ATTR_KEY, JSON.stringify(next));
  } catch { /* ignore */ }
}

export function readAttribution(): Record<string, string> {
  try { return JSON.parse(sessionStorage.getItem(ATTR_KEY) || '{}') || {}; } catch { return {}; }
}

export function trackDemoStarted(source: string, props: Props = {}): void {
  captureEvent('demo_started', { source, product: 'otovoice', ...props });
}

export function trackSignupCompleted(userId?: string | null, product?: 'otovoice' | 'otodial'): void {
  try {
    const attr = readAttribution();
    identifyAnalyticsUser(userId);
    const path = typeof window !== 'undefined' ? window.location.pathname : '';
    const inferred = product || (attr.product as any) || (attr.landing_page === '/' || String(attr.landing_page || '').startsWith('/ai-receptionist') ? 'otovoice' : 'otodial');
    captureEvent('signup_completed', {
      product: inferred,
      source: attr.utm_source || attr.referrer || attr.landing_page || 'direct',
      landing_page: attr.landing_page || '',
      signup_page: path,
      utm_source: attr.utm_source || '',
      utm_medium: attr.utm_medium || '',
      utm_campaign: attr.utm_campaign || '',
      utm_term: attr.utm_term || '',
      utm_content: attr.utm_content || '',
      referrer: attr.referrer || '',
    });
  } catch { /* ignore */ }
}

export function trackCheckoutStarted(product: 'otovoice' | 'otodial', props: Props = {}): void {
  captureEvent('checkout_started', { product, ...props });
}

/**
 * first_test_call: asks the backend to claim the per-user "first call" flag (additive field on the
 * OTO Voice wallet). Fires the event only when the backend says this was the first claim.
 * source: 'test_lab' (a Test Lab session started) or 'app' (checks for real OTO Voice calls).
 */
export async function reportFirstTestCall(source: 'test_lab' | 'app', props: Props = {}): Promise<void> {
  if (!isPostHogEnabled()) return;
  try {
    const localKey = 'oto_first_test_call_done';
    if (localStorage.getItem(localKey) === '1') return;
    const token = localStorage.getItem('token') || sessionStorage.getItem('token');
    if (!token) return;
    const res = await fetch('/api/billing/funnel/first-test-call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ source }),
    });
    if (!res.ok) return;
    const data = await res.json().catch(() => ({}));
    if (data && data.already) { try { localStorage.setItem(localKey, '1'); } catch { /* ignore */ } }
    if (data && data.first) {
      try { localStorage.setItem(localKey, '1'); } catch { /* ignore */ }
      captureEvent('first_test_call', { product: 'otovoice', source: data.kind || source, ...props });
    }
  } catch { /* ignore */ }
}

/**
 * first_call (OTO DIAL): asks the backend to claim the per-user first successful
 * outbound/inbound call flag. Fires the event only when the backend says this was the first claim.
 */
export async function reportOtodialFirstCall(): Promise<void> {
  if (!isPostHogEnabled()) return;
  try {
    const localKey = 'otodial_first_call_done';
    if (localStorage.getItem(localKey) === '1') return;
    const token = localStorage.getItem('token') || sessionStorage.getItem('token');
    if (!token) return;
    const res = await fetch('/api/dialer/funnel/first-call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: '{}',
    });
    if (!res.ok) return;
    const data = await res.json().catch(() => ({} as any));
    if (data && (data.already || data.first)) { try { localStorage.setItem(localKey, '1'); } catch { /* ignore */ } }
    if (data && data.first) captureEvent('first_call', { product: 'otodial', direction: data.direction || 'outbound' });
  } catch { /* ignore */ }
}

export default {
  isPostHogEnabled,
  captureEvent,
  rememberAttribution,
  trackDemoStarted,
  trackSignupCompleted,
  trackCheckoutStarted,
  reportFirstTestCall,
  reportOtodialFirstCall,
};
