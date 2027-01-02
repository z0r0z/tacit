// $TAC's Bridge tab (/#/tac/bridge, a view of the front page) bridges TAC, both ways, and nothing else. In a real browser, under the page's own CSP, every outside host refused.
//
// 2027-01-02: it opened on tETH for anyone whose last bridge was tETH (the card keeps the token it was left on, and the view named none), and for a wallet holding private tETH and no TAC
// on Bitcoin. Here:
//   · whatever token was used last, the tab is on TAC, its picker offers TAC on Bitcoin and private TAC alone, and the flip turns it round;
//   · the Bridge section keeps the token it was left on, in the same visit and the next, and a link to another token's bridge still opens that one;
//   · the landing is never drawn under the section's view: it is named before the first paint (front-route.js) and what is under the header waits for the section's head (chrome.js),
//     and shows by itself when that script does not come.
//
//   node tests/tac-bridge-view.mjs
import { readFileSync, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize, extname } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const DAPP = join(dirname(fileURLToPath(import.meta.url)), '..', 'dapp');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.png': 'image/png' };
let without = null;      // a path the server does not have, for one check
const server = createServer((req, res) => {
  const p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
  let f = join(DAPP, p);
  if (!f.startsWith(DAPP) || p === without) { res.writeHead(404); return res.end(); }
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const MEM = /HX_MEM = '([^']+)'/.exec(readFileSync(join(DAPP, 'front/main.js'), 'utf8'))?.[1];
ok(!!MEM, `the card's own memory is found (${MEM})`);

const browser = await chromium.launch();
const errors = [];
async function open(path, { last = null, size = { width: 1280, height: 900 } } = {}) {
  const ctx = await browser.newContext({ viewport: size, serviceWorkers: 'block', reducedMotion: 'reduce' });
  await ctx.route('**/*', (r) => (r.request().url().startsWith(BASE) ? r.continue() : r.abort()));
  await ctx.addInitScript(([k, v]) => {
    if (location.protocol === 'about:') return;
    if (v && !localStorage.getItem(k)) localStorage.setItem(k, v);
    // what is on screen, frame by frame: the landing's heading, the section's head, the card
    window.__seen = [];
    const on = (s) => { const e = document.querySelector(s); return !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'; };
    const tick = () => { const now = [on('.hero h1') && 'landing', on('#sec-head h1') && 'head', on('#hx') && 'card'].filter(Boolean).join('+'); if (now !== window.__seen.at(-1)) window.__seen.push(now); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }, [MEM, last ? JSON.stringify({ tab: 'bridge', br: last, sf: last, sd: 'btc' }) : '']);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${path}: ${e.message}`));
  await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
  return { ctx, page };
}
const card = (page) => page.evaluate(() => { const f = document.querySelector('#hx-from'); return { sec: document.documentElement.dataset.sec || '', on: f?.value || '', offers: f ? [...f.options].map((o) => o.value).sort() : [], go: document.querySelector('#hx-go')?.textContent.trim() || '', links: [...document.querySelectorAll('#hx-brl a')].filter((a) => a.getClientRects().length).map((a) => a.getAttribute('href')) }; });
const until = (page, want, sec) => page.waitForFunction(([w, s]) => document.querySelector('#hx-from')?.value === w && (s == null || (document.documentElement.dataset.sec || '') === s), [want, sec ?? null], { timeout: 40000 }).then(() => true, () => false);

try {
  for (const last of ['tb', 'eth', 'cusd']) {
    const { ctx, page } = await open('/#/tac/bridge', { last });
    const at = (await until(page, 'btc', 'tac/bridge'), await card(page));
    ok(at.on === 'btc', `last used ${last}: $TAC's Bridge tab is on TAC from Bitcoin (${at.on})`);
    ok(at.offers.join() === 'btc,tac', `and offers TAC alone, on either side (${at.offers.join(', ')})`);
    if (last === 'tb') {
      ok(at.links.includes('/#/chains/bridge') && !at.links.includes('/fast/#provide'), `its links lead to the other tokens, and do not say again what the Fast bridge tab is (${at.links.join(' ')})`);
      await page.click('#hx-flip');
      await until(page, 'tac');
      const back = await card(page);
      ok(back.on === 'tac' && /^Bridge TAC to Bitcoin$/.test(back.go), `turned round, it bridges TAC to Bitcoin: ${back.go}`);
      await page.evaluate(() => { location.hash = '#/chains/bridge'; });
      ok(await until(page, 'tb', 'chains/bridge'), 'the Bridge section is where it was left, on tETH');
      await page.evaluate(() => { location.hash = '#/tac/bridge'; });
      ok(await until(page, 'btc', 'tac/bridge'), 'and back on the tab it is TAC again');
      const next = await ctx.newPage();
      await next.goto(BASE + '/#/chains/bridge', { waitUntil: 'domcontentloaded' });
      ok(await until(next, 'tb', 'chains/bridge'), 'the next visit to the Bridge section still has tETH');
      await next.evaluate(() => { location.hash = '#card=bridge:kb'; });
      ok(await until(next, 'kb'), 'and a link to cBTC’s bridge opens cBTC’s');
    }
    await ctx.close();
  }

  for (const size of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    const { ctx, page } = await open('/#/tac/bridge', { size });
    await until(page, 'btc', 'tac/bridge');
    const seen = await page.evaluate(() => window.__seen);
    ok(!seen.some((s) => s.includes('landing')), `at ${size.width} px the landing is never drawn under it (${seen.map((s) => s || 'header').join(' → ')})`);
    ok(!seen.some((s) => s === 'card'), 'and the card does not show before the section’s head, to be pushed down by it');
    ok(await page.evaluate(() => !document.documentElement.hasAttribute('data-sec-wait') && document.documentElement.scrollWidth <= innerWidth), 'the wait is over, and the page is no wider than the window');
    await ctx.close();
  }

  // without chrome.js there is no head to wait for: the card shows all the same
  without = '/chrome.js';
  const { ctx, page } = await open('/#/tac/bridge');
  const shown = await page.waitForFunction(() => { const c = document.querySelector('#hx'); return !!c && getComputedStyle(c).visibility === 'visible'; }, null, { timeout: 20000 }).then(() => true, () => false);
  ok(shown, 'when the script of the head does not come, the page shows after its 3 seconds');
  await ctx.close(); without = null;
  const real = errors.filter((e) => !/localStorage/.test(e));
  ok(!real.length, `no page errors${real.length ? `: ${real.slice(0, 3).join(' | ')}` : ''}`);
} finally { await browser.close(); server.close(); }
console.log(fails ? `${fails} of ${n + fails} FAILED` : `all ${n} checks passed`);
process.exit(fails ? 1 : 0);
