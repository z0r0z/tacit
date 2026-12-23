// The header's two lazy modules (dapp/chrome.js), in a real browser: the Activity module (28 KB) is fetched only when something is stored for it to show, and when this page
// itself starts something later; the glyph layer starts at once on the front page and a moment after the page has loaded everywhere else. Served from memory through routes.
//   node tests/chrome-lazy-modules.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, '..', 'dapp', p), 'utf8');
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'ok' : 'FAIL'} - ${m}`); if (!c) fails++; };
const KEY = 'tacit-lite-activity-v1';
const html = '<!doctype html><html><head><meta charset="utf-8"><script type="module" src="/chrome.js"></script></head><body><nav class="sn"><span class="sm"></span></nav><p>page</p></body></html>';

const browser = await chromium.launch();
async function open(path, { store = null } = {}) {
  const ctx = await browser.newContext();
  if (store) await ctx.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, [KEY, store]);
  const page = await ctx.newPage(), t = { act: null, glyph: null, load: null, t0: Date.now() };
  await page.route('https://lazy.test/**', (route) => {
    const p = new URL(route.request().url()).pathname, js = (body) => route.fulfill({ status: 200, contentType: 'text/javascript', body });
    if (p === '/chrome.js') return js(read('chrome.js'));
    if (p === '/activity.js') { t.act ??= Date.now() - t.t0; return js('export const activityCount = () => ({ total: 1, live: 0 }); export const onActivity = () => {};'); }
    if (p === '/glyphs.js') { t.glyph ??= Date.now() - t.t0; return js('export const start = () => {};'); }
    if (p === path) return route.fulfill({ status: 200, contentType: 'text/html', body: html });
    return route.fulfill({ status: 404, body: '' });
  });
  await page.goto(`https://lazy.test${path}`);
  await page.waitForFunction(() => document.readyState === 'complete');
  t.load = Date.now() - t.t0;
  return { page, t, close: () => ctx.close() };
}
try {
  {
    const s = await open('/bridge/');
    await s.page.waitForTimeout(4500);
    ok(s.t.act === null, 'nothing stored: the Activity module is never fetched');
    ok(s.t.glyph !== null && s.t.glyph - s.t.load >= 700, `a page that is not the front page starts the glyph layer after its load (${s.t.glyph - s.t.load} ms later)`);
    ok(await s.page.locator('a.sa').count() === 0, 'and the Activity link is not there');
    await s.close();
  }
  {
    const s = await open('/', { store: JSON.stringify({ items: [] }) });
    await s.page.waitForTimeout(2500);
    ok(s.t.glyph !== null && s.t.glyph - s.t.load < 700, `the front page starts the glyph layer as soon as it is idle (${s.t.glyph - s.t.load} ms after load)`);
    ok(s.t.act === null, 'an empty list of items is nothing to show either');
    await s.close();
  }
  {
    const item = { id: 'tx:1', kind: 'tx', status: 'confirmed', label: 'x', at: Date.now() };
    const s = await open('/bridge/', { store: JSON.stringify({ items: [item] }) });
    await s.page.waitForTimeout(3000);
    ok(s.t.act !== null, 'something stored: the Activity module is fetched at idle');
    ok(await s.page.locator('a.sa:not([hidden])').count() === 1, 'and the link shows');
    await s.close();
  }
  {
    const s = await open('/bridge/');
    await s.page.waitForTimeout(2500);
    ok(s.t.act === null, 'before this page starts anything: not fetched');
    await s.page.evaluate(([k, v]) => localStorage.setItem(k, v), [KEY, JSON.stringify({ items: [{ id: 'tx:2', kind: 'tx', status: 'pending', label: 'y', at: Date.now() }] })]);
    await s.page.waitForTimeout(4000);
    ok(s.t.act !== null, 'once this page itself stores something, it is fetched within a few seconds');
    ok(await s.page.locator('a.sa:not([hidden])').count() === 1, 'and the link shows');
    await s.close();
  }
} finally { await browser.close(); }
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
