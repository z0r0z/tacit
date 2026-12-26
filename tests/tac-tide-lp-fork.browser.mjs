#!/usr/bin/env node
// Entering the TAC Tide Pool (/tac/tide/) with TAC/ETH liquidity the reader already has, end to end on an anvil fork of mainnet: the real page and wasm wallet in headless Chrome, a stand-in
// Ethereum wallet that signs for real with a key made for this run, and the live Precision pool, old TAC/ETH farm, Permit2, LpDepositZap and TidePool contracts. Every press is a click on the page.
//   1. the LP is staked in the old farm (put there by the farm's own zap): the panel says so, and one press takes it out of the farm and deposits it;
//   2. the LP is in the wallet: one signature (Permit2, which the pool's LP already trusts) and one transaction;
//   3. the same from a smart account (EIP-7702) that takes no plain signature: an exact approval and the deposit, with no signature asked;
//   4. every smart account the page lets sign (tide-lp.js SIGNS_PLAIN) takes a plain signature when Permit2 asks it;
//   5. an account with no LP is told which account was looked at.
// The Tide Pool's node is answered here (its fee as read live on 26 December): no leader runs, so a deposit is made in the chain's queue and never taken into a block.
//   node tests/tac-tide-lp-fork.browser.mjs          (FORK_RPC the node to fork, ANVIL_URL a fork already running, SHOTS a folder for screenshots)
// Needs anvil and cast (Foundry), Google Chrome and playwright-core (PLAYWRIGHT=path). Nothing touches mainnet; it stops only the anvil it started.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import http from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { answerAsks } from './helpers/ask-sheet.mjs';
import { SIGNS_PLAIN } from '../dapp/spx/tide-lp.js';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname, SHOTS = process.env.SHOTS || '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const POOL = '0x0155358241411db868ba714ae7c83a27087e3d6e', FARM = '0x0000003bf4ba0b21f5e0d35119b337f4d4cf82e0', LPZAP = '0xb24d3fdb731ec918abc1022aff886ac958da24b5';
const CHAIN = '0x0000000042f1e6b752c846853c337fa0d767004d', PERMIT2 = '0x000000000022d473030f116ddee9f6b43ac78ba3', NO_SIGN = '0x69007702764179f14f51cdce752f4f775d74e139';
const PER = 10n ** 11n, FEE4 = { asset: 4, cap: '18446744073709551615', depositFee: '18674', fee: '19674', floor: '2799', least: '1000', leastFee: '1000', name: 'wstETH', pool: '10775987', shares: '10774919', tip: '18657' };
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms)), word = (x) => BigInt(x).toString(16).padStart(64, '0'), lc = (x) => String(x || '').toLowerCase();
const cast = (...a) => execFileSync('cast', a, { encoding: 'utf8' }).trim();
const sel = (sig) => cast('sig', sig);
let passed = 0;
const ok = (m) => { passed++; console.log(`ok - ${m}`); };

let anvil = null, RPC = process.env.ANVIL_URL;
if (!RPC) {
  const port = 32000 + Math.floor(Math.random() * 900);
  anvil = spawn('anvil', ['--fork-url', process.env.FORK_RPC || 'https://ethereum-rpc.publicnode.com', '--port', String(port), '--silent', '--retries', '10'], { stdio: 'ignore' });
  RPC = `http://127.0.0.1:${port}`;
}
process.on('exit', () => { try { anvil?.kill('SIGTERM'); } catch { /* gone */ } });
async function rpc(method, params = []) {
  const j = await (await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  if (j.error) throw Object.assign(new Error(j.error.message), { data: j.error.data });
  return j.result;
}
const read = async (to, data) => BigInt(await rpc('eth_call', [{ to, data }, 'latest']));
const lpOf = (a) => read(POOL, '0x70a08231' + word(a)), stakeOf = (a) => read(FARM, '0x98807d84' + word(a));
async function send(from, to, data, value = 0n) {
  const h = await rpc('eth_sendTransaction', [{ from, to, data, value: '0x' + value.toString(16) }]);
  for (let i = 0; i < 100; i++) { const r = await rpc('eth_getTransactionReceipt', [h]); if (r) { assert.equal(r.status, '0x1', `${to} reverted`); return r; } await pause(100); }
  throw new Error('not mined');
}
// a new account of this run alone: 5 ETH, and the farm's own zap (what the old page's "Add" pressed) puts 1 ETH of it into TAC/ETH liquidity, staked in the farm
async function account({ stake = true, unstaked = false, code = null } = {}) {
  const j = JSON.parse(cast('wallet', 'new', '--json')), w = [j].flat().map((x) => x.data || x).flat()[0], key = w.private_key, addr = lc(w.address);
  await rpc('anvil_setBalance', [addr, '0x4563918244f40000']); await rpc('anvil_impersonateAccount', [addr]);
  const now = BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp);
  if (stake) await send(addr, FARM, sel('zapETH(uint256,uint256,uint256)') + word(0) + word(1) + word(now + 3600n), 10n ** 18n);
  if (unstaked) await send(addr, FARM, '0x2e1a7d4d' + word(await stakeOf(addr)));
  if (code) await rpc('anvil_setCode', [addr, code]);
  return { key, addr };
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webp': 'image/webp', '.wasm': 'application/wasm' };
// the wallet's own cross-checks ask three operators of Ethereum through the private route, which refuses to send them in the open: here the three are this server, and it asks the fork
const URLS = /const URLS = \[[^\]]*\];/, OWN = "const URLS = ['/__node/1', '/__node/2', '/__node/3'].map((p) => location.origin + p);";
const server = http.createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path.startsWith('/__node/')) {
    let body = ''; for await (const x of req) body += x;
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body }).then((x) => x.text(), () => '{}');
    res.writeHead(200, { 'content-type': 'application/json' }); return res.end(r);
  }
  if (path === '/spx/tide.js') {
    const src = readFileSync(join(DAPP, path), 'utf8'); assert.match(src, URLS);
    res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(src.replace(URLS, OWN));
  }
  let f = join(DAPP, path);
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' }); res.end(readFileSync(f));
}).listen(0);
await new Promise((r) => server.on('listening', r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: 'chrome', headless: true });

async function open({ key, addr }, { width = 1280 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 1000 } }), log = { sent: [], typed: [], asked: [], errors: [] };
  await ctx.route('**/*', (route) => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
  await ctx.exposeFunction('__sign', (hex) => cast('wallet', 'sign', '--private-key', key, hex));
  await ctx.exposeFunction('__typed', (json) => { log.typed.push(JSON.parse(json)); return cast('wallet', 'sign', '--private-key', key, '--data', json); });
  await ctx.exposeFunction('__rpc', async (method, params) => { if (method === 'eth_sendTransaction') log.sent.push(params[0]); return rpc(method, params); });
  await ctx.addInitScript(({ addr, fee }) => {
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
    const node = async (url, init = {}) => {
      const p = new URL(url).pathname;
      if (p.endsWith('/fee')) return json({ assets: [1, 2, 3].map((asset) => ({ asset, depositFee: '0', tip: '0' })).concat(fee), height: 28 });
      if (p.endsWith('/state')) return json({ height: 28, deposits: 0, pending: 0 });
      if (p.endsWith('/spend') && init.method === 'POST') return json({ id: 'cd'.repeat(32), status: 'queued' });
      if (p.includes('/receipt/')) return json({ status: 'queued' });
      return new Response('{}', { status: 404 });
    };
    const call = (m, p = []) => window.__rpc(m, p);
    window.__tacitTide = { chain: { rpc: call, read: (to, data) => call('eth_call', [{ to, data }, 'latest']) }, nodeFetch: node, relayFetch: async () => new Response('{}', { status: 503 }) };
    const v2 = {}; Object.defineProperty(v2, 'routeFetch', { get: () => node, set: () => {} }); window.__tacitV2 = v2;
    const provider = { on() {}, removeListener() {}, async request({ method, params = [] }) {
      if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [addr];
      if (method === 'eth_chainId') return '0x1';
      if (method === 'personal_sign') return window.__sign(params[0]);
      if (method === 'eth_signTypedData_v4') return window.__typed(params[1]);
      if (/^wallet_/.test(method)) return null;
      return call(method, params);
    } };
    const info = { uuid: '00000000-0000-4000-8000-000000000001', name: 'Test Wallet', icon: 'data:image/svg+xml;base64,PHN2Zy8+', rdns: 'test.wallet' };
    const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) }));
    window.addEventListener('eip6963:requestProvider', announce); announce();
  }, { addr, fee: FEE4 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => log.errors.push(String(e)));
  await answerAsks(page, { accept: true, onText: (t) => log.asked.push(t) });
  await page.goto(BASE + '/tac/tide/', { waitUntil: 'domcontentloaded' });
  const t = page.locator('#tide');
  await t.getByRole('button', { name: 'SIGN IN TO ENTER' }).click({ timeout: 60_000 });
  await page.locator('button[data-in="eth"]:visible').first().click({ timeout: 30_000 });
  await page.waitForFunction(() => /tacit1/.test(document.querySelector('#wallet-label')?.textContent || ''), null, { timeout: 60_000 });
  await t.getByText('I already have TAC/ETH LP').click({ timeout: 60_000 });
  return { ctx, page, log, t, text: async () => (await t.innerText()).replace(/\s+/g, ' '), go: t.getByRole('button', { name: 'ENTER WITH MY LP' }) };
}
const says = async (v, re, ms = 60_000) => { const until = Date.now() + ms; for (;;) { const x = await v.text(); if (re.test(x)) return x; if (Date.now() > until) throw new Error(`the panel never said ${re}: ${x.slice(0, 1500)}`); await pause(250); } };
const shot = async (v, name) => { if (SHOTS) await v.t.screenshot({ path: join(SHOTS, `${name}.png`) }); };
const TOPIC = cast('keccak', 'Deposited(bytes32,uint256,uint256,bytes32,address,address)');
async function deposited(who, from, v) {
  for (let i = 0; i < 160; i++) {
    const logs = await rpc('eth_getLogs', [{ address: CHAIN, fromBlock: '0x' + from.toString(16), topics: [TOPIC, '0x' + word(4)] }]);
    const l = logs.find((x) => lc(x.data.slice(2 + 3 * 64 + 24, 2 + 4 * 64)) === who.slice(2));
    if (l) return { amount: BigInt('0x' + l.data.slice(66, 130)), tx: await rpc('eth_getTransactionByHash', [l.transactionHash]) };
    await pause(250);
  }
  throw new Error(`no deposit reached the pool. Sent: ${JSON.stringify(v.log.sent)}. Asked: ${JSON.stringify(v.log.asked)}. Errors: ${v.log.errors}. The panel: ${(await v.text()).slice(0, 1600)}`);
}
const head = async () => BigInt(await rpc('eth_blockNumber')) + 1n;
const heldByPool = () => read('0x0000000ca78696ca0b994db9def34da83b3a5df0', '0x70a08231' + word(CHAIN));

try {
  for (let i = 0; ; i++) { try { await rpc('eth_chainId'); break; } catch (e) { if (i > 60) throw e; await pause(500); } }
  const [a, b, c, d] = [await account(), await account({ unstaked: true }), await account({ unstaked: true, code: '0xef0100' + NO_SIGN.slice(2) }), await account({ stake: false })];

  {   // 1. staked in the old farm
    const had = await stakeOf(a.addr), v = await open(a);
    assert.ok(had > 5n * 10n ** 18n && await lpOf(a.addr) === 0n);
    let t = await says(v, /You hold [\d.]+ LP, staked in the old TAC\/ETH farm\./); assert.match(t, /Two transactions: the first takes [\d.]+ LP out of the farm, the second enters the pool\./);
    assert.equal(await v.go.isDisabled(), false); await shot(v, '1-staked');
    ok('LP staked in the old farm: the panel says where it is, and ENTER WITH MY LP is on');
    const from = await head(), pool0 = await heldByPool();
    await v.go.click();
    const dep = await deposited(a.addr, from, v), units = had / PER;
    assert.deepEqual(v.log.sent.map((x) => [lc(x.to), x.data.slice(0, 10)]), [[FARM, '0x2e1a7d4d'], [LPZAP, sel('depositLpPermit2((bytes32,uint256,uint256,bytes32,address),uint256,uint256,bytes)')]]);
    assert.equal(BigInt('0x' + v.log.sent[0].data.slice(10)), units * PER, 'the farm is asked for the whole units and no more');
    assert.equal(dep.amount, units); assert.equal((await heldByPool()) - pool0, units * 10n ** 10n);
    assert.equal(await stakeOf(a.addr), had - units * PER, 'only the dust under one unit is left staked'); assert.equal(await lpOf(a.addr), 0n);
    assert.equal(v.log.typed.length, 1); assert.equal(v.log.typed[0].primaryType, 'PermitTransferFrom'); assert.equal(BigInt(v.log.typed[0].message.permitted.amount), units * PER); assert.equal(lc(v.log.typed[0].message.spender), LPZAP);
    assert.match(v.log.asked[0], /Your LP is staked in the old TAC\/ETH farm, so entering takes two transactions\./); assert.match(v.log.asked.at(-1), /Sign a Permit2 transfer of exactly/);
    t = await says(v, /arriving with the next block/i); await shot(v, '1-entered');
    assert.deepEqual(v.log.errors, []);
    ok(`one press: ${Number(units) / 1e7} LP out of the farm and into the Tide Pool, by one signature and two transactions; the panel shows it arriving`);
    await v.ctx.close();
  }
  {   // 2. in the wallet, on a phone's width
    const had = await lpOf(b.addr), v = await open(b, { width: 390 });
    await says(v, /You hold [\d.]+ LP: \d+ whole units\./); await shot(v, '2-wallet');
    await v.t.getByRole('button', { name: '50%' }).first().click();
    const from = await head(); await v.go.click();
    const dep = await deposited(b.addr, from, v);
    assert.equal(dep.amount, had / 2n / PER); assert.equal(await lpOf(b.addr), had - dep.amount * PER); assert.equal(v.log.sent.length, 1); assert.equal(v.log.typed.length, 1);
    assert.ok(await v.page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), 'nothing scrolls sideways');
    ok('LP in the wallet: half of it goes in by one signature and one transaction, and the rest stays');
    await v.ctx.close();
  }
  {   // 3. a smart account whose code refuses a plain signature
    const had = await lpOf(c.addr), v = await open(c);
    await says(v, /You hold [\d.]+ LP: \d+ whole units\./);
    const from = await head(); await v.go.click();
    const dep = await deposited(c.addr, from, v);
    assert.equal(dep.amount, had / PER); assert.equal(v.log.typed.length, 0, 'no signature it would refuse is asked for');
    assert.deepEqual(v.log.sent.map((x) => [lc(x.to), x.data.slice(0, 10)]), [[POOL, '0x095ea7b3'], [LPZAP, sel('depositLp((bytes32,uint256,uint256,bytes32,address))')]]);
    assert.equal(lc(v.log.sent[0].data.slice(34, 74)), LPZAP.slice(2)); assert.equal(BigInt('0x' + v.log.sent[0].data.slice(74)), dep.amount * PER, 'approved for exactly the deposit');
    assert.match(v.log.asked.at(-1), /Approve exactly/);
    ok('a smart account that takes no plain signature: an exact approval and the deposit');
    await v.ctx.close();
  }
  {   // 4. the smart accounts that are asked to sign
    const h = cast('keccak', 'a plain signature'), s = cast('wallet', 'sign', '--no-hash', '--private-key', b.key, h);
    const ask = (code) => rpc('anvil_setCode', [b.addr, code]).then(() => rpc('eth_call', [{ from: PERMIT2, to: b.addr, data: '0x1626ba7e' + h.slice(2) + word(64) + word(65) + s.slice(2).padEnd(192, '0') }, 'latest'])).then((r) => r.slice(0, 10), () => 'refused');
    for (const x of SIGNS_PLAIN) assert.equal(await ask('0xef0100' + x.slice(2)), '0x1626ba7e', x);
    assert.notEqual(await ask('0xef0100' + NO_SIGN.slice(2)), '0x1626ba7e');
    ok(`all ${SIGNS_PLAIN.length} smart accounts the page asks for a signature take a plain one`);
  }
  {   // 5. nothing to enter with
    const v = await open(d);
    await says(v, new RegExp(`${d.addr.slice(0, 6)}…${d.addr.slice(-4)} has no TAC/ETH LP, in its wallet or in the old TAC/ETH farm\\.`)); assert.equal(await v.go.isDisabled(), true); await shot(v, '5-none');
    ok('no LP: the account that was looked at is named');
    await v.ctx.close();
  }
  console.log(`${passed} passed`);
} finally { await browser.close(); server.close(); anvil?.kill('SIGTERM'); }
