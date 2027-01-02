#!/usr/bin/env node
// dapp/trade/tac/orders/: the page's actions, in a real browser under its own CSP, against an anvil fork of mainnet and a wallet that signs for a
// funded key. Every result is read off the chain, not the page.
//   - a ?o= link opens the Take tab on that order, and ignores a dust order and an order that does not exist;
//   - the "Unwrap to ETH" line: a person's "no" in the wallet is said plainly and sends nothing; then it sends WETH.withdraw for the whole balance;
//   - a buy across several orders whose second order the person cancels in the wallet: it says what was bought, takes that off the ticket's amount,
//     and pressing again does not spend more than the amount that was typed;
//   - the button pressed twice at once sends once;
//   - a person who goes to the other side while the second order's prompt is open does not get the remainder written in the other unit;
//   - a private order's link is the one of the order just placed, also when the boards are slow to show it and the maker has an older private order;
//   - cards do not move under the pointer: with the pointer over the cards, an order that is gone stays until the pointer leaves, then goes.
//
//   FORK=<mainnet rpc> PLAYWRIGHT=/Users/z/zFi/node_modules/playwright-core node --import ./tests/register-site-loader.mjs tests/orders-page-actions.mjs
//   ANVIL=http://127.0.0.1:8561 …   reuses a running fork instead of starting one
import { createRequire } from 'node:module';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { buildPlaceOrder, buildCancel, readTacOrders, encNextId, SWAPBOARD } from '../dapp/evm-limit-orders.js';
import { readDutchListings } from '../dapp/evm-dutch-orders.js';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname;
const FORK = process.env.FORK || 'https://ethereum-json-rpc.stakely.io';
const PORT = 22000 + Math.floor(Math.random() * 1000), WEB = PORT + 1;
const ANVIL = process.env.ANVIL || `http://127.0.0.1:${PORT}`;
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
const clearStatus = (p) => p.evaluate(() => { const s = document.querySelector('#status'); if (s) s.innerHTML = ''; });
const cast = (...a) => execFileSync('cast', a, { encoding: 'utf8' }).trim();
const rpcA = async (method, params = []) => { const j = await (await fetch(ANVIL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (j.error) throw new Error(j.error.message); return j.result; };
const ethCall = (to, data) => rpcA('eth_call', [{ to, data }, 'latest']);
const TAC = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', E18 = 10n ** 18n, hex = (v) => '0x' + BigInt(v).toString(16);
const pad = (a) => String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');
const tacBal = async (a) => BigInt(await ethCall(TAC, '0x70a08231' + pad(a)));
const wethBal = async (a) => BigInt(await ethCall(WETH, '0x70a08231' + pad(a)));
const ethBal = async (a) => BigInt(await rpcA('eth_getBalance', [a, 'latest']));
const chainNow = async () => Number(BigInt((await rpcA('eth_getBlockByNumber', ['latest', false])).timestamp));
const num = (s) => Number(String(s).replace(/,/g, ''));

async function funded(eth, tac) {
  const j = JSON.parse(cast('wallet', 'new', '--json'))[0], who = j.address;
  await rpcA('anvil_setBalance', [who, hex(eth)]);
  if (tac) await rpcA('anvil_setStorageAt', [TAC, cast('keccak', '0x' + pad(who).slice(24) + '0000000000000000' + '87a211a2'), '0x' + tac.toString(16).padStart(64, '0')]);   // Solady's balance slot
  await rpcA('anvil_impersonateAccount', [who]);
  return { account: who, key: j.private_key };
}
async function sendRaw(from, to, data, value) {
  const h = await rpcA('eth_sendTransaction', [{ from, to, data, value: hex(value), gas: '0x3d0900' }]);
  for (let i = 0; i < 600; i++) { const r = await rpcA('eth_getTransactionReceipt', [h]); if (r) { if (r.status !== '0x1') throw new Error(`tx to ${to} reverted`); return r; } await sleep(100); }
  throw new Error('no receipt');
}
async function sendFrom(from, b) {
  if (b.approval) await sendRaw(from, b.approval.token, '0x095ea7b3' + pad(b.approval.spender) + pad(hex(b.approval.amount)), 0n);
  return sendRaw(from, b.to, b.data, b.value || 0n);
}

// The wallet signs through anvil's impersonation. `rejectAt` (an index into `sends`) makes that one prompt end in a "no" after `rejectAfterMs`: a person
// who looked at it and said no takes a while, and the page reads an answer inside two seconds as the wallet declining by itself.
async function stubWallet(ctx, { account }) {
  const log = { sends: [], rejectAt: 0, rejectAfterMs: 2400, sendDelayMs: 0, stallReadsMs: 0, stallUntil: 0 };
  await ctx.exposeFunction('__wallet', async (method, params) => {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [account];
    if (method === 'eth_chainId') return '0x1';
    if (method === 'wallet_switchEthereumChain') return null;
    if (method === 'eth_sendTransaction') {
      log.sends.push(params[0]);
      if (log.rejectAt && log.sends.length === log.rejectAt) { log.rejectAt = 0; await sleep(log.rejectAfterMs); throw new Error('User rejected the request.'); }
      if (log.sendDelayMs) await sleep(log.sendDelayMs);
      const h = await rpcA('eth_sendTransaction', [{ ...params[0], gas: '0x3d0900' }]);
      if (log.stallReadsMs) log.stallUntil = Date.now() + log.stallReadsMs;
      return h;
    }
    throw new Error(`the stub wallet does not do ${method}`);
  });
  await ctx.addInitScript(() => { window.__h = {}; window.ethereum = { isStub: true, request: ({ method, params }) => window.__wallet(method, params), on(ev, fn) { window.__h[ev] = fn; }, removeListener() {} }; });
  return log;
}
async function openPage(wallet, path = '/trade/tac/orders/') {
  const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {});
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, colorScheme: 'light' });
  const walletLog = wallet ? await stubWallet(ctx, wallet) : null;
  await ctx.addInitScript(() => { try { localStorage.setItem('tacit-trade-hedge-ms', '0'); } catch { } });
  for (const h of RPC_HOSTS) await ctx.route(`https://${h}/**`, async (route) => {
    try {
      const sent = route.request().postData() || '';
      if (walletLog?.stallUntil > Date.now() && sent.includes(encNextId()) && sent.toLowerCase().includes(SWAPBOARD.toLowerCase())) await sleep(walletLog.stallUntil - Date.now());      // the book read waits: the node is slow
      const r = await fetch(ANVIL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: route.request().postData() });
      await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: await r.text() });
    } catch (e) { await route.fulfill({ status: 502, headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ error: e.message }) }).catch(() => {}); }
  });
  const page = await ctx.newPage(), errors = [], blocked = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  page.on('console', (m) => { if (m.type() === 'error') { const t = m.text(); if (/api\.tacit\.finance\/profile|Failed to load resource/.test(t)) return; (/Content Security Policy|Refused to/i.test(t) ? blocked : errors).push(t); } });
  // TAC's Bitcoin order book, as the API gives it: nothing on it unless a check puts orders there (`null`: the API does not answer)
  await ctx.route(/^https:\/\/api\.tacit\.finance\/(assets\/|market\b)/, (route) => {
    const u = new URL(route.request().url()).pathname, b = {};
    if (!b) return route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: '{}' });
    const j = /preauth-sales/.test(u) ? { sales: b.sales || [] } : /bid-intents/.test(u) ? { intents: b.bids || [] } : /market/.test(u) ? { listings: [] } : { ticker: 'TAC', decimals: 8, trades: [] };
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(j) });
  });
  await page.goto(`http://127.0.0.1:${WEB}${path}`);
  return { browser, page, errors, blocked, walletLog };
}
const connect = async (p) => {
  await until(p, () => /Connect wallet/.test(document.querySelector('#go')?.textContent || ''), null, 120000);
  await p.click('#go');
  await until(p, () => !/Connect wallet/.test(document.querySelector('#go')?.textContent || ''), null, 60000);
};
const clean = (w, what) => {
  ok(w.errors.length === 0, `${what}: no errors on the page${w.errors.length ? ': ' + w.errors.slice(0, 3).join(' | ') : ''}`);
  ok(w.blocked.length === 0, `${what}: nothing blocked by the page's CSP`);
};

// ── seed the book: six whole fixed sells just under the pool, and the dust a run of fills leaves behind ──
const maker = await funded(30n * E18, 5_000n * E18);
const t0 = await chainNow();
const root = Number(BigInt(await ethCall('0x0155358241411dB868BA714aE7c83A27087e3D6E', '0x2af1f249'))) / 1e18, pool = 1 / (root * root);
const px = (pc) => BigInt(Math.round(pool * (1 + pc / 100) * 1e18));
for (const pc of [-2.0, -1.9, -1.8, -1.7, -1.6, -1.5]) await sendFrom(maker.account, buildPlaceOrder({ account: maker.account, side: 'sell', sell: 100n * E18, want: 100n * px(pc), partial: false, expirySecs: 86400, now: t0 }));
await sendFrom(maker.account, buildPlaceOrder({ account: maker.account, side: 'sell', sell: 4n * 10n ** 15n, want: (4n * 10n ** 15n * px(-30)) / E18, partial: true, expirySecs: 5 * 86400, now: t0 }));
const [d0, s0] = await Promise.all([readDutchListings({ ethCall }), readTacOrders({ ethCall })]);
const mine = s0.rows.filter((o) => o.maker.toLowerCase() === maker.account.toLowerCase());
const whole = mine.filter((o) => o.tac === 100n * E18).sort((a, b) => Number(a.id) - Number(b.id)), dust = mine.find((o) => o.tac === 4n * 10n ** 15n);
console.log(`seeded: pool ${pool.toExponential(4)} ETH per TAC; ${whole.length} whole sells (ids ${whole.map((o) => o.id).join(',')}), dust id ${dust?.id}; the book also holds ${d0.rows.length} dutch and ${s0.rows.length - mine.length} other fixed orders`);
ok(whole.length === 6 && !!dust, 'the book is seeded');
const keyOf = (o) => `s${o.id}`;

try {
  // ── a ?o= link ────────────────────────────────────────────────────────────────
  for (const [what, key, wantTake] of [['a live order', keyOf(whole[5]), true], ['a dust order', keyOf(dust), false], ['an order that does not exist', 's999999999', false]]) {
    const w = await openPage(null, `/trade/tac/orders/?o=${key}`);
    await until(w.page, () => document.querySelectorAll('.oc').length >= 3, null, 240000);
    await sleep(1800);      // the link is looked for once the boards are read; the card is picked 200 ms after
    const st = await w.page.evaluate(() => ({ take: document.querySelector('[data-seg="tab"] [data-v="take"]')?.getAttribute('aria-pressed') === 'true', pin: (document.querySelector('#pin')?.textContent || '').replace(/\s+/g, ' ').trim() }));
    if (wantTake) ok(st.take && /Taking one/.test(st.pin), `?o= on ${what} opens the Take tab pinned to it (“${st.pin.slice(0, 60)}”)`);
    else ok(!st.take && st.pin === '', `?o= on ${what} is ignored: the page opens on Place as it would without it`);
    clean(w, `?o= on ${what}`);
    await w.browser.close();
  }

  // ── Unwrap to ETH ─────────────────────────────────────────────────────────────
  {
    const u = await funded(5n * E18, 0n);
    await rpcA('anvil_setStorageAt', [WETH, cast('index', 'address', u.account, '3'), '0x' + (3n * E18).toString(16).padStart(64, '0')]);      // WETH9: balanceOf is the mapping at slot 3
    ok((await wethBal(u.account)) === 3n * E18, 'the account holds 3 WETH on the fork');
    const w = await openPage(u), p = w.page, L = w.walletLog;
    await connect(p);
    await until(p, () => { const e = document.querySelector('#weth'); return e && !e.hidden && /Unwrap to ETH/.test(e.textContent); }, null, 60000);
    ok(/You hold\s*3(\.0+)?\s*WETH/.test((await text(p, '#weth')).replace(/\s+/g, ' ')), `the page shows the WETH it holds with an Unwrap button (“${(await text(p, '#weth')).replace(/\s+/g, ' ').slice(0, 70)}”)`);
    const eth0 = await ethBal(u.account);
    L.rejectAt = L.sends.length + 1;
    await p.click('#weth [data-act="unwrap"]');
    await until(p, () => /Cancelled in your wallet/.test(document.querySelector('#status')?.textContent || ''), null, 60000);
    ok(!(await p.$('#status .err')), 'a person’s own no in the wallet is said plainly, not as an error');
    ok((await wethBal(u.account)) === 3n * E18 && (await ethBal(u.account)) === eth0, 'and nothing went on the chain');
    await until(p, () => { const b = document.querySelector('#weth [data-act="unwrap"]'); return b && !b.disabled; }, null, 30000);
    const n0 = L.sends.length;
    await p.click('#weth [data-act="unwrap"]');
    await until(p, () => /Unwrapped/.test(document.querySelector('#status')?.textContent || ''), null, 60000);
    ok((await wethBal(u.account)) === 0n, 'the chain: the WETH balance is 0');
    const gained = (await ethBal(u.account)) - eth0;
    ok(gained > 2n * E18 + E18 / 2n && gained <= 3n * E18, `the chain: ETH went up by the 3 WETH, less the fee (${Number(gained) / 1e18})`);
    const sent = L.sends.slice(n0);
    ok(sent.length === 1 && sent[0].to.toLowerCase() === WETH.toLowerCase() && sent[0].data.startsWith('0x2e1a7d4d'), 'one transaction, WETH.withdraw');
    await until(p, () => document.querySelector('#weth')?.hidden === true, null, 60000);
    ok(true, 'the line goes once the balance is read again');
    clean(w, 'unwrap');
    await w.browser.close();
  }

  // ── a buy across several orders, the second one cancelled in the wallet ───────
  {
    const b = await funded(10n * E18, 0n);
    const w = await openPage(b), p = w.page, L = w.walletLog;
    await until(p, () => document.querySelectorAll('.oc').length >= 3, null, 240000);
    await p.click('[data-seg="tab"] [data-v="take"]');
    await connect(p);
    const budget = 0.2;
    await p.fill('[data-f="tamt"]', String(budget));
    await until(p, () => document.querySelectorAll('#plan tbody tr').length >= 2, null, 90000);
    const legs = (await p.$$('#plan tbody tr')).length;
    ok(legs >= 2, `the plan takes ${legs} orders for ${budget} ETH`);
    const tac0 = await tacBal(b.account), n0 = L.sends.length;
    L.rejectAt = n0 + 2;
    await clearStatus(p);
    await p.click('#go');
    await until(p, () => /Stopped after/.test(document.querySelector('#status')?.textContent || ''), null, 240000);
    const msg = (await text(p, '#status')).replace(/\s+/g, ' ').trim();
    const m = msg.match(/Bought ([\d,.]+) TAC for ([\d,.]+) ETH\. Stopped after 1 of (\d+) orders\. The next one was cancelled in your wallet\./);
    ok(!!m && Number(m[3]) === legs, `it says what was bought and where it stopped (“${msg.slice(0, 120)}”)`);
    ok(!(await p.$('#status .err')), 'a person’s own no is not shown as an error');
    const got1 = (await tacBal(b.account)) - tac0;
    ok(got1 > 0n && !!m && Math.abs(Number(got1) / 1e18 - num(m[1])) < 0.011, `the chain agrees: ${Number(got1) / 1e18} TAC arrived, one order's worth`);
    await sleep(800);
    const left = Number(await p.inputValue('[data-f="tamt"]'));
    ok(!!m && Math.abs(left - (budget - num(m[2]))) < 1e-4, `the ticket now holds what is left of the amount (${left} of ${budget} ETH, ${m ? m[2] : '?'} spent)`);
    await until(p, () => document.querySelectorAll('#plan tbody tr').length >= 1, null, 60000);
    await clearStatus(p);
    await p.click('#go');
    await until(p, () => /Done\./.test(document.querySelector('#status')?.textContent || ''), null, 240000);
    const got2 = (await tacBal(b.account)) - tac0;
    ok(got2 > got1, `pressing again buys the rest (${Number(got2) / 1e18} TAC in all)`);
    const executed = L.sends.slice(n0).filter((_, i) => i !== 1);      // all but the one that was refused
    const value = executed.reduce((s, t) => s + BigInt(t.value || '0x0'), 0n);
    ok(value <= BigInt(Math.round(budget * 1e18)), `and in all no more ETH was sent than was typed (${Number(value) / 1e18} of ${budget})`);
    clean(w, 'the buy');
    await w.browser.close();
  }

  // ── the button pressed twice at once ──────────────────────────────────────────
  {
    const b = await funded(10n * E18, 0n);
    const one = async (key, dbl) => {
      const w = await openPage(b, `/trade/tac/orders/?o=${key}`), p = w.page, L = w.walletLog;
      await until(p, () => document.querySelectorAll('.oc').length >= 3, null, 240000);
      await connect(p);
      await until(p, () => /Taking one/.test(document.querySelector('#pin')?.textContent || '') && /^Buy/.test(document.querySelector('#go')?.textContent || '') && !document.querySelector('#go').disabled, null, 90000);
      const n0 = L.sends.length, tac0 = await tacBal(b.account);
      L.sendDelayMs = 1200;      // the wallet is open for a moment: the second press lands inside it
      await clearStatus(p);
      if (dbl) await p.dblclick('#go'); else await p.click('#go');
      await until(p, () => /Done\./.test(document.querySelector('#status')?.textContent || ''), null, 240000);
      await sleep(2500);       // room for a second send to show up if there were one
      const r = { sends: L.sends.length - n0, got: (await tacBal(b.account)) - tac0 };
      clean(w, dbl ? 'the double press' : 'the single press');
      await w.browser.close();
      return r;
    };
    const single = await one(keyOf(whole[4]), false), double = await one(keyOf(whole[3]), true);
    ok(single.sends >= 1 && single.got === 100n * E18, `one press takes the order: ${single.sends} transaction${single.sends === 1 ? '' : 's'}, ${single.got / E18} TAC`);
    ok(double.sends === single.sends && double.got === 100n * E18, `pressed twice at once it sends the same (${double.sends} transaction${double.sends === 1 ? '' : 's'}) and takes the order once (${double.got / E18} TAC)`);
  }
  // ── the amount that is left goes back into the ticket it came from ────────────
  {
    for (const pc of [-3.0, -2.9, -2.8]) await sendFrom(maker.account, buildPlaceOrder({ account: maker.account, side: 'sell', sell: 100n * E18, want: 100n * px(pc), partial: false, expirySecs: 86400, now: await chainNow() }));
    const b = await funded(10n * E18, 0n);
    const w = await openPage(b), p = w.page, L = w.walletLog;
    await until(p, () => document.querySelectorAll('.oc').length >= 3, null, 240000);
    await p.click('[data-seg="tab"] [data-v="take"]');
    await connect(p);
    await p.fill('[data-f="tamt"]', '0.2');
    await until(p, () => document.querySelectorAll('#plan tbody tr').length >= 2, null, 90000);
    const n0 = L.sends.length;
    L.rejectAt = n0 + 2;
    await clearStatus(p);
    await p.click('#go');
    for (let i = 0; i < 900 && L.sends.length < n0 + 2; i++) await sleep(100);      // the second order's prompt is open
    ok(L.sends.length >= n0 + 2, 'the second order\'s prompt is open');
    await p.click('[data-seg="tside"] [data-v="sell"]');      // the person goes to the other side while it is
    await until(p, () => /Stopped after/.test(document.querySelector('#status')?.textContent || ''), null, 240000);
    await sleep(600);
    ok((await p.getAttribute('[data-seg="tside"] [data-v="sell"]', 'aria-pressed')) === 'true', 'the ticket is on the Sell side');
    ok((await p.inputValue('[data-f="tamt"]')) === '', `the Sell field did not get the ETH that was left as a TAC amount (“${await p.inputValue('[data-f="tamt"]')}”)`);
    ok(/Stopped after 1 of/.test(await text(p, '#status')), 'and the page still says what was bought');
    clean(w, 'the switch of side');
    await w.browser.close();
  }

  // ── a private order's link is the one of the order just placed ────────────────
  {
    const pm = await funded(5n * E18, 1_000n * E18), rcv = await funded(1n * E18, 0n);
    await sendFrom(pm.account, buildPlaceOrder({ account: pm.account, side: 'sell', sell: 20n * E18, want: 20n * px(5), partial: false, expirySecs: 86400, now: await chainNow(), counterparty: rcv.account }));
    const idsOf = async () => (await readTacOrders({ ethCall })).rows.filter((o) => o.maker.toLowerCase() === pm.account.toLowerCase() && (o.counterparty || '').toLowerCase() === rcv.account.toLowerCase()).map((o) => Number(o.id));
    const [oldId] = await idsOf();
    ok(Number.isInteger(oldId), `an older private order of this maker is on the Swapboard (id ${oldId})`);
    const w = await openPage(pm), p = w.page, L = w.walletLog;
    await until(p, () => document.querySelectorAll('.oc').length >= 3, null, 240000);
    await connect(p);
    await p.click('[data-seg="side"] [data-v="sell"]');
    await p.click('[data-seg="type"] [data-v="otc"]');
    await p.fill('[data-f="amt"]', '10');
    await p.fill('[data-f="recip"]', rcv.account);
    await until(p, () => /Offer TAC privately/.test(document.querySelector('#go')?.textContent || ''), null, 60000);
    L.stallReadsMs = 11000;      // after each send the node is slow to show the boards again: past the page's wait for them
    await clearStatus(p);
    await p.click('#go');
    await until(p, () => /Order placed/.test(document.querySelector('#status')?.textContent || ''), null, 120000);
    await until(p, () => !!document.querySelector('#status [data-copy]'), null, 90000);
    const ids = await idsOf(), newId = Math.max(...ids), link = await p.$eval('#status [data-copy]', (e) => e.dataset.copy);
    ok(ids.length === 2 && newId !== oldId, `the maker now has two private orders (${ids.join(', ')})`);
    ok(link.endsWith(`?o=s${newId}`), `the link offered is the new order's (${link.replace(/^https?:\/\/[^/]+/, '')}), not the older one's (s${oldId})`);
    clean(w, 'the private order');
    await w.browser.close();
  }

  // ── the cards do not move under the pointer ───────────────────────────────────
  {
    const [vId] = await (async () => {
      await sendFrom(maker.account, buildPlaceOrder({ account: maker.account, side: 'sell', sell: 50n * E18, want: 50n * px(-3.2), partial: false, expirySecs: 86400, now: await chainNow() }));
      const rows = (await readTacOrders({ ethCall })).rows.filter((o) => o.maker.toLowerCase() === maker.account.toLowerCase() && o.tac === 50n * E18);
      return [rows.sort((a, b) => Number(b.id) - Number(a.id))[0]];
    })();
    const vKey = keyOf(vId), w = await openPage(null), p = w.page;
    let reads = 0;
    p.on('request', (r) => { if ((r.postData() || '').includes(encNextId())) reads++; });
    await until(p, (k) => !!document.querySelector(`.oc[data-key="${k}"]`) && document.querySelectorAll('.oc').length >= 3, vKey, 240000);
    const order = () => p.$$eval('#cards .oc', (c) => c.map((x) => x.dataset.key));
    const before = await order(), at = before.indexOf(vKey);
    ok(at >= 0 && at < before.length - 1, `the order that is about to go is on the page, with cards after it (${at + 1} of ${before.length})`);
    const hoverKey = before[at + 1];
    await p.hover(`#cards .oc[data-key="${hoverKey}"]`);
    const topOf = () => p.evaluate((k) => { const e = document.querySelector(`.oc[data-key="${k}"]`); return e ? Math.round(e.getBoundingClientRect().top + scrollY) : null; }, hoverKey), top0 = await topOf();
    const tall = () => p.evaluate(() => [...document.querySelectorAll('.sh, .hero, .p-map, #map, #cards .oc')].map((e) => `${e.dataset.key || e.id || e.className} ${Math.round(e.getBoundingClientRect().height)}px ${e.dataset.key ? e.textContent.replace(/\s+/g, ' ').trim().slice(0, 110) : ''}`)), tall0 = await tall();
    await sendFrom(maker.account, buildCancel({ id: vId.id, order: vId }));      // the order goes, on the chain
    const hb = await (await p.$(`#cards .oc[data-key="${hoverKey}"]`)).boundingBox(), hx = hb.x + hb.width / 2, hy = hb.y + Math.min(30, hb.height / 2);
    const r0 = reads;
    // (a hand on the cards moves a little now and then: a pointer that has not moved for 15 seconds no longer holds them, which is checked below)
    for (let i = 0; i < 480 && reads === r0; i++) { await sleep(100); if (i % 30 === 0) await p.mouse.move(hx + (i % 60 ? 3 : -3), hy); }      // the page reads the boards again within half a minute
    await sleep(2500);
    const during = await order();
    ok(reads > r0 && during.join() === before.join(), 'with the pointer over the cards, the boards are read again and no card is added, taken away or moved');
    const top1 = await topOf(), tall1 = await tall();      // (its text can change under the pointer, a clock in it ticking over: it is replaced in place, so the place is what is kept)
    ok(top0 != null && top1 === top0, `the card under the pointer has not moved (${top0} → ${top1}${top1 === top0 ? '' : `; changed: ${tall0.map((x, i) => (x === tall1[i] ? '' : `[${x}] → [${tall1[i]}]`)).filter(Boolean).join(' ')}`})`);
    // the pointer is left where it is: 15 seconds after its last movement the hold ends, and the next pass takes the order that is gone away (the card under the pointer stays)
    const rest0 = Date.now();
    await until(p, (k) => !document.querySelector(`.oc[data-key="${k}"]`), vKey, 60000).catch(() => {});
    const after = await order(), rested = Math.round((Date.now() - rest0) / 1000);
    ok(!after.includes(vKey) && after.length === before.length - 1, `with the pointer resting on the cards, the list catches up and the order that is gone goes (${before.length} cards → ${after.length}, ${rested} s after the check above)`);
    ok(after.includes(hoverKey), 'the card under the pointer is still there');
    clean(w, 'the cards under the pointer');
    await w.browser.close();
  }
} catch (e) {
  fails++; console.log('FAIL   ' + (e.stack || e));
} finally {
  server.close(); anvil?.kill('SIGKILL');
}
console.log(fails ? `\n${fails} FAILED, ${n} passed` : `\nall ${n} checks passed`);
process.exit(fails ? 1 : 0);
