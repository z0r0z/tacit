#!/usr/bin/env node
// Tornado Cash notes into Starfish beta, end to end on an anvil fork of mainnet: the real /starfish/ page and wasm wallet in headless Chrome on a phone's screen, the real withdrawal
// prover over the 1 ETH pool's real deposits, the live pool, paymaster, EntryPoint, TacitV2Boxes and TacitBlocksV2 contracts, and the real relay (server/starfish-move.mjs).
// Played here: the public bundler (it cannot see a fork: the operation is given to the live EntryPoint by a plain account, its EIP-7702 delegation set by the node), the private route
// (the pool's history is read through the real one by this process), and the Starfish node.
//   FORK_RPC=https://eth.drpc.org SHOTS=/some/dir node tests/starfish-tornado-fork.browser.mjs
//   PAGE=/tornado/ : the same move through the page that lays it out in four steps, in place of the /starfish/ card
// Needs anvil and cast (Foundry), Google Chrome and playwright-core (PLAYWRIGHT=path, default /Users/z/zFi/node_modules/playwright-core).
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire, register } from 'node:module';
import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { makeStarfishMove } from '../server/starfish-move.mjs';
import { answerAsks } from './helpers/ask-sheet.mjs';
register('data:text/javascript,' + encodeURIComponent(`const D = ${JSON.stringify(new URL('../dapp', import.meta.url).href)};
export async function resolve(spec, ctx, next) { return next(spec.startsWith('/') && !spec.startsWith('//') ? D + spec.split('?')[0] : spec, ctx); }`));
const { FIXED_POOLS, parseNoteString, noteString, depositCall, commitmentBytes32 } = await import('../dapp/fixed-pool-notes.js');
const { ENTRY_POINT, SIMPLE_7702, userOpDigest } = await import('../dapp/fixed-pool-paymaster.js');
const { poolHistory } = await import('../dapp/private-route.js');

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname;
const PORT = 31000 + Math.floor(Math.random() * 900), ANVIL = PORT + 1000, SHOTS = process.env.SHOTS || null;
const CHAIN = '0x000000000000001a8f86d612db457d7c0252a282', BOXES = '0x0000000000004a589ba6e2eda4b4f4909bba600c';
// anvil's published development keys
const USER_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80', USER = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266';
const RELAY_KEY = '59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
// where the move is drawn: in one panel of the card, or each part in a step of its own, which is opened first (`to`)
const PAGE = process.env.PAGE || '/starfish/?move=tornado', STEPS4 = PAGE.startsWith('/tornado');
const [ALL, NOTES, PRESS, CARD] = STEPS4 ? ['#steps', '#place-notes', '#place-move', '.guide'] : ['#sfc-tornado', '#sfc-tornado', '#sfc-tornado', '#sf-card'];
const to = async (page, n) => { if (STEPS4) await page.evaluate((n) => { const h = document.querySelector(`#head${n}`); if (h.getAttribute('aria-expanded') !== 'true') h.click(); }, n); };
const E18 = 10n ** 18n, pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
const ok = (m) => console.log(`ok - ${m}`);

const anvil = spawn('anvil', ['--fork-url', process.env.FORK_RPC || 'https://eth.drpc.org', '--port', String(ANVIL), '--chain-id', '1', '--silent', '--no-storage-caching', '--auto-impersonate', '--retries', '10'], { stdio: 'ignore' });
const RPC = `http://127.0.0.1:${ANVIL}`;
async function rpc(method, params = []) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw Object.assign(new Error(j.error.message), { revert: j.error.code === 3 || /revert/i.test(j.error.message || '') });
  return j.result;
}
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const read = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
const cast = (...a) => execFileSync('cast', a, { encoding: 'utf8' }).trim();
async function send(from, to, data) {
  const h = await rpc('eth_sendTransaction', [{ from, to, data }]);
  for (;;) { const r = await rpc('eth_getTransactionReceipt', [h]); if (r) { assert.equal(r.status, '0x1', `${to} reverted`); return r; } await pause(300); }
}
let relay = null, skew = 0;   // skew: how far the fork's clock has been moved on (section 5); the page and the relay both follow it
const nodePosts = [], relayPosts = [];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const server = http.createServer((req, res) => {
  if (req.url.startsWith('/starfish-move/')) { if (req.method === 'POST') relayPosts.push(req.url); return relay(req, res); }
  const url = new URL(req.url, 'http://local');
  if (url.pathname === '/__history') { history({ pool: url.searchParams.get('pool'), from: Number(url.searchParams.get('from')), n: Number(url.searchParams.get('n')) }).then((r) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(r)); }); return; }
  if (url.pathname === '/__bundler') { const parts = []; req.on('data', (c) => parts.push(c)); req.on('end', () => bundler(JSON.parse(Buffer.concat(parts))).then((r) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(r)); })); return; }
  let file = join(DAPP, decodeURIComponent(new URL(req.url, 'http://local').pathname));
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  if (url.pathname === '/private-route.js') return res.end(readFileSync(file, 'utf8')
    .replace('export function poolHistory(', "export const poolHistory = () => async ({ pool, from, n }) => (await fetch(`/__history?pool=${pool}&from=${from}&n=${n}`)).json();\nfunction poolHistoryReal(")
    .replace('export function bundlerFetch(', "export const bundlerFetch = () => (_url, init) => fetch('/__bundler', init);\nfunction bundlerFetchReal("));
  res.end(readFileSync(file));
}).listen(PORT);
const BASE = `http://127.0.0.1:${PORT}`;
const RPC_HOSTS = /^(ethereum-rpc\.publicnode\.com|eth\.drpc\.org|1rpc\.io|rpc\.mevblocker\.io|eth-mainnet\.public\.blastapi\.io)$/;

let browser = null, born = 0n;
// log reads stay on the fork's own blocks: the public node behind it limits them
const localLogs = (body) => {
  const j = JSON.parse(body);
  for (const q of Array.isArray(j) ? j : [j]) {
    const f = q.method === 'eth_getLogs' && q.params?.[0];
    if (!f || (f.fromBlock && born - BigInt(f.fromBlock) < 5000n)) continue;   // the pool's last deposits before the fork are read from it
    if (BigInt(f.fromBlock || 0) < born) f.fromBlock = '0x' + born.toString(16);
    if (/^0x/.test(f.toBlock || '') && BigInt(f.toBlock) < born) f.toBlock = f.fromBlock;
  }
  return JSON.stringify(j);
};
const refused = new Set();   // what the fork's own node could not answer the page, each once: most often the public node behind it
async function context({ phone = false, flag = true } = {}) {
  const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 1000 }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block' });
  await ctx.route('**/*', async (route) => {
    const req = route.request(), u = new URL(req.url());
    if (u.hostname === '127.0.0.1') return route.continue();
    if (RPC_HOSTS.test(u.hostname) && req.method() === 'POST') {
      const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: localLogs(req.postData()) });
      return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: await r.text() });
    }
    return route.abort();
  });
  await ctx.exposeFunction('__ethSign', (hex) => cast('wallet', 'sign', '--private-key', USER_KEY, hex));
  await ctx.exposeFunction('__ethRpc', async (method, params) => { const q = JSON.parse(localLogs(JSON.stringify({ method, params }))); return rpc(q.method, q.params).catch((e) => { const m = `${method}: ${e.message}`.slice(0, 220); if (!refused.has(m)) { refused.add(m); console.log(`  the fork refused ${m}`); } throw e; }); });
  await ctx.exposeFunction('__node', (path, method, body) => {
    if (method === 'POST') { nodePosts.push(path); return { id: `0x${String(nodePosts.length).padStart(64, '0')}`, status: 'queued' }; }
    if (path.startsWith('/fee')) return { assets: [1, 2, 3, 4].map((asset) => ({ asset, tip: asset === 1 ? '87209' : '10000000' })) };
    if (path.startsWith('/state')) return { height: 0, pools: [] };
    if (path.startsWith('/receipt')) return { status: 'queued' };
    return {};
  });
  await ctx.addInitScript(({ user, flag }) => {
    if (flag && !localStorage.getItem('tacit-starfish-move')) localStorage.setItem('tacit-starfish-move', '1');
    const route = async (url, init = {}) => {
      const u = new URL(url);
      const out = await window.__node(u.pathname.replace(/^\/v2-beta/, '') + u.search, init.method || 'GET', init.body || null);
      return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const v2 = { movePollMs: 2500, tornadoRpc: (m, p) => window.__ethRpc(m, p), moveFetch: (url, init) => fetch(new URL(url).pathname, init) };
    Object.defineProperty(v2, 'routeFetch', { get: () => route, set: () => {} });
    window.__tacitV2 = v2;
    window.ethereum = {
      isMetaMask: true, on() {}, removeListener() {},
      async request({ method, params }) {
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [user];
        if (method === 'eth_chainId') return '0x1';
        if (method === 'personal_sign') return window.__ethSign(params[0]);
        if (method === 'wallet_switchEthereumChain') return null;
        return window.__ethRpc(method, params || []);
      },
    };
  }, { user: USER, flag });
  return ctx;
}
async function open(ctx, path) {
  const page = await ctx.newPage();
  page.errors = [];
  if (process.env.STEPS) { let was = ''; const t = Date.now(); const timer = setInterval(async () => { const x = await page.locator(`.sft-runs, ${PRESS} .sfm-say`).allInnerTexts().catch(() => null); if (!x) return clearInterval(timer); const now = x.join(' ').replace(/\s+/g, ' ').trim(); if (now !== was) { was = now; console.log(`    ${((Date.now() - t) / 1000).toFixed(1)} s  ${now}`); } }, 200); }
  page.on('pageerror', (e) => page.errors.push(String(e)));
  page.on('dialog', (d) => { page.lastDialog = d.message(); d.accept(); });
  await answerAsks(page, { accept: true, onText: (t) => { page.lastDialog = t; } });   // the page asks in its own sheet (ask.js): answered yes, its words kept like a dialog's
  await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
  return page;
}
const shot = async (page, sel, name) => { if (SHOTS) await page.locator(sel).screenshot({ path: join(SHOTS, `${name}.png`) }); };
const noOverflow = async (page, what) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), `${what}: horizontal overflow`);

const history = poolHistory(1);
const ops = new Map(), BENEFICIARY = '0x70997970c51812dc3a010c7d01b50e0d17dc79c8';
let sends = 0, refuse = 0;
const BLOCK_MS = Number(process.env.BLOCK_MS || 0);   // how long a withdrawal takes to confirm (BLOCK_MS=12000: as on mainnet; TIMED=1 stops after the first move)
async function bundler({ id, method, params }) {
  const out = (result) => ({ jsonrpc: '2.0', id, result }), err = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  const base = BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).baseFeePerGas);
  if (method === 'pimlico_getUserOperationGasPrice') return out({ standard: { maxFeePerGas: '0x' + (base * 3n / 2n + 1_000_000n).toString(16), maxPriorityFeePerGas: '0xf4240' } });
  if (method === 'eth_estimateUserOperationGas') return err(-32603, 'Unknown error, could not parse simulate validation result.');
  if (method === 'eth_getUserOperationByHash') return out(null);
  if (method === 'eth_getUserOperationReceipt') { const got = ops.get(params[0]); return out(got && Date.now() - got.at >= BLOCK_MS ? got : null); }
  if (method !== 'eth_sendUserOperation') return err(-32601, 'unsupported method');
  if (refuse > 0) { refuse--; return err(-32000, 'refused by the test'); }
  const op = params[0], pair = (a, b) => '0x' + BigInt(a).toString(16).padStart(32, '0') + BigInt(b).toString(16).padStart(32, '0');
  await rpc('anvil_setCode', [op.sender, '0xef0100' + SIMPLE_7702.slice(2)]);
  const pm = op.paymaster + pair(op.paymasterVerificationGasLimit, op.paymasterPostOpGasLimit).slice(2) + op.paymasterData.slice(2);
  const data = cast('calldata', 'handleOps((address,uint256,bytes,bytes,bytes32,uint256,bytes32,bytes,bytes)[],address)',
    `[(${op.sender},0,0x,0x,${pair(op.verificationGasLimit, op.callGasLimit)},${BigInt(op.preVerificationGas)},${pair(op.maxPriorityFeePerGas, op.maxFeePerGas)},${pm},${op.signature})]`, BENEFICIARY);
  const hash = '0x' + Buffer.from(userOpDigest(op, 1)).toString('hex');
  const r = await send(BENEFICIARY, ENTRY_POINT, data);
  ops.set(hash, { success: true, at: Date.now(), receipt: { transactionHash: r.transactionHash } });
  sends++;
  return out(hash);
}
async function deposit(den = E18) {
  const POOL = FIXED_POOLS[1].find((p) => p.denomination === den);
  const text = noteString({ denomination: den, chainId: 1, preimage: Uint8Array.from(randomBytes(62)).map((b, i) => (i === 30 || i === 61 ? b & 0x0f : b)) }), note = parseNoteString(text), c = depositCall(POOL, note.commitment);
  const h = await rpc('eth_sendTransaction', [{ from: USER, to: c.to, value: '0x' + c.value.toString(16), data: c.data, gas: '0x1e8480' }]);
  for (;;) { const r = await rpc('eth_getTransactionReceipt', [h]); if (r) { assert.equal(r.status, '0x1'); break; } await pause(200); }
  return { text, spent: async () => BigInt(await read(POOL.address, cast('calldata', 'isSpent(bytes32)', commitmentBytes32(note.nullifierHash)))) === 1n };
}
const depositsOf = async (from) => (await rpc('eth_getLogs', [{ address: CHAIN, fromBlock: '0x' + from.toString(16), topics: ['0x6d416aa11f7b944874fb73a05959b85779562f9bec1bcfe93dfa8ad5ad743c37', '0x' + word(1), '0x' + word(BOXES)] }]))
  .map((l) => ({ amount: BigInt('0x' + l.data.slice(66, 130)) * 10n ** 10n, refund: '0x' + l.data.slice(2 + 3 * 64 + 24, 2 + 4 * 64), tx: l.transactionHash }));

try {
  for (let i = 0; ; i++) { try { await rpc('eth_chainId'); break; } catch (e) { if (i > 60) throw e; await pause(1000); } }
  born = BigInt(await rpc('eth_blockNumber'));
  await rpc('anvil_setNextBlockBaseFeePerGas', ['0x5f5e100']);   // 0.1 gwei: on a day of dear gas a 0.01 ETH note rightly waits for it to come down
  relay = makeStarfishMove({ env: { STARFISH_MOVE_RELAY_KEY: RELAY_KEY, STARFISH_MOVE_RPC_URLS: RPC }, pollMs: 700, log: (m) => console.log(`  relay: ${m}`), send: (raw) => rpc('eth_sendRawTransaction', [raw]),
    rpc: (m, p) => (m === 'eth_maxPriorityFeePerGas' ? Promise.resolve('0x989680') : rpc(m, p)) });   // (mainnet's tip: anvil's own suggestion is a hundred times it)
  for (const a of [relay.relay, USER, BENEFICIARY]) { await rpc('anvil_setCode', [a, '0x']); await rpc('anvil_setBalance', [a, '0x56bc75e2d63100000']); }
  if (process.env.SMALL) sends = 2;
  const notes = [await deposit(), await deposit(), await deposit(E18 / 100n)];
  const nonce = await rpc('eth_getTransactionCount', [USER, 'latest']), from = BigInt(await rpc('eth_blockNumber')) + 1n;
  browser = await chromium.launch({ channel: 'chrome' });
  const ctx = await context({ phone: true }), page = await open(ctx, PAGE);

  if (!process.env.SMALL) {   // SMALL=1: only the last section
  // the notes go in before any wallet is connected, and the pool is made ready meanwhile
  await to(page, 2);
  await page.waitForSelector(`${NOTES} input[name="note"]`, { timeout: 60_000 });
  await shot(page, CARD, 'phone-1-open');
  const t0 = Date.now();
  await page.fill(`${NOTES} input[name="note"]`, `${notes[0].text} ${notes[1].text}`);
  assert.equal(await page.locator('.sft-note').count(), 2);
  assert.equal(await page.inputValue(`${NOTES} input[name="note"]`), '');
  await to(page, 3);
  await page.waitForSelector('.sft-sum', { timeout: 30_000 });
  await shot(page, CARD, 'phone-2-notes');
  await noOverflow(page, 'notes');
  await page.click(`${PRESS} .sfm-go`);
  await page.waitForFunction((s) => /^Move 2 ETH/.test([...document.querySelectorAll(`${s} .sfm-go`)].at(-1)?.textContent || ''), PRESS, { timeout: 90_000 });
  ok('two notes pasted at once are listed before signing in, and are still there after');
  await pause(Number(process.env.READ_MS || 25_000));   // a person reads the figures; the tree is made meanwhile
  await shot(page, CARD, 'phone-3-ready');
  if (process.env.SPREAD) {   // SPREAD=1: spaced out, with a short wait in place of the 10 to 40 minutes
    await page.evaluate(() => { (globalThis.__tacitV2 ||= {}).tornadoGap = [45_000, 45_000]; });
    await page.check(`${PRESS} input[name=spread]`);
  }
  const t1 = Date.now();
  await page.click(`${PRESS} .sfm-go >> nth=-1`);
  await page.waitForSelector('.sft-run');
  await pause(1500);
  await shot(page, CARD, 'phone-4-moving');
  await noOverflow(page, 'moving');
  while (sends < 1) { await pause(100); if (Date.now() - t1 > 240_000) throw new Error('no withdrawal: ' + await page.locator(ALL).innerText()); }
  if (process.env.SPREAD) {
    await page.waitForSelector('.sft-gap', { timeout: 60_000 });
    while ((await depositsOf(from)).length < 1) await pause(300);
    assert.equal(await notes[1].spent(), false);
    await pause(1000);
    await shot(page, CARD, 'phone-4b-spaced');
    await noOverflow(page, 'spaced out');
    ok('spaced out: the first note is in Starfish while the second, untouched, waits its turn');
  }
  console.log(`  from Move to the first withdrawal sent: ${((Date.now() - t1) / 1000).toFixed(1)} s (${((t1 - t0) / 1000).toFixed(0)} s after the note went in)`);
  for (;;) { if ((await depositsOf(from)).length >= 2) break; if (Date.now() - t1 > 300_000) throw new Error('not completed: ' + await page.locator(ALL).innerText()); await pause(500); }
  console.log(`  from Move to both notes in Starfish: ${((Date.now() - t1) / 1000).toFixed(1)} s`);
  const done = await depositsOf(from);
  assert.equal(new Set(done.map((d) => d.refund)).size, 2);
  for (const d of done) { assert.ok(d.amount > E18 * 98n / 100n && d.amount < E18, String(d.amount)); assert.equal((await rpc('eth_getTransactionByHash', [d.tx])).from.toLowerCase(), relay.relay); }
  assert.ok(await notes[0].spent() && await notes[1].spent() && !(await notes[2].spent()));
  assert.equal(await rpc('eth_getTransactionCount', [USER, 'latest']), nonce);
  ok(`both notes are deposits of ${done.map((d) => Number(d.amount) / 1e18).join(' and ')} ETH, each from a box of its own, sent by the relay; the connected wallet sent nothing`);
  const t2 = Date.now();
  await page.waitForFunction((s) => /on its way in/.test(document.querySelector(s).textContent), ALL, { timeout: 180_000 }).catch(async (e) => { throw new Error(`${e.message}\n${await page.locator(ALL).evaluate((x) => x.textContent)}\n${page.errors.join('\n')}`); });
  console.log(`  said to be on its way in ${((Date.now() - t2) / 1000).toFixed(1)} s after that`);
  await shot(page, CARD, 'phone-5-done');

  }
  if (!process.env.TIMED) {
  // a refused operation sends nothing and keeps the note; pressing again moves it
  refuse = 1;
  if (process.env.SMALL) { await to(page, 3); await page.waitForSelector(`${PRESS} .sfm-go`, { timeout: 60_000 }); await page.click(`${PRESS} .sfm-go`); await page.waitForFunction((s) => /^Move/.test([...document.querySelectorAll(`${s} .sfm-go`)].at(-1)?.textContent || ''), PRESS, { timeout: 90_000 }); }
  await to(page, 2);
  await page.fill(`${NOTES} input[name="note"]`, notes[2].text);
  await to(page, 3);
  await page.click(`${PRESS} .sfm-go >> nth=-1`);
  await page.waitForFunction((s) => /Nothing was sent/.test(document.querySelector(s).textContent), ALL, { timeout: 120_000 }).catch(async (e) => { throw new Error(`${e.message}\n${await page.locator(ALL).innerText()}`); });
  assert.equal(await notes[2].spent(), false);
  await shot(page, CARD, 'phone-6-refused');
  await page.waitForFunction((s) => { const b = [...document.querySelectorAll(`${s} .sfm-go`)].at(-1); return b && !b.disabled && /^Move 0.01 ETH/.test(b.textContent); }, PRESS, { timeout: 60_000 });
  // and the page closed right after a withdrawal: the box is found and completed when it is opened again
  await page.click(`${PRESS} .sfm-go >> nth=-1`);
  while (sends < 3) await pause(20);
  await page.close({ runBeforeUnload: false });
  assert.ok(await notes[2].spent());
  const again = await open(ctx, PAGE);
  await to(again, 3);
  await again.waitForSelector(`${PRESS} .sfm-go`, { timeout: 60_000 });
  await pause(3000);   // the wallet signs back in by itself when the browser remembers it
  if (/^(Connect|Sign)/.test(await again.locator(`${PRESS} .sfm-go`).last().innerText())) await again.locator(`${PRESS} .sfm-go`).last().click({ timeout: 5000 }).catch(() => {});
  for (const until = Date.now() + 180_000; (await depositsOf(from)).length < (process.env.SMALL ? 1 : 3); await pause(700)) if (Date.now() > until) throw new Error('not picked up: ' + await again.locator(ALL).innerText());
  ok('a 0.01 ETH note, whose fee is asked about first, is kept when its operation is refused, and a page closed after the withdrawal finishes the move when it is opened again');
  assert.deepEqual([...page.errors, ...again.errors], []);
  }
  console.log('starfish tornado move on a fork: passed');
} finally {
  await browser?.close().catch(() => {});
  server.close();
  anvil.kill();
}
