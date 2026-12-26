#!/usr/bin/env node
// The front page's first screen: a line and two buttons, with the card shut until one of them (or a link to the card) opens it in place.
// The card has three tabs: Starfish and the Tide Pool, each with its own coins and one amount, and More, a list of the other things the wallet does. A row under
// the buttons opens it on its tab, its button goes to the pool's own page with the amount, and the V1 pool's own card is the last row of More. The Tide Pool's
// coins are pairs, and named so, but for BOLD, which is held as itself.
// Nothing leaves the machine: the page is served from dapp/ and every request to another host is refused.
//
//   PLAYWRIGHT=/Users/z/zFi/node_modules/playwright-core node tests/front-open.mjs
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const server = http.createServer((req, res) => {
  let f = join(DAPP, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const browser = await chromium.launch();
// a few pages at a time: all of them at once on a busy machine and the page's own waits run out
let free = Number(process.env.AT_ONCE || 3); const line = [];
const open = async (width, height) => {
  if (free > 0) free--; else await new Promise((r) => line.push(r));
  const ctx = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block' });
  ctx.on('close', () => { if (line.length) line.shift()(); else free++; });
  await ctx.route((u) => u.hostname !== '127.0.0.1', (r) => r.abort());
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  return { ctx, page, errors };
};
const tab = (p) => p.evaluate(() => document.querySelector('#hx [data-hxm][aria-selected="true"]')?.dataset.hxm);
const on = (p, k) => p.waitForFunction((k) => document.querySelector('#hx [data-hxm][aria-selected="true"]')?.dataset.hxm === k, k, { timeout: 15000 }).then(() => true, () => false);
// the card on one of its own tabs, on a coin: that tab is marked, the coin is chosen, and only its own tab's coins are there
const AT = { eth: 'sf', tac: 'sf', dai: 'sf', wsteth: 'sf', taclp: 'tide', spx: 'tide', pepe: 'tide', bold: 'tide' };
const dep = (p, k = 'eth') => p.waitForFunction(([k, at]) => !document.querySelector('#hx [data-hxm]') && document.querySelector('#hx [data-hxt][aria-selected="true"]')?.dataset.hxt === at && document.querySelectorAll('#hxd [data-pl]').length === 4 && document.querySelector(`#hxd [data-pl="${k}"]`)?.getAttribute('aria-checked') === 'true', [k, AT[k]], { timeout: 15000 }).then(() => true, () => false);
const inside = (p, sel) => p.evaluate((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight; }, sel);
try {
  await Promise.all([['desktop', 1280, 900], ['phone', 390, 844]].map(async ([name, w, h]) => {
    const { ctx, page, errors } = await open(w, h);
    await page.goto(BASE + '/'); await page.waitForSelector('#hx-body #hxd', { state: 'attached', timeout: 30000 });
    ok(!(await page.isVisible('#hx')) && await inside(page, '.hero-go [data-hx="shield"]'), `${name}: the first screen has its button and no card`);
    ok(await inside(page, '.hero-pl [data-row="sf"]') && await inside(page, '.hero-pl [data-row="tide"]') && await page.evaluate(() => [...document.querySelectorAll('.hero-pl button')].map((b) => b.querySelectorAll('use').length).join() === '4,4'), `${name}: Starfish and the Tide Pool are under the buttons, a row each with its four coins, on the first screen`);
    await page.click('.hero-go [data-hx="shield"]');
    ok(await dep(page, 'eth') && await page.isVisible('#hx') && new URL(page.url()).pathname === '/', `${name}: Go private opens the card on Starfish, on the same page`);
    await page.waitForTimeout(1500);
    ok(await inside(page, '#hero-x') && await page.evaluate(() => document.querySelector('#hx').getBoundingClientRect().top >= 0), `${name}: the way back is on screen with it`);
    const shown = () => page.evaluate(() => document.documentElement.classList.contains('hx-on'));
    await page.goBack(); await page.waitForTimeout(400);
    ok(!(await shown()) && new URL(page.url()).pathname === '/', `${name}: the browser's Back shuts the card and stays on the site`);
    await page.goForward(); await page.waitForTimeout(400);
    ok(await shown(), `${name}: and Forward opens it again`);
    await page.click('#hero-x'); await page.waitForTimeout(400);
    ok(!(await page.isVisible('#hx')) && await page.isVisible('#hero-how'), `${name}: Back shuts it`);
    await page.click('#hero-how');
    const there = await page.waitForFunction(() => { const e = document.querySelector('.ld-step'); return scrollY > 0 && e.classList.contains('on') && getComputedStyle(e).opacity > 0.9; }, null, { timeout: 8000 }).then(() => true, () => false);
    await page.waitForFunction(() => { const y = scrollY, was = window.__y; window.__y = y; return y === was; }, null, { polling: 200, timeout: 8000 });
    ok(there && await inside(page, '.ld-step.on h2, .ld-step.on h3') && await page.evaluate(() => document.querySelector('.ld-step').classList.contains('on')) && !(await page.isVisible('#hx')), `${name}: How it works scrolls to the story's first part, with the card still shut`);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/how-${name}.png` });
    await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    if (process.env.SHOTS) { await page.waitForTimeout(1500); await page.screenshot({ path: `${process.env.SHOTS}/top-${name}.png` }); }
    // a row under the buttons opens the card on its tab; what the card would open is the pool's own page, with the amount
    await page.click('.hero-pl [data-row="tide"]');
    ok(await dep(page, 'taclp'), `${name}: the Tide Pool's row opens the card on its tab`);
    await page.click('#hxd [data-pl="spx"]');
    ok(await dep(page, 'spx') && /SPX\/ETH/.test(await page.textContent('#sf-go')), `${name}: a coin there is chosen by a press (${await page.textContent('#sf-go')})`);
    await page.fill('#sf-amt', '0.5');
    const went = [];
    await page.route(/\/(spx|pepe|bold|starfish)\/(\?|$)/, (r) => { went.push(new URL(r.request().url())); return r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>there</title>' }); });
    await page.click('#sf-go'); await page.waitForFunction(() => document.title === 'there', null, { timeout: 15000 }).catch(() => {});
    ok(went[0]?.pathname === '/spx/' && went[0].searchParams.get('enter') === '0.5' && went[0].searchParams.get('with') === 'eth', `${name}: its button goes to the SPX pool's page with the amount and the coin paid (${went[0]?.pathname}${went[0]?.search})`);
    await page.goBack();
    ok(await dep(page, 'spx') && await page.isVisible('#hx'), `${name}: Back from the pool's page is the card again, on the same pool`);
    // a tab comes back on the coin it was left on
    await page.click('[data-hxt="sf"]'); await dep(page, 'eth'); await page.click('[data-hxt="tide"]');
    ok(await dep(page, 'spx'), `${name}: the Tide Pool's tab comes back on the coin it was left on`);
    await page.click('[data-hxt="sf"]'); await page.click('#hxd [data-pl="dai"]'); await dep(page, 'dai');
    await page.selectOption('#sf-coin', 'usdc'); await page.fill('#sf-amt', '250');
    await page.click('#sf-go'); await page.waitForFunction(() => document.title === 'there', null, { timeout: 15000 }).catch(() => {});
    ok(went[1]?.pathname === '/starfish/' && went[1].searchParams.get('pay') === 'usdc' && went[1].searchParams.get('amt') === '250', `${name}: DAI paid in USDC goes to Starfish as its zap (${went[1]?.pathname}${went[1]?.search})`);
    await page.goBack(); await dep(page, 'dai');
    // BOLD is a coin held as itself: named alone among the pairs, its own words, and its page takes the amount alone
    await page.click('[data-hxt="tide"]'); await dep(page, 'taclp');
    await page.click('#hxd [data-pl="bold"]'); await dep(page, 'bold');
    ok(await page.evaluate(() => [...document.querySelectorAll('#hxd b')].map((b) => b.textContent).join()) === 'TAC/ETH,SPX/ETH,PEPE/ETH,BOLD' && /private BOLD/.test(await page.textContent('#sf-rc')) && !/liquidity/.test(await page.textContent('#sf-rc')), `${name}: BOLD is one more coin, not a pair's liquidity (${(await page.textContent('#sf-rc')).replace(/\s+/g, ' ').trim()})`);
    await page.fill('#sf-amt', '100');
    await page.click('#sf-go'); await page.waitForFunction(() => document.title === 'there', null, { timeout: 15000 }).catch(() => {});
    ok(went[2]?.pathname === '/bold/' && went[2].searchParams.get('enter') === '100' && !went[2].searchParams.has('with'), `${name}: its button goes to the BOLD page with the amount (${went[2]?.pathname}${went[2]?.search})`);
    await page.goBack(); await dep(page, 'bold');
    const amount = page.locator('#sf-amt');
    for (const value of ['1,234.56', '1.234,56', '1,000', '1,234', '-1', '1e3', 'abc', '0', '.', '1234567890123', '0.123456789']) {
      await amount.fill(value);
      await amount.press('Enter');
      const message = await amount.evaluate(i => i.validationMessage);
      if (value === '1,234') ok(message.includes('1,2340') && message.includes('(1234)'), `${name}: explains both comma readings`);
      if (['-1', '1e3', 'abc'].includes(value)) ok(message.includes('signs and letters'), `${name}: explains invalid characters in ${value}`);
      if (value === '1,234.56') ok(message.includes('thousands separators'), `${name}: explains mixed separators`);
      ok(await amount.inputValue() === value && await amount.evaluate(i => i.validity.customError) && went.length === 3,
        `${name}: keeps ${value} for correction without opening the pool`);
    }
    await page.click('[data-hxt="sf"]');
    await page.click('#hxd [data-pl="dai"]'); await dep(page, 'dai');
    await page.selectOption('#sf-coin', 'usdc');
    await amount.fill('1.0000001'); await page.click('#sf-go');
    ok(await amount.evaluate(i => i.validationMessage.includes('6 decimal')), `${name}: USDC rejects excess precision`);
    for (const [value, expected] of [['.5', '0.5'], ['1.', '1'], ['0,25', '0.25'], ['1,2340', '1.2340'], ['', null]]) {
      await amount.fill(value);
      await page.click('#sf-go'); await page.waitForFunction(() => document.title === 'there');
      const target = went.at(-1);
      ok(target.pathname === '/starfish/' && target.searchParams.get('pay') === 'usdc' && target.searchParams.get('amt') === expected,
        `${name}: USDC handoff preserves ${value || 'blank'}`);
      await page.goBack(); await dep(page, 'dai');
    }
    await page.click('[data-hxt="tide"]');
    await page.click('#hxd [data-pl="spx"]'); await dep(page, 'spx');
    await page.selectOption('#sf-coin', 'spx');
    await amount.fill('1.123456789'); await page.click('#sf-go');
    ok(await amount.evaluate(i => i.validationMessage.includes('8 decimal')), `${name}: SPX rejects excess precision`);
    await page.selectOption('#sf-coin', 'eth');
    const exact = '1.123456789012345678';
    await amount.fill(exact); await amount.press('Enter');
    await page.waitForFunction(() => document.title === 'there');
    ok(went.at(-1).pathname === '/spx/' && went.at(-1).searchParams.get('enter') === exact &&
      went.at(-1).searchParams.get('with') === 'eth', `${name}: switching to ETH preserves all 18 decimal places`);
    await page.goBack(); await dep(page, 'spx');
    await page.click('#hxd [data-pl="bold"]'); await dep(page, 'bold');
    await page.unroute(/\/(spx|pepe|bold|starfish)\/(\?|$)/);
    // More: a row for each other thing, on its own page; the last is the V1 pool's own card, in this one's place. Go private brings Starfish and the Tide Pool back
    await page.click('[data-hxt="more"]');
    const more = await page.evaluate(() => [...document.querySelectorAll('.hxd-m > *')].map((e) => `${e.querySelector('b').textContent} ${e.getAttribute('href') || 'here'}`).join(', '));
    ok(more === 'Send /starfish/?tab=send, Swap /#/defi/swap, Bridge /#/chains, Farm /farm/, Borrow /vault/, NFT shop /shop/, V1 pool here' && !(await page.isVisible('#sf-go')), `${name}: More lists the rest (${more})`);
    await page.focus('[data-hxt="more"]'); await page.keyboard.press('ArrowLeft');
    ok(await dep(page, 'bold') && await page.evaluate(() => document.activeElement?.dataset.hxt) === 'tide', `${name}: the arrow keys go along the tabs`);
    await page.keyboard.press('ArrowRight'); await page.click('.hxd-m [data-sfv1]'); await on(page, 'shield');
    await page.waitForFunction(() => !document.documentElement.classList.contains('hx-turn'));      // measured once the card has finished turning in
    const tops = [];
    for (const k of ['shield', 'send', 'earn', 'swap']) { await page.click(`#hx [data-hxm="${k}"]`); await on(page, k); await page.waitForTimeout(350); tops.push(await page.evaluate(() => Math.round(document.querySelector('#hx').getBoundingClientRect().top + scrollY))); }
    ok(new Set(tops).size === 1, `${name}: changing tabs does not move the card (${tops.join(', ')})`);
    await page.click('#hero-x'); await page.waitForTimeout(400);
    await page.click('.hero-go [data-hx="shield"]');
    ok(await dep(page, 'bold'), `${name}: Go private opens the deposit card again, wherever it was left, on its last coin`);
    ok(!errors.length, `${name}: no page errors ${errors[0] || ''}`);
    await ctx.close();
  }).concat([
    (async () => {
      const { ctx, page } = await open(1280, 900);
      await page.goto(`${BASE}/#card=send`, { waitUntil: 'commit' });
      await page.waitForSelector('.hero-go', { state: 'attached' });
      ok(await page.evaluate(() => document.documentElement.classList.contains('hx-on')) && await on(page, 'send') && await page.isVisible('#hx'), 'a link to the card has it open from the start');
      await ctx.close();
    })(),
    (async () => {
      const { ctx, page } = await open(1280, 900);
      await page.goto(`${BASE}/#shield/eth/imd?amt=0.001`, { waitUntil: 'commit' });
      ok(await page.waitForSelector('#hx', { state: 'visible', timeout: 15000 }).then(() => true, () => false), 'and so does a link written in words, #shield/eth/imd');
      await ctx.close();
    })(),
    (async () => {
      // the module is slow: the press still opens the card, and the tab asked for is there when the module is
      const { ctx, page } = await open(1280, 900);
      let go; const held = new Promise((r) => { go = r; });
      await ctx.route(/\/front\/main\.js/, async (r) => { await held; await r.continue(); });
      await page.goto(BASE + '/', { waitUntil: 'commit' });
      await page.click('.hero-go [data-hx="shield"]');
      ok(await page.isVisible('#hx'), 'pressed before the module has loaded, the card opens all the same');
      ok(await page.isVisible('#hxd [data-pl="eth"][aria-checked="true"]') && await page.isVisible('#sf-go') && !(await page.isVisible('#hx .hx-sk')), 'with the card itself in it, not a stand-in: its coins and its button are in the page (front/tile.js, by the build)');
      // it works before the page's module: a coin, an amount and the button, all from front/tile.js
      await page.click('[data-hxt="tide"]'); await page.click('#hxd [data-pl="spx"]'); await page.fill('#sf-amt', '1,234.56');
      await page.press('#sf-amt', 'Enter');
      ok(await page.inputValue('#sf-amt') === '1,234.56' && await page.$eval('#sf-amt', i => i.validity.customError), 'the early tile rejects mixed separators without rewriting the amount');
      await page.fill('#sf-amt', '0,5');
      ok(await page.getAttribute('#hxd [data-pl="spx"]', 'aria-checked') === 'true' && await page.inputValue('#sf-amt') === '0,5' && /SPX\/ETH/.test(await page.textContent('#sf-go')), 'a tab, a coin and an amount can be chosen there already');
      await page.evaluate(() => { window.__same = document.querySelector('#sf-amt'); window.__same.focus(); });
      go();
      await page.waitForFunction(() => window.tacitBridges, null, { timeout: 15000 }).catch(() => {}); await page.waitForTimeout(600);
      ok(await dep(page, 'spx') && await page.inputValue('#sf-amt') === '0,5' && await page.evaluate(() => window.__same.isConnected && document.activeElement === window.__same), 'and once the module is there the card is still on them, the same field with the keys still in it');
      await page.click('[data-hxt="sf"]'); await page.click('#hxd [data-pl="tac"]');
      ok(await dep(page, 'tac') && /TAC in Starfish/.test(await page.textContent('#sf-go')), 'which works it from then on');
      await ctx.close();
    })(),
    (async () => {
      // a row under the buttons pressed first, then the card's button, with the page's module never there
      const { ctx, page } = await open(390, 844);
      await ctx.route(/\/front\/main\.js/, () => {});
      const went = []; await page.route(/\/(spx|starfish)\/(\?|$)/, (r) => { went.push(new URL(r.request().url())); return r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>there</title>' }); });
      await page.goto(BASE + '/', { waitUntil: 'commit' });
      await page.click('.hero-pl [data-row="tide"]');
      ok(await dep(page, 'taclp'), 'a row under the buttons opens the card on its tab with no module at all');
      await page.click('#hxd [data-pl="spx"]');
      await page.fill('#sf-amt', '2'); await page.click('#sf-go');
      await page.waitForFunction(() => document.title === 'there', null, { timeout: 8000 }).catch(() => {});
      ok(went[0]?.pathname === '/spx/' && went[0].searchParams.get('enter') === '2' && went[0].searchParams.get('with') === 'eth', `and its button goes to that pool's page (${went[0]?.pathname}${went[0]?.search})`);
      await ctx.close();
    })(),
    // connected, the first screen is the same one: the card stays shut until it is asked for, and what the wallet holds is under the story
    ...[['a Tacit key', false], ['a wallet alone, with a bridge under way', true]].map(async ([who, wallet]) => {
      const { ctx, page, errors } = await open(1280, 900);
      if (wallet) await page.addInitScript(() => {
        localStorage.setItem('tacit-trade-wallet', 'test.wallet');
        const me = '0x' + '5a'.repeat(20), on = {};
        window.ethereum = { on: (k, f) => { on[k] = f; }, removeListener() {}, request: async ({ method }) => { if (/^eth_(requestAccounts|accounts)$/.test(method)) return [me]; if (method === 'eth_chainId') return '0x1'; throw Object.assign(new Error('refused'), { code: 4001 }); } };
        const info = { uuid: 'a1', name: 'Test wallet', icon: 'data:image/svg+xml,<svg/>', rdns: 'test.wallet' };
        const say = () => dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider: window.ethereum }) }));
        addEventListener('eip6963:requestProvider', say); say();
        Object.defineProperty(window, 'tacitBridges', { get: () => () => ({ under: 1, needs: 0 }), set() {} });
      });
      await page.goto(BASE + '/'); await page.waitForSelector('#hx-body #hxd', { state: 'attached', timeout: 30000 });
      const h1 = () => page.evaluate(() => { const r = document.querySelector('.hero h1').getBoundingClientRect(); return [r.left, r.top, r.width].map(Math.round).join(); });
      const before = await h1();
      if (!wallet) {      // a wallet used before is back by itself
        await page.click('#wallet'); await page.waitForSelector('#sheet-wallet[open] #ws-in');
        await page.click('#ws-in [data-in="paste"]'); await page.fill('#ws-hex', '11'.repeat(31) + '22'); await page.click('#ws-in [data-in="key"]');
      }
      ok(await page.waitForFunction(() => !document.querySelector('#dash').hidden, null, { timeout: 20000 }).then(() => true, () => false), `${who}: connected`);
      await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('dialog[open]'));
      const after = await h1();
      ok(before === after && !(await page.isVisible('#hx')) && await inside(page, '.hero-go [data-hx="shield"]'), `${who}: the headline and buttons are where they were, and the card is shut (${before} / ${after})`);
      ok(await page.isVisible('#hero-due') === wallet, `${who}: ${wallet ? 'a line says something waits' : 'no line about anything waiting'} (${await page.textContent('#hero-due')})`);
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/connected-${wallet ? 'wallet' : 'key'}.png` });
      if (wallet) { await page.click('#hero-due'); await page.waitForTimeout(900); ok(await inside(page, '#dash-due .callout'), `${who}: which goes to it`); await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' })); }
      await page.click('.hero-go [data-hx="shield"]');
      ok(await dep(page, 'eth') && await page.isVisible('#hx'), `${who}: Go private opens the card`);
      ok(!errors.length, `${who}: no page errors ${errors[0] || ''}`);
      await ctx.close();
    }),
    (async () => {
      // the menu: across the top at first, at the side once the page is scrolled, and back; on the app's own views at the side from the start
      const { ctx, page, errors } = await open(1280, 900);
      await page.goto(BASE + '/'); await page.waitForSelector('#tacit-sidebar', { state: 'attached', timeout: 30000 });
      const at = () => page.evaluate(() => { const r = document.getElementById('tacit-sidebar').getBoundingClientRect(), a = document.querySelector('header.top .sn > a[href="/rewards/"]'), h = document.querySelector('.hero h1').getBoundingClientRect(); return { side: getComputedStyle(document.getElementById('tacit-sidebar')).visibility === 'visible' && r.left >= 0, top: a.offsetWidth > 0, lines: [h.width, h.height].map(Math.round).join('x') }; });
      const still = () => page.waitForFunction(() => !document.querySelector('main').getAnimations().length, null, { timeout: 5000 });
      await page.waitForTimeout(600);
      const first = await at();
      ok(first.top && !first.side, 'the menu is across the top at first');
      await page.mouse.move(640, 500); await page.mouse.wheel(0, 200); await page.waitForFunction(() => scrollY > 100); await page.waitForTimeout(100); await still();
      const down = await at();
      ok(down.side && !down.top && down.lines === first.lines, `scrolled, it is at the side, and the headline has the same shape (${first.lines}, ${down.lines})`);
      await page.mouse.wheel(0, -400); await page.waitForFunction(() => scrollY === 0); await page.waitForTimeout(100); await still();
      const back = await at();
      ok(back.top && !back.side, 'and back across the top at the top');
      await page.evaluate(() => { location.hash = '#/defi'; }); await page.waitForFunction(() => document.documentElement.dataset.sec);   // a view the card opens (no DeFi link in the header since 12-24)
      const view = await at();
      ok(view.side && !view.top, 'a view of the app has it at the side at once');
      ok(!errors.length, `menu: no page errors ${errors[0] || ''}`);
      await ctx.close();
    })(),
  ]));
} finally { await browser.close(); server.close(); }
console.log(`\n${fails ? `${fails} FAILED, ${n} ok` : `${n} front-open checks passed`}`);
process.exit(fails ? 1 : 0);
