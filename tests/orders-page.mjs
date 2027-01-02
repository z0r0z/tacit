#!/usr/bin/env node
// dapp/trade/tac/orders/ in a real browser under the page's own CSP, against an anvil fork of mainnet and a wallet that signs for a funded key.
// The book is seeded by other makers (a fixed sell, a descending sell, a climbing bid, a private offer for this wallet and one for someone else);
// the page is then driven as a person would: its rows and curves, a fixed order priced in dollars, on the map and in ETH, a descending order, a climbing bid,
// a private order, the best price across both boards, and a cancel, each checked on the chain, not on the page.
//
//   FORK=<mainnet rpc> PLAYWRIGHT=/Users/z/zFi/node_modules/playwright-core node --import ./tests/register-site-loader.mjs tests/orders-page.mjs
//   ANVIL=http://127.0.0.1:8561 …   reuses a running fork instead of starting one      SHOTS=<dir> saves screenshots
import { createRequire } from 'node:module';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import { buildPlaceOrder, readTacOrders, ZROUTER } from '../dapp/evm-limit-orders.js';
import { buildPlaceCurve, curveLegs, readDutchListings, DUTCHBOARD } from '../dapp/evm-dutch-orders.js';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname;
const FORK = process.env.FORK || 'https://ethereum-json-rpc.stakely.io', SHOTS = process.env.SHOTS || null;
const PORT = 22000 + Math.floor(Math.random() * 1000), WEB = PORT + 1;
const ANVIL = process.env.ANVIL || `http://127.0.0.1:${PORT}`;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let anvil = null;
if (!process.env.ANVIL) {
  anvil = spawn('anvil', ['--port', String(PORT), '--fork-url', FORK, '--chain-id', '1', '--silent', '--no-rate-limit'], { stdio: 'ignore' });
  process.on('exit', () => anvil.kill('SIGKILL'));
}
for (let i = 0; ; i++) { try { await (await fetch(ANVIL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId"}' })).json(); break; } catch { if (i > 120) throw new Error('anvil did not start'); await sleep(500); } }

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let f = join(DAPP, p);
  if (existsSync(f) && statSync(f).isDirectory()) f = p.endsWith('/') ? join(f, 'index.html') : join(DAPP, 'index.html');
  if (!existsSync(f) && !extname(p)) f = join(DAPP, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
  res.end(readFileSync(f));
}).listen(WEB);
const RPC_HOSTS = ['ethereum-rpc.publicnode.com', 'mainnet.rpc.buidlguidl.com', 'tacit-node-gw.onrender.com', 'eth.drpc.org', '1rpc.io', 'mainnet.gateway.tenderly.co', 'rpc.mevblocker.io', 'eth-mainnet.nodereal.io', '1.rpc.thirdweb.com', 'rpc.flashbots.net', 'eth-mainnet.public.blastapi.io', 'ethereum-json-rpc.stakely.io'];

let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const text = (page, sel) => page.evaluate((s) => document.querySelector(s)?.textContent || '', sel);
const until = (page, fn, arg, timeout = 90000) => page.waitForFunction(fn, arg, { timeout });
// The status line still reads "Order placed" from the order before: clear it so the next wait is for this order.
const clearStatus = (p) => p.evaluate(() => { const s = document.querySelector('#status'); if (s) s.innerHTML = ''; });
const ackIfAsked = async (p) => { await sleep(600); if (await p.$('[data-f="ack"]')) await p.click('label.ack:has([data-f="ack"]) span'); };
const cast = (...a) => execFileSync('cast', a, { encoding: 'utf8' }).trim();
const rpcA = async (method, params = []) => { const j = await (await fetch(ANVIL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (j.error) throw new Error(j.error.message); return j.result; };
const ethCall = (to, data) => rpcA('eth_call', [{ to, data }, 'latest']);
const TAC = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', E18 = 10n ** 18n, hex = (v) => '0x' + BigInt(v).toString(16);
const pad = (a) => String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');
const tacBal = async (a) => BigInt(await ethCall(TAC, '0x70a08231' + pad(a)));
const ethBal = async (a) => BigInt(await rpcA('eth_getBalance', [a, 'latest']));
const chainNow = async () => Number(BigInt((await rpcA('eth_getBlockByNumber', ['latest', false])).timestamp));

async function funded(eth, tac) {
  const j = JSON.parse(cast('wallet', 'new', '--json'))[0], who = j.address;
  await rpcA('anvil_setBalance', [who, hex(eth)]);
  if (tac) await rpcA('anvil_setStorageAt', [TAC, cast('keccak', '0x' + pad(who).slice(24) + '0000000000000000' + '87a211a2'), '0x' + tac.toString(16).padStart(64, '0')]);   // Solady's balance slot
  await rpcA('anvil_impersonateAccount', [who]);
  return { account: who, key: j.private_key };
}
async function sendFrom(from, b) {
  if (b.approval) await sendRaw(from, b.approval.token, '0x095ea7b3' + pad(b.approval.spender) + pad(hex(b.approval.amount)), 0n);
  return sendRaw(from, b.to, b.data, b.value || 0n);
}
async function sendRaw(from, to, data, value) {
  const h = await rpcA('eth_sendTransaction', [{ from, to, data, value: hex(value), gas: '0x3d0900' }]);
  for (let i = 0; i < 600; i++) { const r = await rpcA('eth_getTransactionReceipt', [h]); if (r) { if (r.status !== '0x1') throw new Error(`tx to ${to} reverted`); return r; } await sleep(100); }
  throw new Error('no receipt');
}

async function stubWallet(ctx, { account }) {
  const log = { sends: [] };
  await ctx.exposeFunction('__wallet', async (method, params) => {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [account];
    if (method === 'eth_chainId') return '0x1';
    if (method === 'wallet_switchEthereumChain') return null;
    if (method === 'eth_sendTransaction') { log.sends.push(params[0]); return rpcA('eth_sendTransaction', [{ ...params[0], gas: '0x3d0900' }]); }
    throw new Error(`the stub wallet does not do ${method}`);
  });
  await ctx.addInitScript(() => { window.__h = {}; window.ethereum = { isStub: true, request: ({ method, params }) => window.__wallet(method, params), on(ev, fn) { window.__h[ev] = fn; }, removeListener() {} }; });
  return log;
}
async function openPage(viewport, wallet, { scheme = 'light', path = '/trade/tac/orders/', btc = {} } = {}) {
  const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {});
  const ctx = await browser.newContext({ viewport, colorScheme: scheme });
  const walletLog = wallet ? await stubWallet(ctx, wallet) : null;
  await ctx.addInitScript(() => { try { localStorage.setItem('tacit-trade-hedge-ms', '0'); } catch { } });
  for (const h of RPC_HOSTS) await ctx.route(`https://${h}/**`, async (route) => {
    try {
      const r = await fetch(ANVIL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: route.request().postData() });
      await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: await r.text() });
    } catch (e) { await route.fulfill({ status: 502, headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ error: e.message }) }).catch(() => {}); }
  });
  // (the block of each listing's coin, as the page keeps it in the browser: the explorer is not asked for coins that are made up)
  if (btc?.blocks) await ctx.addInitScript((v) => { try { localStorage.setItem('tacit-trade-lot-blocks-v1', v); } catch { } }, JSON.stringify(btc.blocks));
  const page = await ctx.newPage(), errors = [], blocked = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  page.on('console', (m) => { if (m.type() === 'error') { const t = m.text(); (/Content Security Policy|Refused to/i.test(t) ? blocked : errors).push(t); } });
  // TAC's Bitcoin order book, as the API gives it: nothing on it unless a check puts orders there (`null`: the API does not answer)
  await ctx.route(/^https:\/\/api\.tacit\.finance\/(assets\/|market\b|reflection\/live\b)/, (route) => {
    const u = new URL(route.request().url()).pathname, b = btc;
    if (!b) return route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: '{}' });
    const j = /reflection/.test(u) ? { height: 2_000_000, liveTriples: b.live || [] } : /preauth-sales/.test(u) ? { sales: b.sales || [] } : /bid-intents/.test(u) ? { intents: b.bids || [] } : /market/.test(u) ? { listings: b.sales || [] } : { ticker: 'TAC', decimals: 8, trades: [] };
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(j) });
  });
  await page.goto(`http://127.0.0.1:${WEB}${path}`);
  return { browser, page, errors, blocked, walletLog };
}
const readMine = async (who) => {
  const [d, s] = await Promise.all([readDutchListings({ ethCall }), readTacOrders({ ethCall })]);
  return { dutch: d.rows.filter((l) => l.seller.toLowerCase() === who.toLowerCase()), swap: s.rows.filter((o) => o.maker.toLowerCase() === who.toLowerCase()) };
};

// ── seed the book ──────────────────────────────────────────────────────────────
const me = await funded(10n * E18, 50_000n * E18);
const maker = await funded(20n * E18, 20_000n * E18), other = await funded(1n * E18, 1000n * E18);
const t0 = await chainNow();
// one price to hang them on: the pool's, read the way the page reads it
const root = Number(BigInt(await ethCall('0x0155358241411dB868BA714aE7c83A27087e3D6E', '0x2af1f249'))) / 1e18, pool = 1 / (root * root);
const px = (pc) => BigInt(Math.round(pool * (1 + pc / 100) * 1e18));
// the dollar price of ETH the page turns prices over at (Chainlink's feed, on the fork)
const ethUsd = Number(BigInt('0x' + (await ethCall('0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419', '0xfeaf968c')).slice(66, 130))) / 1e8;
await sendFrom(maker.account, buildPlaceOrder({ account: maker.account, side: 'sell', sell: 1000n * E18, want: 1000n * px(8), partial: true, expirySecs: 5 * 86400, now: t0 }));
{ const c = curveLegs({ side: 'sell', amount: 800n * E18, fromE18: px(12), toE18: px(-3) }); await sendFrom(maker.account, buildPlaceCurve({ account: maker.account, side: 'sell', sell: c.sell, startPrice: c.startPrice, endPrice: c.endPrice, durationSecs: 86400, now: t0 })); }
{ const c = curveLegs({ side: 'buy', amount: 3n * E18, fromE18: px(-14), toE18: px(-1) }); await sendFrom(maker.account, buildPlaceCurve({ account: maker.account, side: 'buy', sell: c.sell, startPrice: c.startPrice, endPrice: c.endPrice, durationSecs: 2 * 86400, now: t0 })); }
await sendFrom(maker.account, buildPlaceOrder({ account: maker.account, side: 'sell', sell: 500n * E18, want: 500n * px(2), partial: false, expirySecs: 86400, now: t0, counterparty: me.account }));
await sendFrom(maker.account, buildPlaceOrder({ account: maker.account, side: 'sell', sell: 400n * E18, want: 400n * px(1), partial: false, expirySecs: 86400, now: t0, counterparty: other.account }));
// the dust a run of fills leaves behind: 0.004 TAC priced 30% under the pool, which would be the best ask (and the first leg of a best-price buy) if it counted
await sendFrom(maker.account, buildPlaceOrder({ account: maker.account, side: 'sell', sell: 4n * 10n ** 15n, want: (4n * 10n ** 15n * px(-30)) / E18, partial: true, expirySecs: 5 * 86400, now: t0 }));
// and a crumb on the other side: 0.4 TAC wanted at 20% over the pool, the best buyer by far if it counted
await sendFrom(maker.account, buildPlaceOrder({ account: maker.account, side: 'buy', sell: (4n * 10n ** 17n * px(20)) / E18, want: 4n * 10n ** 17n, partial: true, expirySecs: 5 * 86400, now: t0 }));
console.log(`seeded: pool ${pool.toExponential(4)} ETH per TAC, $${(pool * ethUsd).toFixed(4)}; maker ${maker.account}`);

let r;
try {
  r = await openPage({ width: 1280, height: 1000 }, me);
  const p = r.page;
  await until(p, () => document.querySelectorAll('.oc').length >= 4, null, 240000);
  ok(/\$|0\./.test(await text(p, '#px')), `the price shows (${(await text(p, '#px')).trim()})`);
  ok(/Pool price .*ETH per TAC/.test(await text(p, '#px-sub')), 'the pool price sits in the line under it');
  await p.click('#wallet-chip');
  await until(p, () => !/^Connect/.test(document.querySelector('#wallet-label')?.textContent || 'Connect'), null, 60000);
  await until(p, () => [...document.querySelectorAll('.oc-t.pv')].length >= 1, null, 60000);
  const cards = await p.$$eval('.oc', (els) => els.map((e) => ({ k: e.dataset.key, sell: e.classList.contains('sell'), t: e.querySelector('.oc-l')?.textContent || '' })));
  ok(/Orders/.test(await text(p, '#sec-head .sh-t a[aria-current="page"]')) && !!(await p.$('#sec-head .sh-t a[href="/trade/tac/"]')), 'the TAC head is over the page with its Orders tab lit and a way back to Price');
  ok((await p.$$eval('.oc .oc-kv', (els) => els.map((e) => e.textContent))).every((t) => !/^\s*(<0\.01|0) TAC/.test(t)), 'no card reads 0 TAC: the dust order is not on the book');
  ok(!/30% below/.test(await text(p, '#px-sub')) && !/20% above/.test(await text(p, '#px-sub')), `and neither crumb is the best price in the line under the price (${(await text(p, '#px-sub')).replace(/\s+/g, ' ')})`);
  ok(cards.some((c) => c.sell && /left|Until filled/.test(c.t)), 'a fixed sell is a row that says how long it is open');
  ok(cards.some((c) => c.sell && /Falls to \$[\d.]+ in/.test(c.t)), 'a descending sell is a row that says what it falls to and when');
  ok(cards.some((c) => !c.sell && /Climbs to \$[\d.]+ in/.test(c.t)), 'a climbing bid is a row that says what it climbs to and when');
  const heads = (await p.$$eval('#cards .oh', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim())));
  ok(heads.length === 2 && /^Selling TAC\s*[\d,.]+ TAC for sale$/.test(heads[0]) && /^Buying TAC\s*[\d.]+ ETH waiting to buy( · \$[\d,.]+)?$/.test(heads[1]), `the sellers and the buyers each have a heading with what there is in all (${heads.join(' / ')})`);
  if (cards.filter((c) => /Private/.test(c.t)).length !== 1) console.log('cards:', JSON.stringify(cards));
  ok(cards.filter((c) => /Private/.test(c.t)).length === 1, 'one private offer shows: the one for this wallet, not the one for someone else');
  ok(/for you/.test(cards.find((c) => /Private/.test(c.t)).t), 'and it says it is for you');
  // prices lead in dollars, distance from the pool is words, and only an order that beats the pool for its taker is green, with the full button
  const states = await p.$$eval('.oc.sell:not(.mine) .oc-e', (els) => els.map((e) => ({ t: e.textContent, c: e.className, full: !e.closest('.oc').querySelector('.oc-b')?.classList.contains('alt') })));
  ok(states.length > 0 && states.every((x) => /(above|below) the pool|at the pool|× the pool/.test(x.t) && !/worse|better|−|\+/.test(x.t)), `distance from the pool is said in words (${states.slice(0, 3).map((x) => x.t).join(' / ')})`);
  ok(states.filter((x) => /below/.test(x.t)).every((x) => /good/.test(x.c) && x.full) && states.filter((x) => /above|×/.test(x.t)).every((x) => !/good/.test(x.c) && !x.full), 'a sell below the pool is green with the full button, one above it is plain');
  ok((await p.$$eval('.oc .oc-p b', (els) => els.every((e) => /^\$/.test(e.textContent)))), 'every row leads with its dollar price');
  ok(/\$/.test(await text(p, '#map')), 'the map axis is in dollars');
  const lines = await p.$$eval('#map .cv-s', (els) => els.length);
  ok(lines >= cards.length, `every order is a line on the map (${lines})`);
  ok(await p.$$eval('#map .cv-s.slide', (e) => e.length) >= 2 && await p.$$eval('#map .cv-s.fixed', (e) => e.length) >= 2, 'moving orders and fixed ones are drawn differently');
  ok(await p.$$eval('.oc-s svg', (e) => e.length) === cards.filter((c) => /Falls|Climbs/.test(c.t)).length, 'each order whose price moves has its own curve, and the fixed ones none');
  ok((await p.$$eval('#map .cv-n', (els) => els.map((e) => e.textContent))).some((t) => /^1,000 TAC$/.test(t)), 'the lines on the map say how much each order is for');
  const order = await p.$$eval('.oc.sell .oc-p b', (els) => els.map((e) => Number(e.textContent.replace(/[$,]/g, ''))));
  ok(order.length > 1 && order.every((v, i) => i === 0 || v >= order[i - 1]), `asks run cheapest first (${order.join(', ')})`);
  if (SHOTS) await p.screenshot({ path: SHOTS + '/orders-desktop-light.png', fullPage: true });

  // ── a fixed sell: priced in dollars, by a nudge, by hand on the map, and in ETH ──
  await p.click('[data-seg="side"] [data-v="sell"]');
  await p.fill('[data-f="amt"]', '1000');
  const priceIn = async (f) => Number(await p.inputValue(`[data-f="${f}"]`)), dollars = pool * ethUsd;
  ok((await text(p, '#unit-price')).trim() === 'USD' && Math.abs((await priceIn('price')) / dollars - 1) < 0.01, `the fixed price is asked in dollars and starts at the pool price (${await priceIn('price')})`);
  ok(/[0-9.]+ ETH/.test(await text(p, '#price-h')) && /the pool/.test(await text(p, '#price-h')), `it reads back in ETH and against the pool (${(await text(p, '#price-h')).trim()})`);
  ok((await p.inputValue('[data-f="price"]')).length <= 8, 'and it is short enough to read');
  ok(!(await p.$('[data-chips="price"] [data-band="-5"]')), 'a sell is offered no nudge under the pool');
  await p.click('[data-chips="price"] [data-band="5"]');
  ok(Math.abs((await priceIn('price')) / dollars - 1.05) < 0.002 && (await p.getAttribute('[data-chips="price"] [data-band="5"]', 'aria-pressed')) === 'true', `+5% moves it to the pool's price plus five percent (${await priceIn('price')})`);
  // the grip on the map is the same price: dragged up it rises, and the arrow keys move it a percent
  {
    const grip = '#grips [data-grip="price"]', g0 = await priceIn('price');
    await p.evaluate(() => document.querySelector('#map').scrollIntoView({ block: 'center' }));
    const bx = await (await p.$(grip)).boundingBox(), cx = bx.x + bx.width / 2, cy = bx.y + bx.height / 2;
    await p.mouse.move(cx, cy); await p.mouse.down(); await p.mouse.move(cx, cy - 20, { steps: 5 }); await sleep(120); await p.mouse.up(); await sleep(150);
    const g1 = await priceIn('price'), after = await (await p.$(grip)).boundingBox();
    ok(g1 > g0 * 1.02 && Math.abs(after.y + after.height / 2 - (cy - 20)) < 14, `dragging the grip on the map up raises the price (${g0} → ${g1}) and it stays where it was let go`);
    ok((await text(p, grip)).includes(`$${g1.toFixed(2)}`) || (await text(p, grip)).includes(`$${g1.toPrecision(3)}`), `and says the price (${(await text(p, grip)).trim()})`);
    await p.focus(grip); await p.keyboard.press('ArrowDown');
    ok((await priceIn('price')) < g1 && /the pool$/.test(await p.getAttribute(grip, 'aria-valuetext')), `an arrow key moves it too, and it says where it is (${await p.getAttribute(grip, 'aria-valuetext')})`);
    await p.keyboard.press('Home');
    ok(Math.abs((await priceIn('price')) / dollars - 1) < 0.01, 'and Home puts it back on the pool');
    await p.click('[data-chips="price"] [data-band="5"]');
  }
  await p.fill('[data-f="price"]', '$2,000.50'); ok(/× the pool/.test(await text(p, '#price-h')), 'a dollar price can be typed with its sign and commas');
  await p.click('[data-chips="price"] [data-band="5"]');
  await p.click('#unit-price');
  const typed = await priceIn('price');
  ok((await text(p, '#unit-price')).trim() === 'ETH' && Math.abs(typed / pool - 1.05) < 0.002 && /\$[0-9.]+/.test(await text(p, '#price-h')), `the switch in the field reads the same price in ETH, with the dollars beside it (${typed}, ${(await text(p, '#price-h')).trim()})`);
  await until(p, () => /Place limit sell/.test(document.querySelector('#go')?.textContent || ''), null, 30000);
  if (SHOTS) await p.screenshot({ path: SHOTS + '/orders-ticket-fixed.png' });
  await p.click('#go');
  await until(p, () => /Order placed/.test(document.querySelector('#status')?.textContent || ''), null, 120000);
  let mine = await readMine(me.account);
  ok(mine.swap.length === 1 && mine.swap[0].tac === 1000n * E18 && mine.swap[0].partial, 'the fixed order is on the Swapboard with the typed amount');
  ok(Math.abs(Number(mine.swap[0].priceE18) / 1e18 / typed - 1) < 1e-6, 'at the typed price');
  ok(await tacBal(me.account) === 49_000n * E18, 'its TAC is held by the board');
  await until(p, () => !!document.querySelector('.oc.mine'), null, 60000);
  const yours = await p.evaluate(() => { const kids = [...document.querySelector('#cards').children]; return { head: kids[0].textContent.trim(), first: kids[1].className, link: kids[1].querySelector('[data-copy]')?.dataset.copy || '', key: kids[1].dataset.key }; });
  ok(/^Yours/.test(yours.head) && /\bmine\b/.test(yours.first) && yours.link.endsWith(`/trade/tac/orders/?o=${yours.key}`), `your own order is listed first, under Yours, with a link to give away (${yours.link.replace(/^https?:\/\/[^/]+/, '')})`);
  await p.click('#unit-price'); ok((await text(p, '#unit-price')).trim() === 'USD', 'and back to dollars');

  // ── a descending sell ────────────────────────────────────────────────────────
  await p.click('[data-seg="type"] [data-v="curve"]');
  ok(/Descending/.test(await text(p, '[data-seg="type"]')), 'the second kind is called Descending on a sell');
  const from0 = (await priceIn('from')) / ethUsd, to0 = (await priceIn('to')) / ethUsd;
  ok(Math.abs(from0 / pool - 1.1) < 0.005 && Math.abs(to0 / pool - 1) < 0.005, `it starts at the pool plus ten percent and falls to the pool (${from0} → ${to0})`);
  await p.fill('[data-f="amt"]', '600');
  await p.click('[data-chips="to"] [data-band="-5"]');
  await p.click('[data-seg="dur"] [data-v="21600"]');
  await until(p, () => !!document.querySelector('[data-f="ack"]'), null, 30000);   // -5% from the pool asks to be confirmed
  await p.click('label.ack:has([data-f="ack"]) span');      // the box itself is drawn by the label
  await until(p, () => /Place descending sell/.test(document.querySelector('#go')?.textContent || ''), null, 30000);
  ok(await p.$$eval('#prev .cv-s.ghost', (e) => e.length) === 1, 'the order about to be placed is drawn as a dashed curve in its preview');
  if (SHOTS) await p.screenshot({ path: SHOTS + '/orders-ticket-curve.png' });
  const n0 = r.walletLog.sends.length;
  await clearStatus(p);
  await p.click('#go');
  await until(p, () => /Order placed/.test(document.querySelector('#status')?.textContent || ''), null, 120000);
  const sent = r.walletLog.sends.slice(n0);
  ok(sent.length >= 1 && sent.at(-1).to.toLowerCase() === ZROUTER.toLowerCase() && sent.at(-1).data.startsWith('0xac9650d8'), 'one router call carried the order');
  mine = await readMine(me.account);
  const dl = mine.dutch.find((l) => l.kind === 'sell');
  ok(dl && dl.initial === 600n * E18 && dl.duration === 21600n, 'it is on the Dutchboard: 600 TAC over six hours');
  ok(dl && Math.abs(Number(dl.startPrice) / 1e18 / 600 / pool - 1.1) < 0.005 && Math.abs(Number(dl.endPrice) / 1e18 / 600 / pool - 0.95) < 0.005, 'from pool +10% down to pool −5%');
  ok(dl && dl.expiry === 0n, 'and it rests at its floor (no hard stop)');

  // ── a climbing bid ───────────────────────────────────────────────────────────
  await p.click('[data-seg="side"] [data-v="buy"]');
  ok(/Climbing/.test(await text(p, '[data-seg="type"]')), 'on a buy the moving kind is called Climbing');
  await p.fill('[data-f="amt"]', '1');
  const bf = (await priceIn('from')) / ethUsd;
  ok(Math.abs(bf / pool - 0.9) < 0.005, `a bid starts ten percent under the pool (${bf})`);
  await ackIfAsked(p);
  await until(p, () => /Place climbing buy/.test(document.querySelector('#go')?.textContent || ''), null, 30000);
  const eth0 = await ethBal(me.account);
  await clearStatus(p);
  await p.click('#go');
  await until(p, () => /Order placed/.test(document.querySelector('#status')?.textContent || ''), null, 120000);
  mine = await readMine(me.account);
  const bd = mine.dutch.find((l) => l.kind === 'buy');
  ok(bd && bd.initial === E18 && eth0 - (await ethBal(me.account)) >= E18, 'the bid is on the Dutchboard and the ETH is escrowed');

  // ── a private order for an address ───────────────────────────────────────────
  await p.click('[data-seg="side"] [data-v="sell"]');
  await p.click('[data-seg="type"] [data-v="otc"]');
  await p.fill('[data-f="amt"]', '250');
  await until(p, () => /Enter who it is for/.test(document.querySelector('#go')?.textContent || ''), null, 30000);
  ok(true, 'a private order asks who it is for');
  await p.fill('[data-f="recip"]', other.account);
  await until(p, () => /Offer TAC privately/.test(document.querySelector('#go')?.textContent || ''), null, 30000);
  ok(!(await p.$eval('[data-f="partial"]', (e) => e.checked)), 'a private order is taken whole unless you say otherwise');
  await p.fill('[data-f="recip"]', me.account);
  ok(/other than you/.test(await text(p, '#go')), 'it will not name you');
  // a .wei name is looked up on the chain and shown as the address it points at before anything is sent
  await p.fill('[data-f="recip"]', 'zfi.wei');
  await until(p, () => /zfi\.wei →/.test(document.querySelector('#rec-s')?.textContent || ''), null, 90000);
  ok(/0x1c0aa8/.test(await text(p, '#rec-s')) && /Offer TAC privately/.test(await text(p, '#go')), 'a .wei name resolves to its address (zfi.wei → 0x1c0aa8…) and is shown before it is used');
  await p.fill('[data-f="recip"]', 'no-such-name-here-7731.wei');
  await until(p, () => /not registered|Could not read/.test(document.querySelector('#rec-s')?.textContent || ''), null, 90000);
  ok(/Enter who it is for/.test(await text(p, '#go')), 'a name nobody holds is refused, and the button asks again');
  await p.fill('[data-f="recip"]', other.account);
  await until(p, () => /Offer TAC privately/.test(document.querySelector('#go')?.textContent || ''), null, 30000);
  if (SHOTS) await p.screenshot({ path: SHOTS + '/orders-ticket-private.png' });
  await clearStatus(p);
  await p.click('#go');
  await until(p, () => /Order placed/.test(document.querySelector('#status')?.textContent || ''), null, 120000);
  mine = await readMine(me.account);
  const pv = mine.swap.find((o) => o.counterparty.toLowerCase() === other.account.toLowerCase());
  ok(pv && pv.tac === 250n * E18 && !pv.partial, 'the private order is on the Swapboard for the one address, whole only');
  await until(p, () => /this link/.test(document.querySelector('#status')?.textContent || ''), null, 60000);
  ok(true, 'and the page offers a link to it');

  // ── the best price across both boards ────────────────────────────────────────
  await p.click('[data-seg="tab"] [data-v="take"]');
  await p.fill('[data-f="tamt"]', '0.5');
  await until(p, () => document.querySelectorAll('#plan tbody tr').length >= 1, null, 60000);
  const legs = await p.$$eval('#plan tbody tr', (rows) => rows.map((r) => r.textContent));
  ok(legs.length >= 2, `the plan takes ${legs.length} orders`);
  const unit = legs.map((t) => Number((t.match(/\$([0-9.]+)/) || t.match(/([0-9.]+) ETH ·/) || [])[1]));
  ok(unit.every((v, i) => v > 0 && (i === 0 || v >= unit[i - 1])), `the plan runs cheapest first (${unit.join(', ')})`);
  ok(legs.every((t) => /Fixed|Descending|Private/.test(t)), 'each leg says which kind of order it is');
  await until(p, () => /pool (gives|pays)|orders pay|The pool gives|did not answer/.test(document.querySelector('#poolcmp')?.textContent || ''), null, 90000);
  console.log('poolcmp:', (await text(p, '#poolcmp')).replace(/\s+/g, ' ').trim());
  ok(!/did not answer/.test(await text(p, '#poolcmp')), 'the pool answers a quote for the same amount');
  ok(true, 'with the pool beside it');
  // every ask here is over the pool: the button waits for a tick before anyone pays that
  ok(await p.$eval('#go', (b) => b.disabled) && /Confirm the price above/.test(await text(p, '#go')) && /The pool has the better price/.test(await text(p, '#ack')), 'orders that give less than the pool are filled only once that is confirmed');
  await p.click('label.ack:has([data-f="ack"]) span');
  await until(p, () => /^Buy at the best price/.test(document.querySelector('#go')?.textContent || '') && !document.querySelector('#go').disabled, null, 30000);
  if (SHOTS) await p.screenshot({ path: SHOTS + '/orders-ticket-take.png', fullPage: true });
  const tac1 = await tacBal(me.account), n1 = r.walletLog.sends.length;
  await clearStatus(p);
  await p.click('#go');
  await until(p, () => /Done\./.test(document.querySelector('#status')?.textContent || ''), null, 240000);
  const got = (await tacBal(me.account)) - tac1;
  ok(got > 0n && r.walletLog.sends.length - n1 >= 2, `TAC arrived (${got / E18} TAC) in one transaction per order`);

  // ── cancel ───────────────────────────────────────────────────────────────────
  await p.click('[data-filter="mine"]');
  await until(p, () => document.querySelectorAll('.oc.mine [data-act="cancel"]').length >= 3, null, 60000);
  const before = (await readMine(me.account));
  const nBefore = before.dutch.length + before.swap.length;
  await p.click('.oc.mine.sell [data-act="cancel"]');
  await until(p, () => /Order cancelled/.test(document.querySelector('#status')?.textContent || ''), null, 120000);
  const after = (await readMine(me.account));
  ok(after.dutch.length + after.swap.length === nBefore - 1, 'cancelling takes one order off its board');

  r.errors = r.errors.filter((e) => !/api\.tacit\.finance\/profile|Failed to load resource/.test(e));   // avatars: the service answers tacit.finance only
  ok(r.errors.length === 0, `no errors on the page${r.errors.length ? ': ' + r.errors.slice(0, 3).join(' | ') : ''}`);
  ok(r.blocked.length === 0, `nothing blocked by the page's CSP${r.blocked.length ? ': ' + r.blocked.slice(0, 2).join(' | ') : ''}`);
  await r.browser.close();

  // ── Bitcoin's orders beside them, on the map and in the list ──────────────────
  {
    const btcUsd = Number(BigInt('0x' + (await ethCall('0xF4030086522a5bEEa4988F8cA5B36dbC97BeE88c', '0xfeaf968c')).slice(66, 130))) / 1e8;
    const at = (pc) => Math.round((pool * (1 + pc / 100) * ethUsd / btcUsd) * 1e8), soon = Math.floor(Date.now() / 1000) + 5 * 86400, AID = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
    let n = 0;
    const hex64 = () => (++n).toString(16).padStart(64, '0');
    const sale = (tac, pc) => ({ kind: 'preauth', sale_id: hex64(), asset_id: AID, asset_opening: { amount: String(tac * 1e8) }, asset_outpoint: { txid: hex64(), vout: 0 }, min_price_sats: tac * at(pc), expiry: soon, created_at: soon - 6 * 86400, seller_pubkey: '02' + 'ab'.repeat(32) });
    const bid = (tac, pc, watchtower) => ({ bid_id: hex64().slice(0, 32), asset_id: AID, amount: String(tac * 1e8), price_sats: tac * at(pc), expiry: soon, created_at: soon - 6 * 86400, buyer_pubkey: '03' + 'cd'.repeat(32), watchtower });
    // the bridge carries the 1,000 TAC; it has looked at the cheaper 150 and does not track them
    const good = sale(1000, -20), stays = sale(150, -25), two = [sale(200, 30), sale(300, 30)];
    const live = [good, ...two].map((x) => [cast('keccak', '0x' + x.asset_outpoint.txid.match(/../g).reverse().join('') + '00000000')]);
    const btc = { sales: [stays, good, ...two, sale(50, 900)], bids: [bid(700, -40, false)], live, blocks: { [stays.asset_outpoint.txid]: 1_900_000 } };
    const rowsOf = (p) => p.$$eval('.oc', (e) => e.map((x) => ({ btc: x.classList.contains('btc'), sell: x.classList.contains('sell'), key: x.dataset.key, px: Number(x.querySelector('.oc-p b').textContent.replace(/[^\d.]/g, '')), t: x.innerText.replace(/\s+/g, ' ') })));
    const t = await openPage({ width: 1280, height: 1000 }, null, { btc }), q = t.page;
    await until(q, () => document.querySelectorAll('.oc.btc').length === 4 && document.querySelectorAll('.oc:not(.btc)').length >= 2 && !!document.querySelector('.oc .oc-t.stay') && !!document.querySelector('.oc.btc.beats'), null, 240000);
    const rows = await rowsOf(q), sells = rows.filter((x) => x.sell), buys = rows.filter((x) => !x.sell);
    ok(sells[0].btc && /25% below the pool 150 TAC .*no bridge /i.test(sells[0].t) && !(await q.$(`.oc.beats[data-key="${sells[0].key}"]`)) && /does not track this TAC: it may have to stay on Bitcoin/.test(await text(q, '#cards-more')), `TAC the bridge does not track is marked, explained, and not in green however cheap it is (${sells[0].t})`);
    ok(sells[1].btc && !!(await q.$(`.oc.beats[data-key="${sells[1].key}"]`)) && /^\$[\d.]+ 20% below the pool 1,000 TAC [\d.]+M? ?[\d,]* ?sats · \$[\d,]+ .*Whole only Buy$/.test(sells[1].t), `a Bitcoin listing is in the list at its price in dollars, with its sats (${sells[1].t})`);
    ok(sells.every((x, i) => !i || x.px >= sells[i - 1].px) && buys.every((x, i) => !i || x.px <= buys[i - 1].px) && sells.some((x) => !x.btc), `the two chains' orders are one list, best price first (${sells.map((x) => (x.btc ? 'B' : 'E') + x.px).join(' ')} | ${buys.map((x) => (x.btc ? 'B' : 'E') + x.px).join(' ')})`);
    ok(sells.some((x) => x.btc && /500 TAC .*2 listings Each sold whole Buy$/.test(x.t)) && buys.some((x) => x.btc && /700 TAC .*Settles when the bidder is online Sell$/.test(x.t)), 'listings at one price are one row that says how many, and a bid that waits for its bidder says so');
    ok((await q.$$eval('#map .cv-m', (e) => e.length)) === 4 && (await q.$$eval('#map .cv-d', (e) => e.length)) >= 2 && await q.isVisible('#map-key'), 'the map draws both, Bitcoin\'s with its own mark, and has a key');
    ok(/1 more on Bitcoin, further from the price/.test(await text(q, '#cards-more')), 'a listing at ten times the price is counted under the list, not drawn');
    const head = (await text(q, '#px-sub')).replace(/\s+/g, ' '), eth = rows.filter((x) => !x.btc);
    ok(new RegExp(`Open orders ?${eth.length + 5} worth`).test(head), `the head counts every order (${head})`);
    ok(new RegExp(`Cheapest seller ?on Bitcoin, \\$${sells[0].px} no bridge`, 'i').test(head) && !(await q.$('#px-sub .st:nth-child(2) .good')), 'and its cheapest seller is the first row of the list, which says the bridge does not track it and is not in green');
    const nums = await q.$$eval('[data-filter] i.n', (e) => e.map((x) => x.textContent));
    ok(Number(nums[0]) + Number(nums[1]) === eth.length + 5, `so do the filters (${nums.join(' ')})`);
    await q.click('[data-filter="buy"]');
    ok((await rowsOf(q)).every((x) => !x.sell) && (await q.$$eval('#map .cv-m', (e) => e.length)) === 1, 'and a filter holds for both');
    await q.click('[data-filter="all"]');
    await q.click('#ticket [data-seg="tab"] [data-v="take"]');
    await until(q, () => /Best price/.test(document.querySelector('#plan')?.textContent || ''), null, 60000);
    const best = (await text(q, '#plan')).replace(/\s+/g, ' '), ethBest = eth.filter((x) => x.sell)[0];
    ok(!/2[05]% below/.test(best) && best.includes(`$${ethBest.px}`), `"Fill orders" fills orders on Ethereum: Bitcoin's better price is not its best price (${best.slice(0, 110)})`);
    await q.fill('[data-f="tamt"]', '0.05');
    await until(q, () => /Average price/.test(document.querySelector('#plan')?.textContent || ''), null, 60000);
    ok(!/2[05]% below/.test(await text(q, '#plan')), 'nor does an amount typed there reach it');
    await q.click('#ticket [data-seg="tab"] [data-v="place"]');
    ok((await q.$$('#grips [data-grip]')).length === 1, 'the price being written is on the map');
    await q.click(`.oc[data-key="${sells[1].key}"] [data-act="btc"]`);
    await until(q, () => !!document.querySelector('.bsheet'), null, 60000);
    ok((await q.getAttribute('#tk-venue [data-venue="btc"]', 'aria-pressed')) === 'true' && (await q.$$('#grips [data-grip]')).length === 0, 'a press on a Bitcoin row opens the Bitcoin market, with the Bitcoin ticket beside the list and no Ethereum price left on the map');
    await until(q, () => [...document.querySelectorAll('.bsheet .bm input')].some((i) => i.value.replace(/,/g, '') === '1150'), null, 120000);
    ok(true, 'set to buy up to that price (150 and 1,000 TAC)');
    ok(t.blocked.length === 0, `nothing of it is blocked by the page's CSP${t.blocked.length ? ': ' + t.blocked[0] : ''}`);
    await t.browser.close();

    const d = await openPage({ width: 390, height: 844 }, null, { btc: null });
    await until(d.page, () => document.querySelectorAll('.oc').length >= 2 && /Bitcoin/.test(document.querySelector('#cards-more')?.textContent || ''), null, 240000);
    ok((await d.page.$$('.oc.btc')).length === 0 && /Could not read the orders on Bitcoin/.test(await text(d.page, '#cards-more')) && !(await d.page.isVisible('#map-key')), 'with no answer from Bitcoin\'s book, Ethereum\'s orders stand and the page says the others are missing');
    await d.browser.close();
  }

  // ── found from the places people look: the menu, and the TAC page's Limit tab ──
  {
    const t = await openPage({ width: 1280, height: 900 }, me, { path: '/trade/tac/' });
    await t.page.waitForSelector('.sm-p a[href="/trade/tac/orders/"]', { state: 'attached', timeout: 60000 });
    ok(true, 'the More menu lists TAC orders');
    await t.page.waitForSelector('#tk-type [data-type="limit"]', { timeout: 120000 });
    await t.page.click('#tk-type [data-type="limit"]');
    await t.page.waitForSelector('#limit a[href^="/trade/tac/orders/"]', { state: 'visible', timeout: 30000 });
    ok(true, 'the Limit tab on the TAC page links to the orders page');
    await t.page.click('#limit a[href^="/trade/tac/orders/"]');
    await t.page.waitForURL(/\/trade\/tac\/orders\//, { timeout: 30000 });
    await t.page.waitForSelector('.oc', { timeout: 120000 });
    ok(true, 'and the link opens it');
    await t.browser.close();
  }

  // ── the look: a phone, and the dark scheme ───────────────────────────────────
  if (SHOTS) {
    for (const [name, vp, scheme] of [['phone-light', { width: 390, height: 844 }, 'light'], ['desktop-dark', { width: 1280, height: 1000 }, 'dark']]) {
      const q = await openPage(vp, me, { scheme });
      await until(q.page, () => document.querySelectorAll('.oc').length >= 3, null, 120000);
      await q.page.waitForTimeout(600);
      await q.page.screenshot({ path: `${SHOTS}/orders-${name}.png`, fullPage: true });
      ok(await q.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${name}: nothing runs off the side of the page`);
      await q.browser.close();
    }
  }
} catch (e) {
  fails++; console.log('FAIL   ' + (e.stack || e));
  if (SHOTS && r) await r.page.screenshot({ path: SHOTS + '/orders-failure.png', fullPage: true }).catch(() => {});
} finally {
  server.close(); anvil?.kill('SIGKILL');
}
console.log(fails ? `\n${fails} FAILED, ${n} passed` : `\nall ${n} checks passed`);
process.exit(fails ? 1 : 0);
