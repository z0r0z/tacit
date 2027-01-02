#!/usr/bin/env node
// The swap card on its test harness (tests/swap-harness/, which is what /swap/ was) with no outside network: two small things it does with no wallet.
//   - a link that names a token the card does not know opens on the default pair and SAYS so (the note was set and then cleared by the same load, so it never showed),
//     and still says so once the long token list has been read and the name is still not in it;
//   - a link that names an unlisted token by its address opens on it, whichever side it is and whatever the other side is, and with the amount typed meanwhile;
//   - a token read no node answered is made again, in a link and in the picker, and is never said to be "no token at that address", which only Ethereum can say;
//   - the sides turned round with no quote to carry over do not keep the number typed, which would be read in the other coin.
// Nothing is quoted (every node is refused, but for the reads of an unlisted token answered here) or sent.
//
//   node tests/swap-card-presses.mjs

import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'dapp');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2' };
const SH = join(dirname(fileURLToPath(import.meta.url)), 'swap-harness');
const HARNESS = { '/swap/': join(SH, 'index.html'), '/swap/index.html': join(SH, 'index.html'), '/swap/app.js': join(SH, 'app.js') };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  let p = HARNESS[u.pathname] || normalize(join(ROOT, decodeURIComponent(u.pathname)));
  if (!HARNESS[u.pathname] && !p.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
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
const ctx = await browser.newContext({ viewport: { width: 1100, height: 1000 } });
await ctx.route('**/*', (r) => (new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort()));

// A node that knows one token the lists do not hold (HEX) and nothing else. `state.down` refuses it, as a node with no answer would.
const HEX = '0x2b591e99afe9f32eaa6214f7b7629768c40eeb39', NONE = '0x1111111111111111111111111111111111111111';
const w = (v) => BigInt(v).toString(16).padStart(64, '0'), str = (t) => { const h = Buffer.from(t).toString('hex'); return w(32) + w(t.length) + h.padEnd(Math.ceil(h.length / 64) * 64, '0'); };
const results = (rs) => { let head = '', tail = '', off = rs.length * 32; for (const r of rs) { const body = w(r === null ? 0 : 1) + w(64) + w((r || '').length / 2) + (r || ''); head += w(off); tail += body; off += body.length / 2; } return '0x' + w(32) + w(rs.length) + head + tail; };
const node = (state) => async (route) => {
  let q; try { q = JSON.parse(route.request().postData() || ''); } catch { return route.abort(); }
  const one = (r) => { const d = String(r?.params?.[0]?.data || '').toLowerCase(); if (r?.method !== 'eth_call' || !d.includes('95d89b41')) return null; const hex = d.includes(HEX.slice(2)); if (!hex && !d.includes(NONE.slice(2))) return null; state.asked = (state.asked || 0) + 1; return { jsonrpc: '2.0', id: r.id, result: results(hex ? [str('HEX'), w(8), str('HEX'), null, null] : [null, null, null, null, null]) }; };
  const list = Array.isArray(q) ? q : [q], got = list.map(one);
  if (got.some((x) => !x) || state.down) return route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: '' });
  return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(Array.isArray(q) ? got : got[0]) });
};
// (the page as readers get it: without `v1=off` the harness turns on the older private swap, which chooses "private" by itself a moment after the link has opened)
const asRead = (url) => `${base}${url}${url.includes('?') ? '&' : '?'}v1=off`;
async function open(url, state = null) {
  const page = await ctx.newPage();
  if (state) await page.route((u) => u.hostname !== '127.0.0.1', node(state));
  page.errs = [];
  page.on('pageerror', (e) => page.errs.push(String(e.message || e).slice(0, 140)));
  await page.goto(asRead(url), { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#sw #amt', { timeout: 40000 });
  return page;
}
const said = (page) => page.$eval('#q', (e) => e.textContent.replace(/\s+/g, ' ').trim());
// (asked over and over from here: Playwright's own waitForFunction runs `eval` in the page, which a page's content policy may refuse, and it then returns at once)
const until = async (fn, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 60))) if (await fn()) return true; return false; };

console.log('a link naming a token the card does not know');
{
  const page = await open('/swap/?to=NOSUCHCOINXYZ&amt=1');
  await page.waitForFunction(() => /not in the list/.test(document.querySelector('#q').textContent), null, { timeout: 15000 }).catch(() => {});
  ok(/That token is not in the list/.test(await said(page)), `the card says it opened on its default pair (${await said(page)})`);
  ok(await page.inputValue('#amt') === '', 'and the amount, meant for another pair, is not filled in');
  // the long token list is read a moment after the load: the name is still not in it, and the note stays
  await page.waitForTimeout(1500);
  ok(/That token is not in the list/.test(await said(page)), 'the note is still there once the token list has been read');
  await page.fill('#amt', '2');
  ok(!/not in the list/.test(await said(page)), 'typing an amount takes it away');
  ok(!page.errs.length, `no page errors${page.errs.length ? ': ' + page.errs.join(' | ') : ''}`);
  await page.close();
}

console.log('a link naming a token by an address the card does not hold');
// (an unlisted token's chip carries a "?" for its picture)
const SHOWN = `[...document.querySelectorAll('#pay-coin, #get-coin')].map((e) => e.textContent).join('>').replace(/[\\s▾?]+/g, '') + ':' + document.querySelector('#amt').value`;
const pair = (page) => page.evaluate(SHOWN), opens = (page, want) => until(async () => await pair(page) === want);
for (const [link, want] of [[`from=ETH&to=${HEX}&amt=1`, 'ETH>HEX:1'], [`from=${HEX}&to=ETH&amt=5000`, 'HEX>ETH:5000'], [`from=MANA&to=${HEX}&amt=100`, 'MANA>HEX:100'], [`from=${HEX}&to=MANA&amt=5000`, 'HEX>MANA:5000'], ['from=USDC&to=WBTC&amt=700', 'USDC>WBTC:700']]) {
  const page = await open(`/swap/?${link}`, {});
  await opens(page, want);
  ok(await pair(page) === want, `${link.replace(HEX, 'HEX by address')} opens on it, whole (${await pair(page)})`);
  const bar = await page.evaluate(() => [...new URLSearchParams(location.search)].filter(([k]) => k !== 'v1').map((x) => x.join('=')).join('&'));   // (a link that is known whole leaves the address as it was opened, this suite's own mark with it)
  ok(bar === link.replace('from=ETH&', ''), `and the address bar says the same swap (${bar.replace(HEX, 'HEX by address')})`);
  ok(!/not in the list|Looking up/.test(await said(page)) && !page.errs.length, `with nothing said of a token that is there${page.errs.length ? ': ' + page.errs.join(' | ') : ''} (${await said(page)})`);
  await page.close();
}
{
  // no node answers for a while: the card says it is looking, keeps the link in the address bar, and opens it once one does
  const state = { down: true }, page = await open(`/swap/?from=${HEX}&to=ETH&amt=5000`, state);
  await until(async () => /Looking up/.test(await said(page)));
  ok(/Looking up the token in this link/.test(await said(page)), `while no node answers it says that it is looking (${await said(page)})`);
  await page.waitForTimeout(1500);
  ok(/Looking up/.test(await said(page)) && state.asked > 1, `and it goes on asking, ${state.asked} times so far, saying no more than that`);
  ok(await page.evaluate(() => location.search) === `?from=${HEX}&to=ETH&amt=5000&v1=off`, 'with the link left in the address bar, so that a reload asks for it again');
  state.down = false; await opens(page, 'HEX>ETH:5000');
  ok(await pair(page) === 'HEX>ETH:5000', `and the link opens once a node answers (${await pair(page)})`);
  await page.close();
}
{
  const state = { down: true }, page = await open(`/swap/?to=${HEX}`, state);
  await until(async () => /Looking up/.test(await said(page)));
  await page.fill('#amt', '2'); state.down = false; await opens(page, 'ETH>HEX:2');
  ok(await pair(page) === 'ETH>HEX:2', `an amount typed while the token is looked up is kept, in the coin it was typed in (${await pair(page)})`);
  await page.close();
}
{
  const state = { down: true }, page = await open(`/swap/?to=${HEX}&amt=1`, state);
  await until(async () => /Looking up/.test(await said(page)));
  await page.click('#flip'); const was = await pair(page); state.down = false; await page.waitForTimeout(2500);
  ok(await pair(page) === was, `a pair the person turned round meanwhile stays theirs (${await pair(page)})`);
  await page.close();
}
{
  const page = await open(`/swap/?to=${NONE}&amt=1`, {});
  await until(async () => /no token at the address/.test(await said(page)));
  ok(/There is no token at the address in this link/.test(await said(page)) && await page.inputValue('#amt') === '', `an address with no token is said as that, and the amount is not filled in (${await said(page)})`);
  await page.close();
}

{
  // the long token list does not load: a name that may well be in it is not said to be missing from it
  const page = await ctx.newPage(); page.errs = [];
  await page.route((u) => /^\/swap\/(uni-|extra-)?tokens\.js$/.test(u.pathname), (r) => r.abort());
  await page.goto(asRead('/swap/?from=MANA&to=ETH&amt=100'), { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#sw #amt', { timeout: 40000 }); await until(async () => /no answer for the token/.test(await said(page)));
  ok(/The network gave no answer for the token in this link/.test(await said(page)), `a token list that did not load is said as that (${await said(page)})`);
  await page.close();
}
{
  const page = await open('/swap/?from=NOSUCHCOINXYZ&to=ETH&amt=100'); await until(async () => /pays with is not in the list/.test(await said(page)));
  ok(/The token this link pays with is not in the list/.test(await said(page)) && await page.inputValue('#amt') === '', `a link that pays with a token nobody lists says so (${await said(page)})`);
  await page.close();
}

console.log('an address pasted in the picker');
{
  const state = { down: true }, page = await open('/swap/', state), line = () => page.$eval('#pk-n', (e) => e.textContent);
  await page.click('#get-coin'); await page.waitForSelector('#pk-q'); await page.waitForTimeout(600);
  await page.fill('#pk-q', HEX); await page.waitForTimeout(1800);
  ok(await line() === 'Reading the token…' && state.asked > 1, `while no node answers it is still being read, asked for ${state.asked} times (${await line()})`);
  state.down = false; await page.waitForSelector('#pk-l [data-add]', { timeout: 8000 }).catch(() => {});
  ok(/HEX/.test(await page.$eval('#pk-l [data-add]', (e) => e.textContent).catch(() => '')), 'and the token is there to add once a node answers');
  await page.fill('#pk-q', NONE); await until(async () => /No token at that address/.test(await line()), 8000);
  ok(await line() === 'No token at that address on Ethereum.', `an address with no token is said as that (${await line()})`);
  ok(!page.errs.length, `no page errors${page.errs.length ? ': ' + page.errs.join(' | ') : ''}`);
  await page.close();
}

console.log('turning the sides round');
{
  const page = await open('/swap/');
  await page.fill('#amt', '1');
  await page.waitForTimeout(600);
  await page.click('#flip');
  ok(await page.inputValue('#amt') === '', `with no price to carry over, the 1 typed for ETH is not left to be read as 1 TAC (${JSON.stringify(await page.inputValue('#amt'))})`);
  ok(!page.errs.length, `no page errors${page.errs.length ? ': ' + page.errs.join(' | ') : ''}`);
  await page.close();
}

await browser.close();
server.close();
console.log(`\n${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
