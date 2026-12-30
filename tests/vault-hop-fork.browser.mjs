#!/usr/bin/env node
// Buying a vault's token privately from an ordinary wallet, end to end on an anvil fork of mainnet, through the real shop page at /shop/#habit/vault: shop/vault.js, swap/hop.js with the vault's
// last step (shop/vault-starfish.js), the wasm Starfish wallet, a real deposit into the live core, the real relay with its swap desk, and the live router, vault helper, vault and pools. Played, as
// in swap-hop-fork.browser.mjs: the Starfish blocks (a fork has no leader).   FORK_RPC=... SHOTS=/some/dir PAY=TAC PHONE=1 node tests/vault-hop-fork.browser.mjs
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { makeStarfishMove } from '../server/starfish-move.mjs';
import { withStarfishSwaps, memSwapStore, depositNullifier, pendingKey, ANNOUNCE_GAS, SEL } from '../server/starfish-swap.mjs';
import { answerAsks } from './helpers/ask-sheet.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname;
const PORT = 32000 + Math.floor(Math.random() * 900), ANVIL = PORT + 1000, SHOTS = process.env.SHOTS || null, ONLY = process.env.ONLY || '';
const CHAIN = '0x000000000000001a8f86d612db457d7c0252a282', BOXES = '0x0000000000004a589ba6e2eda4b4f4909bba600c', CALLS = '0x000000000001d6c63b3b5a3013ab50215c407afb';
const TOKEN = { 1: null, 3: '0x6b175474e89094c44da98b954eedeac495271d0f', 4: '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0' }, SLOT = { 3: '2', 4: '0' }, SYM = { 1: 'ETH', 3: 'DAI', 4: 'wstETH' }, KEY = { 1: 'eth', 3: 'dai', 4: 'wsteth' };
const WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', SWAP_ROUTER02 = '0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45';
// anvil's published development keys
const USER_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80', USER = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266';
const RELAY_KEY = '59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
const USER2 = '0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc';   // another published development account: it deploys the helper
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
const TAC = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279';
const PAY = process.env.PAY === 'TAC' ? { id: 2, sym: 'TAC', amt: '100', small: '12', wei: 100n * 10n ** 18n } : { id: 1, sym: 'ETH', amt: '0.1', small: '0.02', wei: 10n ** 17n };
// TAC keeps a balance at solady's slot: keccak256(owner . bytes8(0) . 0x87a211a2)
const tacSlot = (who) => cast('keccak', `0x${who.slice(2)}000000000000000087a211a2`);
const setTac = (who, wei) => rpc('anvil_setStorageAt', [TAC, tacSlot(who), '0x' + BigInt(wei).toString(16).padStart(64, '0')]);
const ok = (m) => console.log(`ok - ${m}`);
// the card's own import of the wallet (the same URL gives the same module, so its test hooks reach the wallet the card uses)
const WALLET_URL = /['"](\/starfish\/wallet\/starfish-v2-wallet\.js\?cb=[0-9a-f]{8})['"]/.exec(readFileSync(join(DAPP, 'swap/hop.js'), 'utf8'))[1];

const anvil = spawn('anvil', ['--fork-url', process.env.FORK_RPC || 'https://ethereum-rpc.publicnode.com', '--port', String(ANVIL), '--chain-id', '1', '--silent', '--no-storage-caching', '--auto-impersonate', '--hardfork', 'osaka', '--retries', '10'], { stdio: 'ignore' });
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
const bal = async (asset, who) => (TOKEN[asset] ? BigInt(await read(TOKEN[asset], '0x70a08231' + word(who))) : BigInt(await rpc('eth_getBalance', [who, 'latest'])));
const erc = async (token, who) => BigInt(await read(token, '0x70a08231' + word(who)));
// puts `wei` of the asset at `who`, as the block that lands an exit pays it: a token by its balance slot, ETH by the node
async function fund(asset, who, wei) {
  if (!TOKEN[asset]) return rpc('anvil_setBalance', [who, '0x' + wei.toString(16)]);
  await rpc('anvil_setStorageAt', [TOKEN[asset], cast('index', 'address', who, SLOT[asset]), '0x' + word(wei)]);
  assert.equal(await bal(asset, who), wei, `${SYM[asset]} balance slot`);
}
const head = async () => BigInt(await rpc('eth_blockNumber'));
const txsOf = async (from, afterBlock) => {
  const out = [], top = await head();
  for (let b = afterBlock + 1n; b <= top; b++) for (const t of (await rpc('eth_getBlockByNumber', ['0x' + b.toString(16), true])).transactions) if (t.from.toLowerCase() === from) out.push(t);
  return out;
};
let relay = null, skew = 0, helper = '';
const nodePosts = [], relayPosts = [], exits = [];
let liveFee = null, liveState = null;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const server = http.createServer((req, res) => {
  if (req.url.startsWith('/starfish-move/')) { if (req.method === 'POST') relayPosts.push(req.url); return relay(req, res); }
  let file = join(DAPP, decodeURIComponent(new URL(req.url, 'http://local').pathname));
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  if (helper && file.endsWith('/starfish/wallet/starfish-v2.js')) return res.end(readFileSync(file, 'utf8').replace(/liveRoute: '[^']*'/, `liveRoute: '${helper}'`));
  res.end(readFileSync(file));
}).listen(PORT);
const BASE = `http://127.0.0.1:${PORT}`;
const RPC_HOSTS = /^(tacit-node-gw\.onrender\.com|ethereum-rpc\.publicnode\.com|eth\.drpc\.org|1rpc\.io|rpc\.mevblocker\.io|eth-mainnet\.public\.blastapi\.io)$/;

let browser = null, born = 0n;
// log reads stay on the fork's own blocks: the public node behind it limits them
const localLogs = (body) => {
  const j = JSON.parse(body);
  for (const q of Array.isArray(j) ? j : [j]) {
    const f = q.method === 'eth_getLogs' && q.params?.[0];
    if (!f) continue;
    if (BigInt(f.fromBlock || 0) < born) f.fromBlock = '0x' + born.toString(16);
    if (/^0x/.test(f.toBlock || '') && BigInt(f.toBlock) < born) f.toBlock = f.fromBlock;
  }
  return JSON.stringify(j);
};
async function context({ phone = false, width = 390 } = {}) {
  const ctx = await browser.newContext({ viewport: phone ? { width, height: 844 } : { width: 1280, height: 1000 }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block' });
  await ctx.route('**/*', async (route) => {
    const req = route.request(), u = new URL(req.url());
    if (u.hostname === '127.0.0.1') return route.continue();
    if (RPC_HOSTS.test(u.hostname) && req.method() === 'POST') {
      // zQuoter's whole-market scan reads more slots than a fork can fetch in the card's time: a public node answers it (as in swap-card-fork.browser.mjs)
      const one = [JSON.parse(req.postData())].flat();
      if (one.length === 1 && one[0].method === 'eth_call' && BigInt(one[0].params[0].gas || 0) >= 5n * 10n ** 7n) {
        const x = await (await fetch('https://rpc.mevblocker.io', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...one[0], params: [one[0].params[0], 'latest'] }) })).text();
        return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: x });
      }
      const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: localLogs(req.postData()) });
      return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: await r.text() });
    }
    return route.abort();
  });
  await ctx.exposeFunction('__ethSign', (hex) => cast('wallet', 'sign', '--private-key', USER_KEY, hex));
  await ctx.exposeFunction('__ethRpc', async (method, params) => rpc(method, params));
  await ctx.exposeFunction('__exit', (asset, value, escrow, id) => { exits.push({ asset, value: BigInt(value), escrow: String(escrow).toLowerCase(), id }); });
  await ctx.exposeFunction('__node', (path, method) => {
    if (method === 'POST') { nodePosts.push(path); return { id: `0x${String(nodePosts.length).padStart(64, '0')}`, status: 'queued' }; }
    if (path.startsWith('/fee')) return liveFee;
    if (path.startsWith('/state')) return liveState;
    if (path.startsWith('/receipt')) return { status: 'queued' };
    return {};
  });
  await ctx.addInitScript(({ user, ms }) => {
    if (ms) { const real = Date.now.bind(Date); Date.now = () => real() + ms; }
    const route = async (url, init = {}) => {
      const u = new URL(url);
      const out = await window.__node(u.pathname.replace(/^\/v2-beta/, '') + u.search, init.method || 'GET', init.body || null);
      return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const v2 = { movePollMs: 2500, moveFetch: (url, init) => fetch(new URL(url).pathname, init) };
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
  }, { user: USER, ms: skew });
  return ctx;
}
async function open(ctx, path) {
  const page = await ctx.newPage();
  page.errors = []; page.asks = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  page.on('dialog', (d) => { page.asks.push(d.message()); d.accept(); });
  await answerAsks(page, { accept: true, onText: (t) => { page.asks.push(t); } });
  await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
  return page;
}
const txt = (page, sel) => page.locator(sel).innerText().catch(() => '');
const says = async (page) => `button "${await txt(page, '#vt-go')}" | end "${(await txt(page, '.vt-end')).replace(/\s+/g, ' ')}" | errors ${page.errors.join(' / ')}`;
async function until(what, fn, timeout = 240_000, page = null) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}${page ? ` | ${await says(page)}` : ''}`);
    await pause(700);
  }
}
const shot = async (page, name) => { if (SHOTS) await page.locator('.vt').screenshot({ path: join(SHOTS, `${name}.png`) }); };
const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', TO = '0x90f79bf6eb2c4f870365e785982e1f101e93b906';
const VAULT = '0x00000000693fe15869a74b28aeea6baed5a98696', RELAYED = /The relay buys once/;
// the deposit's block, played: the wallet holds the note the deposit would bring, and its waiting row is let go
async function playLanding(page, shares) {
  await page.evaluate(async ({ url, shares }) => {
    const glue = await import('/starfish/wallet/tacit_wallet_v2.js');
    glue.Wallet.prototype.balance = function (asset) { return BigInt(shares[Number(asset)] || 0); };
    glue.Wallet.prototype.notes = function () { return JSON.stringify(Object.entries(shares).map(([asset, value]) => ({ asset: Number(asset), value, spent: null, pos: 0 }))); };
    const wm = await import(url);
    wm.__test.setSpender(async (wallet, asset, value, escrow, options = {}) => {
      await options.beforePost?.();
      const id = `0x${[...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
      await window.__exit(Number(asset), String(value), String(escrow), id);
      options.onStage?.('accepted', { id });
      return { id, acceptedAt: Date.now(), receipt: null, payload: '0x', pending: { id } };
    });
    const hop = JSON.parse(localStorage.getItem('tacit-vault-hops-habit'))[0];
    const root = await (await import('/starfish/wallet/remember.js?cb=a3fe7d9a')).recall(async () => ({ holding: async () => ({ address: hop.owner }) }));
    const w = wm.default.forRoot(root.root);
    await w.ready;
    // the hop goes by the block's record of its own deposit's body: the body it saved is the one the wallet's own row is matched by, and that block is played
    const kept = Object.entries(localStorage).filter(([k]) => k.startsWith('tacit-v2-activity:')).flatMap(([, v]) => JSON.parse(v));
    const mine = kept.find((r) => String(r.id) === hop.depositId);
    if (String(mine?.marks?.body).replace(/^0x/, '') !== String(hop.body).replace(/^0x/, '')) throw new Error(`the body saved (${hop.body}) is not the row's (${mine?.marks?.body})`);
    if (await w.depositSeen(hop.body)) throw new Error('not landed yet');
    w.depositSeen = async (body) => body === hop.body;
  }, { url: WALLET_URL, shares });
}

try {
  for (let i = 0; ; i++) { try { await rpc('eth_chainId'); break; } catch (e) { if (i > 60) throw e; await pause(1000); } }
  born = await head();
  [liveFee, liveState] = await Promise.all(['fee', 'state'].map(async (p) => (await fetch(`https://api.tacit.finance/v2-beta/${p}`, { signal: AbortSignal.timeout(20_000) })).json()));
  const env = { STARFISH_MOVE_RELAY_KEY: RELAY_KEY, STARFISH_MOVE_RPC_URLS: RPC, STARFISH_MOVE_SEND_URLS: RPC, STARFISH_MOVE_SEALED_SEND_URLS: RPC };
  relay = withStarfishSwaps(makeStarfishMove({ env, pollMs: 700, log: (m) => console.log(`  relay: ${m}`) }), { env: { ...env, STARFISH_LIVE_ONCHAIN: '0' }, store: memSwapStore(), passMs: 1500, log: (m) => console.log(`  relay swaps: ${m}`) });
  await rpc('anvil_setCode', [relay.relay, '0x']); await rpc('anvil_setBalance', [relay.relay, '0xde0b6b3a7640000']);
  await rpc('anvil_setCode', [USER, '0x']); await rpc('anvil_setBalance', [USER, '0xde0b6b3a7640000']);
  // the pool's price record is 512 storage slots, which the fork would fetch one after another and answer nothing else meanwhile: they are fetched side by side first
  const POOL = '0x06b80cf1681df627da6fa7ef61d433a3005f02f4', slots = [];
  for (const period of [300, 14400]) {
    const r = await (await fetch(process.env.FORK_RPC || 'https://ethereum-rpc.publicnode.com', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_createAccessList', params: [{ to: POOL, data: `0x29a65241${word(period)}${word(256)}` }, 'latest'] }), signal: AbortSignal.timeout(20_000) })).json();
    for (const x of r.result.accessList) for (const k of x.storageKeys) slots.push([x.address, k]);
  }
  for (let i = 0; i < slots.length; i += 24) await Promise.all(slots.slice(i, i + 24).map((x) => rpc('eth_getStorageAt', [...x, 'latest'])));
  ok(`${slots.length} slots of the pool's record are at hand`);
  if (PAY.id === 2) { await setTac(USER, 2n * PAY.wei); assert.equal(await erc(TAC, USER), 2n * PAY.wei, 'TAC balance slot'); }
  browser = await chromium.launch({ channel: 'chrome' });
  const ctx = await context({ phone: process.env.PHONE === '1' });
  const page = await open(ctx, '/shop/#habit/vault');
  await page.waitForSelector('#vt-star', { timeout: 120_000 });
  await page.waitForSelector('#vt-go');
  if (/Connect/.test(await txt(page, '#vt-go'))) { await page.fill('#vt-amount', PAY.amt); await until('connected', async () => { if (!/Connect/.test(await txt(page, '#vt-go'))) return true; await page.click('#vt-go').catch(() => {}); await pause(2500); return false; }, 90_000, page); }
  if (PAY.id === 2) await page.click('#vt-pay-tac');
  await page.check('#vt-star');
  assert.equal(await page.getAttribute('#vt-src-wallet', 'aria-pressed'), 'true', 'a connected wallet is what pays');
  await page.fill('#vt-amount', PAY.small);
  await until('fees over a tenth are called out', async () => /The fees are mostly flat: \d+% of this amount/.test(await txt(page, '.vt-end')) || /less than the fees/.test(await txt(page, '.vt-end')), 60_000, page);
  await page.fill('#vt-amount', PAY.amt);
  await until('the terms', async () => /At least [\d,.]+ vHABIT/.test((await txt(page, '.vt-end')).replace(/\s+/g, ' ')), 60_000, page);
  assert.equal(await page.isDisabled('#vt-go'), true, 'no address yet');
  await page.fill('#vt-to', USER); await until('its own address is no private buy', async () => /hides nothing/.test(await txt(page, '.vt-end')) && await page.isDisabled('#vt-go'), 20_000, page);
  await page.fill('#vt-to', TO); await until('ready', async () => !(await page.isDisabled('#vt-go')) && /^Buy privately$/.test(await txt(page, '#vt-go')), 20_000, page);
  ok(`terms: ${(await txt(page, '.vt-end')).replace(/\s+/g, ' ').slice(0, 260)}`);
  await shot(page, '1-terms');
  const before = await head();
  await page.click('#vt-go');
  const hop = await until('the deposit is out', () => page.evaluate(() => { const r = JSON.parse(localStorage.getItem('tacit-vault-hops-habit') || '[]')[0]; return r?.stage === 'waiting' ? r : null; }), 240_000, page);
  const receipt = await until('the deposit is mined', () => rpc('eth_getTransactionReceipt', [hop.depositTx]), 60_000, page), dep = await rpc('eth_getTransactionByHash', [hop.depositTx]);
  assert.equal(receipt.status, '0x1'); assert.equal(dep.from.toLowerCase(), USER); assert.equal(dep.to.toLowerCase(), PAY.id === 1 ? CHAIN : '0x0000000000005d6d505cda49ff6c6b2fa23c3632');
  if (PAY.id === 1) assert.equal(BigInt(dep.value), PAY.wei, 'exactly what was typed'); else assert.equal(await erc(TAC, USER), PAY.wei, 'exactly the TAC typed left the wallet');
  await until('its row', async () => /Waiting for the next Starfish block/.test(await txt(page, '.vt-hops')), 30_000, page);
  ok('the deposit is sent, and its row waits for a block'); await shot(page, '2-waiting');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await until('the row is back', async () => /Waiting for the next Starfish block/.test(await txt(page, '.vt-hops')), 120_000, page);
  await playLanding(page, { [PAY.id]: String(BigInt(hop.lands) + 100_000_000n) });
  await until('landed', async () => /Landed in your private balance/.test(await txt(page, '.vt-hops')), 120_000, page);
  ok('after a reload the row follows the deposit to landed'); await shot(page, '3-landed'); assert.equal(exits.length, 0, 'nothing left by itself after a reload');
  const asked = page.asks.length; await page.click('[data-hop-send]');
  const exit = await until('the spend', async () => exits[0], 180_000, page);
  assert.match(page.asks.slice(asked)[0], /received as vHABIT[\s\S]*At least [\d,.]+ vHABIT; the pool quotes/, 'asked with the floor');
  assert.equal(exit.value, BigInt(hop.lands) - BigInt(liveFee.assets.find((a) => a.asset === PAY.id).fee), 'its own deposit less the fee to send, and no more');
  const job = await until('the relay holds it', async () => [...relay.swaps.jobs.values()].find((j) => j.escrow === exit.escrow), 60_000, page), intent = job.intent;
  assert.equal(String(intent.to).toLowerCase(), TO); assert.equal(String(intent.refund).toLowerCase(), TO);
  const agreed = Number(/At least ([\d,.]+) vHABIT/.exec(page.asks.slice(asked)[0])[1].replace(/,/g, '')), had = await erc(VAULT, TO);
  if (PAY.id === 2) await setTac(exit.escrow, intent.amount); else await rpc('anvil_setBalance', [exit.escrow, '0x' + BigInt(intent.amount).toString(16)]);
  await until('done', async () => /Done\. [\d,.]+ vHABIT went to/.test(await txt(page, '.vt-hops')), 240_000, page);
  const got = Number(await erc(VAULT, TO) - had) / 1e18; assert.ok(got >= agreed * 0.9999 && got >= Number(hop.floor) / 1e18 * 0.98, `at least what was agreed: ${got} for ${agreed}`);
  assert.equal(await erc(VAULT, USER), 0n, 'nothing of it touched the paying wallet'); assert.equal((await txsOf(USER, before)).length, 1, 'the paying wallet sent one transaction, the deposit');
  ok(`bought: ${got} vHABIT to ${TO} (agreed ${agreed}, shown at the start ${Number(hop.floor) / 1e18})`); await shot(page, '4-done');
  assert.deepEqual(page.errors, []);
  console.log('PASS');
} finally {
  await browser?.close().catch(() => {});
  relay?.swaps?.stop();
  server.close();
  anvil.kill();
}
