#!/usr/bin/env node
// The readable fragment links: #shield/eth/imd?amt=0.001, #shield/<token>, #earn/eth/p0?amt=0.05[&lp=1], #earn/eth/aave, and the older #card=… forms, which keep working.
//   - Shield: ETH buys a token by symbol or by address (the same card), an unknown symbol doing nothing harmful; ETH alone is the Starfish deposit
//   - Earn: one pool, TAC/ETH: a farm by its number and a token by symbol or address, as links of before wrote them, open on it with the amount
//   - the older #card=shield:ether:0x…, #card=earn:ether:p0 and #card=earn:ether:0x… links still open the same cards
//
//   PLAYWRIGHT=/Users/z/zFi/node_modules/playwright-core node tests/readable-links.mjs
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { openCard } from './open-card.mjs';

const DAPP = new URL('../dapp/', import.meta.url).pathname;
let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const IMD = '0xd34a99bc0f67ae1bbd63c660e6d0b0dd03e263b7', AAVE = '0x7fc66500c84a76ad7e9c93437bfc5ac33e2ddae9';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let f = join(DAPP, p);
  if (existsSync(f) && statSync(f).isDirectory()) f = p.endsWith('/') ? join(f, 'index.html') : join(DAPP, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
  res.end(readFileSync(f));
}).listen(0);
await new Promise((r) => server.on('listening', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const b = await chromium.launch(), bad = [];
const NOISE = /CORS policy|ERR_FAILED|ERR_NAME_NOT_RESOLVED|Failed to load resource/;
async function open(hash, wait, ms = 50000) {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] }), p = await ctx.newPage();
  await ctx.addInitScript(() => { globalThis.__TACIT_V1_DEPOSITS__ = 'on'; });   // (drives the V1 deposit code, which the page's buttons no longer open)
  p.on('pageerror', (e) => bad.push('script error: ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !NOISE.test(m.text())) bad.push('console: ' + m.text().slice(0, 160)); });
  await openCard(p); await p.goto(BASE + '/' + hash, { waitUntil: 'load' });
  await p.waitForSelector('#hx .go', { timeout: 40000 });
  const t0 = Date.now(); let t = '';
  while (Date.now() - t0 < ms) { t = await p.evaluate(() => (document.querySelector('#hx')?.innerText || '').replace(/\s+/g, ' ')); if (wait.test(t)) break; await p.waitForTimeout(500); }
  return { p, t, amt: await p.evaluate(() => document.querySelector('#amt, #hx-amt')?.value) };
}

// Nothing here waits for a price: what a link opens is read from the card's sides and its amount, which are there with or without one.
// ── Shield ──
const IMDS = /To DeFi pool \S+ IMD/;
let r = await open(`#shield/eth/imd?amt=0.001`, IMDS);
ok(IMDS.test(r.t) && r.amt === '0.001', '#shield/eth/imd?amt=0.001: ETH buys IMD (by symbol), the amount filled');
await r.p.close();
r = await open(`#shield/eth/${IMD}?amt=0.002`, IMDS);
ok(IMDS.test(r.t) && r.amt === '0.002', '#shield/eth/<address>?amt=0.002: the same card by address');
await r.p.waitForFunction(() => location.hash === '#shield/eth/imd?amt=0.002', null, { timeout: 15000 }).catch(() => {});
ok((await r.p.evaluate(() => location.hash)) === '#shield/eth/imd?amt=0.002', 'and the address bar then shows the readable symbol form');
await r.p.close();
r = await open(`#card=shield:ether:${IMD}&amt=0.001`, IMDS);
ok(IMDS.test(r.t) && r.amt === '0.001', 'the older #card=shield:ether:<address> link still opens it');
await r.p.close();
r = await open(`#shield/eth/nosuchtokenxyz?amt=0.001`, /Shield ETH/);
ok(/To DeFi pool \S+ ETH/.test(r.t) && !/nosuch/i.test(r.t), 'an unknown symbol leaves the default Shield card (no crash)');
await r.p.close();
r = await open(`#shield/eth?amt=0.002`, /Deposit ETH in Starfish/);
ok(/Deposit ETH in Starfish/.test(r.t) && (await r.p.inputValue('#sf-amt')) === '0.002', '#shield/eth?amt=0.002: the plain ETH deposit, which is Starfish, with the amount');
await r.p.close();

// ── Earn ── (one pool now, TAC/ETH: every link that ever named a farm or a token's pool opens on it, with its amount)
const EARN = /ETH into the TAC\/ETH pool/;
for (const [hash, amt, what] of [
  ['#earn/eth/p0?amt=0.05', '0.05', 'a farm by its number'],
  ['#earn/eth/p0?amt=0.05&lp=1', '0.05', 'the same as liquidity alone'],
  ['#earn/eth/aave?amt=0.01', '0.01', "a token's pool, by symbol"],
  [`#earn/eth/${AAVE}?amt=0.01`, '0.01', 'and by address'],
  ['#earn/aave?amt=0.01', '0.01', 'with no source named'],
  ['#card=earn:ether:p0&amt=0.05', '0.05', 'the older #card=earn:ether:p0'],
  [`#card=earn:ether:${AAVE}&amt=0.01`, '0.01', 'and #card=earn:ether:<address>'],
]) {
  r = await open(hash, EARN);
  ok(EARN.test(r.t) && r.amt === amt, `${hash.replace(AAVE, '<address>')}: Earn on the TAC/ETH pool, the amount filled (${what})`);
  await r.p.close();
}

await b.close(); server.close();
console.log(`\n${n} ok, ${fails} failed`);
if (bad.length) { console.log('PAGE ERRORS:\n' + bad.join('\n')); fails++; }
process.exit(fails ? 1 : 0);
