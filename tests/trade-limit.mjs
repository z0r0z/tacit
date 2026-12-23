#!/usr/bin/env node
// Limit orders on dapp/trade/tac/, in a real browser under the page's own CSP, against an anvil fork of mainnet and a wallet that signs for a
// funded key: the ticket's Limit tab, a limit sell (TAC allowance, then one router call that escrows the TAC on zSwap's Swapboard), the order
// read back on the chain and under "Yours", its cancel, then a limit buy with ETH and its cancel returning ETH.
//
//   FORK=https://ethereum-rpc.publicnode.com PLAYWRIGHT=/Users/z/zFi/node_modules/playwright-core node tests/trade-limit.mjs
import { createRequire } from 'node:module';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import { readBook } from '../dapp/zboards.js';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname, FX = new URL('./fixtures/', import.meta.url).pathname;
const FORK = process.env.FORK || 'https://mainnet.gateway.tenderly.co', SHOTS = process.env.SHOTS || null;
const PORT = 21000 + Math.floor(Math.random() * 1000), WEB = PORT + 1, ANVIL = `http://127.0.0.1:${PORT}`;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const anvil = spawn('anvil', ['--port', String(PORT), '--fork-url', FORK, '--chain-id', '1', '--silent', '--no-rate-limit'], { stdio: 'ignore' });
let server;
const done = () => { anvil.kill('SIGKILL'); server?.close(); };
process.on('exit', () => anvil.kill('SIGKILL'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; ; i++) { try { await (await fetch(ANVIL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId"}' })).json(); break; } catch { if (i > 120) throw new Error('anvil did not start'); await sleep(500); } }

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let f = join(DAPP, p);
  // As the host does: a directory is served at its address with the slash; without it, or with no file at all, the front page answers and its head script sends the visitor on.
  if (existsSync(f) && statSync(f).isDirectory()) f = p.endsWith('/') ? join(f, 'index.html') : join(DAPP, 'index.html');
  if (!existsSync(f) && !extname(p)) f = join(DAPP, 'index.html');            // as the host does: an address with no file of its own is the front page, which sends it on
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
  res.end(readFileSync(f));
}).listen(WEB);

const asset = JSON.parse(readFileSync(join(FX, 'tac-asset-2026-10-12.json'), 'utf8')), sales = JSON.parse(readFileSync(join(FX, 'tac-sales-2026-10-12.json'), 'utf8'));
const soon = Math.floor(Date.now() / 1000) + 7 * 86400;
sales.sales = sales.sales.map((x) => ({ ...x, expiry: soon, expired: false, seller_pubkey: '02' + 'ab'.repeat(32) }));
const bids = JSON.parse(readFileSync(join(FX, 'tac-bids-2026-10-12.json'), 'utf8'));              // the 14 standing bids the API listed, their expiry moved forward
bids.intents = bids.intents.map((x) => ({ ...x, expiry: soon }));
// The fixtures were captured on 2026-10-12. Their last trade is moved to an hour ago, as the listings' expiry is moved forward: the page names a last trade over a day old by its age and
// does not set it against Ethereum's price, which is what the lanes and the line under them are checked for here (the old-trade wording has its own checks in trade-btc.mjs).
const recent = Math.floor(Date.now() / 1000) - 3600;
asset.last_trade = { ...asset.last_trade, ts: recent }; asset.mark_price = { ...asset.mark_price, ts: recent };
const apiBody = (url) => (/preauth-sales/.test(url) ? sales : /bid-intents/.test(url) ? bids : asset);
const RPC_HOSTS = ['ethereum-rpc.publicnode.com', 'mainnet.rpc.buidlguidl.com', 'tacit-node-gw.onrender.com', 'eth.drpc.org', '1rpc.io', 'mainnet.gateway.tenderly.co', 'rpc.mevblocker.io', 'eth-mainnet.nodereal.io', '1.rpc.thirdweb.com', 'rpc.flashbots.net', 'eth-mainnet.public.blastapi.io', 'ethereum-json-rpc.stakely.io'];

let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const text = (page, sel) => page.evaluate((s) => document.querySelector(s)?.textContent || '', sel);
const until = (page, fn, arg, timeout = 90000) => page.waitForFunction(fn, arg, { timeout });

const cast = (...a) => execFileSync('cast', a, { encoding: 'utf8' }).trim();
const rpcA = async (method, params = []) => { const j = await (await fetch(ANVIL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (j.error) throw Object.assign(new Error(j.error.message), { code: j.error.code }); return j.result; };
const CONF_ROUTER = '0x000000005dA3E3B73726af3c774Deeb9472D4992', TACIT_AMM_ADDR = '0x00000000E36C7EC997CC59DCda9E03673B448119';
const TACADDR = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', ROUTER = '0x000000000000FB114709235f1ccBFfb925F600e4', MC3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
const tacBal = async (a) => BigInt(await rpcA('eth_call', [{ to: TACADDR, data: '0x70a08231' + a.slice(2).toLowerCase().padStart(64, '0') }, 'latest']));
const ethBal = async (a) => BigInt(await rpcA('eth_getBalance', [a, 'latest']));

// A wallet in the page: window.ethereum answers as an EIP-1193 provider, signs TAC's permit with a real key and sends through the fork.
async function stubWallet(ctx, { account, key, refuseSends = false, noPermit = false }) {
  const log = { sends: [], signs: 0, signAttempts: 0, connects: 0 };
  await ctx.exposeFunction('__wallet', async (method, params) => {
    if (method === 'eth_requestAccounts') { log.connects++; return [account]; }
    if (method === 'eth_accounts') return [account];
    if (method === 'eth_chainId') { if (log.onChainId) { const f = log.onChainId; log.onChainId = null; await f(); } return '0x1'; }
    if (method === 'wallet_switchEthereumChain') return null;
    if (method === 'wallet_watchAsset') { (log.watched ||= []).push(params); return true; }
    if (method === 'eth_signTypedData_v4') {
      log.signAttempts++;
      if (noPermit) throw Object.assign(new Error('The method eth_signTypedData_v4 is not supported by this account.'), { code: -32601 });
      log.signs++; return cast('wallet', 'sign', '--private-key', key, '--data', params[1]);
    }
    if (method === 'eth_sendTransaction') {
      if (refuseSends) throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
      log.sends.push(params[0]);
      return rpcA('eth_sendTransaction', [{ ...params[0], gas: '0x3d0900' }]);
    }
    throw new Error(`the stub wallet does not do ${method}`);
  });
  await ctx.addInitScript(() => { window.__h = {}; window.ethereum = { isStub: true, request: ({ method, params }) => window.__wallet(method, params), on(ev, fn) { window.__h[ev] = fn; }, removeListener() {} }; });
  return log;
}
async function fundedWallet(eth, tac) {
  const j = JSON.parse(cast('wallet', 'new', '--json'))[0], who = j.address;
  await rpcA('anvil_setBalance', [who, '0x' + eth.toString(16)]);
  if (tac) {
    const slot = cast('keccak', '0x' + who.slice(2).toLowerCase() + '0000000000000000' + '87a211a2');     // Solady's balance slot
    await rpcA('anvil_setStorageAt', [TACADDR, slot, '0x' + tac.toString(16).padStart(64, '0')]);
  }
  await rpcA('anvil_impersonateAccount', [who]);
  return { account: who, key: j.private_key };
}

async function openPage(viewport, wallet = null, hash = '', path = '/trade/', { hedge = '0', hangFirst = false } = {}) {
  const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {});
  const ctx = await browser.newContext({ viewport, colorScheme: 'light' });
  const walletLog = wallet ? await stubWallet(ctx, wallet) : null;
  const seen = { rpc: [], api: [], apiT: [] };
  await ctx.addInitScript((h) => { try { localStorage.setItem('tacit-trade-hedge-ms', h); } catch { /* storage is a convenience */ } }, hedge);   // a cold fork is slow for every node: a hedge would only multiply its load
  for (const h of RPC_HOSTS) await ctx.route(`https://${h}/**`, async (route) => {
    if (hangFirst && h === RPC_HOSTS[0]) return new Promise(() => {});                 // a node that never answers
    try { const j = JSON.parse(route.request().postData() || '{}'); seen.rpc.push({ method: j.method, to: String(j.params?.[0]?.to || '').toLowerCase(), data: String(j.params?.[0]?.data || '') }); } catch { /* not JSON */ }
    try {
      const r = await fetch(ANVIL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: route.request().postData() });
      await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: await r.text() });
    } catch (e) { await route.fulfill({ status: 502, headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ error: e.message }) }).catch(() => {}); }
  });
  await ctx.route(/^https:\/\/api\.tacit\.finance\/assets\//, (route) => {
    seen.api.push(new URL(route.request().url()).pathname.replace(/^\/assets\/[0-9a-f]{64}/, '')); seen.apiT.push(Date.now());
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(apiBody(route.request().url())) });
  });
  // The points program's terms, stubbed so a pass shows they are read: ETH swapped into TAC pays 1,000 points an ETH.
  await ctx.route(/^https:\/\/api\.tacit\.finance\/leaderboard/, (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
    body: JSON.stringify({ day: 1, programDay: 1, programDays: 90, program: { startDay: 1, days: 90, dayBudgetWei: '1111111111111111111111', rates: { zswapeth: 1000 }, weights: [{ fromDay: 1, weights: {} }] }, totalPoints: 0, dayBudgetWei: '1111111111111111111111', taking: 0, rows: [] }) }));
  const page = await ctx.newPage(), errors = [], blocked = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  page.on('console', (m) => { if (m.type() === 'error') { const t = m.text(); (/Content Security Policy|Refused to/i.test(t) ? blocked : errors).push(t); } });
  if (walletLog) await page.clock.install();                                   // the wallet pages' timers can be moved on by a test
  await page.goto(`http://127.0.0.1:${WEB}${path}${hash}`);
  return { browser, page, errors, blocked, walletLog, seen };
}


const E18 = 10n ** 18n, SWAPBOARD = '0x000000dA7bb4B2A9E3e80e9A4D4157E26CA6189b';
const orderRows = async () => { const { readTacOrders } = await import('../dapp/evm-limit-orders.js'); return (await readTacOrders({ ethCall: (to, data) => rpcA('eth_call', [{ to, data }, 'latest']) })).rows; };
await readBook({ ethCall: (to, data, block = 'latest') => rpcA('eth_call', [{ to, data }, block]), base: TACADDR, now: Math.floor(Date.now() / 1000) }).catch(() => null);
const w = await fundedWallet(10n * E18, 50_000n * E18);
let r;
try {
  r = await openPage({ width: 1280, height: 900 }, w, '', '/trade/tac/');
  const p = r.page;
  await p.evaluate(() => { try { localStorage.removeItem('tacit-trade-type'); } catch {} });
  await until(p, () => !!document.querySelector('#px-usd')?.textContent && /\$/.test(document.querySelector('#px-usd').textContent), null, 240000);
  await p.click('#go'); await until(p, () => /Balance/.test(document.querySelector('#in-bal')?.textContent || ''), null, 60000);
  ok(await p.$eval('#tk-type', (e) => !!e), 'the ticket has a Market | Limit switch');
  // limit tab
  await p.click('#tk-type [data-type="limit"]');
  ok(await p.$eval('.p-ticket', (e) => e.classList.contains('on-lim')) && await p.$eval('#limit', (e) => !e.hidden), 'Limit shows the price field');
  ok(await p.$eval('#route', (e) => getComputedStyle(e).display === 'none'), 'and puts away the market route');
  await until(p, () => /^0\.\d+/.test(document.querySelector('#lim-px')?.value || ''), null, 120000);
  const mkt = Number(await p.inputValue('#lim-px'));
  ok(mkt > 0, `the price starts at the market (${mkt} ETH per TAC)`);
  ok(/Enter an amount/.test(await text(p, '#go')), 'with no amount the button asks for one');
  // limit sell 1000 TAC at +10%
  await p.click('#side-seg [data-side="sell"]');
  await p.fill('#amt', '1000'); await until(p, () => /Place limit sell/.test(document.querySelector('#go')?.textContent || ''), null, 30000);
  await p.click('#lim-chips [data-p]:nth-child(4)');                       // +10% of the market
  const sellPx = Number(await p.inputValue('#lim-px'));
  ok(sellPx > mkt * 1.05, `a chip moves the price (${sellPx})`);
  ok(/once filled/.test(await text(p, '#lim-sum')) && /better/.test(await text(p, '#lim-sum')), 'the terms say what you get and that the price beats the market');
  w.log = r.walletLog;
  if (SHOTS) await p.screenshot({ path: SHOTS + '/limit-ticket.png', fullPage: false });
  await p.click('#go');
  await until(p, () => /Limit order placed/.test(document.querySelector('#status')?.textContent || ''), null, 120000);
  const sends = r.walletLog.sends;
  ok(sends.length === 2 && sends[0].to.toLowerCase() === TACADDR.toLowerCase() && sends[0].data.startsWith('0x095ea7b3'), 'the TAC is approved to the router first');
  ok(sends[1].to.toLowerCase() === ROUTER.toLowerCase() && sends[1].data.startsWith('0xac9650d8') && !sends[1].value, 'then one router call carries the order, no ETH with it');
  let mine = (await orderRows()).filter((o) => o.maker.toLowerCase() === w.account.toLowerCase());
  ok(mine.length === 1 && mine[0].kind === 'sell' && mine[0].tac === 1000n * E18 && mine[0].partial, 'the order is on the Swapboard with the typed amount, partial fills on');
  ok(Math.abs(Number(mine[0].priceE18) / 1e18 - sellPx) / sellPx < 1e-6, 'at the typed price');
  ok(await tacBal(w.account) === 49_000n * E18, 'its TAC is held by the board');
  // yours
  await p.click('#status [data-lim-yours]');
  await until(p, () => /Selling/.test(document.querySelector('#ladders')?.textContent || '') && !!document.querySelector('[data-lim-cancel]'), null, 60000);
  if (SHOTS) { await p.locator('#ladders').scrollIntoViewIfNeeded(); await p.screenshot({ path: SHOTS + '/limit-yours.png' }); }
  ok(/Limit orders/.test(await text(p, '#ladders')) && /not filled yet/.test(await text(p, '#ladders')), 'Yours lists it, with its fill state and a Cancel');
  await p.click('[data-lim-cancel]');
  await until(p, () => /Order cancelled/.test(document.querySelector('#status')?.textContent || ''), null, 120000);
  ok(await tacBal(w.account) === 50_000n * E18 && !(await orderRows()).some((o) => o.maker.toLowerCase() === w.account.toLowerCase()), 'cancelling returns the TAC and the order is gone');
  await until(p, () => /Cancelled by you/.test(document.querySelector('#ladders')?.textContent || ''), null, 60000);
  ok(true, 'Yours then shows it as cancelled by you');
  // limit buy with ETH
  await p.click('#side-seg [data-side="buy"]');
  await p.fill('#amt', '0.5'); await until(p, () => /Place limit buy/.test(document.querySelector('#go')?.textContent || ''), null, 30000);
  await p.fill('#lim-px', String((mkt * 0.8).toFixed(12)));
  const n0 = r.walletLog.sends.length, eth0 = await ethBal(w.account);
  await p.click('#go');
  await until(p, () => /Limit order placed/.test(document.querySelector('#status')?.textContent || ''), null, 120000);
  const bs = r.walletLog.sends.slice(n0);
  ok(bs.length === 1 && bs[0].to.toLowerCase() === ROUTER.toLowerCase() && BigInt(bs[0].value) === E18 / 2n && bs[0].data.startsWith('0x5f3bd1c8'), 'a buy needs no allowance: one router call with the ETH as its value');
  const buy = (await orderRows()).find((o) => o.maker.toLowerCase() === w.account.toLowerCase());
  ok(buy && buy.kind === 'buy' && buy.eth === E18 / 2n, 'the ETH is escrowed as a bid for TAC');
  await p.click('#status [data-lim-yours]');
  await until(p, () => !!document.querySelector('[data-lim-cancel]') && /Bid/.test(document.querySelector('#ladders')?.textContent || ''), null, 60000);
  await p.click('[data-lim-cancel]');
  await until(p, () => /Order cancelled/.test(document.querySelector('#status')?.textContent || ''), null, 120000);
  const last = r.walletLog.sends.at(-1);
  ok(last.to.toLowerCase() === SWAPBOARD.toLowerCase() && last.data.startsWith('0x21dd76f9'), 'cancelling an ETH bid unwraps, so the ETH comes back as ETH');
  ok(await ethBal(w.account) > eth0 - E18 / 100n, 'the ETH is back (all but the network fees)');
  // TAC per ETH: the same price turned over
  await p.click('#side-seg [data-side="sell"]');
  await p.fill('#amt', '1000');
  await p.fill('#lim-px', String(mkt.toFixed(12)));
  await p.click('#lim-unit [data-unit="tac"]');
  const flipped = Number(await p.inputValue('#lim-px'));
  ok(Math.abs(flipped - 1 / mkt) / (1 / mkt) < 2e-3, `switching to TAC per ETH turns the price over (${mkt} ETH per TAC -> ${flipped} TAC per ETH)`);
  ok(/TAC per ETH/.test(await text(p, '#lim-ulbl')) && /Market ≈ [\d.,]+ TAC per ETH/.test(await text(p, '#lim-hint')), 'the unit label and the market hint follow it');
  ok((await p.$$eval('#lim-chips button', (bs) => bs.map((b) => b.textContent))).join() === 'Market,+1%,+5%,+10%', 'the chips still mean better for you on a sell');
  const better = (1 / (mkt * 1.05)).toPrecision(5);                               // 5% above market in ETH per TAC, typed as TAC per ETH
  await p.fill('#lim-px', better);
  await until(p, () => /Place limit sell/.test(document.querySelector('#go')?.textContent || ''), null, 30000);
  ok(/better/.test(await text(p, '#lim-sum')) && /\d+\.?\d* ETH/.test(await text(p, '#lim-sum')), 'a price typed that way is read as the same order (better than market, paid in ETH)');
  await p.click('#go');
  await until(p, () => /Limit order placed/.test(document.querySelector('#status')?.textContent || ''), null, 120000);
  const placed = (await orderRows()).find((o) => o.maker.toLowerCase() === w.account.toLowerCase());
  ok(placed && Math.abs(Number(placed.priceE18) / 1e18 - 1 / Number(better)) / (1 / Number(better)) < 1e-6, `on the Swapboard it is the same price, in ETH per TAC (${placed && Number(placed.priceE18) / 1e18})`);
  await p.click('#lim-unit [data-unit="eth"]');
  ok(Math.abs(Number(await p.inputValue('#lim-px')) - 1 / Number(better)) / (1 / Number(better)) < 2e-3, 'and switching back gives the ETH price again');
  ok(await p.evaluate(() => JSON.parse(localStorage.getItem('tacit-trade-limit-pref-v1')).unit) === 'eth', 'the unit is remembered');
  await p.click('#status [data-lim-yours]');
  await until(p, () => !!document.querySelector('[data-lim-cancel]'), null, 60000);
  ok(/ETH per TAC/.test(await text(p, '#ladders')) && !/TAC per ETH/.test(await text(p, '#ladders')), 'Yours reads its prices in ETH per TAC while the toggle is on ETH');
  await p.click('#lim-unit [data-unit="tac"]');
  ok(/TAC per ETH/.test(await text(p, '#ladders')) && !/ETH per TAC/.test(await text(p, '#ladders')), 'and in TAC per ETH once the toggle is turned');
  await p.click('#lim-unit [data-unit="eth"]');
  await p.click('[data-lim-cancel]');
  await until(p, () => /Order cancelled/.test(document.querySelector('#status')?.textContent || ''), null, 120000);
  // a worse-than-market price must be acknowledged
  await p.click('#side-seg [data-side="sell"]');
  await p.fill('#amt', '1000'); await p.fill('#lim-px', String((mkt * 0.8).toFixed(12)));
  await until(p, () => /Confirm the price above/.test(document.querySelector('#go')?.textContent || ''), null, 30000);
  ok(true, 'a sell priced under the market asks to be confirmed');
  await p.check('#lim-ack');
  ok(/Place limit sell/.test(await text(p, '#go')), 'and places after the tick');
  const real = r.errors.filter((e) => !/blocked by CORS policy|^Failed to load resource: net::ERR_FAILED$/.test(e));          // the live API refuses a 127.0.0.1 origin; nothing here depends on it
  ok(real.length === 0 && r.blocked.length === 0, `no page errors or CSP blocks ${JSON.stringify([...real, ...r.blocked]).slice(0, 300)}`);
} catch (e) {
  fails++; console.log('FAIL   ' + (e && e.stack || e));
  if (r?.page) { console.log(await r.page.evaluate(() => document.querySelector('#status')?.textContent + ' | ' + document.querySelector('#go')?.textContent).catch(() => '')); if (SHOTS) await r.page.screenshot({ path: SHOTS + '/limit-fail.png', fullPage: true }).catch(() => {}); }
} finally { await r?.browser.close(); done(); }
console.log(`${n} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
