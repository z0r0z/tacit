#!/usr/bin/env node
// TAC from Tacit V1 into Starfish beta, end to end on an anvil fork of mainnet: the real pages and wasm wallet in headless Chrome, the real relay
// (server/starfish-move.mjs), and the live TacitV2Boxes, TacitBlocksV2, TAC and Tacit chain contracts. The V1 payout itself is played by the Tacit
// chain's address (a transfer to the box, and a credit in `owed`); the Starfish node is answered here and nothing is posted to it.
// Section 6 moves TAC from the V1 DeFi pool instead: the pool is TAC's mint authority (its TAC asset is pool-minted), so its payout to a plain
// address is `TAC.mint(box, amount)` sent by the pool, which is what is played.
//   FORK_RPC=https://eth.drpc.org SHOTS=/some/dir node tests/starfish-move-fork.browser.mjs
//   ONLY=pool node tests/starfish-move-fork.browser.mjs        (just section 6: a shorter run)
// Needs anvil and cast (Foundry), Google Chrome and playwright-core (PLAYWRIGHT=path, default /Users/z/zFi/node_modules/playwright-core).
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { makeStarfishMove } from '../server/starfish-move.mjs';
import { parseSendLink } from '../dapp/confidential-send-link.js';
import { MOVE_TO_BETA_OPEN } from '../dapp/starfish/wallet/config.js';
import { answerAsks } from './helpers/ask-sheet.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname;
const PORT = 31000 + Math.floor(Math.random() * 900), ANVIL = PORT + 1000, SHOTS = process.env.SHOTS || null;
const CHAIN = '0x000000000000001a8f86d612db457d7c0252a282', BOXES = '0x0000000000004a589ba6e2eda4b4f4909bba600c';
const TAC = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279', LIVE = '0x00000000000a9147ffd8d41d152d730ca5f84e6c';
const POOL = '0x000000000ed1eabd231be41d93b719056f7febfc';   // the V1 DeFi pool: TAC's mint authority
const ONLY = process.env.ONLY || '';
// anvil's published development keys
const USER_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80', USER = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266';
const RELAY_KEY = '59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
const OUT = '0x' + 'be'.repeat(19) + 'ef';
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
const tacOf = async (a) => BigInt(await read(TAC, '0x70a08231' + word(a)));
const cast = (...a) => execFileSync('cast', a, { encoding: 'utf8' }).trim();
async function send(from, to, data) {
  const h = await rpc('eth_sendTransaction', [{ from, to, data }]);
  for (;;) { const r = await rpc('eth_getTransactionReceipt', [h]); if (r) { assert.equal(r.status, '0x1', `${to} reverted`); return r; } await pause(300); }
}
async function v1Pays(box, tac) {
  await rpc('anvil_setBalance', [LIVE, '0xde0b6b3a7640000']);
  if (await tacOf(LIVE) < tac) throw new Error('the Tacit chain holds less TAC than the test pays');
  await send(LIVE, TAC, '0xa9059cbb' + word(box) + word(tac));
}
async function v1Credits(box, tac) {
  const want = word(tac);
  for (let slot = 0; slot < 80; slot++) {
    const key = cast('index', 'address', box, String(slot)), was = await rpc('eth_getStorageAt', [LIVE, key, 'latest']);
    await rpc('anvil_setStorageAt', [LIVE, key, '0x' + want]);
    if (BigInt(await read(LIVE, '0xdf18e047' + word(box))) === tac) return;
    await rpc('anvil_setStorageAt', [LIVE, key, was]);
  }
  throw new Error('owed(address) slot not found');
}

// A V1 pool payout of cTAC to a plain address: the pool mints the TAC to it (ReflectionLib.payout, for a pool-minted asset). Played as that
// mint, sent by the pool. Only the pool may mint TAC, which is checked first: a stranger's mint reverts, the pool's goes through.
async function poolPays(box, tac) {
  const mint = '0x40c10f19' + word(box) + word(tac);
  await assert.rejects(rpc('eth_call', [{ from: '0x' + '11'.repeat(20), to: TAC, data: mint }, 'latest']), (e) => e.revert === true, 'only the pool can mint TAC');
  await rpc('eth_call', [{ from: POOL, to: TAC, data: mint }, 'latest']);
  await rpc('anvil_setBalance', [POOL, '0xde0b6b3a7640000']);
  const was = await tacOf(box);
  await send(POOL, TAC, mint);
  assert.equal(await tacOf(box), was + tac);
}

let relay = null, skew = 0;   // skew: how far the fork's clock has been moved on (section 5); the page and the relay both follow it
const nodePosts = [], relayPosts = [];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const server = http.createServer((req, res) => {
  if (req.url.startsWith('/starfish-move/')) { if (req.method === 'POST') relayPosts.push(req.url); return relay(req, res); }
  let file = join(DAPP, decodeURIComponent(new URL(req.url, 'http://local').pathname));
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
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
    if (!f) continue;
    if (BigInt(f.fromBlock || 0) < born) f.fromBlock = '0x' + born.toString(16);
    if (/^0x/.test(f.toBlock || '') && BigInt(f.toBlock) < born) f.toBlock = f.fromBlock;
  }
  return JSON.stringify(j);
};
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
  await ctx.exposeFunction('__ethRpc', async (method, params) => rpc(method, params));
  await ctx.exposeFunction('__node', (path, method, body) => {
    if (method === 'POST') { nodePosts.push(path); return { id: `0x${String(nodePosts.length).padStart(64, '0')}`, status: 'queued' }; }
    if (path.startsWith('/fee')) return { assets: [1, 2, 3, 4].map((asset) => ({ asset, tip: '10000000' })) };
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
  }, { user: USER, flag });
  return ctx;
}
async function open(ctx, path) {
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  page.on('dialog', (d) => { page.lastDialog = d.message(); d.accept(); });
  await answerAsks(page, { accept: true, onText: (t) => { page.lastDialog = t; } });   // the page asks in its own sheet (ask.js): answered yes, its words kept like a dialog's
  await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
  return page;
}
const shot = async (page, sel, name) => { if (SHOTS) await page.locator(sel).screenshot({ path: join(SHOTS, `${name}.png`) }); };
const noOverflow = async (page, what) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), `${what}: horizontal overflow`);
const boxOfLink = async (page, src = 'chain') => {
  const a = page.locator('.sfm a.sfm-btn[href]');
  await a.waitFor({ timeout: 90_000 });
  const href = await a.getAttribute('href');
  const m = (src === 'pool' ? /^\/#tab=csend&to=(0x[0-9a-f]{40})&asset=cTAC&amt=([0-9.]+)$/ : /^\/tac\/#to=(0x[0-9a-f]{40})&amt=([0-9.]+)$/).exec(href);
  assert.ok(m, `the link opens the ${src === 'pool' ? 'V1 DeFi pool Send tab' : 'V1 send'} with the box and the amount: ${href}`);
  return { box: m[1], amount: m[2], href };
};
async function completed(box, after, timeout = 240_000) {
  const until = Date.now() + timeout;
  for (;;) {
    const logs = await rpc('eth_getLogs', [{ address: CHAIN, fromBlock: '0x' + after.toString(16), topics: ['0x6d416aa11f7b944874fb73a05959b85779562f9bec1bcfe93dfa8ad5ad743c37', '0x' + word(2), '0x' + word(BOXES)] }]);
    const hit = logs.find((l) => l.data.slice(2 + 3 * 64 + 24, 2 + 4 * 64) === box.slice(2));
    if (hit) return { tx: await rpc('eth_getTransactionByHash', [hit.transactionHash]), amount: BigInt('0x' + hit.data.slice(2 + 64, 2 + 128)) };
    if (Date.now() > until) throw new Error(`box ${box} was not completed`);
    await pause(1500);
  }
}
const head = async () => BigInt(await rpc('eth_blockNumber'));

try {
  for (let i = 0; ; i++) { try { await rpc('eth_chainId'); break; } catch (e) { if (i > 60) throw e; await pause(1000); } }
  born = BigInt(await rpc('eth_blockNumber'));
  relay = makeStarfishMove({ env: { STARFISH_MOVE_RELAY_KEY: RELAY_KEY, STARFISH_MOVE_RPC_URLS: RPC }, pollMs: 700, now: () => Date.now() + skew, log: (m) => console.log(`  relay: ${m}`) });
  await rpc('anvil_setBalance', [relay.relay, '0xde0b6b3a7640000']);
  await rpc('anvil_setCode', [relay.relay, '0x']);
  await rpc('anvil_setCode', [USER, '0x']);
  await rpc('anvil_setBalance', [USER, '0xde0b6b3a7640000']);
  const userNonce = BigInt(await rpc('eth_getTransactionCount', [USER, 'latest']));
  browser = await chromium.launch({ channel: 'chrome' });

  let ctx, page;
  if (!ONLY) {
    // 0. the flag: while the move is not open to everyone (MOVE_TO_BETA_OPEN) nothing is offered without it; once it is open, anyone gets the option and the deep link
    ctx = await context({ flag: false });
    page = await open(ctx, '/starfish/?move=tac');
    await page.waitForSelector('#sf-card:not([hidden])');
    await pause(1500);
    assert.equal(await page.locator('#sfc-move').isVisible(), MOVE_TO_BETA_OPEN);
    assert.equal(await page.locator('[data-asset="tac-v1"]').evaluate((e) => e.hidden), !MOVE_TO_BETA_OPEN);
    ok(MOVE_TO_BETA_OPEN ? 'the move is open to everyone: with no flag set the option and the deep link show' : 'without the flag the option and the deep link show nothing');
    await ctx.close();

    // 1. the /starfish/ card: pick the option, confirm an amount, V1 pays the box, the relay completes it
    ctx = await context();
    page = await open(ctx, '/starfish/');
    await page.waitForSelector('#sf-card:not([hidden])');
    await page.click('#sfc-coins [data-asset="tac"]');
    await page.click('#sfc-coin');   // "Pay with": TAC from V1 is a way of paying for TAC
    await page.click('[data-asset="tac-v1"]');
    await page.click('.sfm button.sfm-go');   // connect and sign
    await page.fill('.sfm input[name="amount"]', '500', { timeout: 120_000 });
    await shot(page, '#sf-card', 'desktop-1-amount');
    await noOverflow(page, 'desktop amount');
    // the figures are under the field as it is typed; the page asks again in a dialog only when they had not loaded then or have risen by a fifth since
    assert.match(await page.locator('.sfm-costs').innerText(), /No ETH needed/);
    await page.click('.sfm button.sfm-go');
    const one = await boxOfLink(page);
    if (page.lastDialog) assert.match(page.lastDialog, /Move 500 TAC to Starfish[\s\S]*Relay: about[\s\S]*No ETH needed/);
    assert.equal(one.amount, '500');
    assert.equal(await tacOf(one.box), 0n);
    await shot(page, '#sf-card', 'desktop-2-waiting');
    ok(`a move is confirmed and waits for TAC at ${one.box}`);
    let from = await head();
    const relayTac = await tacOf(relay.relay);
    await v1Pays(one.box, 500n * E18);
    let done = await completed(one.box, from);
    assert.equal(done.tx.from.toLowerCase(), relay.relay);
    assert.equal(done.tx.to.toLowerCase(), BOXES);
    assert.ok(!done.tx.input.toLowerCase().includes(USER.slice(2)), 'the connected address is nowhere in the call');
    const tip = await tacOf(relay.relay) - relayTac;
    assert.ok(tip > 0n);
    assert.equal(done.amount * 10n ** 10n + tip + await tacOf(one.box), 500n * E18);
    assert.ok(await tacOf(one.box) < 10n ** 10n);
    assert.equal(BigInt(await rpc('eth_getTransactionCount', [USER, 'latest'])), userNonce);
    const rc = await rpc('eth_getTransactionReceipt', [done.tx.hash]);
    ok(`the relay completed it on the live contracts: ${Number(done.amount) / 1e8} TAC deposited, ${Number(tip / 10n ** 14n) / 1e4} TAC tip, ${BigInt(rc.gasUsed)} gas, refund is the box`);
    assert.equal(nodePosts.filter((p) => p === '/spend').length, 1);
    await page.locator('.sfm', { hasText: 'A Starfish block takes it in' }).waitFor({ timeout: 90_000 }).catch(async (e) => { console.log('card says:', await page.locator('#sfc-move').innerText()); throw e; });
    await shot(page, '#sf-card', 'desktop-3-taken');
    ok('the page shows the deposit waiting for its block, and the user sent no transaction');
    assert.deepEqual(page.errors, []);

    // 2. a closed tab: confirm, close, V1 pays while it is closed, reopen
    await page.fill('.sfm input[name="amount"]', '320');
    await page.click('.sfm button.sfm-go');
    const two = await boxOfLink(page);
    assert.notEqual(two.box, one.box);
    await page.close();
    from = await head();
    await v1Credits(two.box, 320n * E18);   // this one as a credit the Tacit chain owes the box
    await pause(2500);
    assert.equal(await tacOf(two.box), 0n);
    page = await open(ctx, '/starfish/?move=tac');
    done = await completed(two.box, from);
    assert.equal(done.tx.from.toLowerCase(), relay.relay);
    ok('after a closed tab the move resumes by itself, on a fresh box, collecting what V1 owed it');

    // 3. the V1 balance's link lands on the move
    assert.equal(await page.locator('#sfc-move').isVisible(), true);
    ok('the deep link opens the move in the card');
    await ctx.close();

    // 4. storage cleared: the keys alone find a funded box that was never completed, and its owner takes the TAC out
    ctx = await context({ phone: true });
    page = await open(ctx, '/starfish/?move=tac');
    await page.click('.sfm button.sfm-go');
    await page.fill('.sfm input[name="amount"]', '41', { timeout: 120_000 });
    await noOverflow(page, 'mobile amount');
    await shot(page, '#sf-card', 'mobile-1-amount');
    await page.click('.sfm button.sfm-go');
    const three = await boxOfLink(page);
    assert.ok(![one.box, two.box].includes(three.box), 'a box already used is not handed out again after storage is gone');
    await noOverflow(page, 'mobile waiting');
    await shot(page, '#sf-card', 'mobile-2-waiting');
    ok('with storage cleared a new move still takes a box never used');
    await ctx.close();
    await v1Pays(three.box, 41n * E18);
    ctx = await context({ phone: true });
    page = await open(ctx, '/starfish/wallet/');
    await page.click('#move-flow button.sfm-go');
    await page.locator('.sfm', { hasText: '41 TAC arrived' }).waitFor({ timeout: 120_000 });
    assert.equal(relayPosts.length, 2, 'a box found by keys alone is not completed without a press');
    await noOverflow(page, 'mobile arrived');
    await shot(page, '#move', 'mobile-3-arrived');
    ok('/starfish/wallet/ on a fresh browser finds the funded box from the keys alone');
    await page.click('.sfm details summary');
    await page.fill('.sfm details input', OUT);
    await page.click('.sfm details button');
    for (let i = 0; i < 60 && await tacOf(OUT) === 0n; i++) await pause(1000);
    assert.equal(await tacOf(OUT), 41n * E18);
    ok('a box with TAC and no completion is reclaimed to a typed address, all of it');
    await ctx.close();

    // 5. a deposit no block takes in: after seven days it comes back to its box, and from there out
    await rpc('evm_increaseTime', [7 * 86400 + 60]);
    await rpc('evm_mine');
    skew = (7 * 86400 + 60) * 1000;   // the relay judges a signature's window by its own clock, so it goes with the fork's too
    ctx = await context();
    // the page's clock goes with the fork's: what it signs is good for half an hour from now
    await ctx.addInitScript((ms) => { const real = Date.now.bind(Date); Date.now = () => real() + ms; }, skew);
    page = await open(ctx, '/starfish/wallet/');
    await page.click('#move-flow button.sfm-go');
    const back = page.locator('.sfm button', { hasText: 'Bring it back to my box' });
    await back.first().waitFor({ timeout: 120_000 });
    assert.equal(await back.count(), 2);
    await shot(page, '#move', 'desktop-4-bring-back');
    ok('both deposits no block took in are found from the keys alone and offered back');
    const before = [await tacOf(one.box), await tacOf(two.box)];
    await back.first().click();
    let got = null;
    for (let i = 0; i < 90 && !got; i++) {
      const now = [await tacOf(one.box), await tacOf(two.box)];
      if (now[0] > before[0] + 100n * E18) got = one.box; else if (now[1] > before[1] + 100n * E18) got = two.box; else await pause(1000);
    }
    assert.ok(got, 'the refund arrived in the box it was made from');
    ok(`the deposit came back to its own box ${got}`);
    await page.locator('.sfm', { hasText: 'TAC arrived' }).waitFor({ timeout: 120_000 });
    const had = await tacOf(OUT), held = await tacOf(got);
    await page.click('.sfm details summary');
    await page.fill('.sfm details input', OUT);
    await page.click('.sfm details button');
    for (let i = 0; i < 60 && await tacOf(OUT) === had; i++) await pause(1000);
    assert.equal(await tacOf(OUT), had + held);
    ok('and from the box it goes out to a typed address');
    assert.deepEqual(page.errors, []);
    await ctx.close();

  }

  // 6. the same move paid from the V1 DeFi pool instead of the Tacit wallet. The pool's TAC asset is pool-minted (read from the live pool), so
  // its payout to the box is TAC.mint(box, amount) sent by the pool: nothing leaves the pool's balance, and the box sees plain TAC arrive.
  {
    const nonce = BigInt(await rpc('eth_getTransactionCount', [USER, 'latest'])), spends = nodePosts.filter((p) => p === '/spend').length;
    ctx = await context();
    // the fork's clock went on in section 5, and what the page signs must be good for the fork's now
    if (skew) await ctx.addInitScript((ms) => { const real = Date.now.bind(Date); Date.now = () => real() + ms; }, skew);
    page = await open(ctx, '/starfish/');
    await page.waitForSelector('#sf-card:not([hidden])');
    await page.click('#sfc-coins [data-asset="tac"]');
    await page.click('#sfc-coin');   // "Pay with": TAC from V1 is a way of paying for TAC
    await page.click('[data-asset="tac-v1"]');
    await page.click('.sfm button.sfm-go');   // connect and sign
    await page.fill('.sfm input[name="amount"]', '200', { timeout: 120_000 });
    // two places to move from, the Tacit wallet the default; choosing the pool changes what is asked and what is said, not the amount typed
    assert.deepEqual(await page.locator('.sfm-src button[role="radio"]').allInnerTexts(), ['Tacit wallet', 'V1 DeFi pool']);
    assert.equal(await page.locator('.sfm-src button[aria-checked="true"]').innerText(), 'Tacit wallet');
    assert.doesNotMatch(await page.locator('.sfm-costs').innerText(), /V1 pool adds its own/);
    await page.locator('.sfm-src button', { hasText: 'V1 DeFi pool' }).click();
    assert.equal(await page.locator('.sfm-src button[aria-checked="true"]').innerText(), 'V1 DeFi pool');
    assert.match(await page.locator('.sfm-costs').innerText(), /The V1 pool adds its own relay fee on top, from your pool balance\. You see it before you pay/);
    assert.equal(await page.locator('.sfm input[name="amount"]').inputValue(), '200');
    await shot(page, '#sf-card', 'desktop-5-pool-amount');
    await noOverflow(page, 'pool amount');
    await page.click('.sfm button.sfm-go');
    const pool = await boxOfLink(page, 'pool');
    if (page.lastDialog) assert.match(page.lastDialog, /Move 200 TAC to Starfish[\s\S]*Next, pay it from the V1 DeFi pool\. No ETH needed/);
    assert.equal(pool.amount, '200');
    assert.deepEqual(parseSendLink(new URL(pool.href, BASE).hash), { to: pool.box, asset: 'cTAC', amt: '200' }, 'the pool\'s Send tab reads what the move built');
    assert.equal(await tacOf(pool.box), 0n);
    const tile = await page.locator('.sfm').innerText();
    assert.match(tile, /Pay from the V1 DeFi pool/);
    assert.match(tile, /Ethereum shows this box and the amount, not who paid/);
    assert.deepEqual(await page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('tacit-starfish-move-v1:')).map(([, v]) => JSON.parse(v).src)), ['pool']);
    await shot(page, '#sf-card', 'desktop-6-pool-waiting');
    ok(`a pool move is confirmed and waits for TAC at ${pool.box}; its link opens the pool's Send tab with the box and 200 filled in`);
    // the page closed and opened again finds the same move, still a pool one
    await page.close();
    page = await open(ctx, '/starfish/?move=tac');
    assert.deepEqual(await boxOfLink(page, 'pool'), pool);
    ok('reopened, the move is still the pool one, with the same box');
    const from = await head(), relayTac = await tacOf(relay.relay);
    await poolPays(pool.box, 200n * E18);
    const done = await completed(pool.box, from).catch(async (e) => { console.log('not completed. relay posts:', relayPosts, '| box TAC:', await tacOf(pool.box), '| card says:', await page.locator('#sfc-move').innerText().catch(() => '(none)')); throw e; });
    assert.equal(done.tx.from.toLowerCase(), relay.relay);
    assert.equal(done.tx.to.toLowerCase(), BOXES);
    assert.ok(!done.tx.input.toLowerCase().includes(USER.slice(2)), 'the connected address is nowhere in the call');
    const tip = await tacOf(relay.relay) - relayTac;
    assert.ok(tip > 0n);
    assert.equal(done.amount * 10n ** 10n + tip + await tacOf(pool.box), 200n * E18);
    assert.equal(BigInt(await rpc('eth_getTransactionCount', [USER, 'latest'])), nonce, 'the user sent no transaction');
    assert.equal(nodePosts.filter((p) => p === '/spend').length, spends + 1);
    await page.locator('.sfm', { hasText: 'A Starfish block takes it in' }).waitFor({ timeout: 90_000 }).catch(async (e) => { console.log('card says:', await page.locator('#sfc-move').innerText()); throw e; });
    await shot(page, '#sf-card', 'desktop-7-pool-taken');
    ok(`TAC the pool minted to the box was completed by the relay on the live contracts: ${Number(done.amount) / 1e8} TAC deposited, ${Number(tip / 10n ** 14n) / 1e4} TAC tip, and the user sent no transaction`);
    assert.deepEqual(page.errors, []);
    await ctx.close();
  }

  console.log(`all passed. Starfish node POSTs answered locally: ${nodePosts.length}; none left this machine.`);
} finally {
  await browser?.close().catch(() => {});
  anvil.kill();
  server.close();
}
