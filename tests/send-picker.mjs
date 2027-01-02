#!/usr/bin/env node
// The Send card picks its coin by where the coin is held: a switch between Wallet, Private and Bitcoin, a line on what the place is, and the coins of the one chosen, the
// private ones under the name of the pool each is in (dapp/front/main.js: hxPick, HX_HOME). A private coin wears the dashed ring, in the list and in the field's coin, so a
// private dollar is told from the wallet's. A press with an amount and no recipient asks for the recipient in place.
// Nothing leaves the machine: every request to another host is refused, so nothing is held and every balance reads empty; the rows are in their natural order.
//
//   PLAYWRIGHT=/Users/z/tacit/node_modules/playwright-core node tests/send-picker.mjs      (DAPP=<dir> to try another build, SHOTS=<dir> to keep the pictures)
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = process.env.DAPP || new URL('../dapp/', import.meta.url).pathname;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const server = http.createServer((req, res) => {
  let f = join(DAPP, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(f));
}).listen(0);
await new Promise((r) => server.once('listening', r));

let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BASE = `http://127.0.0.1:${server.address().port}/`;
const THEM = '0x1111111111111111111111111111111111111111';
const PRIVATE = 'sfeth,sftac,sfdai,sfwst';

const visible = (page) => page.$$eval('#hx .pk .pk-r', (rs) => rs.filter((r) => !r.hidden).map((r) => r.dataset.v).join());
const homes = (page) => page.$$eval('#hx .pk .pk-sub', (ps) => ps.filter((p) => !p.hidden).map((p) => p.textContent.trim()).join());
const open = async (page) => { await page.click('#hx-panel .coin[data-pk="hx-sa"]'); await page.waitForSelector('#hx .pk .pk-r:not([hidden])', { timeout: 30000 }); };
const rowText = (page, v) => page.$eval(`#hx .pk .pk-r[data-v="${v}"] small`, (s) => s.textContent.replace(/\s+/g, ' ').trim());
const ringed = (page, v) => page.$eval(`#hx .pk .pk-r[data-v="${v}"] svg.tk`, (s) => s.classList.contains('pvt'));
const where = (page) => page.$eval('#hx-panel .f .fh .where', (e) => e.textContent.trim());
const pillRing = (page) => page.$eval('#hx-panel .coin[data-pk="hx-sa"] svg.tk', (s) => s.classList.contains('pvt'));
const way = (page) => page.$eval('#hx-way', (e) => (e.hidden ? '' : e.textContent.trim()));
const go = (page) => page.$eval('#hx-go', (b) => b.textContent.trim());
const coin = (page) => page.$eval('#hx-sa', (s) => s.value);
const take = async (page, k) => { await page.selectOption('#hx-sa', k); await page.waitForFunction((x) => document.querySelector('#hx-sa')?.value === x, k); };
// with no recipient typed, what each address does is the tab's lead line (hxLeadPaint); #hx-way speaks once there is one
const lead = (page) => page.$eval('#hx-lead', (e) => e.textContent.trim());

const browser = await chromium.launch();
const run = async (w, h, phone) => {
  const tag = phone ? 'phone' : 'desktop';
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, isMobile: phone, hasTouch: phone, serviceWorkers: 'block', reducedMotion: 'reduce' });
  await ctx.route((u) => !/^(127\.0\.0\.1|localhost)$/.test(u.hostname), (r) => r.abort());
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${BASE}#/payments/send`, { waitUntil: 'commit' });
  await page.waitForSelector('#hx-panel .coin[data-pk="hx-sa"]', { timeout: 90000 });
  await page.waitForSelector('#hx-rcpt', { timeout: 90000 });

  // a newcomer starts on the private balance that takes deposits
  ok(await coin(page) === 'sfeth' && await where(page) === 'Private · Starfish' && await pillRing(page) && await go(page) === 'Continue in Starfish', `${tag}: Send opens on private ETH in Starfish (${await where(page)}, ${await go(page)})`);

  // the place the coin is held in is where the picker opens, with a switch and the line on what that place is
  await open(page);
  if (process.env.SHOTS) { await sleep(250); await page.screenshot({ path: join(process.env.SHOTS, `picker-${tag}.png`) }); }
  const kinds = await page.$$eval('#hx .pk .pk-kind [role="radio"]', (b) => b.map((x) => `${x.textContent.trim()}${x.getAttribute('aria-checked') === 'true' ? '*' : ''}`).join());
  ok(kinds === 'Wallet,Private*,Bitcoin', `${tag}: the Send picker is a switch between Wallet, Private and Bitcoin, opened on the place of the coin it has (${kinds})`);
  ok(await visible(page) === PRIVATE, `${tag}: Private lists what is in Starfish; the coins of the pools that take no deposits are left to who holds them (${await visible(page)})`);
  ok(await homes(page) === 'Starfish', `${tag}: the pool is named over its coins, as the Portfolio names it (${await homes(page)})`);
  const note = await page.$eval('#hx .pk .pk-d:not([hidden])', (p) => p.textContent.trim());
  ok(/^Held privately\./.test(note) && (await page.$$('#hx .pk .pk-d:not([hidden])')).length === 1, `${tag}: one line says what Private is (${note})`);

  // each coin says what it is, and who it pays
  const subs = { sfeth: 'private ETH · pay a name, tacit2 or 0x', sftac: 'private TAC · pay a name, tacit2 or 0x', sfdai: 'a private dollar · pay a name, tacit2 or 0x', sfwst: 'private staked ETH · pay a name, tacit2 or 0x' };
  for (const [v, s] of Object.entries(subs)) { const got = await rowText(page, v); ok(got === s, `${tag}: ${v} reads "${s}" (${got})`); }

  // the private form of a coin has the dashed ring
  ok((await Promise.all(['sfeth', 'sftac', 'sfdai', 'sfwst'].map((v) => ringed(page, v)))).every(Boolean), `${tag}: what is private wears the ring`);

  // Wallet and Bitcoin are one press away, and the arrows move between the places
  await page.click('#hx .pk .pk-kind [data-kind="wallet"]');
  ok(await visible(page) === 'ether,wtac,wusdc,wusdt' && await homes(page) === '', `${tag}: Wallet lists ETH, TAC, USDC and USDT, under no pool's name (${await visible(page)})`);
  ok(!(await ringed(page, 'wusdc')) && await rowText(page, 'wusdc') === 'a dollar', `${tag}: the wallet's USDC has no ring and says a dollar`);
  ok(/^Public, in your wallet\.$/.test(await page.$eval('#hx .pk .pk-d:not([hidden])', (p) => p.textContent.trim())), `${tag}: Wallet says it is public`);
  await page.focus('#hx .pk .pk-kind [data-kind="wallet"]');
  await page.keyboard.press('ArrowRight');
  ok(await visible(page) === PRIVATE && await page.evaluate(() => document.activeElement?.dataset.kind) === 'private', `${tag}: the right arrow moves to Private`);
  await page.keyboard.press('ArrowRight');
  ok(await visible(page) === 'tacb,btc', `${tag}: and on to Bitcoin (${await visible(page)})`);
  await page.keyboard.press('ArrowDown');
  ok(await page.evaluate(() => document.activeElement?.dataset.v) === 'tacb', `${tag}: the down arrow enters its coins`);
  ok(await page.$eval('#hx .pk .pk-l', (l) => l.scrollWidth <= l.clientWidth + 1), `${tag}: the list does not scroll sideways`);

  // choosing a coin: its ring, its place and its pool are read from the field
  await page.click('#hx .pk .pk-kind [data-kind="private"]');
  await page.click('#hx .pk .pk-r[data-v="sfdai"]');
  await page.waitForFunction(() => document.querySelector('#hx-sa')?.value === 'sfdai');
  ok(await where(page) === 'Private · Starfish' && await pillRing(page), `${tag}: private DAI reads Private · Starfish and wears the ring in the field (${await where(page)})`);
  ok(/^tacit2 stays private\. An 0x address leaves the pool\.$/.test(await lead(page)), `${tag}: its line says what each address does (${await lead(page)})`);
  await open(page);
  ok(await visible(page) === PRIVATE, `${tag}: it opens on Private again`);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#hx .pk'));
  ok(await page.evaluate(() => document.activeElement?.dataset.pk) === 'hx-sa', `${tag}: Escape closes it and the field's coin has the focus`);
  await open(page);
  await page.click('#hx .pk .pk-kind [data-kind="wallet"]');
  await page.click('#hx .pk .pk-r[data-v="wusdc"]');
  await page.waitForFunction(() => document.querySelector('#hx-sa')?.value === 'wusdc');
  ok(await where(page) === 'Wallet' && !(await pillRing(page)), `${tag}: the wallet's USDC reads Wallet and has no ring`);
  ok(/^From your wallet, in the open, to any name or 0x address\.$/.test(await lead(page)) && await go(page) === 'Send USDC', `${tag}: with no recipient the button does not promise privacy (${await lead(page)})`);

  // an amount with no one to send it to asks for the recipient, in place, and opens nothing
  await page.fill('#hx-amt', '5');
  await page.click('#hx-go');
  ok(await page.evaluate(() => document.activeElement?.id) === 'hx-rcpt' && /^Enter who to send it to\.$/.test(await page.$eval('#hx-q', (e) => e.textContent)) && !(await page.$('dialog[open]')), `${tag}: Send with an amount and no recipient asks for the recipient (${await page.$eval('#hx-q', (e) => e.textContent)})`);
  await page.fill('#hx-rcpt', THEM);
  await page.waitForFunction(() => /public transfer/.test(document.querySelector('#hx-way')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  ok(await go(page) === 'Send USDC' && /^A public transfer from your/.test(await way(page)), `${tag}: an Ethereum address is a public transfer from the wallet`);
  await page.fill('#hx-rcpt', '');
  await take(page, 'btc');
  await page.fill('#hx-amt', '0.2');
  // signed out, what the Tacit key holds needs its wallet opened first, and the payment is still there after
  ok(await go(page) === 'Sign in to send', `${tag}: BTC on the Tacit key's own address asks for the sign-in (${await go(page)})`);
  await page.click('#hx-go');
  ok(await page.waitForSelector('#sheet-wallet[open]', { timeout: 30000 }).then(() => true, () => false), `${tag}: and the press opens it`);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
  ok(await page.waitForFunction(() => document.querySelector('#hx-amt')?.getClientRects().length > 0, null, { timeout: 30000 }).then(() => true, () => false) && await where(page) === 'Bitcoin' && await page.inputValue('#hx-amt') === '0.2', `${tag}: closed again, the payment is as it was`);

  // a coin a link asks for, as an old one names the V1 pool's, is opened on and listed under its pool; off the Pay page Send and Request are one switch on the card
  await page.evaluate(() => { location.hash = '#card=send:eth'; });
  await page.waitForFunction(() => document.querySelector('#hx-sa')?.value === 'eth');
  ok(await where(page) === 'Private · V1 pool', `${tag}: a link that names tETH opens on it (${await where(page)})`);
  // the card writes its own link into the address as it is painted: one opened a moment before, and not read yet, stands
  await take(page, 'pp');
  await page.fill('#hx-amt', '0.3');
  const kept = await page.evaluate(() => { location.hash = '#card=send:eth'; document.querySelector('#hx-amt').dispatchEvent(new Event('input', { bubbles: true })); return location.hash; });
  ok(kept === '#card=send:eth' && await page.waitForFunction(() => document.querySelector('#hx-sa')?.value === 'eth', null, { timeout: 10000 }).then(() => true, () => false), `${tag}: a link opened while the card is painted again is read all the same (${kept})`);
  // a sheet that closes writes the address too: a link opened in the same moment is read all the same
  await take(page, 'btc');
  await page.evaluate(() => { location.hash = '#wallet'; });
  await page.waitForSelector('#sheet-wallet[open]', { timeout: 30000 });
  await page.evaluate(() => { document.querySelector('#sheet-wallet').close(); location.hash = '#card=send:eth'; });
  ok(await page.waitForFunction(() => document.querySelector('#hx-sa')?.value === 'eth', null, { timeout: 10000 }).then(() => true, () => false), `${tag}: and so is a link opened as a sheet closes`);
  await open(page);
  ok(await visible(page) === `${PRIVATE},eth` && await homes(page) === 'Starfish,V1 pool', `${tag}: and it is listed, under the V1 pool's name (${await homes(page)})`);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#hx .pk'));
  await take(page, 'wusdc');
  ok(await page.$$eval('#hx-panel .hx-sr [role="radio"]', (b) => b.map((x) => x.textContent + (x.getAttribute('aria-checked') === 'true' ? '*' : '')).join()) === 'Send*,Request', `${tag}: Send and Request are a switch, on Send`);
  await page.click('#hx-ask');
  ok(/You ask for/.test(await page.$eval('#hx-panel', (e) => e.textContent)) && await page.$eval('#hx-ask', (b) => b.getAttribute('aria-checked')) === 'true' && await coin(page) === 'sfdai' && await go(page) === 'Continue in Starfish', `${tag}: Request asks for the dollar any wallet can pay into Starfish (${await coin(page)}, ${await go(page)})`);
  await open(page);
  ok(await visible(page) === PRIVATE, `${tag}: and offers the coins that can be asked for (${await visible(page)})`);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#hx .pk'));
  await page.click('#hx-pay');
  ok(await coin(page) === 'wusdc', `${tag}: Send is back on the wallet's USDC (${await coin(page)})`);
  ok(!errors.length, `${tag}: no page errors${errors.length ? ': ' + errors.slice(0, 2).join(' | ') : ''}`);
  await ctx.close();
};
try { await Promise.all([run(1280, 900, false), run(390, 844, true)]); }
catch (e) { fails++; console.log('FAIL   ' + String(e.stack || e).slice(0, 600)); }
finally { await browser.close(); server.close(); }
console.log(`\n${fails ? `${fails} FAILED, ${n} ok` : `${n} send-picker checks passed`}`);
process.exit(fails ? 1 : 0);
