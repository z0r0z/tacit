#!/usr/bin/env node
// The V1 pool takes no new money from the page's deposit buttons, and everything that takes money out of it is still there.
// Serves dapp/ locally with no outside network and reads what the page offers. Nothing is signed or sent.
//
//   node tests/v1-deposits-closed.mjs

import { openCard } from './open-card.mjs';
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'dapp');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  let p = normalize(join(ROOT, decodeURIComponent(u.pathname)));
  if (!p.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  if (existsSync(p) && statSync(p).isDirectory()) p = join(p, 'index.html');
  if (!existsSync(p)) p = join(ROOT, 'index.html');
  res.writeHead(200, { 'content-type': MIME[extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(p));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok -', m); } else { fail++; console.log('FAIL -', m); } };
const browser = await chromium.launch({ headless: true });

// a fresh visitor each time: what the link opens, read once it has settled
async function at(link) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.route('**/*', (r) => (new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort()));
  const page = await ctx.newPage(), errs = [];
  page.on('pageerror', (e) => errs.push(String(e.message || e).slice(0, 140)));
  await page.goto(base + link, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3500);
  return { page, errs, close: () => ctx.close() };
}
const see = (page) => page.evaluate(() => {
  const t = (s) => (document.querySelector(s)?.textContent || '').trim().replace(/\s+/g, ' ');
  const shown = (s) => [...document.querySelectorAll(s)].filter((e) => e.offsetParent).map((e) => e.textContent.trim().replace(/\s+/g, ' '));
  return { pay: t('#hx-swap #pay-coin'), get: t('#hx-swap #get-coin'), payAt: t('#hx-swap #pay-at'), getAt: t('#hx-swap #get-at'),
    ethTabs: shown('#sheet-eth [data-v1]'), usTabs: shown('#sheet-usdt [data-us]'), card: t('#hx').slice(0, 300), flip: document.querySelector('#hx-swap #flip')?.disabled };
});

for (const [link, want] of [['/?from=ETH&to=cBTC&amt=0.01&private=to', 'ordinary'], ['/#card=shield:ether:0x6982508145454Ce325dDbE47a25d4ec3d2311933', 'ordinary'], ['/#card=swap:ether:cusd:private', 'ordinary']]) {
  const v = await at(link), s = await see(v.page);
  ok(want === 'ordinary' && /Wallet/.test(s.payAt) && /Wallet/.test(s.getAt), `${link}: an ordinary swap, wallet to wallet (${s.pay} ${s.payAt} → ${s.get} ${s.getAt})`);
  ok(!v.errs.length, `${link}: no page errors${v.errs.length ? ': ' + v.errs.join(' | ') : ''}`);
  await v.close();
}
{
  const v = await at('/#card=shield:ether:defi:v1'), s = await see(v.page);
  ok(!/For DeFi|Into the V1 pool/.test(s.card), `a V1 deposit link does not open one (${s.card.slice(0, 120)})`);
  await v.close();
}
for (const [link, key] of [['/#eth', 'ethTabs'], ['/#usdt', 'usTabs']]) {
  const v = await at(link), s = await see(v.page);
  if (s[key].length) ok(!s[key].includes('Shield') && s[key].includes('Withdraw'), `${link}: the sheet offers Withdraw and no Shield (${s[key].join(', ')})`);
  else ok(true, `${link}: no tabs without a wallet`);
  ok(!v.errs.length, `${link}: no page errors`);
  await v.close();
}
{
  const v = await at('/?from=tETH&to=USDC&amt=0.01&private=from'), s = await see(v.page);
  ok(/tETH/.test(s.pay) && /pool/i.test(s.payAt), `a link that spends money already in the pool still opens (${s.pay} ${s.payAt} → ${s.get} ${s.getAt})`);
  ok(s.flip !== false, 'and it cannot be turned round into a deposit');
  await v.close();
}

// a card left open on V1's Shield tab, restored: it stays a card with its tabs, on Withdraw (it used to drop to the Deposit card, which has none)
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(), errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await openCard(page);
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  const more = await page.waitForSelector('#hx [data-hxm="more"]', { timeout: 45000 }).then(() => true, () => false);
  ok(more, 'a remembered V1 card opens with its tabs');
  ok(more && /Withdraw/.test(await page.locator('#hx').innerText()), 'on Withdraw');
  if (more) {
    await page.click('#hx [data-hxm="swap"]');   // (on Withdraw the Shield tab is the one already open)
    await page.waitForFunction(() => document.querySelector('#hx [data-hxm="swap"]')?.getAttribute('aria-selected') === 'true', null, { timeout: 30000 });
    await page.click('#hx [data-hxm="shield"]');
    ok(await page.waitForFunction(() => !document.querySelector('#hx [data-hxm="more"]') && /Starfish/.test(document.querySelector('#hx').innerText), null, { timeout: 30000 }).then(() => true, () => false), 'a press on Shield goes to the Starfish deposit');
  }
  ok(!errs.length, `no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`);
  await ctx.close();
}

await browser.close();
server.close();
console.log(`${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
