import { BLOG_SEO_OVERRIDES } from '../src/lib/blogSeoOverrides.js';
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
    path: '/',
    title: 'OTO Voice — 24/7 AI Voice Receptionist & Outbound Calling Platform | OTODIAL',
    description: 'OTO Voice is a 24/7 AI voice receptionist and outbound calling platform that answers calls, qualifies leads, books appointments and syncs CRMs. Pay as you go from $0.09/min, plans from $25/mo.',
  },
  { path: '/ai-receptionist-for-clinics', title: 'AI Receptionist for Clinics & Dental Offices | OTO Voice', description: 'An AI receptionist for dental and medical clinics.' },
  { path: '/ai-receptionist-for-hvac', title: 'AI Receptionist for HVAC & Home Services | OTO Voice', description: 'An AI receptionist for HVAC and home service businesses.' },
  { path: '/ai-receptionist-for-real-estate', title: 'AI Receptionist for Real Estate Agents & Teams | OTO Voice', description: 'An AI receptionist for real estate agents and teams.' },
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

  {
    path: "/us-number-pakistan",
    title: "US Virtual Phone Number in Pakistan — Call the US, No VPN | OTO DIAL",
    description: "Get a US virtual phone number from Pakistan and call US & Canada with unlimited calling. Works in the browser and on Android, no VPN needed. Free recordings and transcripts. From $19.99/mo.",
    h1: "A US virtual phone number you can use from Pakistan",
    intro: "OTO DIAL gives freelancers, agencies, recruiters and sales teams in Pakistan a real US phone number for business calls. Sign up from Pakistan, open the dialer in your browser or the Android app, and call US and Canadian numbers with your US caller ID. No VPN is needed.",
  },
  {
    path: "/us-number-india",
    title: "US Virtual Phone Number in India — Call USA Online, No VPN | OTO DIAL",
    description: "Get a US virtual phone number from India and call USA & Canada online with unlimited calling. Browser and Android, no VPN needed, free call recordings and transcripts. From $19.99/mo.",
    h1: "Call the USA online from India with your own US number",
    intro: "OTO DIAL is a US business phone system for Indian freelancers, BPOs, recruiters and sales teams. Get a US number, call US and Canadian numbers from your browser or Android phone, and show a local US caller ID. No VPN is needed.",
  },
  {
    path: "/us-number-philippines",
    title: "US Virtual Phone Number in the Philippines — No VPN | OTO DIAL",
    description: "Get a US virtual phone number from the Philippines for VA work, recruiting and sales. Call US & Canada with unlimited calling, in the browser or on Android, no VPN. From $19.99/mo.",
    h1: "A US virtual phone number for teams in the Philippines",
    intro: "Virtual assistants, recruiters, support and sales teams in the Philippines can get a US number with OTO DIAL and call US and Canadian numbers from the browser or Android. No VPN is needed.",
  },
  {
    path: "/us-number-turkey",
    title: "US Virtual Phone Number in Türkiye — Call the US, No VPN | OTO DIAL",
    description: "Get a US virtual phone number from Türkiye and call US & Canada with unlimited calling. Browser and Android business phone, no VPN needed, free recordings and transcripts. From $19.99/mo.",
    h1: "A US virtual phone number you can use from Türkiye",
    intro: "Recruiters, agencies and exporters in Türkiye who work with US companies can get a US number with OTO DIAL and call US and Canadian numbers from the browser or Android. No VPN is needed.",
  },
  {
    path: "/us-number-without-vpn",
    title: "Google Voice Alternative Outside the US — US Number Without a VPN | OTO DIAL",
    description: "A Google Voice alternative outside the US: get a US business phone number without a VPN. OTO DIAL lets you sign up from anywhere and call US & Canada with unlimited calling, in the browser or on Android. From $19.99/mo.",
    h1: "A Google Voice alternative outside the US",
    intro: "Many US phone apps are limited by country. OTO DIAL is built for global signup: create an account from anywhere, get a US number, and call US and Canadian numbers from your browser or Android phone. No VPN is needed.",
  },
  {
    path: "/call-usa-online",
    title: "Call USA Online From Anywhere — Online Dialer With a US Number | OTO DIAL",
    description: "Call USA online from your browser or Android phone with your own US number. Unlimited US/Canada calling, free call recordings and post-call transcripts, no VPN. From $19.99/mo.",
    h1: "Call USA online with your own US number",
    intro: "OTO DIAL is an online dialer for calling US and Canadian numbers from anywhere. Open it in your browser or the Android app, dial from the keypad, and your US number shows as the caller ID.",
  },
  {
    path: "/virtual-us-number",
    title: "Virtual US Number for Business — US Business Phone System | OTO DIAL",
    description: "Get a virtual US number for your business with unlimited US/Canada calling, free call recordings and free post-call transcripts. Browser and Android, global signup, no VPN. From $19.99/mo.",
    h1: "A virtual US number for your business",
    intro: "OTO DIAL gives your business a US phone number that works in the browser and on Android. Call and receive calls, keep free recordings and transcripts, and add teammates or extra numbers as you grow.",
  },
  {
    path: "/us-number-for-recruiters",
    title: "US Phone Number for Recruiters — Call US Candidates | OTO DIAL",
    description: "A US phone number for recruiters and staffing agencies calling US candidates. Unlimited US/Canada calling, free recordings and post-call transcripts, browser and Android, no VPN. From $19.99/mo.",
    h1: "A US phone number for recruiters calling US candidates",
    intro: "Recruiters and staffing agencies, including overseas teams hiring for US roles, can call US candidates from a US number with OTO DIAL. Review free post-call transcripts after each conversation and keep notes with every contact.",
  },
  {
    path: "/cold-calling-dialer",
    title: "Cold Calling Dialer With a US Number — Unlimited US Calling | OTO DIAL",
    description: "A cold calling dialer for small sales teams: US number, unlimited US/Canada calling, free call recordings and post-call transcripts, browser and Android. Basic $19.99/mo, Super $29.99/mo.",
    h1: "A cold calling dialer with your own US number",
    intro: "OTO DIAL is a browser and Android dialer for cold callers and small sales teams. Call US and Canadian numbers with unlimited calling, record calls for free, and read post-call transcripts to improve your pitch.",
  },
  { path: '/dialer-for-insurance-agents', title: 'Dialer for Insurance Agents — Life, Health & Final Expense | OTO DIAL', description: 'An insurance dialer for life, health and final expense agents: unlimited US/Canada calling from $19.99/mo, browser and Android, local US numbers, free call recordings and post-call transcripts, plus OTO Voice AI follow-ups.' },
  { path: '/us-phone-number-for-freelancers', title: 'US Phone Number for Freelancers — Call US Clients | OTO DIAL', description: 'A US phone number for freelancers who call US clients. Unlimited US/Canada calling, free recordings and post-call transcripts, browser and Android, global signup, no VPN. From $19.99/mo.', h1: 'A US phone number for freelancers', intro: 'Freelancers who work with US clients can get a US number with OTO DIAL and call from the browser or Android.' },
  { path: '/us-number-for-remote-workers', title: 'US Number for Remote Workers & Virtual Assistants | OTO DIAL', description: 'A US number for remote workers and virtual assistants calling US clients. Unlimited US/Canada calling, free recordings and transcripts, browser and Android, no VPN. From $19.99/mo.', h1: 'A US number for remote workers and virtual assistants', intro: 'Remote workers and virtual assistants who support US businesses can call and receive calls on a US number with OTO DIAL.' },
  { path: '/call-us-clients-from-abroad', title: 'Call US Clients From Abroad — US Number, No VPN | OTO DIAL', description: 'Call US clients from abroad with your own US number. Unlimited US/Canada calling, free recordings and post-call transcripts, browser and Android, no VPN. From $19.99/mo.', h1: 'Call US clients from abroad with a US number', intro: 'OTO DIAL lets you call US clients from a US number in the browser or on Android, with no VPN needed.' },
  { path: '/us-number-while-traveling', title: 'US Number While Traveling — Call US Clients From Anywhere | OTO DIAL', description: 'Keep a US business number while traveling. Call US & Canada from the browser or Android, with unlimited calling, free recordings and transcripts, and no VPN. From $19.99/mo.', h1: 'A US number you can use while traveling', intro: 'Travelers, remote workers and freelancers can keep calling US clients from a US number with OTO DIAL.' },
  { path: '/skype-replacement', title: 'Skype Replacement for Calling US Numbers | OTO DIAL', description: 'A Skype replacement for calling US numbers. Skype was retired in 2025. OTO DIAL gives you a US business number, unlimited US/Canada calling, free recordings and transcripts, in the browser and on Android. From $19.99/mo.', h1: 'A Skype replacement for calling US numbers', intro: 'Skype was retired on May 5, 2025. OTO DIAL is a current way to call US numbers from a US business phone.' },
  { path: '/free-us-virtual-number', title: 'US Virtual Number Included With Every OTO DIAL Plan', description: 'Every paid OTO DIAL plan includes 1 US virtual number, unlimited US/Canada calling, free recordings and free post-call transcripts. Sign up from anywhere, no VPN needed. From $19.99/mo.' },
  { path: '/blog', title: 'OTODIAL Blog — AI receptionists, US numbers and cloud calling', description: 'Guides on AI receptionists, US virtual numbers, remote calling and using OTO Voice or OTO DIAL for business calls.' },
  { path: '/about', title: 'About OTODIAL — OTO Voice and OTO DIAL', description: 'OTODIAL builds two separately billed products: OTO Voice, a 24/7 AI voice receptionist and outbound calling platform, and OTO DIAL, a US business phone for human teams.', h1: 'About OTODIAL', intro: 'OTODIAL builds OTO Voice and OTO DIAL.' },
  { path: '/solutions', title: 'OTODIAL Solutions, Use Cases and Alternatives', description: 'Browse every OTODIAL page: OTO Voice use cases, OTO DIAL landing pages, and alternatives to OpenPhone, Retell AI, Google Voice, Smith.ai and more.', h1: 'Solutions, use cases and alternatives', intro: 'Every public OTODIAL page is linked here.' },
  { path: '/privacy', title: 'Privacy Policy | OTODIAL — OTO Voice and OTO DIAL', description: 'Privacy Policy for OTODIAL, covering OTO Voice AI calling and OTO DIAL US business phone accounts, payments, call metadata and recordings.', h1: 'Privacy Policy', intro: 'How OTODIAL collects, uses and protects personal data for OTO Voice and OTO DIAL.' },
  { path: '/terms', title: 'Terms of Service | OTODIAL — OTO Voice and OTO DIAL', description: 'Terms of Service for OTODIAL, covering OTO Voice AI receptionist plans and OTO DIAL US business phone plans, billing, numbers and acceptable use.', h1: 'Terms of Service', intro: 'Terms covering OTO Voice and OTO DIAL.' },
  { path: '/contact', title: 'Contact OTODIAL — OTO Voice and OTO DIAL', description: 'Contact OTODIAL about OTO Voice, the 24/7 AI receptionist, or OTO DIAL, the US business phone for teams.', h1: 'Contact Sales', intro: 'Contact OTODIAL about OTO Voice or OTO DIAL.' },
  { path: '/signup', title: 'Get started with OTODIAL — Create an OTO Voice or OTO DIAL account', description: 'Create an OTODIAL account for OTO Voice, the 24/7 AI receptionist, or OTO DIAL, the US business phone. Calling on OTO DIAL requires a paid plan.', h1: 'Create your account', intro: 'Create an OTODIAL account for OTO Voice or OTO DIAL.' },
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
      if (url.startsWith('/api/')) {
        return fetch('https://otodial.com' + (req.url || url))
          .then(async (r) => { resp.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/json' }); resp.end(Buffer.from(await r.arrayBuffer())); })
          .catch(() => { resp.writeHead(502); resp.end('{}'); });
      }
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

function landingFallback(route) {
  if (!route.h1) return '';
  return '<h1>' + esc(route.h1) + '</h1><p>' + esc(route.intro || route.description) + '</p><p>Basic $19.99/mo · Super $29.99/mo · Extra US numbers $3.99/mo. <a href="/signup">Create account</a></p>';
}

function fallbackHtml(route) {
  if (route.h1 && !FALLBACK_BODY[route.path]) FALLBACK_BODY[route.path] = landingFallback(route);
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
  // '/' is written to dist/home-prerender/index.html; copied over dist/index.html at the end,
  // so the SPA shell stays intact while other routes are rendered.
  if (route.path === '/') return join(dist, 'home-prerender', 'index.html');
  return join(dist, route.path.replace(/^\//, ''), 'index.html');
}

function writeRoute(route, html) {
  const p = outPath(route);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, html);
}

function writeSitemap() {
  const today = new Date().toISOString().slice(0, 10);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${PRERENDER_ROUTES.filter((r) => !r.noindex).map((r) => `<url><loc>${r.path === '/' ? SITE + '/' : SITE + r.path + '/'}</loc><lastmod>${today}</lastmod><changefreq>weekly</changefreq><priority>0.8</priority></url>`).join('')}</urlset>\n`;
  writeFileSync(join(dist, 'sitemap-dialer.xml'), xml);
}

// OTO Voice comparison pages (AI voice agents & receptionists).
try {
  const { VOICE_COMPARISONS } = await import('../src/pages/compareVoice.js');
  for (const c of VOICE_COMPARISONS) {
    PRERENDER_ROUTES.push({ path: '/compare/' + c.slug, title: c.title, description: c.description });
  }
} catch (e) {
  console.warn('[prerender] could not list OTO Voice comparisons:', e?.message || e);
}


// Published blog posts: prerender each one so crawlers get its content and a self canonical.
try {
  const r = await fetch('https://otodial.com/api/blog?limit=200');
  const j = await r.json();
  for (const b of j.blogs || []) {
    if (!b?.slug) continue;
    PRERENDER_ROUTES.push({
      path: '/blog/' + b.slug,
      title: (() => {
        const t = (BLOG_SEO_OVERRIDES[b.slug] && BLOG_SEO_OVERRIDES[b.slug].metaTitle) || b.metaTitle || b.title || 'Blog';
        return /oto\s*dial/i.test(t) ? t : t + ' | OTODIAL Blog';
      })(),
      description: (BLOG_SEO_OVERRIDES[b.slug] && BLOG_SEO_OVERRIDES[b.slug].metaDescription) || b.metaDescription || b.excerpt || '',
      canonicalSlug: (BLOG_SEO_OVERRIDES[b.slug] && BLOG_SEO_OVERRIDES[b.slug].canonicalSlug) || null,
      noindex: Boolean(BLOG_SEO_OVERRIDES[b.slug] && BLOG_SEO_OVERRIDES[b.slug].noindex),
      h1: b.title || '',
      intro: b.excerpt || '',
    });
  }
} catch (e) {
  console.warn('[prerender] could not list blog posts:', e?.message || e);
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
      html = html.replace(/<(link|meta)(?![^>]*data-rh=)[^>]*(?:rel="canonical"|name="description"|name="keywords"|property="og:(?:url|title|description)"|(?:name|property)="twitter:(?:url|title|description)")[^>]*>\s*/g, '');
      // Keep exactly one <title>: drop the static shell title when react-helmet-async rendered the route title.
      if (route.path !== '/' && (html.match(/<title[\s>]/g) || []).length > 1) {
        const shellTitle = (readFileSync(join(dist, 'index.html'), 'utf8').match(/<title[^>]*>([^<]*)<\/title>/) || [])[1];
        if (shellTitle) html = html.replace(new RegExp('<title[^>]*>' + shellTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '<\/title>\s*'), '');
      }
      // Keep exactly one meta description.
      if (/<meta[^>]*name="description"[^>]*data-rh="true"|<meta[^>]*data-rh="true"[^>]*name="description"/.test(html)) {
        html = html.replace(/<meta(?![^>]*data-rh=)[^>]*name="description"[^>]*>\s*/g, '');
      }
      // Logged-in users opening /dialer go straight to the app (same as the old client redirect), before paint.
      if (route.path === '/') {
        // dist/index.html is also the SPA fallback for every client route. Hide the prerendered homepage
        // before paint unless this is a logged-out visit to '/', so app routes never flash homepage content.
        html = html.replace('<head>', '<head>\n    <style>html.oto-hide-prerender #root{visibility:hidden}</style>\n    <script>(function(){try{var p=location.pathname.replace(/\\/+$/,\'\')||\'/\';var t=localStorage.getItem(\'token\')||sessionStorage.getItem(\'token\');if(p!==\'/\'||t){document.documentElement.classList.add(\'oto-hide-prerender\');}}catch(e){}})();<\/script>');
      }
      if (route.path === '/dialer') {
        html = html.replace('<head>', `<head>\n    <script>(function(){try{if(localStorage.getItem('token')){location.replace('/recents');}}catch(e){}})();</script>`);
      }
      if (/^\/(blog|free-us-virtual-number)/.test(route.path)) {
        const want = SITE + (route.canonicalSlug ? '/blog/' + route.canonicalSlug : route.path) + '/';
        if (route.canonicalSlug) {
          html = html.replace(/<title>[\s\S]*?<\/title>/, '<title>' + esc(route.title) + '</title>');
          html = html.replace(/<meta[^>]*(?:property|name)="(?:og|twitter):(?:title|description)"[^>]*>\s*/g, '');
          html = html.replace('</head>', '    <meta property="og:title" content="' + esc(route.title) + '">\n    <meta property="og:description" content="' + esc(route.description || '') + '">\n  </head>');
          html = html.replace(/<meta[^>]*name="description"[^>]*>\s*/g, '');
          html = html.replace('</head>', '    <meta name="description" content="' + esc(route.description || '') + '">\n  </head>');
        }
        html = html.replace(/<link[^>]*rel="canonical"[^>]*>\s*/g, '');
        html = html.replace('</head>', '    <link rel="canonical" href="' + want + '">\n  </head>');
        html = html.replace(/<meta[^>]*(?:property|name)="og:url"[^>]*>\s*/g, '');
        html = html.replace('</head>', '    <meta property="og:url" content="' + want + '">\n  </head>');
      } else if (!/<link[^>]*rel="canonical"/.test(html)) {
        html = html.replace('</head>', '    <link rel="canonical" href="' + SITE + route.path + '">\n  </head>');
      }
      if (!/<meta name="description"/.test(html) && route.description) {
        html = html.replace('</head>', '    <meta name="description" content="' + esc(route.description) + '">\n  </head>');
      }
      if (route.noindex) {
        html = html.replace(/<meta[^>]*name="robots"[^>]*>\s*/g, '');
        html = html.replace('</head>', '    <meta name="robots" content="noindex, follow">\n  </head>');
      }
      if (!/property="og:title"/.test(html)) {
        html = html.replace('</head>', '    <meta property="og:title" content="' + esc(route.title) + '">\n    <meta property="og:description" content="' + esc(route.description || '') + '">\n    <meta property="og:url" content="' + SITE + route.path + '">\n  </head>');
      }
      if (/^\/(blog|free-us-virtual-number)/.test(route.path)) {
        const want = SITE + route.path + '/';
        html = html.replace(/<meta[^>]*property="og:url"[^>]*>\s*/g, (m) => (m.includes('"' + want + '"') ? m : ''));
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
if (existsSync(join(dist, 'home-prerender', 'index.html'))) {
  const fsm = await import('node:fs');
  fsm.copyFileSync(join(dist, 'home-prerender', 'index.html'), join(dist, 'index.html'));
  fsm.rmSync(join(dist, 'home-prerender'), { recursive: true, force: true });
  console.log('[prerender] homepage written to dist/index.html');
}
console.log(`[prerender] done (${rendered}/${PRERENDER_ROUTES.length} fully rendered)`);
