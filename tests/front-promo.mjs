#!/usr/bin/env node
// What the landing's card opens on (dapp/index.html hxPromoStart, dapp/swap/card.js H.atomicFirst): the Bitcoin and ETH swap, while that is
// what the site is showing people, for a visitor who came to the plain address with the card on its swap side.
//   1. with a provider online the card is on that swap from the first paint: the Swap tab, the lane, its own line. The address stays plain
//      and nothing is written to what the card remembers, so it is there again on the next visit;
//   2. it stops for good in this browser once the visitor chooses something else: another tab, or the card taken off the lane. Shield and
//      Withdraw leave the lane (it used to stay on show under their heading);
//   3. with no provider online the card is the one it would have been (Shield, for a newcomer), and the promo is not used up;
//   4. boards that never answer are given four seconds, and the card is then the one it would have been: the tile waits on no answer for long;
//   5. an address that names a view or a pair, and a card left on another tab, are left alone.
// The boards are not read: /swap/atomic-probe.js is answered here with yes, no or never, and what the lane reads of the market (swap/atomic-market.js
// readMarket) with two providers and a price. Nothing leaves the machine.
//
//   PLAYWRIGHT=<path to playwright-core> node tests/front-promo.mjs       (DAPP=<dir> to load another copy of dapp/)
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { openCard } from './open-card.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = process.env.DAPP || new URL('../dapp/', import.meta.url).pathname;
const PORT = 32000 + Math.floor(Math.random() * 900), BASE = `http://127.0.0.1:${PORT}`;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const server = http.createServer((req, res) => {
  let f = join(DAPP, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(f));
}).listen(PORT);

let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
// (the answer alone is replaced: the module's other names, which the lane's own files read, stay its own)
const REAL = "export * from '/swap/atomic-probe.js?real=1';\n";
const PROBE = { yes: REAL + 'export const probeAtomic = async () => true;', no: REAL + 'export const probeAtomic = async () => false;', never: REAL + 'export const probeAtomic = () => new Promise(() => {});' };
// What the lane reads before a wallet is open (swap/atomic-market.js readMarket): two providers of the pair and a price, with limits as long as the boards' were on
// 2026-11-28 (0.00025 to 0.0115 BTC), so the lane fills in as it does on the site (Market, Limits, Providers) and the height it ends at can be measured here. On a
// narrow phone the Limits row wraps or not with the length of those numbers, so the height held is the one for numbers of this length. Everything else of that
// module is its own.
const MARKET = `export * from '/swap/atomic-market.js?real=1';
const side = (min, max, flat) => ({ min, max, available: max, feeBps: 50, flatFee: flat });
const b2e = [side(25000n, 1150000n, 1000n), side(50000n, 600000n, 1000n)], e2b = side(1000000n, 30000000n, 20000n);
const total = (min, max) => ({ min, max, now: max, split: max });
export const readMarket = async () => ({ rate: 35.938, providers: [{ id: 'p1', name: 'Tacit', b2e: b2e[0], e2b }, { id: 'p2', name: 'Second', b2e: b2e[1], e2b: null }],
  totals: { b2e: total(25000n, 1150000n), e2b: total(e2b.min, e2b.max) }, at: Math.floor(Date.now() / 1000) });`;
const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'] });
async function open(probe, storage = null) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block', ...(storage ? { storageState: storage } : {}) });
  await ctx.route('**/*', (r) => {
    const u = r.request().url();
    if (!u.startsWith(BASE)) return r.abort();
    if (/\/swap\/atomic-probe\.js(\?|$)/.test(u) && !/[?&]real=1/.test(u)) return r.fulfill({ status: 200, contentType: 'text/javascript', body: PROBE[probe] });
    if (/\/swap\/atomic-market\.js(\?|$)/.test(u) && !/[?&]real=1/.test(u)) return r.fulfill({ status: 200, contentType: 'text/javascript', body: MARKET });
    return r.continue();
  });
  await ctx.addInitScript(() => { globalThis.__TACIT_PAIR_SWAPS__ = 'on'; globalThis.__TACIT_V1_DEPOSITS__ = 'on'; });      // (the switch front/main.js HX_PAIR_ON reads: the opening is off on the site until V2, and this holds it to its behaviour)
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  return { ctx, page, errors };
}
const see = (page) => page.evaluate(() => {
  const c = document.querySelector('#hx-swap'), lane = c?.querySelector('#atomic');
  return { tab: document.querySelector('#hx [role=tab][aria-selected=true]')?.textContent.trim() || '', lane: !!lane && !lane.hidden, tile: !!(c?.querySelector('#amt')?.offsetParent || document.querySelector('#sf-amt')?.offsetParent), sf: !!document.querySelector('#sf-amt')?.offsetParent,
    sw: !!c?.querySelector('.mode [data-mode="atomic"]'), at: location.pathname + location.search + location.hash, lead: document.querySelector('#hx-lead')?.textContent || '',
    mem: localStorage.getItem('tacit-hx-card-v1'), off: localStorage.getItem('tacit-hx-promo-off-v1'), held: document.documentElement.dataset.hxFirst || '' };
});
const settled = async (page, want, ms = 15000) => { const t0 = Date.now(); let s; do { s = await see(page); if (want(s)) return s; await page.waitForTimeout(200); } while (Date.now() - t0 < ms); return s; };

try {
  // 1. a provider is online
  {
    const s = await open('yes'); await openCard(s.page); await s.page.goto(BASE + '/', { waitUntil: 'load' });
    let v = await settled(s.page, (x) => x.lane && x.tab === 'Swap');
    ok(v.tab === 'Swap' && v.lane && !v.tile, `a newcomer's card is on the Bitcoin and ETH swap (${v.tab}, lane ${v.lane})`);
    ok(/Bitcoin and ETH/.test(v.lead), `with its own line over it (${v.lead})`);
    // the tile is as tall as the lane ends up from the moment the page's module has run, at each width the rule names
    // (the heights held are the ones a Mac's letters come to; elsewhere a row may wrap at a width it does not wrap at there, and the tile grows by that line)
    const LINE = process.platform === 'darwin' ? 2 : 20;
    for (const w of [1440, 641, 640, 414, 390, 340, 320]) {
      const t = await open('yes'); await t.page.setViewportSize({ width: w, height: 900 });
      await t.page.addInitScript(() => { window.__h = []; const iv = setInterval(() => { const e = document.querySelector('#hx'); if (e && document.documentElement.dataset.hxFirst) window.__h.push(Math.round(e.getBoundingClientRect().height)); }, 100); setTimeout(() => clearInterval(iv), 8000); });
      await openCard(t.page); await t.page.goto(BASE + '/', { waitUntil: 'load' });
      // the lane filled in (its rows of the market are drawn), and still held: the height is let go by a press, not by itself
      await t.page.waitForFunction(() => { const r = document.querySelector('#hx-swap #a-rcpt'); return r && !r.hidden && r.offsetHeight > 60; }, null, { timeout: 12000 }).catch(() => {});
      await t.page.waitForTimeout(400);
      // (the lane's own height: the mark taken off for the measure, and put back)
      const m = await t.page.evaluate(() => { const root = document.documentElement, hx = document.querySelector('#hx'), was = root.dataset.hxFirst || '', held = Math.round(hx.getBoundingClientRect().height);
        delete root.dataset.hxFirst; const own = Math.round(hx.getBoundingClientRect().height); if (was) root.dataset.hxFirst = was;
        return { seen: window.__h, held, own, was, rows: !document.querySelector('#hx-swap #a-rcpt')?.hidden }; });
      const lo = Math.min(...m.seen), hi = Math.max(...m.seen);
      ok(m.seen.length > 0 && hi - lo <= LINE && m.rows && m.was === 'lane' && Math.abs(m.own - m.held) <= 2, `${w} px: the tile holds ${lo}${hi !== lo ? '-' + hi : ''} px from the first paint, and the lane filled in is ${m.own} of its own${m.rows ? '' : ' (its rows were not drawn)'}`);
      await t.ctx.close();
    }
    ok(v.at === '/', `the address stays plain (${v.at})`);
    ok(v.mem === JSON.stringify({ tab: 'swap', flow: 'shield' }) && v.off == null, 'and nothing is written to what the card remembers (it is as openCard left it)');
    await s.page.reload({ waitUntil: 'load' }); v = await settled(s.page, (x) => x.lane);
    ok(v.lane && v.tab === 'Swap', 'so it is there again on the next visit');
    // 2. the visitor chooses something else
    await s.page.click('#hx [data-hxm="shield"]'); v = await settled(s.page, (x) => x.tab === 'Shield' && !x.lane && x.tile);
    ok(v.tab === 'Shield' && !v.lane && v.tile, `pressing Shield shows Shield, not the lane under its heading (${v.tab}, lane ${v.lane})`);
    ok(v.off === '1' && !v.held, 'and the promo is over in this browser');
    await s.page.click('#hx [data-hxm="swap"]'); v = await settled(s.page, (x) => x.tab === 'Swap' && !x.lane && x.tile);
    await s.page.waitForTimeout(800); v = await see(s.page);
    ok(v.tab === 'Swap' && !v.lane && v.tile && !/BTC/.test(JSON.parse(v.mem || '{}').swq || ''), `back on Swap it is the Ethereum swap, and the lane was never remembered (lane ${v.lane}, ${JSON.parse(v.mem || '{}').swq})`);
    await s.page.click('#hx [data-hxm="shield"]'); await settled(s.page, (x) => x.tab === 'Shield' && x.tile);
    await s.page.reload({ waitUntil: 'load' }); v = await settled(s.page, (x) => x.tab === 'Shield' && x.tile);
    ok(v.tab === 'Shield' && !v.lane && v.tile, `the next visit opens where the visitor left the card, on Shield, the lane a tab away (${v.tab})`);
    ok(!s.errors.length, `with no error in the page${s.errors.length ? ': ' + s.errors.slice(0, 2).join(' | ') : ''}`);
    await s.ctx.close();
  }
  {
    const s = await open('yes'); await openCard(s.page); await s.page.goto(BASE + '/', { waitUntil: 'load' });
    await settled(s.page, (x) => x.lane);
    await s.page.click('#hx-swap .mode [data-mode="wallet"]'); const v = await settled(s.page, (x) => !x.lane && x.off === '1');
    ok(v.tab === 'Swap' && !v.lane && v.tile && v.off === '1', 'taking the card off the lane by its own switch ends it too');
    await s.ctx.close();
  }
  {
    const s = await open('yes'); await openCard(s.page); await s.page.goto(BASE + '/', { waitUntil: 'load' });
    await settled(s.page, (x) => x.lane && /No BTC/.test(x.lead));
    await s.page.click('#hx-lead .link'); const v = await settled(s.page, (x) => !x.lane && x.off === '1' && !/No BTC/.test(x.lead));
    ok(v.tab === 'Swap' && !v.lane && v.tile && v.off === '1' && !/No BTC/.test(v.lead), `a visitor with no BTC has a way off the lane in its own line (${v.lead})`);
    await s.ctx.close();
  }
  // 3. no provider is online
  {
    const s = await open('no'); await openCard(s.page); await s.page.goto(BASE + '/', { waitUntil: 'load' });
    const v = await settled(s.page, (x) => x.tile && !x.lane);
    ok(v.tab === 'Shield' && v.tile && !v.lane && !v.sw, `with no provider the card is the one it would have been (${v.tab}, lane ${v.lane})`);
    ok(v.off == null, 'and the promo is not used up');
    // the height held for the lane is let go once the usual card is drawn, so no empty space is left under it
    const freed = await settled(s.page, (x) => !x.held, 3000); await s.page.waitForTimeout(500);
    const [tall, own] = await s.page.evaluate(() => [document.querySelector('#hx'), document.querySelector('#hx-body')].map((e) => Math.round(e.getBoundingClientRect().height)));
    ok(!freed.held && tall - own < 24, `the card comes down to its own height (${tall} px, drawn ${own})`);
    ok(JSON.parse(v.mem || '{}').flow === 'shield', `what the card remembers is what it would have without the promo (${v.mem?.slice(0, 40)})`);
    ok(!s.errors.length, `with no error in the page${s.errors.length ? ': ' + s.errors.slice(0, 2).join(' | ') : ''}`);
    await s.ctx.close();
  }
  // 3a. scrolled a little before the boards answer, the card still on screen: it comes down all the same
  // 3a'. scrolled right past it: the height stays while it is out of sight, and goes once it is seen again
  for (const [y, past] of [[300, false], [2400, true]]) {
    const s = await open('never'); await openCard(s.page); await s.page.goto(BASE + '/', { waitUntil: 'load' });
    await s.page.waitForSelector('#hx-body .hx-h'); await s.page.evaluate((y) => scrollTo(0, y), y);
    await settled(s.page, (x) => x.tile && !x.lane, 12000); await s.page.waitForTimeout(1200);
    const high = () => s.page.evaluate(() => Math.round(document.querySelector('#hx').getBoundingClientRect().height)), own = () => s.page.evaluate(() => Math.round(document.querySelector('#hx-body').getBoundingClientRect().height));
    if (past) {
      const v = await see(s.page), tall = await high();
      ok(v.held === 'lane' && tall >= 680, `scrolled past the card, it keeps the height it opened with while out of sight (${tall} px)`);
      await s.page.evaluate(() => scrollTo(0, 0));
    }
    const freed = await settled(s.page, (x) => !x.held, 3000); await s.page.waitForTimeout(500);
    const tall = await high(), body = await own();
    ok(!freed.held && tall - body < 24, `${past ? 'seen again' : 'scrolled a little'}, the card comes down to its own height (${tall} px, drawn ${body})`);
    await s.ctx.close();
  }
  // 3b. a link followed before the boards answer is not undone when they do
  for (const probe of ['no', 'never']) {
    const s = await open(probe); await openCard(s.page); await s.page.goto(BASE + '/', { waitUntil: 'load' });
    await s.page.waitForSelector('#hx-body .hx-h');
    await s.page.evaluate(() => { location.hash = 'card=bridge:btc'; });
    await s.page.waitForTimeout(6000);
    const go = await s.page.evaluate(() => document.querySelector('#hx-go')?.textContent.trim() || '');
    ok(go === 'Sign in to bridge', `a link to the bridge followed at once stays on the bridge (boards: ${probe}; button "${go}")`);
    await s.ctx.close();
  }
  // 4. boards that never answer
  {
    const s = await open('never'); const t0 = Date.now(); await openCard(s.page); await s.page.goto(BASE + '/', { waitUntil: 'load' });
    const v = await settled(s.page, (x) => x.tile && !x.lane, 12000);
    ok(v.tab === 'Shield' && v.tile && !v.lane, `boards that never answer leave the usual card, ${((Date.now() - t0) / 1000).toFixed(1)} s in (${v.tab}, lane ${v.lane})`);
    await s.ctx.close();
  }
  // 5. what is left alone
  for (const [path, why] of [['/?from=ETH&to=TAC', 'an address that names a pair'], ['/#/defi/swap', 'an address that names a view']]) {
    const s = await open('yes'); await s.page.goto(BASE + path, { waitUntil: 'load' });
    await s.page.waitForTimeout(2500); const v = await see(s.page);
    ok(!v.lane && v.off == null, `${why} is left alone (${path}: ${v.tab}, lane ${v.lane})`);
    await s.ctx.close();
  }
  {
    const s = await open('yes', { cookies: [], origins: [{ origin: BASE, localStorage: [{ name: 'tacit-hx-card-v1', value: JSON.stringify({ tab: 'send', flow: null, send: 'eth' }) }] }] });
    await openCard(s.page); await s.page.goto(BASE + '/', { waitUntil: 'load' }); await s.page.waitForTimeout(2500); const v = await see(s.page);
    ok(v.tab === 'Send' && !v.lane, `a card left on another tab opens there (${v.tab})`);
    await s.ctx.close();
  }
} finally { await browser.close(); server.close(); }
console.log(fails ? `\n${n} front-promo checks passed, ${fails} FAILED` : `\n${n} front-promo checks passed`);
process.exit(fails ? 1 : 0);
