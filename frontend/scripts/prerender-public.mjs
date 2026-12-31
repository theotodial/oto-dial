/**
 * Prerender public OTO DIAL marketing routes into static HTML after `vite build`.
 *
 * Routes: /dialer, /compare/openphone, /compare/ringcentral
 * Output: dist/dialer/index.html, dist/compare/openphone/index.html, dist/compare/ringcentral/index.html
 *         (nginx try_files $uri $uri/ /index.html serves <route>/index.html for <route>)
 * Also writes dist/sitemap-dialer.xml listing these routes.
 *
 * Uses Playwright with the system Chrome/Chromium when available (OTODIAL_CHROME or common paths).
 * If no browser is available the build still succeeds: a static SEO fallback (title, description,
 * canonical, JSON-LD, crawlable links) is written instead, and the SPA renders normally.
 * Set OTODIAL_SKIP_PRERENDER=1 to skip.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import http from 'node:http';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = resolve(root, (process.env.OTODIAL_DIST_DIR || 'dist').replace(/^\/+/, ''));
const SITE = 'https://otodial.com';

export const PRERENDER_ROUTES = [
  {
    path: '/dialer',
    title: 'OTO DIAL — US Business Phone System, No VPN | Unlimited US/Canada Calling',
    description: 'OTO DIAL is a browser-based US business phone system with US numbers, unlimited US/Canada calling, free call recordings and free post-call transcripts. Sign up from anywhere, no VPN needed.',
  },
  {
    path: '/compare',
    title: 'OTO DIAL Comparisons — Alternatives to OpenPhone, RingCentral, Google Voice & More',
    description: 'Compare OTO DIAL with OpenPhone (Quo), RingCentral, Google Voice, Numero, Dialpad, Grasshopper, Nextiva, Aircall, Vonage, 8x8, Zoom Phone, JustCall and Ooma. Pricing, features and seat math, as of Dec 2026.',
  },
  {
    path: '/compare/openphone',
    title: 'OpenPhone Alternative (Quo Alternative) — OTO DIAL vs OpenPhone',
    description: 'Looking for an OpenPhone alternative or Quo alternative? Compare OTO DIAL and Quo on pricing, seat math, US numbers, free call transcripts and calling from anywhere without a VPN.',
  },
  {
    path: '/compare/ringcentral',
    title: 'RingCentral Alternative for Small Teams — OTO DIAL vs RingCentral',
    description: 'A RingCentral alternative for small teams: OTO DIAL is browser VoIP without hardware, with unlimited US/Canada calling, concurrent lines pricing, free recordings and free post-call transcripts.',
  },
  {
    path: '/compare/google-voice',
    title: 'Google Voice Alternative for Business — OTO DIAL vs Google Voice',
    description: 'A Google Voice alternative for business: OTO DIAL gives you a US business number, unlimited US/Canada calling, free recordings and free post-call transcripts, with no Google Workspace subscription required and no VPN needed.',
  },
  {
    path: '/compare/numero',
    title: 'Numero eSIM Alternative for a US Business Number — OTO DIAL vs Numero',
    description: 'A Numero eSIM alternative for business calling: OTO DIAL is a US business phone system with unlimited US/Canada calling, team lines, free recordings and free post-call transcripts, in the browser and on Android.',
  },
  {
    path: '/compare/dialpad',
    title: 'Dialpad Alternative for Small Teams — OTO DIAL vs Dialpad',
    description: 'A Dialpad alternative for small teams that call the US: OTO DIAL offers plan-based pricing, unlimited US/Canada calling, free recordings and free post-call transcripts, with no VPN needed.',
  },
  {
    path: '/compare/grasshopper',
    title: 'Grasshopper Alternative — OTO DIAL vs Grasshopper for Small Business',
    description: 'A Grasshopper alternative for small businesses: OTO DIAL is a browser and Android business phone with unlimited US/Canada calling, free call recordings and free post-call transcripts.',
  },
  {
    path: '/compare/nextiva',
    title: 'Nextiva Alternative for Small Business — OTO DIAL vs Nextiva',
    description: 'A Nextiva alternative for small businesses: OTO DIAL offers unlimited US/Canada calling, free call recordings and free post-call transcripts with simple plan pricing, in the browser and on Android.',
  },
  {
    path: '/compare/aircall',
    title: 'Aircall Alternative for Small Teams — OTO DIAL vs Aircall',
    description: 'An Aircall alternative for small teams: OTO DIAL has no minimum seat count, plan pricing from $19.99/mo, unlimited US/Canada calling, free recordings and free post-call transcripts.',
  },
  {
    path: '/compare/vonage',
    title: 'Vonage Alternative for Small Business — OTO DIAL vs Vonage',
    description: 'A Vonage alternative for small businesses: OTO DIAL offers plan-based pricing, unlimited US/Canada calling, free call recordings and free post-call transcripts, in the browser and on Android.',
  },
  {
    path: '/compare/8x8',
    title: '8x8 Alternative for Small Teams — OTO DIAL vs 8x8',
    description: 'An 8x8 alternative for small teams: OTO DIAL publishes simple plan pricing, with unlimited US/Canada calling, free call recordings and free post-call transcripts, in the browser and on Android.',
  },
  {
    path: '/compare/zoom-phone',
    title: 'Zoom Phone Alternative — OTO DIAL vs Zoom Phone',
    description: 'A Zoom Phone alternative for small teams: OTO DIAL offers unlimited US/Canada calling, free call recordings and free post-call transcripts with simple plan pricing, and no VPN needed.',
  },
  {
    path: '/compare/justcall',
    title: 'JustCall Alternative for Small Teams — OTO DIAL vs JustCall',
    description: 'A JustCall alternative for small teams: OTO DIAL has no two-license minimum, plan pricing from $19.99/mo, unlimited US/Canada calling, free recordings and free post-call transcripts.',
  },
  {
    path: '/compare/ooma',
    title: 'Ooma Office Alternative — OTO DIAL vs Ooma for Small Business',
    description: 'An Ooma Office alternative: OTO DIAL is a browser-based US business phone with unlimited US/Canada calling, free recordings and free post-call transcripts, and extra numbers at $3.99/mo.',
  },
  {
    path: '/compare/goto-connect',
    title: "GoTo Connect Alternative \u2014 OTO DIAL vs GoTo Connect",
    description: "A GoTo Connect alternative: compare OTO DIAL and GoTo Connect on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
  {
    path: '/compare/teams-phone',
    title: "Microsoft Teams Phone Alternative \u2014 OTO DIAL vs Microsoft Teams Phone",
    description: "A Microsoft Teams Phone alternative: compare OTO DIAL and Microsoft Teams Phone on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
  {
    path: '/compare/webex-calling',
    title: "Webex Calling Alternative \u2014 OTO DIAL vs Webex Calling",
    description: "A Webex Calling alternative: compare OTO DIAL and Webex Calling on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
  {
    path: '/compare/talkdesk',
    title: "Talkdesk Alternative \u2014 OTO DIAL vs Talkdesk",
    description: "A Talkdesk alternative: compare OTO DIAL and Talkdesk on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
  {
    path: '/compare/cloudtalk',
    title: "CloudTalk Alternative \u2014 OTO DIAL vs CloudTalk",
    description: "A CloudTalk alternative: compare OTO DIAL and CloudTalk on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
  {
    path: '/compare/callhippo',
    title: "CallHippo Alternative \u2014 OTO DIAL vs CallHippo",
    description: "A CallHippo alternative: compare OTO DIAL and CallHippo on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
  {
    path: '/compare/krispcall',
    title: "KrispCall Alternative \u2014 OTO DIAL vs KrispCall",
    description: "A KrispCall alternative: compare OTO DIAL and KrispCall on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
  {
    path: '/compare/mightycall',
    title: "MightyCall Alternative \u2014 OTO DIAL vs MightyCall",
    description: "A MightyCall alternative: compare OTO DIAL and MightyCall on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
  {
    path: '/compare/phone-com',
    title: "Phone.com Alternative \u2014 OTO DIAL vs Phone.com",
    description: "A Phone.com alternative: compare OTO DIAL and Phone.com on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
  {
    path: '/compare/talkroute',
    title: "Talkroute Alternative \u2014 OTO DIAL vs Talkroute",
    description: "A Talkroute alternative: compare OTO DIAL and Talkroute on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
  {
    path: '/compare/line2',
    title: "Line2 Alternative \u2014 OTO DIAL vs Line2",
    description: "A Line2 alternative: compare OTO DIAL and Line2 on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
  {
    path: '/compare/sideline',
    title: "Sideline Alternative \u2014 OTO DIAL vs Sideline",
    description: "A Sideline alternative: compare OTO DIAL and Sideline on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
  {
    path: '/compare/hushed',
    title: "Hushed Alternative \u2014 OTO DIAL vs Hushed",
    description: "A Hushed alternative: compare OTO DIAL and Hushed on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
  {
    path: '/compare/ringover',
    title: "Ringover Alternative \u2014 OTO DIAL vs Ringover",
    description: "A Ringover alternative: compare OTO DIAL and Ringover on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
  {
    path: '/compare/kixie',
    title: "Kixie Alternative \u2014 OTO DIAL vs Kixie",
    description: "A Kixie alternative: compare OTO DIAL and Kixie on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
  {
    path: '/compare/freshcaller',
    title: "Freshcaller Alternative \u2014 OTO DIAL vs Freshcaller",
    description: "A Freshcaller alternative: compare OTO DIAL and Freshcaller on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
  {
    path: '/compare/telzio',
    title: "Telzio Alternative \u2014 OTO DIAL vs Telzio",
    description: "A Telzio alternative: compare OTO DIAL and Telzio on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
  {
    path: '/compare/evoice',
    title: "eVoice Alternative \u2014 OTO DIAL vs eVoice",
    description: "A eVoice alternative: compare OTO DIAL and eVoice on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
  {
    path: '/compare/textnow',
    title: "TextNow Alternative \u2014 OTO DIAL vs TextNow",
    description: "A TextNow alternative: compare OTO DIAL and TextNow on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
  {
    path: '/compare/skype-number',
    title: "Skype Number Alternative \u2014 OTO DIAL vs Skype Number",
    description: "A Skype Number alternative: compare OTO DIAL and Skype Number on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
  {
    path: '/compare/zadarma',
    title: "Zadarma Alternative \u2014 OTO DIAL vs Zadarma",
    description: "A Zadarma alternative: compare OTO DIAL and Zadarma on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
  {
    path: '/compare/toky',
    title: "Toky Alternative \u2014 OTO DIAL vs Toky",
    description: "A Toky alternative: compare OTO DIAL and Toky on pricing, users, US numbers, recordings and transcripts. OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts.",
  },
];

if (process.env.OTODIAL_SKIP_PRERENDER === '1') {
  console.log('[prerender] skipped (OTODIAL_SKIP_PRERENDER=1)');
  process.exit(0);
}
if (!existsSync(join(dist, 'index.html'))) {
  console.error('[prerender] missing', join(dist, 'index.html'));
  process.exit(1);
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain' };

function serveDist() {
  return new Promise((res) => {
    const server = http.createServer((req, resp) => {
      const url = decodeURIComponent((req.url || '/').split('?')[0]);
      let file = join(dist, url);
      if (existsSync(file) && !file.endsWith('/')) {
        try {
          const body = readFileSync(file);
          const ext = file.slice(file.lastIndexOf('.'));
          resp.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
          return resp.end(body);
        } catch { /* fall through */ }
      }
      resp.writeHead(200, { 'Content-Type': 'text/html' });
      resp.end(readFileSync(join(dist, 'index.html')));
    });
    server.listen(0, '127.0.0.1', () => res(server));
  });
}

function findChrome() {
  const candidates = [process.env.OTODIAL_CHROME, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || null;
}

async function loadPlaywright() {
  for (const m of ['playwright', 'playwright-core']) {
    try { return await import(m); } catch { /* next */ }
  }
  if (process.env.OTODIAL_PLAYWRIGHT_MODULE) {
    try { return await import(process.env.OTODIAL_PLAYWRIGHT_MODULE); } catch { /* ignore */ }
  }
  return null;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

const FALLBACK_BODY = {
  '/dialer': `
      <h1>OTO DIAL — Your US business phone system, in the browser</h1>
      <p>Get a US number, call US &amp; Canada with unlimited calling, and keep free call recordings and free post-call transcripts. Global signup, no VPN needed.</p>
      <h2>Basic — $19.99/mo</h2><p>Unlimited US/Canada calling · 1 user · 1 line · 1 US number · SMS not included.</p>
      <h2>Super — $29.99/mo</h2><p>Unlimited US/Canada calling · 2 users · 2 concurrent lines · 1 US number · 250 SMS segments/mo · extra seat $12/mo.</p>
      <p>Extra US numbers $3.99/mo. <a href="/downloads/otodial-latest.apk">Download Latest APK</a> (Google Play and App Store coming soon).</p>`,
  '/compare/openphone': `
      <h1>The OpenPhone alternative for teams that call the US</h1>
      <p>OpenPhone is now called Quo. Compare OTO DIAL and Quo on pricing, seat math, US numbers and free call transcripts. Competitor prices from quo.com/pricing, as of Dec 2026.</p>
      <p>OTO DIAL Super: $29.99/mo for 2 users. Quo Starter: $19 per user/mo billed monthly.</p>`,
  '/compare/ringcentral': `
      <h1>A RingCentral alternative for small teams</h1>
      <p>OTO DIAL is browser VoIP without hardware. Compare concurrent lines pricing with RingCentral RingEX. Competitor prices from ringcentral.com, as of Dec 2026.</p>
      <p>OTO DIAL Super: $29.99/mo for 2 users and 2 concurrent lines. RingEX Core: $30 per user/mo billed monthly.</p>`,
};

function fallbackHtml(route) {
  let html = readFileSync(join(dist, 'index.html'), 'utf8');
  const canonical = SITE + route.path;
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${esc(route.title)}</title>`);
  html = html.replace(/(<meta name="description" content=")[^"]*(")/, `$1${esc(route.description)}$2`);
  html = html.replace(/(<link rel="canonical" href=")[^"]*(")/, `$1${canonical}$2`);
  html = html.replace(/(<meta property="og:url" content=")[^"]*(")/, `$1${canonical}$2`);
  html = html.replace(/(<meta property="og:title" content=")[^"]*(")/, `$1${esc(route.title)}$2`);
  html = html.replace(/(<meta property="og:description" content=")[^"]*(")/, `$1${esc(route.description)}$2`);
  const body = `<div id="root"><main data-prerender-fallback="seo">${FALLBACK_BODY[route.path] || ''}
      <nav aria-label="OTO DIAL pages"><ul><li><a href="/dialer">OTO DIAL</a></li><li><a href="/compare/openphone">OTO DIAL vs OpenPhone (Quo)</a></li><li><a href="/compare/ringcentral">OTO DIAL vs RingCentral</a></li></ul></nav>
    </main></div>`;
  html = html.replace('<div id="root"></div>', body);
  html = html.replace('<head>', '<head>\n    <!-- prerender fallback by scripts/prerender-public.mjs -->');
  return html;
}

function outPath(route) {
  return join(dist, route.path.replace(/^\//, ''), 'index.html');
}

function writeRoute(route, html) {
  const p = outPath(route);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, html);
}

function writeSitemap() {
  const today = new Date().toISOString().slice(0, 10);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${PRERENDER_ROUTES.map((r) => `<url><loc>${SITE}${r.path}</loc><lastmod>${today}</lastmod><changefreq>weekly</changefreq><priority>0.8</priority></url>`).join('')}</urlset>\n`;
  writeFileSync(join(dist, 'sitemap-dialer.xml'), xml);
}

const pw = await loadPlaywright();
const chrome = findChrome();
let rendered = 0;
if (pw && chrome) {
  const server = await serveDist();
  const port = server.address().port;
  let browser;
  try {
    browser = await pw.chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addInitScript(() => { try { localStorage.setItem('theme', 'light'); } catch {} });
    for (const route of PRERENDER_ROUTES) {
      const page = await ctx.newPage();
      await page.goto(`http://127.0.0.1:${port}${route.path}`, { waitUntil: 'networkidle', timeout: 60000 });
      await page.waitForSelector('h1', { timeout: 30000 });
      await page.waitForTimeout(1200);
      // Scroll through the page so whileInView reveals are captured in their visible state.
      await page.evaluate(async () => {
        for (let y = 0; y < document.body.scrollHeight; y += 600) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); }
        window.scrollTo(0, 0);
      });
      await page.waitForTimeout(1500);
      let html = await page.content();
      html = '<!DOCTYPE html>\n' + html.replace(/^<!DOCTYPE html>\n?/i, '');
      // Drop the static homepage tags that react-helmet-async replaced (canonical, description, OG/Twitter).
      html = html.replace(/<(link|meta)(?![^>]*data-rh=)[^>]*(?:rel="canonical"|name="description"|name="keywords"|property="og:(?:url|title|description)"|name="twitter:(?:title|description)")[^>]*>\s*/g, '');
      // Logged-in users opening /dialer go straight to the app (same as the old client redirect), before paint.
      if (route.path === '/dialer') {
        html = html.replace('<head>', `<head>\n    <script>(function(){try{if(localStorage.getItem('token')){location.replace('/recents');}}catch(e){}})();</script>`);
      }
      html = html.replace('<head>', '<head>\n    <!-- prerendered by scripts/prerender-public.mjs -->');
      writeRoute(route, html);
      rendered++;
      console.log('[prerender] rendered', route.path, `(${html.length} bytes)`);
      await page.close();
    }
  } catch (e) {
    console.warn('[prerender] browser render failed:', e?.message || e);
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.close();
  }
} else {
  console.warn('[prerender] no Playwright/Chrome available; writing SEO fallback HTML');
}

for (const route of PRERENDER_ROUTES) {
  if (!existsSync(outPath(route))) {
    writeRoute(route, fallbackHtml(route));
    console.log('[prerender] fallback written', route.path);
  }
}
writeSitemap();
console.log(`[prerender] done (${rendered}/${PRERENDER_ROUTES.length} fully rendered)`);
