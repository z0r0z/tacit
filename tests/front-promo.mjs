#!/usr/bin/env node
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const DAPP = process.env.DAPP || new URL('../dapp/', import.meta.url).pathname;
const PORT = 32000 + Math.floor(Math.random() * 900), BASE = `http://127.0.0.1:${PORT}`;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const server = http.createServer((req, res) => {
  let f = join(DAPP, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(f));
}).listen(PORT, '127.0.0.1');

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
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL, args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'] });
async function open(probe, storage = null) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block', ...(storage ? { storageState: storage } : {}) });
  await ctx.route('**/*', (r) => {
    const u = r.request().url();
    if (!u.startsWith(BASE)) return r.abort();
    if (/\/swap\/atomic-probe\.js(\?|$)/.test(u) && !/[?&]real=1/.test(u)) return r.fulfill({ status: 200, contentType: 'text/javascript', body: PROBE[probe] });
    if (/\/swap\/atomic-market\.js(\?|$)/.test(u) && !/[?&]real=1/.test(u)) return r.fulfill({ status: 200, contentType: 'text/javascript', body: MARKET });
    return r.continue();
  });
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  return { ctx, page, errors };
}
async function checkPage(probe, path, check, storage) {
  const { ctx, page, errors } = await open(probe, storage);
  try {
    page.setDefaultTimeout(8000);
    await page.goto(BASE + path);
    await page.waitForSelector('#hx .hx-h');
    await check(page);
    ok(!errors.length, `${path} with probe ${probe} has no page errors ${errors.join(' ')}`);
  } finally {
    await ctx.close();
  }
}

async function expectTab(page, tab) {
  await page.waitForSelector(`#hx-tab-${tab}[aria-selected=true]`);
  ok(!await page.locator('#hx-swap #atomic').isVisible(), `${tab} is active without the BTC preview`);
}

async function expectShield(page) {
  await expectTab(page, 'shield');
  await page.waitForSelector('#amt');
  const state = await page.evaluate(() => ({
    held: document.documentElement.dataset.hxFirst,
    off: localStorage.getItem('tacit-hx-promo-off-v1'),
    flow: JSON.parse(localStorage.getItem('tacit-hx-card-v1') || '{}').flow,
  }));
  ok(!state.held && state.off == null, 'Shield releases the promo height without opting out');
  ok(state.flow === 'shield', 'the saved flow is Shield');
  ok(page.url() === BASE + '/', 'the homepage URL stays plain');
  ok(await page.locator('#swap-start').isVisible(), 'the homepage offers Get started');
}

try {
  for (const probe of ['yes', 'no', 'never']) {
    await checkPage(probe, '/', async (page) => {
      await expectShield(page);
      for (const width of [1440, 641, 640, 414, 390, 340, 320]) {
        await page.setViewportSize({ width, height: 900 });
        const size = await page.locator('#hx').evaluate(async el => {
          await document.fonts.ready;
          const { height, left, right } = el.getBoundingClientRect();
          return { height, fits: left >= 0 && right <= innerWidth };
        });
        ok(size.fits && Math.abs(size.height - (width <= 640 ? 426 : 432)) <= 2, `${width}px Shield preview fits at ${size.height}px tall`);
      }
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.click('#hx-tab-swap');
      await expectTab(page, 'swap');
      await page.click('#hx-tab-shield');
      await expectShield(page);
      await page.fill('#amt', '0.1');
      await page.click('#swap-start');
      await page.waitForURL(url => url.pathname === '/shield');
      await expectTab(page, 'shield');
      ok(await page.inputValue('#amt') === '0.1', 'Get started carries the Shield amount into /shield');
      ok(!await page.locator('#swap-start').isVisible(), 'the dedicated page replaces the preview button');
    });
  }
  await checkPage('yes', '/swap?from=BTC&to=ETH', async page => {
    await page.waitForSelector('#hx-swap #atomic');
    await page.waitForSelector('#hx-swap #a-rcpt:not([hidden])');
    ok(await page.locator('#hx-tab-swap').getAttribute('aria-selected') === 'true', 'an explicit BTC pair opens the Bitcoin swap');
    await page.click('#hx-tab-shield');
    await expectTab(page, 'shield');
  });
  for (const path of ['/?from=ETH&to=TAC', '/#/defi/swap', '/swap']) {
    await checkPage('yes', path, async page => {
      await expectTab(page, 'swap');
      ok(await page.evaluate(() => !localStorage.getItem('tacit-hx-promo-off-v1')), 'a direct swap link leaves the preference alone');
    });
  }
  for (const probe of ['no', 'never']) {
    await checkPage(probe, '/', async page => {
      await page.evaluate(() => { location.hash = 'card=bridge:btc'; });
      await expectTab(page, 'bridge');
      await page.waitForTimeout(6000);
      await expectTab(page, 'bridge');
    });
  }
  await checkPage('yes', '/', async page => {
    await expectShield(page);
    await page.click('#hx-tab-send');
    await expectTab(page, 'send');
    await page.reload();
    await expectShield(page);
  }, { cookies: [], origins: [{ origin: BASE, localStorage: [{ name: 'tacit-hx-card-v1', value: JSON.stringify({ tab: 'send', flow: null, send: 'eth' }) }] }] });
} finally { await browser.close(); server.close(); }
console.log(fails ? `\n${n} front-promo checks passed, ${fails} FAILED` : `\n${n} front-promo checks passed`);
process.exit(fails ? 1 : 0);
