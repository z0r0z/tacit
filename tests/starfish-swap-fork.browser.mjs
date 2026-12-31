#!/usr/bin/env node
// A private swap inside Starfish beta, end to end on an anvil fork of mainnet, through the real Swap tab: the real page, card and wasm wallet in headless Chrome, the real
// relay with its swap desk (server/starfish-move.mjs + server/starfish-swap.mjs), and the live TacitV2Calls, SwapRouter02, TacitV2Boxes and TacitBlocksV2 contracts.
//
// What is real: the tab and its price line, the wallet's question, the swap's one-time addresses and intent (the wallet's own `swapPrivate`: slot, tight room, Uniswap quote,
// floor), the hand-over to the relay, the relay's `execute` on the fork, the bought coin at its one-time address, and the page bringing it in by itself: the wallet proves the
// completion, the relay sends it, and the live boxes contract deposits it into the live core. The same again for a swap whose price goes past its floor: the relay returns the
// coin that left after the deadline, and the page brings that back in (there the fall in price is played too: written into the Uniswap pool, see section C).
//
// What is played: the spend that takes the coin out of the pool. A fork has no leader to land a block, and this wallet holds no notes there, so the wallet's balance is
// set (the wasm `Wallet.balance`) and the spend itself is stood in for (`__test.setSpender`): the test then puts the exit's coin in the escrow, as the block that lands it
// would. For the same reason nothing here sees the last step, the block that takes the deposit in: the row is followed up to "waiting for a block". The Starfish node is
// answered here with the live node's own fee and state, read once; nothing is queued on it.
//
// Section `away` closes the page right after the swap starts: the relay alone brings the coin in, from deposits the page prepared and handed it. There the relay has
// a node, a stand-in that asks the live node to check each prepared spend (`POST /forced`: the proof is verified and the deposit it takes in is named, and nothing
// is queued), so what the relay would post is what the node reads.
//   FORK_RPC=https://ethereum-rpc.publicnode.com SHOTS=/some/dir node tests/starfish-swap-fork.browser.mjs
//   ONLY=swap | phone | wsteth | back | lost | away | any   runs one section (`any` needs `forge build` in contracts/starfish first)
// Needs anvil and cast (Foundry), Google Chrome and playwright-core (PLAYWRIGHT=path, default /Users/z/zFi/node_modules/playwright-core).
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
const ok = (m) => console.log(`ok - ${m}`);
// the card's own import of the wallet (the same URL gives the same module, so its test hooks reach the wallet the card uses)
const WALLET_URL = /['"](\/starfish\/wallet\/starfish-v2-wallet\.js\?cb=[0-9a-f]{8})['"]/.exec(readFileSync(join(DAPP, 'starfish/card.js'), 'utf8'))[1];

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

// the helper that takes a route chosen at run time, deployed on the fork by section `any` and named to the page in the config it loads
let helper = '';
let relay = null, skew = 0;   // skew: how far the fork's clock was moved on (the section where a swap's time runs out); the relay and the page follow it
const nodePosts = [], relayPosts = [], exits = [];
let liveFee = null, liveState = null;
// what the card should say a swap takes, worked out here from the fee the page is served: two blocks at the leader's estimate (or the usual 5.5 and 17 minutes with none), the swap and the hand-over
const swapWait = () => {
  const est = Number(liveFee?.estimateSeconds) > 0 ? Number(liveFee.estimateSeconds) / 60 : 0;
  const minutes = (est || 5.5) + 1 + 1.25 + 1 + (est || 17);
  return `about ${Math.max(5, Math.round(minutes / 5) * 5)} minutes`;
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const server = http.createServer((req, res) => {
  if (req.url.startsWith('/starfish-move/')) { if (req.method === 'POST') relayPosts.push(req.url); return relay(req, res); }
  let file = join(DAPP, decodeURIComponent(new URL(req.url, 'http://local').pathname));
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  // a read that names one of the wallet's boxes goes by the private route or not at all: that route cannot see a fork, so here the fork answers it like any other
  if (file.endsWith('/dapp/private-route.js')) { const src = readFileSync(file, 'utf8'), held = 'const hold = post && !local && ('; assert.ok(src.includes(held)); return res.end(src.replace(held, 'const hold = false && (')); }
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
  await answerAsks(page, { accept: true, onText: (t) => { page.asks.push(t); } });   // the page asks in its own sheet (ask.js): answered yes, its words kept
  await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
  return page;
}
const shot = async (page, name) => { if (SHOTS) await page.locator('#sf-card').screenshot({ path: join(SHOTS, `${name}.png`) }); };
const noOverflow = async (page, what) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), `${what}: horizontal overflow`);
const txt = (page, sel) => page.locator(sel).innerText().catch(() => '');
const says = async (page) => `button "${await txt(page, '#sfc-go')}" | say "${await txt(page, '#sfc-say')}" | line "${(await txt(page, '#sfc-line')).replace(/\s+/g, ' ')}" | rows "${(await txt(page, '#sfc-acts')).replace(/\s+/g, ' ')}"`;
async function until(what, fn, timeout = 240_000, page = null) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}${page ? ` | ${await says(page)}` : ''}`);
    await pause(700);
  }
}
// the deposit the boxes contract made into the core for this one-time address (the core's Deposited log, asset and sender indexed, the refund address in its data)
async function completed(asset, box, after, timeout = 300_000, page = null) {
  return until(`the box ${box} is completed`, async () => {
    const logs = await rpc('eth_getLogs', [{ address: CHAIN, fromBlock: '0x' + after.toString(16), topics: ['0x6d416aa11f7b944874fb73a05959b85779562f9bec1bcfe93dfa8ad5ad743c37', '0x' + word(asset), '0x' + word(BOXES)] }]);
    const hit = logs.find((l) => l.data.slice(2 + 3 * 64 + 24, 2 + 4 * 64) === box.slice(2).toLowerCase());
    return hit ? { tx: await rpc('eth_getTransactionByHash', [hit.transactionHash]), units: BigInt('0x' + hit.data.slice(2 + 64, 2 + 128)) } : null;
  }, timeout, page);
}
// The wallet as the card loads it, with a private balance to swap and the spend that takes it out stood in for (see the head of this file).
async function playWallet(page, shares) {
  await page.evaluate(async ({ url, shares }) => {
    const glue = await import('/starfish/wallet/tacit_wallet_v2.js');
    if (typeof glue.Wallet?.prototype?.balance !== 'function') throw new Error('the wasm wallet has no balance() to stand in for');
    glue.Wallet.prototype.balance = function (asset) { return BigInt(shares[Number(asset)] || 0); };
    const wm = await import(url);
    wm.__test.setSpender(async (wallet, asset, value, escrow, options = {}) => {
      await options.beforePost?.();   // (the wallet's own order: the intent is handed to the relay before anything is sent)
      const id = `0x${[...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
      await window.__exit(Number(asset), String(value), String(escrow), id);
      options.onStage?.('accepted', { id });
      return { id, acceptedAt: Date.now(), receipt: null, payload: '0x', pending: { id } };
    });
  }, { url: WALLET_URL, shares });
}
async function signIn(page, want) {
  await page.waitForSelector('#sf-card:not([hidden])');
  for (let i = 0; i < 8 && !want.test(await txt(page, '#sfc-go')); i++) { await page.click('#sfc-go').catch(() => {}); await pause(5000); }
  assert.match(await txt(page, '#sfc-go'), want, `signed in: ${await says(page)}`);
  await page.waitForFunction(() => !document.querySelector('#sfc-bal .sfc-load') && !document.getElementById('sfc-bal').hidden, null, { timeout: 180_000 });   // the first scan is done: the balances are figures
}
const figure = (s) => Number(String(s).replace(/[^\d.]/g, ''));
const lineRows = (page) => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#sfc-line dl > div')].map((d) => [d.querySelector('dt').textContent.trim(), d.querySelector('dd').textContent.trim()])));
const rowOf = (page) => page.evaluate(() => { const li = [...document.querySelectorAll('#sfc-acts > li')].find((x) => String(x.dataset.key).startsWith('ps:')); return li ? { text: li.innerText.replace(/\s+/g, ' ').trim(), step: li.querySelector('ol [aria-current]')?.textContent || '', bar: li.querySelector('.sfc-prog span')?.textContent || '', left: li.querySelector('.sfc-prog em')?.textContent || '', leg: li.querySelector('.sfc-prog')?.dataset.leg || '', done: !!li.querySelector('.sfc-prog[data-done]') } : null; });

// One swap through the tab: `from` → `to` for `amount` (as typed). Answers what moved.
async function swapThroughTheTab(page, { from, to, amount, name, back = false, lost = null }) {
  const relayHad = { from: await bal(from, relay.relay) };
  // 1. the tab: the coin that leaves, the coin to swap into, the amount, and what it comes to
  await page.click('[data-tab="swap"]');
  await page.click(`#sfc-coins [data-asset="${KEY[from]}"]`);
  if ((await txt(page, '#sfc-ps-name')) !== SYM[to]) { await page.click('#sfc-ps-coin'); await page.click(`#sfc-ps-menu [data-ps="${KEY[to]}"]`); }
  assert.equal(await txt(page, '#sfc-ps-name'), SYM[to]);
  assert.equal(await page.locator('#sfc-coins [data-asset="tac"]').isVisible(), false, 'TAC is not offered on the Swap tab');
  assert.equal(await page.locator(`#sfc-ps-menu [data-ps="${KEY[from]}"]`).evaluate((e) => e.hidden), true, 'a coin is not swapped into itself');
  await page.fill('#sfc-amt', amount);
  await until('the price line', async () => /private/.test((await lineRows(page))['You get'] || ''), 60_000, page);
  const line = await lineRows(page);
  assert.match(line['You get'], new RegExp(`^\\u2248 [\\d,.]+ ${SYM[to]} private$`));
  assert.match(line['At least'], new RegExp(`^[\\d,.]+ ${SYM[to]} at today\u2019s fees$`), 'the figure after the fee to bring it in is said to be today\u2019s');
  assert.match(line.Fees, new RegExp(`^\\u2248 [\\d.]+ ${SYM[from]} \\+ [\\d.]+ ${SYM[to]}$`));
  assert.equal(line['Arrives in'], swapWait(), 'the wait follows the leader’s estimate of a block');
  assert.ok(figure(line['At least']) < figure(line['You get']) && figure(line['At least']) > figure(line['You get']) * 0.96, `the floor is a few percent under the estimate, no more: ${line['At least']} vs ${line['You get']}`);
  assert.equal(await txt(page, '#sfc-go'), `Swap to ${SYM[to]}`);
  assert.equal(await page.locator('#sfc-to-row').isVisible(), false, 'no recipient is asked for');
  await shot(page, `${name}-1-price`);
  await noOverflow(page, `${name} price`);

  // 2. one press and one yes: the wallet builds the swap, the relay takes it, and the coin "leaves"
  const exitsBefore = exits.length, asksBefore = page.asks.length, block = await head();
  await page.click('#sfc-go');
  await until('the swap is started', async () => /Swap started/.test(await txt(page, '#sfc-say')) || (exits.length > exitsBefore && null), 240_000, page);
  const asked = page.asks.slice(asksBefore);
  assert.equal(asked.length, 1, `one question: ${JSON.stringify(asked)}`);
  assert.match(asked[0], new RegExp(`^Swap [\\d,.]+ ${SYM[from]} to ${SYM[to]}\\n`));
  assert.match(asked[0], /No account of yours is in it/);
  assert.match(asked[0], new RegExp(`You get about [\\d,.]+ ${SYM[to]} in your private balance, and at least [\\d,.]+ ${SYM[to]} at today\u2019s fees\\. The swap itself pays no less than [\\d,.]+ ${SYM[to]};`));
  assert.equal(exits.length, exitsBefore + 1, 'one spend was made');
  const exit = exits.at(-1);
  assert.equal(exit.asset, from);
  assert.match(await txt(page, '#sfc-say'), new RegExp(`your ${SYM[to]} arrives in ${swapWait()}\\. Keep Starfish open, or come back to it later\\.$`));
  assert.equal(await page.inputValue('#sfc-amt'), '', 'the form is free again');
  // the relay holds the swap, handed over before the spend
  const job = [...relay.swaps.jobs.values()].find((j) => j.escrow === exit.escrow);
  assert.ok(job, 'the relay holds the swap');
  const intent = job.intent, toBox = intent.to.toLowerCase(), fromBox = intent.refund.toLowerCase();
  assert.equal(String(intent.canceller).toLowerCase(), relay.relay, 'the relay may cancel a swap that came up short');
  assert.ok(BigInt(intent.bounty) > 0n && BigInt(intent.bounty) < BigInt(intent.amount) / 20n, 'a bounty in the coin that leaves, a small part of it');
  assert.ok(![toBox, fromBox, exit.escrow].includes(USER), 'none of the swap addresses is the connected account');
  assert.ok(!JSON.stringify(intent).toLowerCase().includes(USER.slice(2)), 'the connected account is nowhere in the intent');
  // what the intent asks of the escrow is just under what the typed amount pays out (the 0.1% exit fee, and a few units of room): not half a percent under it
  const typedWei = BigInt(Math.round(Number(amount) * 1e8)) * 10n ** 10n, asks = BigInt(intent.amount);
  assert.ok(asks < typedWei * 999n / 1000n + 10n ** 12n && asks > typedWei * 9985n / 10000n, `the intent asks for ${asks} of ${typedWei} typed`);
  let row = await until('the swap has its row', async () => rowOf(page), 30_000, page);
  assert.equal(row.step, 'Leaving'); assert.equal(row.leg, 'leaving');
  assert.match(row.text, new RegExp(`^Swap [\\d,.]+ ${SYM[from]} \\u2192 \\u2248 [\\d,.]+ ${SYM[to]}`));
  // the page is what brings the bought coin in: the row, the question and the line after the press all say to keep it or come back
  assert.match(row.text, new RegExp(`Keep Starfish open, or come back to it later: your ${SYM[to]} is brought in while this page is open\\.`));
  assert.match(asked[0], /Keep Starfish open, or come back to it later: the swap finishes while this page is open\./);
  assert.match(row.left, /^~\d+ min$/);
  assert.equal(await page.evaluate(() => document.querySelectorAll('#sfc-acts > li').length), await page.evaluate(() => document.querySelectorAll('#sfc-acts > li[data-key^="ps:"]').length), 'the swap is one row');
  await shot(page, `${name}-2-leaving`);
  assert.equal(await bal(to, toBox), 0n); assert.equal(await bal(from, fromBox), 0n);

  // (a browser that loses what it kept while the coin is leaving: see section D)
  if (lost) await lost({ page, exit, intent });

  // 3. the block that lands the exit pays the escrow (played), a few units over what the intent asks, as a rate that rose a little does
  const spare = 4n * 10n ** 10n;
  if (back) await back.before({ from, to, intent });
  await fund(from, exit.escrow, asks + spare);
  if (back) return back.after({ page, from, to, exit, intent, toBox, fromBox, asks, spare, block, name, relayHad });

  // 4. the relay runs the swap: the bought coin is at its one-time address, the bounty is the relay's
  await until('the relay runs the swap', async () => BigInt(await read(CALLS, '0xabbdf9af' + word(exit.escrow))) !== 0n, 120_000, page);
  const bought = await bal(to, toBox);
  assert.ok(bought > 0n, 'the bought coin is at its one-time address');
  assert.ok(Number(bought) / 1e18 >= figure(line['At least']), `at least the floor the line showed: ${Number(bought) / 1e18} vs ${line['At least']}`);
  const run = (await txsOf(relay.relay, block)).find((t) => t.to?.toLowerCase() === CALLS && t.input.slice(2, 10) === SEL.execute);
  assert.ok(run, 'the relay sent the run');
  assert.ok(!run.input.toLowerCase().includes(USER.slice(2)), 'the connected account is nowhere in the run');
  if (from !== 1) assert.equal(await bal(from, relay.relay) - relayHad.from, BigInt(intent.bounty), 'the relay was paid the bounty');
  assert.equal(await bal(from, exit.escrow), 0n, 'nothing of the exit is left in the escrow');
  assert.equal(await erc(WETH, exit.escrow), 0n); assert.equal(await erc(WETH, SWAP_ROUTER02), 0n);
  assert.equal(await bal(from, fromBox), spare, 'what the swap left of the exit is at the other one-time address');

  // 5. the page brings it in by itself: proven in the page, sent by the relay, deposited by the live boxes contract into the live core
  const done = await completed(to, toBox, block, 420_000, page);
  assert.equal(done.tx.from.toLowerCase(), relay.relay, 'the relay sent the completion');
  assert.equal(done.tx.to.toLowerCase(), BOXES);
  assert.ok(!done.tx.input.toLowerCase().includes(USER.slice(2)), 'the connected account is nowhere in the completion');
  const left = await bal(to, toBox);
  assert.ok(done.units * 10n ** 10n <= bought && done.units * 10n ** 10n > bought * 97n / 100n, `the deposit is what was bought, less the relay's tip: ${done.units} units of ${bought} wei`);
  assert.ok(left < 10n ** 10n, `the one-time address is empty but for less than a unit: ${left}`);
  row = await until('the row says a block is awaited', async () => { const r = await rowOf(page); return r?.leg === 'landing' ? r : null; }, 90_000, page);
  assert.equal(row.step, 'Arriving');
  assert.equal(row.bar, `Waiting for a block to take your ${SYM[to]} in`);
  assert.match(row.text, /You can close this page now\. It shows as done here once its block lands\./);
  assert.ok(!/Keep Starfish open/.test(row.text), 'once the coin is on its way in the row no longer asks for the page');
  assert.equal(await page.evaluate(() => document.querySelectorAll('#sfc-acts > li').length), await page.evaluate(() => document.querySelectorAll('#sfc-acts > li[data-key^="ps:"]').length), 'still one row: the deposit that brings it in has none of its own');
  assert.match(await txt(page, `#sfc-bal [data-bal="${to}"]`), /arriving/, 'the bought coin counts as arriving in the balance');
  await shot(page, `${name}-3-landing`);
  await noOverflow(page, `${name} landing`);
  assert.deepEqual(page.asks.slice(asksBefore).length, 1, 'nothing more was asked');
  return { bought, units: done.units, line, intent };
}

try {
  for (let i = 0; ; i++) { try { await rpc('eth_chainId'); break; } catch (e) { if (i > 60) throw e; await pause(1000); } }
  born = await head();
  // the live node's own fee and state, read once: what the page would be told (pools, shares, fees), for the block the fork is at
  [liveFee, liveState] = await Promise.all(['fee', 'state'].map(async (p) => (await fetch(`https://api.tacit.finance/v2-beta/${p}`, { signal: AbortSignal.timeout(20_000) })).json()));
  assert.ok(liveFee?.assets?.length >= 4, 'the live node answered its fees');
  const env = { STARFISH_MOVE_RELAY_KEY: RELAY_KEY, STARFISH_MOVE_RPC_URLS: RPC, STARFISH_MOVE_SEND_URLS: RPC, STARFISH_MOVE_SEALED_SEND_URLS: RPC };   // (the private endpoints, both kinds, are the fork here: nothing is sent anywhere else)
  const clock = () => Date.now() + skew;
  relay = withStarfishSwaps(makeStarfishMove({ env, pollMs: 700, now: clock, log: (m) => console.log(`  relay: ${m}`) }), { env: { ...env, STARFISH_LIVE_ONCHAIN: '0' }, store: memSwapStore(), now: clock, passMs: 1500, log: (m) => console.log(`  relay swaps: ${m}`) });
  assert.ok(relay.swaps, 'the relay runs swaps');
  if (!ONLY || ONLY === 'any') {
    const art = JSON.parse(readFileSync(new URL('../contracts/starfish/out/TacitV2LiveRoute.sol/TacitV2LiveRoute.json', import.meta.url), 'utf8'));
    await rpc('anvil_setBalance', [USER2, '0xde0b6b3a7640000']);
    const tx = await rpc('eth_sendTransaction', [{ from: USER2, data: art.bytecode.object + word(CALLS), gas: '0x2dc6c0' }]);
    helper = (await until('the helper is deployed', () => rpc('eth_getTransactionReceipt', [tx]), 60_000)).contractAddress.toLowerCase();
    env.STARFISH_LIVE_ROUTE = helper;
    relay.swaps.stop();
    relay = withStarfishSwaps(makeStarfishMove({ env, pollMs: 700, now: clock, log: (m) => console.log(`  relay: ${m}`) }), { env: { ...env, STARFISH_LIVE_ONCHAIN: '0' }, store: memSwapStore(), now: clock, passMs: 1500, log: (m) => console.log(`  relay swaps: ${m}`) });
  }
  await rpc('anvil_setCode', [relay.relay, '0x']); await rpc('anvil_setBalance', [relay.relay, '0xde0b6b3a7640000']);
  await rpc('anvil_setCode', [USER, '0x']); await rpc('anvil_setBalance', [USER, '0xde0b6b3a7640000']);
  const userNonce = BigInt(await rpc('eth_getTransactionCount', [USER, 'latest']));
  browser = await chromium.launch({ channel: 'chrome' });
  // a private balance to swap from: 20,000 DAI, 5 ETH and 5 wstETH, in the pool's shares
  const SHARES = { 1: '500000000', 3: '2000000000000', 4: '500000000' };
  let ctx, page;

  if (!ONLY || ONLY === 'swap') {
    // A. desktop: DAI to ETH, the whole way
    ctx = await context();
    page = await open(ctx, '/starfish/?tab=swap&asset=dai');
    await playWallet(page, SHARES);
    await signIn(page, /^Swap to ETH$/);
    assert.equal(await page.locator('#sfc-tabs [data-tab="swap"]').getAttribute('aria-selected'), 'true', 'a link opens the Swap tab');
    const spendsBefore = nodePosts.length;
    const a = await swapThroughTheTab(page, { from: 3, to: 1, amount: '1500', name: 'desktop-dai-eth' });
    assert.equal(nodePosts.length, spendsBefore + 1, 'the node was told of one spend: the deposit that brings the ETH in');
    assert.equal(BigInt(await rpc('eth_getTransactionCount', [USER, 'latest'])), userNonce, 'the connected account sent no transaction');
    ok(`DAI to ETH through the Swap tab: 1,500 DAI bought ${Number(a.bought) / 1e18} ETH (line: ${a.line['You get']}, at least ${a.line['At least']}, fees ${a.line.Fees}); the relay ran it and the page brought ${Number(a.units) / 1e8} ETH into the live core by itself`);

    // a reload in the middle: the row is found again from what the wallet keeps, where it was
    await page.reload({ waitUntil: 'domcontentloaded' });
    await playWallet(page, SHARES);
    await signIn(page, /^(Deposit|Swap to \w+)$/);
    const again = await until('the row is back after a reload', async () => { const r = await rowOf(page); return r?.leg === 'landing' ? r : null; }, 120_000, page);
    assert.equal(again.step, 'Arriving');
    assert.equal(relayPosts.filter((p) => p === '/starfish-move/complete').length, 1, 'the completion was not made twice');
    ok('after a reload the swap is one row again, where it was, and nothing is sent twice');
    assert.deepEqual(page.errors, []);
    await ctx.close();
  }

  if (!ONLY || ONLY === 'phone') {
    // B. a phone: wstETH to ETH, and the five tabs fit
    for (const width of [350, 390]) {
      ctx = await context({ phone: true, width });
      page = await open(ctx, '/starfish/?tab=swap&asset=wsteth');
      await page.waitForSelector('#sf-card:not([hidden])');
      await noOverflow(page, `phone ${width}`);
      const tabs = await page.evaluate(() => [...document.querySelectorAll('#sfc-tabs button')].map((b) => ({ name: b.textContent, fits: b.scrollWidth <= b.clientWidth + 1, w: b.clientWidth })));
      assert.deepEqual(tabs.map((t) => t.name), ['Deposit', 'Send', 'Swap', 'Withdraw', 'Receive']);
      assert.ok(tabs.every((t) => t.fits), `every tab's word fits at ${width}px: ${JSON.stringify(tabs)}`);
      if (SHOTS) await page.locator('#sf-card').screenshot({ path: join(SHOTS, `phone-${width}-tabs.png`) });
      if (width !== 390) { await ctx.close(); continue; }
      await playWallet(page, SHARES);
      await signIn(page, /^Swap to ETH$/);
      const b = await swapThroughTheTab(page, { from: 4, to: 1, amount: '0.5', name: 'phone-wsteth-eth' });
      ok(`wstETH to ETH on a phone: 0.5 wstETH bought ${Number(b.bought) / 1e18} ETH (line: ${b.line['You get']}, at least ${b.line['At least']}); brought in by itself, ${Number(b.units) / 1e8} ETH`);
      assert.deepEqual(page.errors, []);
      await ctx.close();
    }
    ok('the five tabs fit a 350 px and a 390 px phone with no sideways scroll');
  }

  if (!ONLY || ONLY === 'wsteth') {
    // B2. ETH to wstETH in size: the bought coin is a token whose deposit goes by wstETH's rate, and the amount is a real user's (2026-12-27, 2.56 ETH)
    ctx = await context();
    page = await open(ctx, '/starfish/?tab=swap&asset=eth');
    await playWallet(page, SHARES);
    await signIn(page, /^Swap to \w+$/);
    const w = await swapThroughTheTab(page, { from: 1, to: 4, amount: '2.56', name: 'desktop-eth-wsteth' });
    assert.equal(BigInt(await rpc('eth_getTransactionCount', [USER, 'latest'])), userNonce, 'the connected account sent no transaction');
    ok(`ETH to wstETH in size: 2.56 ETH bought ${Number(w.bought) / 1e18} wstETH (line: ${w.line['You get']}, at least ${w.line['At least']}, fees ${w.line.Fees}); the relay ran it and the page brought ${Number(w.units) / 1e8} wstETH into the live core by itself`);
    assert.deepEqual(page.errors, []);
    await ctx.close();
  }

  if (!ONLY || ONLY === 'back') {
    // C. a swap whose price goes past its floor (ETH to DAI, held to 3%): it does not run, the relay returns the ETH after the deadline, and the page brings it back in
    ctx = await context();
    page = await open(ctx, '/starfish/?tab=swap&asset=eth');
    await playWallet(page, SHARES);
    await signIn(page, /^Swap to DAI$/);
    const r = await swapThroughTheTab(page, {
      from: 1, to: 3, amount: '1', name: 'desktop-eth-dai-back',
      back: {
        // Before the exit lands, ETH falls 4% against the dollar. The move is played by writing the new price into the WETH/USDC pool the route goes through (its
        // `slot0`: the square-root price and the tick that goes with it): a sale large enough to move that pool reads too much of it through a fork to finish in a test.
        // What refuses the swap afterwards is the real router, on its own floor.
        before: async ({ intent }) => {
          const call = intent.calls[0].data, floor = BigInt('0x' + call.slice(10 + 64 * 4, 10 + 64 * 5)), dx = BigInt('0x' + call.slice(10 + 64 * 3, 10 + 64 * 4));
          const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', path = WETH.slice(2) + '0001f4' + USDC.slice(2) + '000064' + TOKEN[3].slice(2);
          const quoted = async () => BigInt('0x' + (await read('0x61fFE014bA17989E743c5F6cB21bF9697530B21e', '0xcdca1753' + word(64) + word(dx) + word(path.length / 2) + path.padEnd(Math.ceil(path.length / 64) * 64, '0'))).slice(2, 66));
          const first = await quoted();
          assert.ok(first >= floor, `the swap would run before the price moves: ${first} against a floor of ${floor}`);
          const pool = '0x' + (await read('0x1F98431c8aD98523631AE4a59f267346ea31F984', '0x1698ee82' + word(USDC) + word(WETH) + word(500))).slice(26);
          const slot0 = BigInt(await rpc('eth_getStorageAt', [pool, '0x0', 'latest'])), M160 = (1n << 160n) - 1n, M24 = (1n << 24n) - 1n;
          // (USDC is token0: the pool's price is WETH for a USDC, which rises as ETH falls)
          const sqrt = (slot0 & M160) * 10200n / 10000n, tick = BigInt.asIntN(24, (slot0 >> 160n) & M24) + 396n;   // ETH falls 4%: past a 3% floor
          await rpc('anvil_setStorageAt', [pool, '0x0', '0x' + word((slot0 & ~(M160 | (M24 << 160n))) | sqrt | (BigInt.asUintN(24, tick) << 160n))]);
          const now = await quoted();
          assert.ok(now < floor && now > floor * 95n / 100n, `the swap would now buy ${now}, a little under its floor of ${floor}`);
          console.log(`  the price moved: the swap would now buy ${Number(now) / 1e18} DAI, under its floor of ${Number(floor) / 1e18} (it was ${Number(first) / 1e18})`);
        },
        after: async ({ page, from, to, exit, intent, fromBox, toBox, asks, spare, block, name }) => {
          // the relay tries, the price is past the floor, and the row says so calmly, with when it comes back
          let row = await until('the row says the price is awaited', async () => { const r = await rowOf(page); return /Waiting for the price/.test(r?.bar || '') ? r : null; }, 180_000, page);
          assert.equal(row.step, 'Swapping');
          assert.match(row.text, /The price moved past your minimum\. The swap runs as soon as it comes back\. If it has not by \d{1,2}[:.]\d{2}/);
          assert.equal(BigInt(await read(CALLS, '0xabbdf9af' + word(exit.escrow))), 0n, 'the swap did not run');
          assert.equal(await bal(from, exit.escrow), asks + spare, 'the ETH is still in its escrow');
          // the relay published the swap (`announce`, which moves nothing) and sent no run: a run would revert at this price
          const relaySent = await txsOf(relay.relay, block);
          for (const t of relaySent) assert.equal((await rpc('eth_getTransactionReceipt', [t.hash])).status, '0x1', 'nothing the relay sent reverted');
          assert.deepEqual(relaySent.map((t) => t.input.slice(2, 10)).filter((x) => x !== SEL.announce), [], 'the relay sent nothing but the publication: no run that would revert');
          assert.ok(relaySent.length <= 1, 'the swap is published once');
          await shot(page, `${name}-3-price`);
          // the deadline passes (two hours): the fork's clock, the relay's and the page's all move on
          const ms = (2 * 3600 + 120) * 1000;
          await rpc('evm_increaseTime', [ms / 1000]); await rpc('evm_mine', []);
          skew += ms;
          await page.evaluate((add) => { const was = Date.now.bind(Date); Date.now = () => was() + add; }, ms);
          await until('the relay returns the ETH', async () => (await bal(from, fromBox)) > 0n, 180_000, page);
          const back = await bal(from, fromBox);
          assert.equal(back, asks + spare, 'all of it came back to the one-time address of the coin that left (the return is free)');
          assert.equal(await bal(to, toBox), 0n, 'nothing was bought');
          const ret = (await txsOf(relay.relay, block)).find((t) => t.to?.toLowerCase() === CALLS && t.input.slice(2, 10) === SEL.refund);
          assert.ok(ret && ret.input.startsWith('0xa3aa3c40'), 'the relay sent the refund');
          // and the page brings it back in by itself
          const done = await completed(from, fromBox, block, 420_000, page);
          assert.equal(done.tx.from.toLowerCase(), relay.relay);
          assert.ok(done.units * 10n ** 10n <= back && done.units * 10n ** 10n > back * 97n / 100n, 'the ETH that left is deposited again, less the relay\'s tip');
          row = await until('the row says it is coming back', async () => { const r = await rowOf(page); return r?.leg === 'back-landing' ? r : null; }, 90_000, page);
          assert.equal(row.step, 'Coming back');
          assert.equal(row.bar, 'Waiting for a block to take your ETH back in');
          await shot(page, `${name}-4-back`);
          return { back, units: done.units, intent };
        },
      },
    });
    assert.equal(BigInt(await rpc('eth_getTransactionCount', [USER, 'latest'])), userNonce, 'the connected account sent no transaction');
    ok(`a swap whose price went past its floor did not run: after its two hours the relay returned ${Number(r.back) / 1e18} ETH for free and the page brought ${Number(r.units) / 1e8} ETH back in by itself`);
    assert.deepEqual(page.errors, []);
    await ctx.close();
  }

  if (!ONLY || ONLY === 'lost') {
    // D. the browser loses everything it kept while the coin is leaving (DAI to wstETH). The relay published the swap's sealed copy on Ethereum when it took it (never
    // the swap itself, which anyone could then run); "Find a swap that did not arrive" finds it again from that and the wallet's keys alone, and it goes on to its
    // end as if nothing had happened.
    ctx = await context();
    page = await open(ctx, '/starfish/?tab=swap&asset=dai');
    await playWallet(page, SHARES);
    await signIn(page, /^Swap to ETH$/);
    let announceGas = 0n;
    const r = await swapThroughTheTab(page, {
      from: 3, to: 4, amount: '1200', name: 'desktop-dai-wsteth-lost',
      lost: async ({ page, exit, intent }) => {
        const TOPIC = '0x29802826b60e7aa4419bb439d68eacfa5e2f74bb202d97fd6760f43706669481';
        const said = await until('the relay published the swap\'s sealed copy on Ethereum', async () => (await rpc('eth_getLogs', [{ address: CALLS, fromBlock: '0x' + born.toString(16), toBlock: 'latest', topics: [TOPIC] }])).at(-1) || null, 120_000, page);
        const tx = await rpc('eth_getTransactionByHash', [said.transactionHash]);
        assert.equal(tx.from.toLowerCase(), relay.relay, 'the relay published it');
        assert.equal(tx.input.slice(2, 10), SEL.announce);
        // what is on Ethereum names no swap: not its escrow, not where it pays or refunds, not the router it trades on, not its amount, not the connected account
        const open = (tx.input + said.data + said.topics.join('')).toLowerCase(), bare = (a) => String(a).toLowerCase().replace(/^0x/, '');
        for (const [what, a] of [['the connected account', USER], ['its escrow', exit.escrow], ['where it pays', intent.to], ['where it refunds', intent.refund], ['its call’s target', intent.calls[0].target], ['its call', intent.calls[0].data]]) assert.ok(!open.includes(bare(a)), `${what} is nowhere in what was published`);
        assert.ok(!open.includes(BigInt(intent.amount).toString(16).padStart(64, '0')), 'its amount is nowhere in what was published');
        assert.equal((await rpc('eth_getLogs', [{ address: CALLS, fromBlock: '0x' + born.toString(16), toBlock: 'latest', topics: [TOPIC, '0x' + word(exit.escrow)] }])).length, 0, 'nothing is published under the swap\'s own escrow');
        announceGas = BigInt((await rpc('eth_getTransactionReceipt', [said.transactionHash])).gasUsed);
        assert.ok(announceGas <= ANNOUNCE_GAS, `publishing took ${announceGas} gas, within the ${ANNOUNCE_GAS} the quote allows for it`);
        // everything the browser kept of the swap is gone
        const wiped = await page.evaluate(() => { let n = 0; for (const k of Object.keys(localStorage)) if (/^tacit-v2-(intents|swap-next):/.test(k)) { localStorage.removeItem(k); n++; } return n; });
        assert.ok(wiped >= 1, 'the kept swap was in this browser\'s storage');
        await page.reload({ waitUntil: 'domcontentloaded' });
        await playWallet(page, SHARES);
        await signIn(page, /^(Deposit|Swap to \w+)$/);
        await page.click('[data-tab="swap"]');
        await pause(9000);
        assert.ok(!(await rowOf(page)), 'nothing is shown: this browser kept nothing of it');
        await page.click('[data-swap-tool="psfind"]');
        await until('the swap is found again', async () => /still on the way/.test(await txt(page, '#sfc-say')) || null, 240_000, page);
        const row = await until('its row is back', async () => rowOf(page), 30_000, page);
        assert.equal(row.leg, 'leaving'); assert.equal(row.step, 'Leaving');
        assert.match(row.text, /^Swap [\d,.]+ DAI \u2192 /);
        await shot(page, 'desktop-dai-wsteth-lost-found');
      },
    });
    assert.equal(BigInt(await rpc('eth_getTransactionCount', [USER, 'latest'])), userNonce, 'the connected account sent no transaction');
    ok(`a browser that lost its records found the swap again from Ethereum and the keys (the relay had published its sealed copy, ${announceGas} gas, and nothing of the swap in the open): 1,200 DAI bought ${Number(r.bought) / 1e18} wstETH and the page brought ${Number(r.units) / 1e8} wstETH in by itself`);
    assert.deepEqual(page.errors, []);
    await ctx.close();
  }

  console.log(`all passed. Starfish node POSTs answered locally: ${nodePosts.length}; none left this machine.`);

  if (!ONLY || ONLY === 'away') {
    // E. the page is closed right after the swap starts. A relay with a node takes the deposits the page prepares, and brings the coin in itself once the swap has
    // run: first DAI to ETH, then a swap whose time runs out before its exit lands, whose DAI is returned and brought back the same way.
    const took = [];
    // the node the relay posts to: the live one reads and verifies each prepared spend (`/forced` queues nothing), and what it names is what the relay is told
    const node = async (payload) => {
      const r = await fetch('https://api.tacit.finance/v2-beta/forced', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ payload }), signal: AbortSignal.timeout(60_000) });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.header?.deposit?.body) { console.log(`  the live node refused a prepared spend: ${r.status} ${JSON.stringify(j).slice(0, 200)}`); return { status: 400, body: { error: String(j?.error || r.status) } }; }
      took.push({ asset: Number(j.header.asset), ...j.header.deposit });
      return { status: 200, body: { id: j.hash, status: 'queued', nullifiers: [`0x${depositNullifier(j.header.deposit.body)}`] } };
    };
    relay.swaps.stop();
    const env = { STARFISH_MOVE_RELAY_KEY: RELAY_KEY, STARFISH_MOVE_RPC_URLS: RPC, STARFISH_MOVE_SEND_URLS: RPC, STARFISH_MOVE_SEALED_SEND_URLS: RPC };
    const clock = () => Date.now() + skew;
    relay = withStarfishSwaps(makeStarfishMove({ env, pollMs: 700, now: clock, log: (m) => console.log(`  relay: ${m}`) }), { env: { ...env, STARFISH_LIVE_ONCHAIN: '0' }, store: memSwapStore(), now: clock, passMs: 1500, node, log: (m) => console.log(`  relay swaps: ${m}`) });

    ctx = await context();
    // one press, one yes; then the page stays until its row says it can be closed, and is closed
    const startAndClose = async (from, to, amount, name) => {
      const p = await open(ctx, `/starfish/?tab=swap&asset=${KEY[from]}`);
      await playWallet(p, SHARES);
      await signIn(p, /^Swap to \w+$/);
      await p.click('[data-tab="swap"]');
      await p.click(`#sfc-coins [data-asset="${KEY[from]}"]`);
      if ((await txt(p, '#sfc-ps-name')) !== SYM[to]) { await p.click('#sfc-ps-coin'); await p.click(`#sfc-ps-menu [data-ps="${KEY[to]}"]`); }
      await p.fill('#sfc-amt', amount);
      await until('the price line', async () => /private/.test((await lineRows(p))['You get'] || ''), 60_000, p);
      const line = await lineRows(p);
      const before = exits.length, asks = p.asks.length, pressed = Date.now();
      await p.click('#sfc-go');
      await until('the swap is started', async () => /Swap started/.test(await txt(p, '#sfc-say')), 240_000, p);
      assert.match(p.asks[asks], /Keep Starfish open for a minute while it gets ready\. After that you can close this page\./);
      assert.match(await txt(p, '#sfc-say'), /Keep Starfish open until the swap below says you can close it\.$/);
      const exit = exits.at(-1);
      assert.equal(exits.length, before + 1);
      const row = await until('the row says the page can be closed', async () => { const r = await rowOf(p); return /You can close this page now: the relay brings your \w+ in when it arrives\./.test(r?.text || '') ? r : null; }, 300_000, p);
      const job = relay.swaps.jobs.get(exit.escrow);
      assert.ok(job.arrive.to.rungs.length >= 2 && job.arrive.back.rungs.length === 1, `the relay holds the prepared deposits: ${job.arrive.to.rungs.length} + ${job.arrive.back.rungs.length}`);
      const seconds = Math.round((Date.now() - pressed) / 1000);
      await shot(p, `${name}-1-close`);
      assert.equal(p.asks.length, asks + 1, 'one question');
      assert.deepEqual(p.errors, []);
      await p.close();
      return { exit, job, row, line, seconds, held: { to: job.arrive.to.rungs.length, back: 1 } };
    };

    // E1. DAI to ETH, with the page closed
    let block = await head();
    const one = await startAndClose(3, 1, '1500', 'away-dai-eth');
    const toBox = one.job.intent.to.toLowerCase(), pageCompletes = relayPosts.filter((u) => u === '/starfish-move/complete').length;
    await fund(3, one.exit.escrow, BigInt(one.job.intent.amount));   // the exit lands (played)
    const done = await completed(1, toBox, block, 300_000);
    assert.equal(done.tx.from.toLowerCase(), relay.relay, 'the relay sent the completion, with no page open');
    assert.equal(done.tx.to.toLowerCase(), BOXES);
    assert.ok(!done.tx.input.toLowerCase().includes(USER.slice(2)));
    await until('the relay reports it in', async () => one.job.in?.state === 'in', 90_000);
    const run = (await txsOf(relay.relay, block)).find((t) => t.to?.toLowerCase() === CALLS && t.input.slice(2, 10) === SEL.execute);
    assert.ok(run, 'the relay ran the swap');
    const left = await bal(1, toBox), inWei = done.units * 10n ** 10n, got = left + inWei;
    assert.ok(Number(got) / 1e18 >= figure(one.line['At least']), 'at least the floor the line showed');
    assert.ok(left * 200n < got, `what was left at the one-time address is under half a percent: ${Number(left) / 1e18} of ${Number(got) / 1e18}`);
    assert.equal(relayPosts.filter((u) => u === '/starfish-move/complete').length, pageCompletes, 'no page asked for a completion');
    assert.ok(took.some((x) => x.asset === 1 && BigInt(x.amount) === done.units), 'the spend the node read takes in exactly the deposit that was made');
    ok(`page closed ${one.seconds} s after the press (${one.held.to} deposits prepared for the ETH, 1 for the DAI): the relay ran the swap and brought ${Number(done.units) / 1e8} ETH into the live core by itself; ${Number(left) / 1e18} ETH left at the one-time address`);

    // the pool holds that deposit until a block takes it
    const key = pendingKey({ asset: 1n, shares: BigInt(one.job.in.dep.shares), body: one.job.in.dep.body, amount: done.units, refund: toBox });
    const heldBy = async () => BigInt(`0x${(await rpc('eth_call', [{ to: CHAIN, data: `0x${SEL.pending}${key.slice(2)}` }, 'latest'])).slice(26, 66)}`);
    assert.equal(await heldBy(), BigInt(toBox), 'the live pool holds the deposit the relay made, refundable to the one-time address');

    // coming back: the row follows the relay's deposit to its block, and nothing is pressed or sent
    const back = await open(ctx, '/starfish/?tab=swap&asset=dai');
    await playWallet(back, SHARES);
    await signIn(back, /^(Deposit|Swap to \w+)$/);
    let row = await until('the row follows the relay\'s deposit', async () => { const r = await rowOf(back); return r?.leg === 'landing' ? r : null; }, 120_000, back);
    assert.equal(row.bar, 'Waiting for a block to take your ETH in');
    await shot(back, 'away-dai-eth-2-landing');
    await pause(70_000);
    assert.equal((await rowOf(back))?.leg, 'landing', 'the row waits as long as the pool holds the deposit');
    // a block takes it (played: the pool's record of the pending deposit is cleared, as a landing clears it)
    let taken = false;
    for (let at = 0n; at < 120n && !taken; at++) {
      const slot = BigInt(cast('keccak', `0x${key.slice(2)}${at.toString(16).padStart(64, '0')}`));
      if (BigInt(await rpc('eth_getStorageAt', [CHAIN, `0x${slot.toString(16).padStart(64, '0')}`, 'latest'])) === 0n) continue;
      for (let k = 0n; k < 3n; k++) await rpc('anvil_setStorageAt', [CHAIN, `0x${(slot + k).toString(16).padStart(64, '0')}`, `0x${'0'.repeat(64)}`]);
      await rpc('evm_mine', []);
      taken = (await heldBy()) === 0n;
    }
    assert.ok(taken, 'the pool no longer holds it');
    row = await until('the row is done once the pool no longer holds the deposit', async () => { const r = await rowOf(back); return r && !r.leg ? r : null; }, 420_000, back);
    assert.match(row.text, new RegExp(`Swap 1,?500 DAI \\u2192 [\\d,.]+ ETH`));
    assert.equal(back.asks.length, 0, 'nothing was asked');
    assert.equal(relayPosts.filter((u) => u === '/starfish-move/complete').length, pageCompletes);
    await shot(back, 'away-dai-eth-3-done');
    await back.click('#sfc-acts [data-dismiss^="ps:"]');   // (the next swap's row is then the one read)
    await until('the finished row is put away', async () => !(await rowOf(back)), 30_000, back);
    assert.deepEqual(back.errors, []);
    await back.close();
    ok('reopened, the page shows the relay\'s deposit on its way while the pool holds it and then done, with nothing pressed or sent');

    // E2. its time runs out before the exit lands: the relay returns the DAI and brings it back into the pool, with no page open
    block = await head();
    const two = await startAndClose(3, 4, '1200', 'away-dai-wsteth-back');
    const fromBox = two.job.intent.refund.toLowerCase();
    const ms = (2 * 3600 + 120) * 1000;
    await rpc('evm_increaseTime', [ms / 1000]); await rpc('evm_mine', []);
    skew += ms;
    await fund(3, two.exit.escrow, BigInt(two.job.intent.amount));
    const ret = await completed(3, fromBox, block, 300_000);
    assert.equal(ret.tx.from.toLowerCase(), relay.relay);
    await until('the relay reports it in', async () => two.job.in?.state === 'in', 90_000);
    assert.equal(two.job.in.side, 'back');
    assert.ok(ret.units * 10n ** 10n <= BigInt(two.job.intent.amount) && ret.units * 10n ** 10n > BigInt(two.job.intent.amount) * 97n / 100n, 'the DAI that left is deposited again, less the relay\'s tip');
    ok(`a swap whose time ran out with its page closed: the relay returned the DAI and brought ${Number(ret.units) / 1e8} of it back into the pool by itself`);
    assert.equal(BigInt(await rpc('eth_getTransactionCount', [USER, 'latest'])), userNonce, 'the connected account sent no transaction');
    await ctx.close();
  }
  if (!ONLY || ONLY === 'any') {
    // G. Withdraw as another token: the relay swaps along a route it asks the aggregators for when the coin is in the escrow, through the helper
    ctx = await context();
    page = await open(ctx, '/starfish/?tab=withdraw&asset=dai');
    await playWallet(page, SHARES);
    await signIn(page, /^Withdraw/);
    const WBTC = '0x2260fac5e5542a773aa44fbcfedf7c193bc2c599';
    for (const [n, { from, amount, pick, token, symbol, paste, find }] of [
      { from: 3, amount: '2000', pick: 'wbtc', token: WBTC, symbol: 'WBTC' },
      { from: 1, amount: '1', pick: 'other', token: WBTC, symbol: 'WBTC', paste: WBTC },
      { from: 1, amount: '1', pick: 'other', token: WBTC, symbol: 'WBTC', find: 'wbtc' },
    ].entries()) {
      // (CASE=pasted runs one of them: a public node keeps a fork's block only so long)
      if (process.env.CASE && process.env.CASE !== (find ? 'searched' : paste ? 'pasted' : 'listed')) continue;
      const to = `0x${'7'.repeat(38)}0${n + 1}`;
      await page.click('[data-tab="withdraw"]');
      await page.click(`#sfc-coins [data-asset="${KEY[from]}"]`);
      await page.click('#sfc-out-coin');
      await page.click(`#sfc-out-menu [data-out="${pick}"]`);
      if (paste) await page.fill('#sfc-any-in', paste);
      if (find) {
        await page.fill('#sfc-any-in', find);
        await until('the name is found', () => page.locator('#sfc-any-hits [data-token]').first().isVisible(), 60_000, page);
        assert.equal(await page.locator('#sfc-any-hits [data-token]').first().getAttribute('data-token'), token, 'the symbol typed is first');
        await shot(page, `any-${symbol}-0-search`);
        await page.locator('#sfc-any-hits [data-token]').first().click();
        assert.equal(await page.inputValue('#sfc-any-in'), token, 'the address picked is shown');
      }
      await until('the token is named', async () => (await txt(page, '#sfc-out-name')) === symbol, 60_000, page);
      await page.fill('#sfc-amt', amount);
      await page.fill('#sfc-to', to);
      await until('the price line', async () => new RegExp(symbol).test((await lineRows(page))['At least'] || ''), 90_000, page);
      const line = await lineRows(page);
      await shot(page, `any-${symbol}-1-price`);
      await noOverflow(page, `any ${symbol}`);
      const exitsBefore = exits.length, asksBefore = page.asks.length;
      await page.click('#sfc-go');
      await until('the spend is made', async () => exits.length > exitsBefore, 240_000, page);
      const asked = page.asks.slice(asksBefore).join('\n');
      assert.match(asked, new RegExp(`receive ${symbol}`));
      assert.ok(asked.toLowerCase().includes(token) && asked.toLowerCase().includes(to), 'the question names the token contract and the address paid');
      const exit = exits.at(-1);
      const job = await until('the relay holds it', () => [...relay.swaps.jobs.values()].find((j) => j.escrow === exit.escrow), 30_000, page);
      assert.equal(job.intent.to.toLowerCase(), to); assert.equal(job.intent.refund.toLowerCase(), to);
      assert.equal(job.intent.calls[0].target.toLowerCase(), helper);
      const floor = BigInt(job.intent.minOuts[0]);
      assert.ok(floor > 0n, 'a floor');
      await fund(from, exit.escrow, BigInt(job.intent.amount));
      await until(`the relay swaps to ${symbol}`, async () => (await erc(token, to)) >= floor, 300_000, page);
      const got = await erc(token, to);
      assert.ok(Math.abs(Number(got) / Number(floor) - 1.03) < 0.03, `what arrives is at the market, a few percent over the floor: ${got} over ${floor}`);
      assert.equal(await bal(from, exit.escrow), 0n, 'nothing of the exit is left in the escrow');
      assert.equal(await erc(token, helper), 0n);
      await until('the page says it is done', async () => !(await txt(page, '#sfc-swaps')).includes(`${SYM[from]} \u2192 ${symbol}`), 90_000, page);
      ok(`${SYM[from]} \u2192 ${symbol}: ${got} paid to the address named (floor ${floor}); line "${line['You get']}" / at least "${line['At least']}"`);
    }
    assert.equal(BigInt(await rpc('eth_getTransactionCount', [USER, 'latest'])), userNonce, 'the connected account sent no transaction');
    assert.deepEqual(page.errors, []);
    await ctx.close();
  }
} finally {
  await browser?.close().catch(() => {});
  relay?.swaps?.stop?.();
  anvil.kill();
  server.close();
}
