#!/usr/bin/env node
// dapp/rewards/: a result that shows TAC claimed carries no loan box and loads no quote module from the vault page. Ethereum is an anvil fork of mainnet
// (the airdrop and its distributor are the chain's own); the points service is stubbed. An address on the airdrop list is looked up (nothing claimed), its airdrop
// is claimed through the page with a stub wallet, and the same address is looked up again in a fresh page at phone width: each time the result is the rows and
// the line under the bar, with no Borrow link in it, and nothing is logged or blocked.
//
//   PLAYWRIGHT=/Users/z/zFi/node_modules/playwright-core node tests/rewards-claim.mjs        (SHOTS=dir saves screenshots, FORK=url picks the upstream node)
// The listed account has claimed on the chain and the airdrop's window has closed, so the claim itself runs on a fork from before it: FORK_BLOCK=26388250 is the block
// before that account's claim (on a later fork the run checks the lookup alone).
import { createRequire } from 'node:module';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname, FORK = process.env.FORK || 'https://mainnet.gateway.tenderly.co', SHOTS = process.env.SHOTS || null;
const PORT = 22000 + Math.floor(Math.random() * 1000), WEB = PORT + 1, ANVIL = `http://127.0.0.1:${PORT}`;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const anvil = spawn('anvil', ['--port', String(PORT), '--fork-url', FORK, ...(process.env.FORK_BLOCK ? ['--fork-block-number', process.env.FORK_BLOCK] : []), '--chain-id', '1', '--silent', '--no-rate-limit'], { stdio: 'ignore' });
let server;
process.on('exit', () => anvil.kill('SIGKILL'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rpcA = async (method, params = []) => { const j = await (await fetch(ANVIL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (j.error) throw Object.assign(new Error(j.error.message), { code: j.error.code, data: j.error.data }); return j.result; };
for (let i = 0; ; i++) { try { await rpcA('eth_chainId'); break; } catch { if (i > 120) throw new Error('anvil did not start'); await sleep(500); } }

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let f = join(DAPP, p);
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
  res.end(readFileSync(f));
}).listen(WEB);

let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const text = (page, sel) => page.evaluate((s) => (document.querySelector(s)?.textContent || '').replace(/\s+/g, ' ').trim(), sel);
const until = (page, fn, arg, timeout = 60000) => page.waitForFunction(fn, arg, { timeout });

const LISTED = '0x1c0aa8ccd568d90d61659f060d1bfb1e6f855a20', E18 = 10n ** 18n;
const RPC_HOSTS = ['ethereum-rpc.publicnode.com', 'mainnet.rpc.buidlguidl.com', 'tacit-node-gw.onrender.com', 'eth.drpc.org', '1rpc.io', 'mainnet.gateway.tenderly.co', 'rpc.mevblocker.io', 'eth-mainnet.nodereal.io', '1.rpc.thirdweb.com', 'rpc.flashbots.net', 'eth-mainnet.public.blastapi.io', 'ethereum-json-rpc.stakely.io'];
const json = (route, body) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
const w = (v) => BigInt(v).toString(16).padStart(64, '0');

async function openPage({ wallet = false, viewport = { width: 1000, height: 900 } } = {}) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport, colorScheme: 'light' });
  const seen = { quoteJs: 0 };
  for (const h of RPC_HOSTS) await ctx.route(`https://${h}/**`, async (route) => {
    const body = route.request().postData() || '';
    try { const r = await fetch(ANVIL, { method: 'POST', headers: { 'content-type': 'application/json' }, body }); await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: await r.text() }); }
    catch (e) { await route.fulfill({ status: 502, headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ error: e.message }) }).catch(() => {}); }
  });
  await ctx.route(/api\.tacit\.finance\/(points|claim)\/0x/, (route) => (/\/claim\//.test(route.request().url())
    ? json(route, { cumulativeAmount: '0', claimedWei: '0', unclaimedWei: '0', proof: null })
    : json(route, { address: LISTED, points: 0, deposit_count: 0, deposits: [] })));
  await ctx.route(/api\.tacit\.finance\/leaderboard/, (route) => json(route, []));
  await ctx.route(/api\.tacit\.finance\//, (route) => json(route, null));
  if (wallet) {
    // A browser wallet on the listed account: accounts and sends are answered here (the fork sends for the impersonated account), every read goes to the fork.
    await ctx.exposeFunction('__wallet', async (method, params) => {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [LISTED];
      if (method === 'eth_chainId') return '0x1';
      if (method === 'wallet_switchEthereumChain' || method === 'wallet_watchAsset') return null;
      if (method === 'eth_sendTransaction') return rpcA('eth_sendTransaction', [{ ...params[0], gas: '0x3d0900' }]);
      return rpcA(method, params);
    });
    await ctx.addInitScript(() => { window.ethereum = { isStub: true, request: ({ method, params }) => window.__wallet(method, params), on() {}, removeListener() {} }; });
  }
  const page = await ctx.newPage(), errors = [], blocked = [];
  page.on('request', (rq) => { if (/\/vault\/quote\.js/.test(rq.url())) seen.quoteJs++; });
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  page.on('console', (m) => { if (m.type() === 'error') { const t = m.text(); (/Content Security Policy|Refused to/i.test(t) ? blocked : errors).push(t); } });
  return { browser, page, errors, blocked, seen };
}

try {
  // The listed account, impersonated on the fork (the stub wallet sends for it).
  await rpcA('anvil_impersonateAccount', [LISTED]); await rpcA('anvil_setBalance', [LISTED, '0x' + E18.toString(16)]);
  const tacOf = async (a) => BigInt(await rpcA('eth_call', [{ to: '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', data: '0x70a08231' + w(a) }, 'latest']));

  // 1. Looked up before the claim: the airdrop waits to be claimed, and the page offers nothing against it.
  let r = await openPage({ wallet: true });
  try {
    await r.page.goto(`http://127.0.0.1:${WEB}/rewards/?q=${LISTED}`);
    await until(r.page, () => !!document.querySelector('#c-air .rw .st') && !document.querySelector('#out .sk'), null, 180000);
    const airText = await text(r.page, '#c-air');
    const canClaim = !!(await r.page.$('[data-claim="airdrop"]'));
    await sleep(1500);
    if (canClaim) {
      ok(!(await r.page.$('#bw')) && r.seen.quoteJs === 0, `before the claim: no loan box, and the vault page's quote module is not loaded (${airText.slice(0, 60)})`);
      // 2. The airdrop claimed through the page: the result shows the TAC claimed, and still no loan box and no quote module.
      const tac0 = await tacOf(LISTED);
      const pick = r.page.waitForSelector('.bsheet .way', { timeout: 8000 }).then(() => r.page.click('.bsheet .way:has-text("Browser wallet")')).catch(() => {});
      await r.page.click('[data-claim="airdrop"]');
      await pick;
      await until(r.page, () => !!document.querySelector('#done .done a[href^="https://etherscan.io/tx/0x"]'), null, 180000);
      const got = (await tacOf(LISTED)) - tac0;
      ok(got > 0n, `the airdrop is claimed through the page (${Number(got / 10n ** 16n) / 100} TAC)`);
      await sleep(3000);
      ok(!(await r.page.$('#bw')) && r.seen.quoteJs === 0, `after the claim: no loan box, and the quote module is still not loaded (${r.seen.quoteJs})`);
      if (SHOTS) await r.page.screenshot({ path: join(SHOTS, 'rewards-claimed.png'), fullPage: true });
      ok(r.errors.length === 0 && r.blocked.length === 0, `nothing logged or blocked (${[...r.errors, ...r.blocked].join(' | ')})`);
    } else ok(/ TAC claimed/.test(airText), `the listed account’s airdrop is already claimed on this fork (${airText.slice(0, 60)}): the second lookup checks the result`);
  } finally { await r.browser.close(); }

  // 3. Looked up again, in a fresh page at phone width: the claimed result carries no loan box, and the line under the bar names what TAC is for without a Borrow link.
  r = await openPage({ viewport: { width: 390, height: 900 } });
  try {
    await r.page.goto(`http://127.0.0.1:${WEB}/rewards/?q=${LISTED}`);
    await until(r.page, () => / TAC claimed/.test(document.querySelector('#c-air .st')?.textContent || ''), null, 180000);
    await sleep(3000);
    ok(!(await r.page.$('#bw')) && r.seen.quoteJs === 0, `a lookup that shows the airdrop claimed: no loan box, and the quote module is not loaded (${r.seen.quoteJs})`);
    const uses = await r.page.$$eval('.uses a', (a) => a.map((x) => `${x.firstChild.textContent}:${x.getAttribute('href')}`));
    ok(uses.join(' ') === 'Stake:/tac/ Pay:/tac/#pay Trade:/trade/tac/ Bitcoin:/#tac/pool/shield', `the line under the bar names Stake, Pay, Trade and Bitcoin (${uses.join(' ')})`);
    ok(!(await r.page.evaluate(() => document.documentElement.scrollWidth > innerWidth)), 'no sideways scroll at 390 px');
    if (SHOTS) await r.page.screenshot({ path: join(SHOTS, 'rewards-lookup.png'), fullPage: true });
    ok(r.errors.length === 0 && r.blocked.length === 0, `nothing logged or blocked (${[...r.errors, ...r.blocked].join(' | ')})`);
  } finally { await r.browser.close(); }
} catch (e) { fails++; console.log('FAIL   ' + (e.stack || e.message)); }
finally { anvil.kill('SIGKILL'); server.close(); }
console.log(fails ? `\n${fails} FAILED, ${n} ok` : `\n${n} rewards-claim checks passed`);
process.exit(fails ? 1 : 0);
