// The front page's Earn card, ETH only, through the real page, against the live contracts on a local mainnet fork: the real zapETH and withdraw calls
// the page builds, from a funded wallet, then the shares are checked in the wallet. Needs anvil (FORK_RPC = a mainnet RPC) and the dapp's page deps.
//   FORK_RPC=https://ethereum-rpc.publicnode.com PLAYWRIGHT=/path/to/playwright-core node tests/front-earn-fork.mjs
import { createRequire } from 'node:module';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { openCard } from './open-card.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname, WEB = 25000 + Math.floor(Math.random() * 1000), ANVIL = 8700 + Math.floor(Math.random() * 90);
const FORK = process.env.FORK_RPC || 'https://ethereum-rpc.publicnode.com', USER = '0x2222222222222222222222222222222222222222';
const POOL = '0x0155358241411dB868BA714aE7c83A27087e3D6E', FARM = '0x0000003bF4BA0B21f5e0d35119b337F4d4CF82E0';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  let f = join(DAPP, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' }); res.end(readFileSync(f));
}).listen(WEB);
const anvil = spawn('anvil', ['--fork-url', FORK, '--port', String(ANVIL), '--silent'], { stdio: 'ignore' });
const rpc = (method, params = []) => fetch(`http://127.0.0.1:${ANVIL}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then((r) => r.json());
let n = 0, fails = 0, inflight = 0, lastAt = Date.now();
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const call = async (to, data) => (await rpc('eth_call', [{ to, data }, 'latest'])).result;
try {
  for (let i = 0; i < 40; i++) { try { if ((await rpc('eth_blockNumber')).result) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
  await rpc('anvil_setBalance', [USER, '0x' + (10n * 10n ** 18n).toString(16)]);
  await rpc('anvil_impersonateAccount', [USER]);
  const sharesOf = async () => BigInt(await call(POOL, '0x70a08231' + USER.slice(2).padStart(64, '0')));
  const stakedOf = async () => BigInt(await call(FARM, '0x98807d84' + USER.slice(2).padStart(64, '0')));
  const browser = await chromium.launch(), ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  // every chain read and write goes to the fork; the points service is the only thing stubbed
  for (const h of ['ethereum-rpc.publicnode.com', 'mainnet.rpc.buidlguidl.com', 'tacit-node-gw.onrender.com', 'eth.drpc.org', '1rpc.io', 'mainnet.gateway.tenderly.co', 'rpc.mevblocker.io', 'eth-mainnet.nodereal.io', '1.rpc.thirdweb.com', 'cloudflare-eth.com', 'eth.llamarpc.com']) {
    await ctx.route(`https://${h}/**`, async (route) => {
      const body = JSON.parse(route.request().postData() || '{}');
      const one = async (b) => { const r = await rpc(b.method, b.params); return { ...r, id: b.id }; };
      inflight++; let out; try { out = Array.isArray(body) ? await Promise.all(body.map(one)) : await one(body); } finally { inflight--; lastAt = Date.now(); }
      route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(out) });
    });
  }
  const end = Math.floor(Date.now() / 1000) + 80 * 86400;
  await ctx.route('https://tacit-points-s2.onrender.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(new URL(route.request().url()).searchParams.get('address') ? { mine: null } : { enabled: true, endSec: end, terms: { dailyWei: String(250n * 10n ** 18n), capWeiPerUsdDay: String(5n * 10n ** 18n) }, pools: [] }) }));
  await ctx.route(/tacit-points\.onrender\.com|api\.tacit\.finance|ipfs\.filebase\.io/, (route) => route.fulfill({ status: 503, body: '{}', headers: { 'access-control-allow-origin': '*' } }));
  const sent = [];
  // (the page's first reads go out to the fork's upstream, and a block mined meanwhile waits behind them)
  const quiet = async () => { for (const from = Date.now(); (inflight > 0 || Date.now() - lastAt < 3000) && Date.now() - from < 200000;) await new Promise((r) => setTimeout(r, 250)); };
  await ctx.exposeFunction('__forkWallet', async (method, params) => {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [USER];
    if (method === 'eth_chainId') return '0x1';
    if (method === 'wallet_switchEthereumChain') return null;
    if (method === 'eth_sendTransaction') { const r = await rpc('eth_sendTransaction', [{ ...params[0], from: USER }]); if (r.error) return { __error: r.error }; sent.push(params[0]); return r.result; }
    return { __error: { code: -32601, message: `no ${method}` } };
  });
  await ctx.addInitScript(() => {
    const provider = { isStub: true, on() {}, removeListener() {}, async request({ method, params }) { const r = await window.__forkWallet(method, params); if (r && r.__error) throw Object.assign(new Error(r.__error.message), { code: r.__error.code }); return r; } };
    const announce = () => dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info: { uuid: 'fork-wallet', name: 'Fork wallet', rdns: 'test.fork', icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>' }, provider }) }));
    addEventListener('eip6963:requestProvider', announce); announce();
  });
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  await openCard(page); await page.goto(`http://127.0.0.1:${WEB}/`, { waitUntil: 'load' });
  await page.waitForTimeout(2500);
  await page.click('#hx-tab-earn'); await page.waitForTimeout(1500);
  const ethBefore0 = BigInt((await rpc('eth_getBalance', [USER, 'latest'])).result);
  await page.waitForSelector('#hx [data-hxr]', { timeout: 30000 });
  const rows = await page.evaluate(() => [...document.querySelectorAll('#hx [data-hxr]')].map((r) => r.textContent.replace(/\s+/g, ' ').trim()));
  ok(rows.length === 1 && /Precision pool/.test(rows[0]), `the Earn card offers one farm, the Precision pool (${JSON.stringify(rows)})`);
  ok(!(await page.locator('#hx .chg').count()) && !(await page.locator('#hx-lpl').count()), 'no "Change" list and no private LP link');
  await page.fill('#hx-amt', '0.25');
  await page.click('#hx-go');
  await page.waitForFunction(() => !/^Connect/.test(document.querySelector('#hx-go')?.textContent.trim() || 'Connect') && !document.querySelector('dialog[open]'), null, { timeout: 15000 });      // the one wallet here is asked at once
  ok(await page.waitForFunction(() => /Precision pool[\s\S]*\d+(\.\d+)?%/.test(document.querySelector('#hx [data-hxr]')?.innerText || ''), null, { timeout: 30000 }).then(() => true, () => false), 'the farm row shows its APR (season 2 points rate), not 0.0%');
  await quiet();
  await page.click('#hx-go');
  ok(await page.waitForFunction(() => /The shares are in your wallet|not in your wallet yet|were not found|would fail/.test(document.querySelector('#hx')?.innerText || ''), null, { timeout: 240000 }).then(() => true, () => false), 'it finishes');
  const sh = await sharesOf(), st = await stakedOf(), ethAfter = BigInt((await rpc('eth_getBalance', [USER, 'latest'])).result);
  ok(sent.length === 2 && sent[0].data.startsWith('0x8703a0d8') && sent[1].data.startsWith('0x2e1a7d4d'), `two live transactions: zapETH then unstake (${sent.map((x) => x.data.slice(0, 10)).join(', ')})`);
  ok(sh > 0n && st === 0n, `the shares are in the wallet (${Number(sh) / 1e18}) and none is left staked (${st})`);
  ok(ethBefore0 - ethAfter >= 250000000000000000n && ethBefore0 - ethAfter < 251000000000000000n, `the wallet spent the 0.25 ETH and only gas besides (${Number(ethBefore0 - ethAfter) / 1e18} ETH)`);
  ok(!errors.length, `no page errors${errors.length ? ': ' + errors.slice(0, 2).join(' | ') : ''}`);
  await browser.close();
  console.log(`${n} passed, ${fails} failed`); process.exitCode = fails ? 1 : 0;
} finally { anvil.kill(); server.close(); }
