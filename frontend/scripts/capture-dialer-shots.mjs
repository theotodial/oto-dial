/**
 * Capture REAL screenshots of the OTO DIAL web app for the /dialer landing page.
 *
 * Usage (from frontend/):
 *   OTODIAL_CAPTURE_TOKEN=<jwt of a throwaway test user> node scripts/capture-dialer-shots.mjs
 *
 * Env:
 *   BASE_URL                 default https://otodial.com
 *   OTODIAL_CAPTURE_TOKEN    auth token of a THROWAWAY test account (never a real customer)
 *   OTODIAL_PLAYWRIGHT_MODULE  optional path/name of playwright or playwright-core
 *   OTODIAL_CHROME           optional Chrome/Chromium binary (default /usr/bin/google-chrome)
 *   OUT_DIR                  default public/assets/dialer
 *
 * Output: webp screenshots (light + dark) used by BrowserMockup:
 *   web-recents-*.webp (otodial.com/recents), web-inbox-*.webp (otodial.com/recents, inbox thread),
 *   web-recordings-*.webp (otodial.com/recordings), web-transcripts-*.webp (otodial.com/transcripts)
 * Android APK screenshots (app-*.webp) come from the Android release screenshots (v1.5.1 after/large: 06_dialer, 05_activity, 09_inbox) and are converted
 * with sharp the same way (see README note at the bottom).
 *
 * Notes:
 *  - Auto-download of recordings is disabled (localStorage otodial.rec.autodl=0) so seeded demo
 *    recordings are not deleted by the download ack.
 *  - The projected-balance response is normalised for unlimited plans so the dialer does not show
 *    the "out of credits" hint for a test account whose balance endpoint omits the field.
 *  - Delete the throwaway test user and its seeded data afterwards.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import sharp from 'sharp';

async function loadPlaywright() {
  for (const m of [process.env.OTODIAL_PLAYWRIGHT_MODULE, 'playwright', 'playwright-core'].filter(Boolean)) {
    try { return await import(m); } catch { /* next */ }
  }
  throw new Error('Playwright not found. npm i -D playwright-core or set OTODIAL_PLAYWRIGHT_MODULE.');
}

const BASE = process.env.BASE_URL || 'https://otodial.com';
const TOKEN = process.env.OTODIAL_CAPTURE_TOKEN;
const OUT = resolve(process.env.OUT_DIR || 'public/assets/dialer');
if (!TOKEN) {
  console.error('Set OTODIAL_CAPTURE_TOKEN to a throwaway test user token.');
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });
const pw = await loadPlaywright();
const browser = await pw.chromium.launch({ executablePath: process.env.OTODIAL_CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });

async function save(page, name) {
  const buf = await page.screenshot({ type: 'png' });
  await sharp(buf).resize({ width: 2000 }).webp({ quality: 84 }).toFile(`${OUT}/${name}.webp`);
  console.log('saved', `${OUT}/${name}.webp`, page.url().replace(BASE, 'otodial.com'));
}

for (const theme of ['light', 'dark']) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await ctx.addInitScript(([t, th]) => {
    localStorage.setItem('token', t);
    localStorage.setItem('theme', th);
    localStorage.setItem('otodial.rec.autodl', '0');
  }, [TOKEN, theme]);
  // The standalone detail route GET /api/transcripts/:id currently fails server-side (missing `path` import).
  // Serve the same real transcript from the working GET /api/calls/:id/transcript route, enriched like the list.
  await ctx.route(/\/api\/transcripts\/[A-Za-z0-9_-]+$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const id = route.request().url().split('/').pop();
    const h = { Authorization: `Bearer ${TOKEN}` };
    try {
      const [d, l] = await Promise.all([
        fetch(`${BASE}/api/calls/${id}/transcript`, { headers: h }).then((r) => r.json()),
        fetch(`${BASE}/api/transcripts`, { headers: h }).then((r) => r.json()),
      ]);
      const item = (l.transcripts || []).find((t) => t.callId === id) || {};
      if (d.status === 'ready' && d.transcript) {
        d.transcript = { ...d.transcript, number: item.number, direction: item.direction, contactName: item.contactName || null, hasRecording: true };
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(d) });
    } catch {
      return route.continue();
    }
  });
  await ctx.route('**/api/subscription/projected-balance', async (route) => {
    const res = await route.fetch();
    let data = {};
    try { data = await res.json(); } catch { /* ignore */ }
    if (!Number.isFinite(Number(data.projectedAvailableCredits))) data.projectedAvailableCredits = 1;
    await route.fulfill({ response: res, json: data });
  });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/recents`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(3500);
  await page.getByText('Sarah Mitchell').first().click().catch(() => {});
  await page.waitForTimeout(2000);
  await save(page, `web-recents-${theme}`);
  await page.getByText('Inbox', { exact: true }).first().click().catch(() => {});
  await page.waitForTimeout(1500);
  await page.getByText('Sarah Mitchell').first().click().catch(() => {});
  await page.waitForTimeout(2000);
  await save(page, `web-inbox-${theme}`);
  await page.goto(`${BASE}/recordings`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(3000);
  await save(page, `web-recordings-${theme}`);
  await page.goto(`${BASE}/transcripts`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(2500);
  // Open the first transcript so the detail pane (timestamped lines) is visible.
  await page.locator('text=/\+1 \(\d{3}\) 555-/').first().click().catch(() => {});
  await page.waitForTimeout(3000);
  await save(page, `web-transcripts-${theme}`);
  await ctx.close();
}
await browser.close();
