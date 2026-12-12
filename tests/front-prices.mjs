#!/usr/bin/env node
// The front page's price line (#pxs, dapp/px-strip.js): BTC with the Bitcoin mark, ETH with tETH's mark linking to the tETH page, and TAC
// linking to its trade page, in dollars, from one batched read of the chain (an anvil fork of mainnet here).
//
//   FORK=https://ethereum-rpc.publicnode.com PLAYWRIGHT=/Users/z/zFi/node_modules/playwright-core node tests/front-prices.mjs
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



let r;
try {
  r = await openPage({ width: 1280, height: 900 }, null, '', '/');
  const p = r.page;
  await until(p, () => document.querySelector('#pxs')?.classList.contains('on'), null, 240000);
  const items = await p.$$eval('#pxs a.px', (as) => as.map((a) => ({ href: a.getAttribute('href'), name: a.querySelector('b')?.textContent, use: a.querySelector('use')?.getAttribute('href'), val: a.querySelector('.num')?.textContent })));
  ok(items.map((x) => x.name).join() === 'BTC,ETH,TAC', `the line names BTC, ETH and TAC in that order (${items.map((x) => x.name).join()})`);
  ok(items.map((x) => x.use).join() === '#tk-btc,#tk-teth,#tk-tac', 'with the Bitcoin mark, tETH\'s mark and TAC\'s');
  ok(items.map((x) => x.href).join() === '/cbtc/,/teth/,/trade/tac/', `linking to the bitcoin page, the tETH page and the TAC trade page (${items.map((x) => x.href).join()})`);
  const num = (t) => Number(String(t).replace(/[$,]/g, ''));
  ok(num(items[0].val) > 10_000 && num(items[1].val) > 500 && num(items[2].val) > 0 && num(items[2].val) < 100, `each has a dollar price (${items.map((x) => x.val).join(' · ')})`);
  ok(await p.$eval('#pxs', (e) => getComputedStyle(e).display === 'flex' && e.getBoundingClientRect().height > 10), 'the line is on screen');
  const hist = {}; for (const x of r.seen.rpc) { const k = `${x.method}${x.to === '0xca11bde05977b3631167028862be2a173976ca11' ? ':multicall' : ''}`; hist[k] = (hist[k] || 0) + 1; }
  console.log('     requests on load:', JSON.stringify(hist));
  ok((hist['eth_call:multicall'] || 0) >= 1, 'its prices come from batched multicalls');
  if (SHOTS) { await p.locator('#pxs').scrollIntoViewIfNeeded(); await p.screenshot({ path: SHOTS + '/front-prices.png' }); }
  const real = r.errors.filter((e) => !/blocked by CORS policy|^Failed to load resource/.test(e));
  ok(real.length === 0 && r.blocked.length === 0, `no page errors or CSP blocks ${JSON.stringify([...real, ...r.blocked]).slice(0, 300)}`);
} catch (e) {
  fails++; console.log('FAIL   ' + (e && e.stack || e));
} finally { await r?.browser.close(); done(); }
console.log(`${n} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
