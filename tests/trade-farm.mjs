#!/usr/bin/env node
// The farm form on both pages that carry it (/farm/ and /trade/tac/), in a real browser, against the live contracts on a local mainnet fork: ETH and TAC together, ETH alone,
// a withdrawal of half and then of the rest, and the way out of the old staking farm. Every chain read and send goes to the fork, and the points service is stubbed.
//   PLAYWRIGHT=/path/to/playwright-core node tests/trade-farm.mjs        (PAGES=/farm/ for one page, FORK_RPC for another mainnet node; needs anvil and cast)
import { createRequire } from 'node:module';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { ownRoad } from './direct-route.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname, WEB = 25000 + Math.floor(Math.random() * 1000), ANVIL = 8800 + Math.floor(Math.random() * 90);
const FORK = process.env.FORK_RPC || 'https://ethereum-rpc.publicnode.com';
const POOL = '0x0155358241411dB868BA714aE7c83A27087e3D6E', FARM = '0x0000003bF4BA0B21f5e0d35119b337F4d4CF82E0', TAC = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  let f = join(DAPP, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' }); res.end(readFileSync(f));
}).listen(WEB);
const anvil = spawn('anvil', ['--fork-url', FORK, '--port', String(ANVIL), '--silent'], { stdio: 'ignore' });
process.on('exit', () => anvil.kill('SIGKILL'));
const rpc = (method, params = []) => fetch(`http://127.0.0.1:${ANVIL}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then((r) => r.json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const word = (v) => BigInt(v).toString(16).padStart(64, '0'), pad = (a) => a.slice(2).toLowerCase().padStart(64, '0');
const call = async (to, data) => (await rpc('eth_call', [{ to, data }, 'latest'])).result;
const num = (v) => (Number(v) / 1e18).toFixed(4);
// a send is mined by hand when the forked node leaves it waiting
const sendMined = async (tx) => {
  const r = await rpc('eth_sendTransaction', [{ ...tx, gas: '0x3d0900' }]);
  if (r.error) return r;
  for (let i = 0; i < 40; i++) { if ((await rpc('eth_getTransactionReceipt', [r.result])).result) break; await sleep(500); if (i % 4 === 3) await rpc('evm_mine'); }
  return r;
};

async function runPage(browser, path) {
  console.log(`\n${path}`);
  const who = '0x' + randomBytes(20).toString('hex');
  const shares = async () => BigInt(await call(POOL, '0x70a08231' + pad(who))), staked = async () => BigInt(await call(FARM, '0x98807d84' + pad(who)));
  const tac = async () => BigInt(await call(TAC, '0x70a08231' + pad(who))), eth = async () => BigInt((await rpc('eth_getBalance', [who, 'latest'])).result);
  await rpc('anvil_setBalance', [who, '0x' + (20n * 10n ** 18n).toString(16)]);
  const slot = execFileSync('cast', ['keccak', '0x' + who.slice(2) + '0000000000000000' + '87a211a2'], { encoding: 'utf8' }).trim();       // the token's balance slot (Solady)
  await rpc('anvil_setStorageAt', [TAC, slot, '0x' + word(60000n * 10n ** 18n)]);
  await rpc('anvil_impersonateAccount', [who]);
  // an old stake, as a wallet of season one still has it
  const t = Number(BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).result.timestamp));
  const z = await sendMined({ from: who, to: FARM, value: '0x' + (3n * 10n ** 17n).toString(16), data: '0x8703a0d8' + word(0) + word(0) + word(t + 3600) });
  const old0 = await staked();
  ok(!z.error && old0 > 0n && (await tac()) - 60000n * 10n ** 18n < 10n ** 15n && (await tac()) >= 60000n * 10n ** 18n, `set up: a wallet with ${num(await tac())} TAC and ${num(old0)} shares still in the old farm`);

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }), sent = [];
  let inflight = 0, lastAt = Date.now();
  const end = Math.floor(Date.now() / 1000) + 80 * 86400, cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  await ctx.route(/^https:\/\//, async (route) => {
    const q = route.request(), u = new URL(q.url());
    if (q.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    let b = null; try { b = JSON.parse(q.postData() || 'null'); } catch {}
    if (b && (Array.isArray(b) ? b[0]?.method : b.method)) {
      const one = async (x) => ({ ...(await rpc(x.method, x.params)), id: x.id });
      inflight++;
      try { const body = JSON.stringify(Array.isArray(b) ? await Promise.all(b.map(one)) : await one(b)); await route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body }); } catch {} finally { inflight--; lastAt = Date.now(); }
      return;
    }
    if (u.hostname === 'tacit-points-s2.onrender.com') return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ enabled: true, endSec: end, terms: { dailyWei: '1000000000000000000000', maxAprBps: 20000 } }) }).catch(() => {});
    if (u.hostname === 'api.tacit.finance' && u.pathname === '/s2/lp') return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: '{"mine":null}' }).catch(() => {});      // (by the private route: ownRoad)
    return route.fulfill({ status: 503, body: '{}', headers: cors }).catch(() => {});
  });
  await ownRoad(ctx);
  await ctx.exposeFunction('__forkWallet', async (method, params) => {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [who];
    if (method === 'eth_chainId') return '0x1';
    if (method === 'wallet_switchEthereumChain') return null;
    if (method === 'eth_sendTransaction') { const r = await sendMined({ ...params[0], from: who }); if (r.error) return { __error: r.error }; sent.push(params[0]); return r.result; }
    return { __error: { code: -32601, message: `no ${method}` } };
  });
  await ctx.addInitScript(() => {
    const provider = { isStub: true, on() {}, removeListener() {}, async request({ method, params }) { const r = await window.__forkWallet(method, params); if (r && r.__error) throw Object.assign(new Error(r.__error.message), { code: r.__error.code }); return r; } };
    const announce = () => dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info: { uuid: 'fork-wallet', name: 'Fork wallet', rdns: 'test.fork', icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>' }, provider }) }));
    addEventListener('eip6963:requestProvider', announce); announce();
  });
  const page = await ctx.newPage(), errors = [], refused = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  page.on('console', (m) => { if (m.type() === 'error' && /Content Security Policy|Refused to/i.test(m.text())) refused.push(m.text().slice(0, 160)); });
  const until = (f, arg, ms = 240000) => page.waitForFunction(f, arg, { timeout: ms }).then(() => true, () => false);
  const txt = async (s) => (await page.textContent(s).catch(() => '') || '').replace(/\s+/g, ' ').trim();
  const sels = () => sent.map((x) => x.data.slice(0, 10)).join(', ');
  const done = (re) => until((r) => new RegExp(r).test(document.querySelector('#fm-status')?.textContent || '') || !!document.querySelector('#fm-status .err'), re);
  const posDone = (re) => until((r) => new RegExp(r).test(document.querySelector('#fm-pos-status')?.textContent || '') || !!document.querySelector('#fm-pos-status .err'), re);

  await page.goto(`http://127.0.0.1:${WEB}${path}`, { waitUntil: 'load' });
  await page.evaluate(() => document.querySelector('#fm-go')?.scrollIntoView({ block: 'center' }));
  await page.click('#wallet-chip');
  await page.waitForFunction(() => document.querySelector('#wallet-dot')?.classList.contains('on') || !!document.querySelector('.bsheet .picker .way'), null, { timeout: 30000 });
  const row = page.locator('.bsheet .picker .way', { hasText: 'Fork wallet' });
  if (await row.count()) await row.first().click();
  ok(await until(() => document.querySelector('#wallet-dot')?.classList.contains('on') && !document.querySelector('.bsheet'), null, 30000), 'the wallet connects');
  await page.evaluate(() => document.querySelector('#fm-go')?.scrollIntoView({ block: 'center' }));
  ok(await until(() => /Still staked/.test(document.querySelector('#fm-pos')?.textContent || '') && /Balance/.test(document.querySelector('#fm-tmax')?.textContent || '')), `what is left in the old farm is shown, and both balances (${(await txt('#fm-pos')).slice(0, 110)})`);

  // the page's first reads go out to the fork's upstream, and a block mined meanwhile waits behind them: start once they are in
  for (const from = Date.now(); (inflight > 0 || Date.now() - lastAt < 3000) && Date.now() - from < 200000;) await sleep(250);
  // what the page says, for a check that fails
  const why = async (s) => { const e = await txt(s); return e ? ` [the page says: ${e.slice(0, 200)}]` : ''; };

  // ETH and TAC together
  await page.fill('#fm-amt', '0.5');
  ok(await until(() => /Goes in\s*[\d.]+ ETH \+/.test(document.querySelector('#fm-rcpt')?.textContent || '') && !document.querySelector('#fm-go').disabled), `both sides are quoted: ${(await txt('#fm-rcpt')).slice(0, 110)}`);
  const e0 = await eth(), t0 = await tac();
  await page.click('#fm-go'); await done('Added\\.');
  const s1 = await shares(), e1 = await eth(), t1 = await tac();
  ok(/^Added\. The shares are in your wallet/.test(await txt('#fm-status')) && s1 > 0n && sels() === '0x095ea7b3, 0xcc0025e4', `ETH and TAC go in: ${num(s1)} shares in the wallet, after an approval and the add (${sels()})${await why('#fm-status')}`);
  ok(e0 - e1 <= 5n * 10n ** 17n + 10n ** 15n && e0 - e1 > 48n * 10n ** 16n && t0 - t1 > 0n, `it cost ${num(e0 - e1)} ETH with the fees, and ${num(t0 - t1)} TAC`);
  ok((await staked()) === old0, 'the old stake was not touched');

  // ETH alone
  sent.length = 0;
  await until(() => !document.querySelector('#fm-go').hasAttribute('aria-busy') && !document.querySelector('#fm-amt').disabled);
  await page.click('#fm-mode [data-fm="eth"]'); await page.fill('#fm-amt', '0.25');
  ok(await until(() => /about half bought into TAC/.test(document.querySelector('#fm-rcpt')?.textContent || '') && !document.querySelector('#fm-go').disabled), 'ETH alone is quoted');
  await page.click('#fm-go'); await done('Added\\.');
  const s2 = await shares();
  ok(/^Added\. The shares are in your wallet/.test(await txt('#fm-status')) && s2 > s1 && (await staked()) === old0 && sels() === '0x8703a0d8, 0x2e1a7d4d', `ETH alone goes in: ${num(s2 - s1)} more shares in the wallet, the old stake left as it was (${sels()})${await why('#fm-status')}`);

  // half out, then the rest
  sent.length = 0;
  await until(() => /Your liquidity/.test(document.querySelector('#fm-pos')?.textContent || ''));
  await page.evaluate(() => document.querySelector('#fm-wd summary')?.scrollIntoView({ block: 'center' }));
  await page.click('#fm-wd summary'); await page.click('#fm-pct [data-pct="50"]');
  ok(await until(() => /Withdraw 50%/.test(document.querySelector('#fm-exit')?.textContent || '') && !document.querySelector('#fm-exit').disabled), `half is quoted: ${await txt('#fm-out-rcpt')}`);
  const e2 = await eth(), t2 = await tac();
  await page.click('#fm-exit'); await posDone('Withdrawn\\.');
  const s3 = await shares(), e3 = await eth(), t3 = await tac();
  ok(/^Withdrawn\./.test(await txt('#fm-pos-status')) && s3 === s2 - s2 / 2n && e3 > e2 && t3 > t2 && sels() === '0xe39b0eb5', `half comes out: ${num(e3 - e2)} ETH and ${num(t3 - t2)} TAC back, ${num(s3)} shares left`);
  sent.length = 0;
  await page.click('#fm-pct [data-pct="100"]');
  await until(() => /Withdraw all/.test(document.querySelector('#fm-exit')?.textContent || '') && !document.querySelector('#fm-exit').disabled);
  await page.click('#fm-exit'); await posDone('Withdrawn\\.');
  for (let i = 0; i < 40 && (await shares()) > 0n; i++) await sleep(250);
  const e4 = await eth(), t4 = await tac();
  ok((await shares()) === 0n && e4 > e3 && t4 > t3, `the rest comes out: ${num(e4 - e3)} ETH and ${num(t4 - t3)} TAC, no shares left`);

  // the old farm
  sent.length = 0;
  await until(() => !!document.querySelector('#fm-oldexit') && !document.querySelector('#fm-oldexit').disabled);
  await page.click('#fm-oldexit'); await posDone('Withdrawn\\.');
  for (let i = 0; i < 40 && (await staked()) > 0n; i++) await sleep(250);
  const e5 = await eth(), t5 = await tac();
  ok((await staked()) === 0n && e5 > e4 && t5 > t4 && sels() === '0xbccbe38a', `the old stake comes out as ${num(e5 - e4)} ETH and ${num(t5 - t4)} TAC`);
  ok(!errors.length && !refused.length, `no page errors, nothing refused${errors.length || refused.length ? ': ' + [...errors, ...refused].slice(0, 3).join(' | ') : ''}`);
  await ctx.close();
}

try {
  for (let i = 0; i < 60; i++) { try { if ((await rpc('eth_blockNumber')).result) break; } catch {} await sleep(500); }
  const browser = await chromium.launch();
  for (const p of (process.env.PAGES || '/farm/ /trade/tac/').split(' ')) await runPage(browser, p).catch((e) => ok(false, `${p} stopped: ${String(e.message || e).split('\n')[0]}`));
  await browser.close();
} finally { anvil.kill('SIGKILL'); server.close(); }
console.log(`\n${n} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
