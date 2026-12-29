#!/usr/bin/env node
// The front page's readable links, opened by somebody who has never been here (nothing stored, so the card opens on Starfish and the swap card is not there yet):
// a link that names a token opens that token with its amount; a name nobody lists leaves the card as it was; the Bitcoin lane shows its way back to Ethereum; and Sign in pressed before the page's code is here opens its sheet once it is.
//   PLAYWRIGHT=<path to playwright-core> node tests/front-fresh-links.mjs        (Node 22; SHOTS=<dir> saves screenshots)
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname, SHOTS = process.env.SHOTS || '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  let f = join(DAPP, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' }); res.end(readFileSync(f));
}).listen(0, '127.0.0.1');
await new Promise((r) => server.on('listening', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const browser = await chromium.launch();
const open = async (at) => {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } }), page = await ctx.newPage();
  await ctx.addInitScript(() => { globalThis.__TACIT_V1_DEPOSITS__ = 'on'; });   // (drives the V1 deposit code, which the page's buttons no longer open)
  page.errs = []; page.on('pageerror', (e) => page.errs.push(e.message));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
  await page.goto(BASE + at, { waitUntil: 'load' });
  return { page, done: async (name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `fresh-${name}.png`) }); ok(!page.errs.length, `${name}: no page errors (${page.errs.join(' | ').slice(0, 160)})`); await ctx.close(); } };
};
const card = (page) => page.evaluate(() => ({ text: (document.querySelector('#hx')?.innerText || '').replace(/\s+/g, ' '), amt: document.querySelector('#hx #amt')?.value ?? null, to: document.querySelector('#hx #get-coin')?.textContent.trim() || '' }));
const until = (page, fn, arg, ms = 20000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
try {
  {
    const { page, done } = await open('/#shield/eth/imd?amt=0.001');
    await until(page, () => /IMD/.test(document.querySelector('#hx-swap')?.innerText || ''));
    const c = await card(page);
    ok(/IMD/.test(c.text) && c.amt === '0.001', `a link to ETH into IMD opens that buy with its amount (${c.amt}, ${c.text.slice(0, 140)})`);
    await done('buy');
  }
  {
    const { page, done } = await open('/#shield/link');
    ok(await until(page, () => /LINK/.test(document.querySelector('#hx-swap')?.innerText || '')), `a link to shield LINK opens it (${(await card(page)).text.slice(0, 140)})`);
    await done('shield');
  }
  {
    const { page, done } = await open('/');
    await until(page, () => /Starfish/.test(document.querySelector('#hx-body')?.innerText || ''));
    await page.waitForTimeout(1500);
    const was = await card(page);
    await page.evaluate(() => { location.hash = '#shield/eth/nosuchcoinxyz'; });
    await page.waitForTimeout(500);
    await until(page, () => /Starfish/.test(document.querySelector('#hx-lead, #hx-body')?.innerText || '') && !document.querySelector('#hx-swap #amt'), null, 25000);
    const c = await card(page);
    ok(c.text.replace(/\s/g, '').slice(0, 60) === was.text.replace(/\s/g, '').slice(0, 60) && c.amt === was.amt, `a name nobody lists leaves the card where it was (${was.text.slice(0, 70)} → ${c.text.slice(0, 70)})`);
    await done('unknown');
  }
  {
    const { page, done } = await open('/?from=tETH&to=TAC&from-at=btc&to-at=btc');
    const shown = await until(page, () => { const m = document.querySelector('#hx-swap .mode'); return !!m && document.querySelector('#hx-swap').classList.contains('btc') && m.getClientRects().length > 0; });
    ok(shown, 'the Bitcoin lane shows the switch it is left by');
    if (shown) {
      await page.click('#hx-swap .mode button:not([data-mode="bitcoin"]):visible');
      ok(await until(page, () => !document.querySelector('#hx-swap').classList.contains('btc')), 'pressing Ethereum leaves it');
      ok(await page.evaluate(() => !document.querySelector('#hx-swap .mode')?.getClientRects().length), 'and an ordinary swap here shows no switch');
    }
    await done('lane');
  }
  {
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } }), page = await ctx.newPage(); let go; const held = new Promise((r) => { go = r; });
    await ctx.addInitScript(() => { globalThis.__TACIT_V1_DEPOSITS__ = 'on'; });   // (drives the V1 deposit code, which the page's buttons no longer open)
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
    await page.route(/\/front\/main\.js(\?|$)/, async (r) => { await held; await r.continue(); });      // the page's own code, slow to arrive
    await page.goto(BASE + '/', { waitUntil: 'commit' });
    await page.click('#wallet'); await page.waitForTimeout(300);
    ok(!(await page.$('#ws-in')), 'Sign in, pressed before the page can answer, has nothing to open yet');
    go();
    ok(await until(page, () => !!document.querySelector('dialog[open] #ws-in')), 'and its sheet opens once the page can');
    await page.keyboard.press('Escape'); await page.waitForTimeout(600);
    ok(!(await page.$('dialog[open]')), 'once: put away, it stays away');
    await ctx.close();
  }
} catch (e) { ok(false, `the run stopped: ${String(e.message).split('\n')[0]}`); }
await browser.close(); server.close();
console.log(fails ? `\n${fails} FAILED, ${n} ok` : `\nfresh links: ${n} checks passed`);
process.exit(fails ? 1 : 0);
