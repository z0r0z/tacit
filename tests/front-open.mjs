#!/usr/bin/env node
// The front page's first screen: a line and two buttons, with the card shut until one of them (or a link to the card) opens it in place.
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
const open = async (width, height) => {
  const ctx = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block' });
  await ctx.route((u) => u.hostname !== '127.0.0.1', (r) => r.abort());
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  return { ctx, page, errors };
};
const tab = (p) => p.evaluate(() => document.querySelector('#hx [data-hxm][aria-selected="true"]')?.dataset.hxm);
const on = (p, k) => p.waitForFunction((k) => document.querySelector('#hx [data-hxm][aria-selected="true"]')?.dataset.hxm === k, k, { timeout: 15000 }).then(() => true, () => false);
const inside = (p, sel) => p.evaluate((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight; }, sel);
try {
  await Promise.all([['desktop', 1280, 900], ['phone', 390, 844]].map(async ([name, w, h]) => {
    const { ctx, page, errors } = await open(w, h);
    await page.goto(BASE + '/'); await page.waitForSelector('#hx-body [data-hxm]', { state: 'attached', timeout: 30000 });
    ok(!(await page.isVisible('#hx')) && await inside(page, '.hero-go [data-hx="shield"]'), `${name}: the first screen has its button and no card`);
    await page.click('.hero-go [data-hx="shield"]');
    ok(await on(page, 'shield') && await page.isVisible('#hx') && new URL(page.url()).pathname === '/', `${name}: Go private opens the card on Shield, on the same page`);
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
    await page.click('.hero-go [data-hx="shield"]'); await on(page, 'shield');
    await page.waitForFunction(() => !document.documentElement.classList.contains('hx-turn'));      // measured once the card has finished turning in
    const tops = [];
    for (const k of ['shield', 'send', 'earn', 'swap']) { await page.click(`#hx [data-hxm="${k}"]`); await on(page, k); await page.waitForTimeout(350); tops.push(await page.evaluate(() => Math.round(document.querySelector('#hx').getBoundingClientRect().top + scrollY))); }
    ok(new Set(tops).size === 1, `${name}: changing tabs does not move the card (${tops.join(', ')})`);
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
      go();
      ok(await on(page, 'shield'), 'and it is on Shield once the module is there');
      await ctx.close();
    })(),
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
      await page.click('header.top .sn > a[href="/#/defi"]'); await page.waitForFunction(() => document.documentElement.dataset.sec);
      const view = await at();
      ok(view.side && !view.top, 'a view of the app has it at the side at once');
      ok(!errors.length, `menu: no page errors ${errors[0] || ''}`);
      await ctx.close();
    })(),
  ]));
} finally { await browser.close(); server.close(); }
console.log(`\n${fails ? `${fails} FAILED, ${n} ok` : `${n} front-open checks passed`}`);
process.exit(fails ? 1 : 0);
