#!/usr/bin/env node
// The Starfish wallet module with its REAL wasm wallet (real spend proofs, made in the browser) in headless Chrome, against a local stack: anvil, the beta
// contracts, and the leader with its node on the real spend relation (tools/starfish-local-stack.mjs, STACK_RELATION=spend). Nothing is mocked on the wallet's
// side: what runs is dapp/starfish/wallet/starfish-v2-wallet.js, configured as the card configures it (card.js load()) but for chain 31337.
//
// It drives the wallet MODULE, not the card: the card is wired to mainnet (chain id 1, the public RPC list, the mainnet deployment blocks in its
// getLogs), so its page cannot be pointed at a local chain without rewriting it. Anything built on the module (gift.js and its UI) can be run here:
// `window.__h` (below) hands a scenario the factory, and `window.__loadGift()` imports /starfish/wallet/gift.js.
//
//   cd <checkout> && PATH="/Users/z/.foundry/bin:$PATH" caffeinate -i node tests/starfish-gift-stack.browser.mjs
//   ONLY=baseline,sweep      some scenarios (default: all): `baseline` (deposit, private send, exit; every proof also posted with a nibble changed, which the node must refuse),
//                            `sweep` (the most one spend of a one-time wallet can send, to a wallet and to Ethereum, and what it leaves behind), `partial` (a gift in four notes: two
//                            spends), `gift` (gift.js end to end: make, open in another browser, claim, PIN, take back, find again from the keys), `giftui` (the same through the
//                            gift screens, gift-ui.js, driven as a person would), `rescan` (the notes held + notes spent anchor, read again by a browser that remembers nothing)
//   STACK_JSON=<stack.json>  use a stack that is already up (node tools/starfish-local-stack.mjs with STACK_RELATION=spend) and stop nothing of it:
//                            a shorter loop while writing a scenario (every run uses fresh wallet roots, so reruns do not meet old notes)
//   KEEP=1                   keep the stack's folder (with its leader log) after a pass; a failed run always keeps it
//   TMPDIR=<dir>             where the stack's folder is made (default the system's temp folder)
//   PLAYWRIGHT=<dir>         playwright-core (default: the first found of /Users/z/zFi and /Users/z/tacit)
// Needs: anvil, cast and forge (Foundry), Google Chrome, and the node built the way tools/starfish-local-stack.mjs says. Measured on a laptop under load: the stack is up
// in 45-90 s, a spend proves in 1-5 s and lands in 6-13 s (the leader's block, its three settlements and the landing, on anvil's block a second), all three scenarios
// take about 3 minutes.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import http from 'node:http';
import net from 'node:net';
import { existsSync, mkdtempSync, openSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';

const ROOT = new URL('../', import.meta.url).pathname, DAPP = join(ROOT, 'dapp/');
const playwrightAt = [process.env.PLAYWRIGHT, '/Users/z/zFi/node_modules/playwright-core', '/Users/z/tacit/node_modules/playwright-core'].find((p) => p && existsSync(p));
if (!playwrightAt) { console.log('playwright-core not found: set PLAYWRIGHT=<dir>'); process.exit(1); }
const { chromium } = createRequire(import.meta.url)(playwrightAt);
const ONLY = process.env.ONLY || '', KEEP = process.env.KEEP === '1', REUSE = process.env.STACK_JSON || '';
const STACK_WAIT_MS = Number(process.env.STACK_WAIT_MS || 8 * 60_000);
const SALT = randomBytes(8).toString('hex');   // wallet roots are made from it: a rerun on a stack that is still up meets no old notes
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const log = (m) => console.log(m);
const secs = (ms) => `${(ms / 1000).toFixed(1)}s`;
const freePort = () => new Promise((done, fail) => { const s = net.createServer(); s.once('error', fail); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });

// ───────────── the stack ─────────────
let stackDir = null, stackChild = null, stackPids = null;
async function startStack() {
  if (REUSE) { log(`using the stack in ${REUSE} (nothing of it is stopped)`); return JSON.parse(readFileSync(REUSE, 'utf8')); }
  stackDir = mkdtempSync(join(tmpdir(), 'starfish-gift-stack-'));
  const anvil = await freePort(), node = await freePort(), out = openSync(join(stackDir, 'stack.log'), 'a');
  stackChild = spawn(process.execPath, [join(ROOT, 'tools/starfish-local-stack.mjs')], {
    env: { ...process.env, STACK_RELATION: 'spend', STACK_DIR: stackDir, ANVIL_PORT: String(anvil), NODE_PORT: String(node), PATH: `/Users/z/.foundry/bin:${process.env.PATH}` },
    stdio: ['ignore', out, out],
  });
  let ended = null;
  stackChild.on('exit', (code, signal) => { ended = `${signal || `exit ${code}`}`; });
  const started = Date.now();
  while (!existsSync(join(stackDir, 'stack.json'))) {
    if (ended) throw new Error(`the local stack stopped (${ended}): see ${join(stackDir, 'stack.log')}`);
    if (Date.now() - started > STACK_WAIT_MS) throw new Error(`the local stack was not up after ${secs(STACK_WAIT_MS)}: see ${join(stackDir, 'stack.log')}`);
    await pause(500);
  }
  const stack = JSON.parse(readFileSync(join(stackDir, 'stack.json'), 'utf8'));
  stackPids = stack.pids || null;
  log(`stack up in ${secs(Date.now() - started)}: chain ${stack.contracts.blocks}, rpc ${stack.rpc}, node ${stack.node}, folder ${stackDir}`);
  return stack;
}
// By pid, and only what this run started: the tool's own SIGTERM handler takes anvil and the leader (which stops its node) down; the pids it
// wrote into stack.json are the second line if it did not.
async function stopStack() {
  if (!stackChild) return;
  try { stackChild.kill('SIGTERM'); } catch { /* gone */ }
  for (let i = 0; i < 60 && stackChild.exitCode == null && stackChild.signalCode == null; i++) await pause(250);
  for (const [pid, what] of [[stackPids?.leader, /leader\.mjs/], [stackPids?.anvil, /anvil/]]) {
    if (!pid) continue;
    // a pid that was reused by something else is not ours to stop
    try { if (what.test(execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }))) process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
  }
}

// ───────────── the dapp, served from this checkout ─────────────
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
// The page code imports the wallet module under a ?cb= token the build stamps (card.js, wallet/page.js). Imported here under another URL it would be a second
// copy of the module (its own configuration, and the `__tacitV2Wallet` the last copy loaded wins): so the harness imports it under the token the card uses.
const cardJs = readFileSync(join(DAPP, 'starfish/card.js'), 'utf8');
const WALLET_URL = /['"](\/starfish\/wallet\/starfish-v2-wallet\.js(?:\?cb=[0-9a-f]+)?)['"]/.exec(cardJs)?.[1] || '/starfish/wallet/starfish-v2-wallet.js';
// the gift screens as the card loads them, and the module of the card's helpers they read (readV2Fee, feeShown), under the tokens the build stamped
const GIFT_UI_URL = /import\('(\/starfish\/wallet\/gift-ui\.js(?:\?cb=[0-9a-f]+)?)'\)/.exec(cardJs)?.[1] || '/starfish/wallet/gift-ui.js';
const V2_URL = /from '(\/starfish\/wallet\/starfish-v2\.js(?:\?cb=[0-9a-f]+)?)'/.exec(readFileSync(join(DAPP, 'starfish/wallet/gift-ui.js'), 'utf8'))?.[1] || '/starfish/wallet/starfish-v2.js';

// The page's whole setup, run in the browser (so nothing here may use this file's own names). Its `S` is JSON from the stack.
async function pageMain(S) {
  const [{ keccak_256 }, wm] = await Promise.all([import('/vendor/tacit-deps.min.js'), import(S.walletUrl)]);
  const call = async (method, params = []) => {
    const r = await window.__rpc(method, params);
    if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code, revert: r.error.revert });
    return r.result;
  };
  window.__tacitV2 = {
    chainId: S.chainId,
    fromBlock: '0x' + S.fromBlock.toString(16),
    // the beta deployment's other addresses (zap, swap zaps, quoter, calls) stay the mainnet ones in the module: an ETH deposit, a send and an exit use none of them
    contracts: { chain: S.contracts.blocks, boxes: S.contracts.boxes, registry: S.contracts.registry, announcer: S.contracts.announcer, hasher: S.contracts.hasher, turns: S.contracts.turns, shrink: S.contracts.shrink, ziren: S.contracts.zirenLeg, sp1: S.contracts.sp1Leg },
    // the node, as the page reaches it on the real site (a route to https://api.tacit.finance/v2-beta), answered here by the local node
    routeFetch: async (url, init = {}) => {
      const u = new URL(url);
      const r = await window.__node(u.pathname.replace(/^\/v2-beta/, '') + u.search, init.method || 'GET', init.body || null);
      return new Response(r.text, { status: r.status, headers: { 'content-type': 'application/json' } });
    },
  };
  wm.configureV2Wallet({
    chainId: S.chainId,
    owner: () => window.__owner,
    keccak: keccak_256,
    read: (to, data) => call('eth_call', [{ to, data }, 'latest']),
    readAt: (to, data, block = 'latest') => call('eth_call', [{ to, data }, block]),
    getBlock: (block = 'latest') => call('eth_getBlockByNumber', [block, false]),
    getLogs: (filter) => call('eth_getLogs', [{ ...filter, toBlock: 'latest' }]),
    txStatus: async (hash) => { const r = await call('eth_getTransactionReceipt', [hash]); return !r ? null : r.status === '0x1' ? 'mined' : 'reverted'; },
    sendTx: ({ to, data, value = 0n }) => call('eth_sendTransaction', [{ from: window.__owner, to, data, value: '0x' + BigInt(value).toString(16) }]),
    pollMs: 500,
  });
  // a stage's info holds whole payloads (120 KB of proof): the log gets their size only
  const slim = (v, depth = 0) => typeof v === 'string' ? (v.length > 70 ? `<${v.length} chars>` : v)
    : Array.isArray(v) ? (depth > 2 ? '[…]' : v.slice(0, 6).map((x) => slim(x, depth + 1)))
      : v && typeof v === 'object' ? (depth > 2 ? '{…}' : Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x !== 'function').slice(0, 14).map(([k, x]) => [k, slim(x, depth + 1)]))) : v;
  window.__h = {
    wm,
    factory: wm.default,
    wallet: (root) => wm.default.forRoot(root),
    slim,
    // One wallet call with its stages timed and logged: `make({ onStage, timeoutMs })` is the call. → { ms, at: { stage: ms since the start }, status, id, txHash }
    async run(label, make, { quiet = false } = {}) {
      const t0 = performance.now(), at = {};
      const onStage = (stage, info) => {
        const ms = Math.round(performance.now() - t0);
        at[stage] ??= ms;
        // the stages that carry a record (accepted, wallet, landed) are logged by name only; fee and proof say their figures
        const detail = stage === 'fee' || stage === 'proof' ? ` ${JSON.stringify(slim(info))}` : stage === 'warning' ? ` ${JSON.stringify(slim(info))}` : '';
        if (!quiet) window.__log(`    ${label}: ${stage} +${(ms / 1000).toFixed(1)}s${detail}`);
      };
      const r = await make({ onStage, timeoutMs: 900_000 });
      return { ms: Math.round(performance.now() - t0), at, status: r?.receipt?.status ?? r?.status ?? null, id: r?.id ?? null, txHash: r?.txHash ?? null };
    },
  };
  // What a send of `amount` to `to` would cost and pay, as the wallet asks a user to confirm it, with nothing proved or sent: { fee (units), exitProceeds, … }.
  // `quoteVia` takes the wallet adapter itself (the one-time wallet gift.js opens from a link is not one the harness holds a root for); `quote` takes a root.
  window.__h.quoteVia = async (adapter, asset, amount, to) => {
    let got = null;
    try { await adapter.send(asset, BigInt(amount), to, { confirm: (info) => { got = info; return false; } }); } catch (e) { if (!/Cancelled/.test(String(e?.message))) throw e; }
    return got;
  };
  window.__h.quote = (root, asset, amount, to) => window.__h.quoteVia(wm.default.forRoot(root), asset, amount, to);
  // gift.js's `env` as the card would hand it, for the wallet with this root (a claimer's needs the factory only)
  window.__h.giftEnv = (root) => ({ wallet: () => wm.default.forRoot(root), root: () => root, factory: wm.default });
  // The gift screens and the card helpers they read, on demand.
  window.__h.loadUi = async () => { window.__ui ||= await import(S.giftUiUrl); window.__v2 ||= await import(S.v2Url); };
  // card.js's giftEnv() for this page: `st` holds what the card keeps in its S (the node's fee quote, the balances); `root` is the connected wallet's root (null: none connected).
  window.__h.uiEnv = (root, st) => ({
    wallet: () => (root ? wm.default.forRoot(root) : null),
    root: () => root,
    factory: wm.default,
    ready: async () => {},
    connect: () => { st.connects = (st.connects || 0) + 1; },
    fee: (id) => window.__v2.feeShown(st.fee?.assets?.find((x) => Number(x.asset) === id), 'send'),
    balances: () => st.balances,
    refresh: () => {
      window.__v2.readV2Fee().then((f) => { st.fee = f; }, () => {});
      if (root) wm.default.forRoot(root).view().then((v) => { st.balances = v.balances; }, () => {});
    },
    lock: (on) => { st.locked = on; },
    cheer: () => {},
    plain: (e) => String(e?.message || e),
    origin: location.origin,
    asset: 1,
    amount: '',
    leave: () => { st.left = true; },
    done: () => { st.done = true; },
  });
  // Tries `from`, `from - 1`, … (at most `tries` amounts) and sends the first the wallet can build: a send it cannot fit fails before any proof (the wallet's own "not enough in
  // two notes"), so a try that fails costs a scan and a read. → the run's timings with { amount, tries }, or { amount: null, last } when none fitted.
  window.__h.sendMost = async (root, asset, to, from, tries) => {
    const w = wm.default.forRoot(root);
    let last = null;
    for (let k = 0n; k < BigInt(tries); k++) {
      const amount = BigInt(from) - k;
      try { const r = await window.__h.run(`send ${amount}`, (o) => w.send(asset, amount, to, o), { quiet: true }); return { ...r, amount: String(amount), tries: Number(k) + 1 }; }
      catch (e) { if (!/not enough/i.test(String(e?.message))) throw e; last = String(e.message); }
    }
    return { amount: null, tries: Number(tries), last };
  };
  // gift.js (the claim link's logic) is imported on demand: a scenario that needs it calls this
  window.__loadGift = async () => (window.__gift = await import('/starfish/wallet/gift.js'));
}
const stackPage = (S) => `<!doctype html><meta charset="utf-8"><title>starfish local stack</title><body>
<script type="module">
(${pageMain.toString()})(${JSON.stringify(S)}).then(() => { window.__ready = true; }, (e) => { window.__failed = String((e && e.stack) || e); });
</script>
`;

let pageHtml = null;
const server = http.createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://local').pathname);
  if (path === '/__stack.html') { res.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': 'no-store' }); return res.end(pageHtml); }
  let file = join(DAPP, path);
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!file.startsWith(DAPP) || !existsSync(file)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(file));
});
const listening = new Promise((done) => server.listen(0, '127.0.0.1', done));

// ───────────── what a scenario gets ─────────────
let stack = null, browser = null, base = '';
const blocked = [];   // a request to anywhere but this machine: nothing in the wallet may need one
// Each spend the wallet posts is first posted again with one nibble of its proof changed (a negative control, so "the node checks the proof" is shown, not assumed):
// the node must refuse that copy before it takes the real one. → [{ status, text }]
const controls = [];
async function tampered(body) {
  const j = JSON.parse(body), p = String(j.payload), at = 2 + Math.floor((p.length - 2) * 0.6);
  const bad = p.slice(0, at) + (p[at] === '0' ? '1' : '0') + p.slice(at + 1);
  const r = await fetch(stack.node + '/spend', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...j, payload: bad }) });
  return { status: r.status, text: (await r.text()).slice(0, 200) };
}
let rpcId = 0;
async function rpc(method, params = []) {
  const r = await fetch(stack.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }) });
  const j = await r.json();
  if (j.error) throw Object.assign(new Error(j.error.message), { code: j.error.code, revert: j.error.code === 3 || /revert/i.test(j.error.message || '') });
  return j.result;
}
async function waitFor(what, test, { timeout = 180_000, every = 1000 } = {}) {
  const until = Date.now() + timeout;
  for (;;) {
    const got = await test();
    if (got) return got;
    if (Date.now() > until) throw new Error(`timed out after ${secs(timeout)} waiting for ${what}`);
    await pause(every);
  }
}
// A fresh browser context (its own localStorage and IndexedDB: a wallet opened in it has nothing remembered), at the stack page, ready.
async function stackPage_(label = 'page') {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === '127.0.0.1') return route.continue();
    blocked.push(`${route.request().method()} ${u.origin}${u.pathname}`);
    return route.abort();
  });
  await ctx.exposeFunction('__log', (m) => log(m));
  await ctx.exposeFunction('__rpc', async (method, params) => {
    try { return { result: await rpc(method, params) }; } catch (e) { return { error: { message: e.message, code: e.code, revert: !!e.revert } }; }
  });
  await ctx.exposeFunction('__node', async (path, method, body) => {
    if (method === 'POST' && path === '/spend' && stack.relation === 'spend') controls.push(await tampered(body));
    const r = await fetch(stack.node + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body || undefined });
    return { status: r.status, text: await r.text() };
  });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => { page.errors.push(String(e)); log(`  ${label}: page error: ${e}`); });
  page.on('console', (m) => { if (m.type() === 'error') log(`  ${label}: console error: ${m.text().slice(0, 300)}`); });
  await page.goto(`${base}/__stack.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ready || window.__failed, null, { timeout: 60_000 });
  const failed = await page.evaluate(() => window.__failed);
  if (failed) throw new Error(`the stack page did not start: ${failed}`);
  await page.evaluate((owner) => { window.__owner = owner; }, stack.accounts.funded[2]);
  page.ctx = ctx;
  return page;
}
const pages = [];
const t = {
  get stack() { return stack; },
  rpc,
  waitFor,
  pause,
  secs,
  newPage: async (label) => { const p = await stackPage_(label); pages.push(p); return p; },
  // A wallet root (32 bytes, hex) by name, and a plain Ethereum address by name: both fixed for this run (SALT), so a name is the same wallet in any page of it.
  root: (name) => '0x' + createHash('sha256').update(`starfish-gift-stack:${SALT}:root:${name}`).digest('hex'),
  address: (name) => '0x' + createHash('sha256').update(`starfish-gift-stack:${SALT}:address:${name}`).digest('hex').slice(0, 40),
  // anvil's funded accounts: 0 is the deployer, 1 the leader, 2.. are free for a page to pay from (`window.__owner`)
  owner: (i) => stack.accounts.funded[i],
  async step(name, fn) {
    const t0 = Date.now();
    const out = await fn();
    log(`ok - ${name} (${secs(Date.now() - t0)})`);
    return out;
  },
};

// ───────────── scenarios ─────────────
const UNIT_WEI = 10n ** 10n;   // a value unit is 1e-8 of a token: 1e10 wei of ETH
const eth = (units) => `${Number(units) / 1e8} ETH`;
const stagesLine = (r) => Object.entries(r.at).map(([s, ms]) => `${s} ${secs(ms)}`).join(', ');
// A balance the wallet reads is what an exit of its shares would pay: the pool's rate less the exit fee (EXIT_FEE_BPS, 10), so units sent privately read back
// as about 99.9% of them, and an exit pays that much. `near` holds a figure to within `bps` below the amount it came from, and never above it.
const near = (got, want, bps, what) => assert.ok(got <= want && got >= want - want * BigInt(bps) / 10_000n, `${what}: got ${got} of ${want}`);
// A figure within `bps` of the one expected, either way (and `slack` units more: rounding on small figures).
const within = (got, want, bps, what, slack = 0n) => assert.ok(got >= want - want * BigInt(bps) / 10_000n - slack && got <= want + want * BigInt(bps) / 10_000n + slack, `${what}: got ${got} of ${want}`);
const scenarios = {
  // The wallet's whole money path, with real proofs: a deposit, a private send to another wallet's whole address, and an exit to an Ethereum address.
  async baseline() {
    controls.length = 0;
    const page = await t.newPage('baseline');
    const A = t.root('A'), B = t.root('B'), DEST = t.address('exit'), PAYER = t.owner(2);
    const DEPOSIT = 200_000_000n, SEND = 50_000_000n, EXIT = 20_000_000n;   // 2, 0.5 and 0.2 ETH, in value units
    const addrOf = (root) => page.evaluate((r) => window.__h.wallet(r).address(), root);
    const balanceOf = async (root) => BigInt((await page.evaluate((r) => window.__h.wallet(r).balances(), root))[1]);
    const timings = {};

    const a = await t.step('A: the wallet opens (wasm loaded, chain read, address made)', () => addrOf(A));
    assert.match(a, /^tacit2:[0-9a-f]{2508}$/, 'a whole Starfish address');
    const b = await addrOf(B);
    assert.notEqual(a, b, 'two roots, two addresses');
    assert.equal(await balanceOf(A), 0n, 'a new wallet holds nothing');

    const dep = await t.step(`A: deposits ${eth(DEPOSIT)} (proved in the browser, taken in by the leader)`, () =>
      page.evaluate(({ r, amount, owner }) => { window.__owner = owner; return window.__h.run('A deposit', (o) => window.__h.wallet(r).deposit(1, amount, o)); }, { r: A, amount: String(DEPOSIT), owner: PAYER }));
    timings.deposit = dep.ms;
    log(`    deposit stages: ${stagesLine(dep)}`);
    assert.equal(dep.status, 'landed', `the deposit landed (got ${dep.status})`);
    const heldA = await balanceOf(A);
    log(`    A holds ${eth(heldA)} (deposited ${eth(DEPOSIT)})`);
    assert.ok(heldA > DEPOSIT * 98n / 100n && heldA < DEPOSIT, 'A holds the deposit less what the chain and the node take');

    const sent = await t.step(`A: sends ${eth(SEND)} to B's whole address (a second proof)`, () =>
      page.evaluate(({ r, to, amount }) => window.__h.run('A send', (o) => window.__h.wallet(r).send(1, amount, to, o)), { r: A, to: b, amount: String(SEND) }));
    timings.send = sent.ms;
    log(`    send stages: ${stagesLine(sent)}`);
    assert.equal(sent.status, 'landed', `the send landed (got ${sent.status})`);
    const heldB = await balanceOf(B);
    log(`    B holds ${eth(heldB)} of ${eth(SEND)} sent (${(Number(heldB) / Number(SEND) * 100).toFixed(3)}%)`);
    near(heldB, SEND, 20, 'B holds what was sent less the exit fee');
    const heldA2 = await balanceOf(A);
    assert.ok(heldA2 < heldA - SEND && heldA2 > heldA - SEND - 2_000_000n, `A paid the amount and a fee (${heldA - heldA2} for ${SEND})`);

    const before = BigInt(await rpc('eth_getBalance', [DEST, 'latest']));
    assert.equal(before, 0n, 'the exit address starts empty');
    const exit = await t.step(`B: exits ${eth(EXIT)} to an Ethereum address (a third proof)`, () =>
      page.evaluate(({ r, to, amount }) => window.__h.run('B exit', (o) => window.__h.wallet(r).send(1, amount, to, o)), { r: B, to: DEST, amount: String(EXIT) }));
    timings.exit = exit.ms;
    log(`    exit stages: ${stagesLine(exit)}`);
    assert.equal(exit.status, 'landed', `the exit landed (got ${exit.status})`);
    const paid = await t.step('the leader pays the exit out on Ethereum', () => waitFor('the exit payout', async () => { const x = BigInt(await rpc('eth_getBalance', [DEST, 'latest'])); return x > 0n ? x : null; }, { timeout: 240_000 }));
    log(`    ${DEST} received ${paid} wei (${paid / UNIT_WEI} units of ${EXIT} asked, ${(Number(paid / UNIT_WEI) / Number(EXIT) * 100).toFixed(3)}%)`);
    near(paid / UNIT_WEI, EXIT, 20, 'the exit address received what B asked less the exit fee');
    const heldB2 = await balanceOf(B);
    assert.ok(heldB2 < heldB - EXIT && heldB2 > heldB - EXIT - 2_000_000n, `B paid the amount and a fee (${heldB - heldB2} for ${EXIT})`);

    assert.deepEqual(page.errors, [], 'no page errors');
    // the node held every spend to its proof: the copy with one nibble changed was refused each time, the real one taken
    assert.equal(controls.length, 3, 'a negative control for each of the three spends');
    for (const c of controls) { assert.equal(c.status, 400, `the node refused a spend with a changed proof: ${c.status} ${c.text}`); assert.match(c.text, /does not verify/, 'because its proof does not verify'); }
    log(`    negative controls: ${controls.length} spends with one proof nibble changed, each refused (${controls[0].text})`);
    log(`timings: ${JSON.stringify(timings)}`);
  },

  // What a gift's sweep can move. A gift is a one-time wallet that was paid by a private send. Its balance (what an exit of its notes would pay) is 10 bps under what its notes
  // are worth at the pool's rate, and a send (unlike an exit) is not charged that fee: the most one spend can send is the notes' worth less the fee, which the wallet's
  // `sendable` names without proving anything. This holds that figure to the real wallet: a sweep of exactly it is built and the units above it are not, for a sweep to a
  // Starfish wallet and for one that exits to Ethereum, and what each leaves behind is less than a fee.
  async sweep() {
    controls.length = 0;
    const page = await t.newPage('sweep');
    const A = t.root('SA'), G1 = t.root('gift-1'), G2 = t.root('gift-2'), C = t.root('claimer'), E = t.address('sweep-exit');
    const GIFT = 40_000_000n;   // 0.4 ETH
    const addrOf = (root) => page.evaluate((r) => window.__h.wallet(r).address(), root);
    const balanceOf = async (root) => BigInt((await page.evaluate((r) => window.__h.wallet(r).balances(), root))[1]);
    const sendableOf = async (root) => {
      const x = await page.evaluate((r) => window.__h.wallet(r).sendable(1).then((s) => ({ send: String(s.send), gross: String(s.gross), partial: s.partial })), root);
      return { send: BigInt(x.send), gross: BigInt(x.gross), partial: x.partial };
    };
    const feeOf = async (root, to) => BigInt((await page.evaluate(({ r, to }) => window.__h.quote(r, 1, '1000000', to), { r: root, to })).fee);
    const run = (label, root, call, arg) => page.evaluate(({ label, root, call, arg }) => window.__h.run(label, (o) => window.__h.wallet(root)[call](...arg, o)), { label, root, call, arg });
    const [g1, g2, c] = [await addrOf(G1), await addrOf(G2), await addrOf(C)];

    await t.step('A deposits 1 ETH and pays two one-time wallets 0.4 ETH each', async () => {
      const dep = await run('A deposit', A, 'deposit', [1, '100000000']);
      assert.equal(dep.status, 'landed');
      for (const [name, to] of [['gift 1', g1], ['gift 2', g2]]) { const r = await run(`A pays ${name}`, A, 'send', [1, String(GIFT), to]); assert.equal(r.status, 'landed', `${name} landed`); }
    });
    const have1 = await balanceOf(G1), have2 = await balanceOf(G2);
    log(`    each gift reads ${have1} and ${have2} units for ${GIFT} sent (${(Number(have1) / Number(GIFT) * 100).toFixed(3)}%)`);
    log(`    gift 1's notes: ${JSON.stringify(await page.evaluate((r) => window.__h.wallet(r).notes(), G1))}`);

    // to a Starfish wallet
    const s1 = await sendableOf(G1), fee1 = await feeOf(G1, c), naive1 = have1 - fee1;
    log(`    gift 1: balance ${have1}, notes worth ${s1.gross}, one spend can send ${s1.send} (balance - fee would be ${naive1}), fee ${fee1}`);
    within(s1.gross, GIFT, 1, 'the notes are worth what was sent');
    assert.ok(have1 < s1.gross, 'the balance (an exit of the notes) reads less than the notes are worth');
    assert.ok(s1.send > naive1, `one spend can send more than balance - fee (${s1.send} against ${naive1})`);
    assert.equal(s1.partial, false, 'one note is one spend');
    const moved = await t.step('gift 1 sweeps to a Starfish wallet: from sendable + 3 down to what the wallet can build', () =>
      page.evaluate(({ r, to, from }) => window.__h.sendMost(r, 1, to, from, 400), { r: G1, to: c, from: String(s1.send + 3n) }));
    assert.equal(moved.status, 'landed', `the sweep landed (${moved.status}, last refusal: ${moved.last})`);
    const sent1 = BigInt(moved.amount);
    log(`    sweep stages: ${stagesLine(moved)}`);
    log(`    sent ${sent1} after ${moved.tries} tries (sendable ${s1.send}): ${sent1 - naive1} more than balance - fee got out`);
    assert.ok(sent1 >= s1.send, `a sweep of sendable (${s1.send}) is built: the wallet built ${sent1}`);
    assert.equal(moved.tries, 4, `and the three units above it are not: sendable is the most one spend can send (the wallet built ${sent1} on try ${moved.tries})`);
    const left1 = await balanceOf(G1), got1 = await balanceOf(C);
    log(`    gift 1 keeps ${left1} units behind; the claimer's wallet reads ${got1} (${(Number(got1) / Number(sent1) * 100).toFixed(3)}% of what was sent)`);
    assert.ok(left1 < fee1, 'what the gift keeps behind is less than a fee: nothing more could be swept');
    near(got1, sent1, 20, 'the claimer reads what was sent less the exit fee');

    // to Ethereum: an exit pays the amount out less the same 10 bps, from the same notes at the same fee
    const s2 = await sendableOf(G2), fee2 = await feeOf(G2, E);
    log(`    gift 2: balance ${have2}, notes worth ${s2.gross}, one spend can send ${s2.send}, fee ${fee2}`);
    within(s2.send, s1.send, 1, 'a gift of the same size at the same rate can send the same');
    const out = await t.step('gift 2 exits to an Ethereum address: from sendable + 3 down to what the wallet can build', () =>
      page.evaluate(({ r, to, from }) => window.__h.sendMost(r, 1, to, from, 400), { r: G2, to: E, from: String(s2.send + 3n) }));
    assert.equal(out.status, 'landed', `the exit landed (${out.status}, last refusal: ${out.last})`);
    const paid = await t.waitFor('the exit payout', async () => { const x = BigInt(await rpc('eth_getBalance', [E, 'latest'])); return x > 0n ? x : null; }, { timeout: 240_000 });
    const left2 = await balanceOf(G2);
    log(`    exit stages: ${stagesLine(out)}`);
    log(`    to Ethereum: sent ${out.amount} after ${out.tries} tries and paid ${paid / UNIT_WEI} units; balance - fee is ${have2 - fee2}; gift 2 keeps ${left2} units behind`);
    assert.ok(BigInt(out.amount) >= s2.send, `sendable is built as an exit too (${out.amount} of ${s2.send})`);
    assert.equal(out.tries, 4, `and the three units above it are not (the exit was built on try ${out.tries})`);
    assert.ok(left2 < fee2, 'what the gift keeps behind is less than a fee');
    near(paid / UNIT_WEI, BigInt(out.amount), 20, 'the exit pays the amount asked less the exit fee');
    assert.ok(paid / UNIT_WEI >= have2 - fee2 - 2_000n, 'the exit pays about the balance less the fee, not that less 10 bps again');
    assert.deepEqual(page.errors, [], 'no page errors');
    assert.equal(controls.length, 5, 'a negative control for each of the five spends (the deposit is one)');
    for (const x of controls) assert.equal(x.status, 400, 'a spend with a changed proof is refused');
  },

  // A gift paid in more than two notes. A spend takes at most two, so one sweep moves the two largest and `sendable` says it is partial; the rest is claimed with a second
  // spend, and what is left after it is less than a fee.
  async partial() {
    controls.length = 0;
    const page = await t.newPage('partial');
    const A = t.root('PA'), G = t.root('gift-many'), C = t.root('claimer-many');
    const PARTS = [50_000_000n, 30_000_000n, 10_000_000n, 20_000_000n];   // 0.5, 0.3, 0.1 and 0.2 ETH
    const ALL = PARTS.reduce((a, b) => a + b, 0n), TWO = PARTS[0] + PARTS[1], REST = PARTS[2] + PARTS[3];
    const addrOf = (root) => page.evaluate((r) => window.__h.wallet(r).address(), root);
    const balanceOf = async (root) => BigInt((await page.evaluate((r) => window.__h.wallet(r).balances(), root))[1]);
    const sendableOf = async (root) => {
      const x = await page.evaluate((r) => window.__h.wallet(r).sendable(1).then((s) => ({ send: String(s.send), gross: String(s.gross), partial: s.partial })), root);
      return { send: BigInt(x.send), gross: BigInt(x.gross), partial: x.partial };
    };
    const run = (label, root, call, arg) => page.evaluate(({ label, root, call, arg }) => window.__h.run(label, (o) => window.__h.wallet(root)[call](...arg, o), { quiet: true }), { label, root, call, arg });
    const [g, c] = [await addrOf(G), await addrOf(C)];
    const feeOf = async () => BigInt((await page.evaluate(({ r, to }) => window.__h.quote(r, 1, '1000000', to), { r: G, to: c })).fee);
    const sweep = (from) => page.evaluate(({ r, to, from }) => window.__h.sendMost(r, 1, to, from, 400), { r: G, to: c, from: String(from) });

    await t.step('A deposits 2 ETH and pays one one-time wallet four times (0.5, 0.3, 0.1 and 0.2 ETH)', async () => {
      assert.equal((await run('A deposit', A, 'deposit', [1, '200000000'])).status, 'landed');
      for (const part of PARTS) assert.equal((await run(`A pays ${eth(part)}`, A, 'send', [1, String(part), g])).status, 'landed', `${eth(part)} landed`);
    });
    const notes = await page.evaluate(async (r) => { const w = window.__h.wallet(r); await w.balances(); return w.notes(); }, G);
    const held = notes.filter((n) => n.spent == null && BigInt(n.value) > 0n);
    assert.equal(held.length, 4, `the gift holds four notes: ${JSON.stringify(notes)}`);

    const fee = await feeOf(), s = await sendableOf(G);
    log(`    gift: ${held.length} notes, worth ${s.gross} of ${ALL}; one spend can send ${s.send} (the two largest, ${TWO}, less the fee ${fee}); partial ${s.partial}`);
    assert.equal(s.partial, true, 'more than two notes is partial');
    within(s.gross, ALL, 1, 'all the notes are worth what was sent', 100n);
    within(s.send, TWO - fee, 1, 'one spend moves the two largest notes less the fee', 100n);
    const first = await t.step('the first sweep moves the two largest notes', () => sweep(s.send + 3n));
    assert.equal(first.status, 'landed', `the first sweep landed (${first.status}, last refusal: ${first.last})`);
    const sent1 = BigInt(first.amount);
    log(`    first: sent ${sent1} after ${first.tries} tries (sendable ${s.send})`);
    assert.ok(sent1 >= s.send, `a sweep of sendable (${s.send}) is built: the wallet built ${sent1}`);
    assert.equal(first.tries, 4, `and the three units above it are not (built on try ${first.tries})`);

    const fee2 = await feeOf(), s2 = await sendableOf(G);
    log(`    after it: one spend can send ${s2.send} of ${s2.gross} left (the 0.1 and 0.2 ETH notes, ${REST}, less the fee ${fee2}); partial ${s2.partial}`);
    within(s2.send, REST - fee2, 1, 'the second spend moves the rest less the fee', 100n);
    const second = await t.step('the second sweep moves the rest', () => sweep(s2.send + 3n));
    assert.equal(second.status, 'landed', `the second sweep landed (${second.status}, last refusal: ${second.last})`);
    const sent2 = BigInt(second.amount);
    log(`    second: sent ${sent2} after ${second.tries} tries (sendable ${s2.send})`);
    assert.ok(sent2 >= s2.send, `a sweep of sendable (${s2.send}) is built: the wallet built ${sent2}`);
    assert.equal(second.tries, 4, `and the three units above it are not (built on try ${second.tries})`);

    const left = await balanceOf(G), got = await balanceOf(C), moved = sent1 + sent2, stranded = ALL - moved - fee - fee2;
    log(`    the claimer's wallet reads ${got} of ${moved} sent; the gift keeps ${left} behind; two fees ${fee + fee2}; what no sweep could take is ${stranded} of ${ALL} (${(Number(stranded) / Number(ALL) * 100).toFixed(4)}%)`);
    assert.ok(left < fee2, 'what the gift keeps behind is less than a fee');
    near(got, moved, 20, 'the claimer reads what was sent less the exit fee');
    assert.ok(stranded >= -(ALL / 5_000n) && stranded <= ALL / 5_000n, `the sweeps leave less than 2 bps of the gift behind, apart from the fees (${stranded})`);
    assert.deepEqual(page.errors, [], 'no page errors');
    assert.equal(controls.length, 7, 'a negative control for each of the seven spends (the deposit is one)');
    for (const x of controls) assert.equal(x.status, 400, 'a spend with a changed proof is refused');
  },

  // gift.js on the real wallet, from a link in one browser to a claim in another that remembers nothing: a gift made and claimed to a Starfish wallet, a PIN gift
  // (a wrong or a missing PIN opens a wallet that holds nothing) exited to Ethereum, a gift taken back from the sender's keys alone, and an unclaimed gift found again by
  // `findGifts` in a browser with no record, then claimed from the link it rebuilt.
  async gift() {
    controls.length = 0;
    const sender = await t.newPage('gift sender');
    const A = t.root('GA'), CLAIM = t.root('gift-claimer'), EXIT = t.address('gift-exit');
    const OPEN = 30_000_000n, PINNED = 20_000_000n, BACK = 15_000_000n, KEPT = 10_000_000n;   // gifts of 0.3, 0.2, 0.15 and 0.1 ETH out of 1
    const addrOf = (p, root) => p.evaluate((r) => window.__h.wallet(r).address(), root);
    const balanceOf = async (p, root) => BigInt((await p.evaluate((r) => window.__h.wallet(r).balances(), root))[1]);
    const feeOf = async (p, root, to) => BigInt((await p.evaluate(({ r, to }) => window.__h.quote(r, 1, '1000000', to), { r: root, to })).fee);
    const [claimAddr, senderAddr] = [await addrOf(sender, CLAIM), await addrOf(sender, A)];
    // a claimer's wallet env needs the factory only: its root is never used
    const NO_ROOT = '0x' + '11'.repeat(32);

    // gift.js in the page, on the real wallet, with BigInts handed back as strings
    const make = (p, amount, pinned) => p.evaluate(async ({ root, amount, pinned }) => {
      await window.__loadGift();
      const g = window.__gift;
      const made = await g.makeGift(window.__h.giftEnv(root), { asset: 1, amount, pinned }, { options: { timeoutMs: 900_000 }, onStage: (s) => window.__log(`    make gift: ${s}`) });
      const short = await window.__h.wallet(root).shortAddress();
      return { index: made.index, hash: g.giftHash(made.link), pin: made.pin, address: made.address, state: made.record.state, status: made.sent?.receipt?.status ?? null, stored: JSON.stringify({ ...localStorage }), records: g.readGifts(short) };
    }, { root: A, amount, pinned });
    const look = (p, hash, pin) => p.evaluate(async ({ hash, pin, root }) => {
      await window.__loadGift();
      const g = window.__gift, link = g.parseGiftHash(hash);
      if (!link) return { link: null };
      const c = await g.giftContents(await g.openGift(window.__h.giftEnv(root), link, pin));
      return { link: { pinned: link.pinned }, have: String(c.have[1] ?? 0n), send: String(c.send[1] ?? 0n), partial: !!c.partial[1] };
    }, { hash, pin, root: NO_ROOT });
    const claim = (p, hash, pin, to) => p.evaluate(async ({ hash, pin, to, root }) => {
      await window.__loadGift();
      const g = window.__gift, adapter = await g.openGift(window.__h.giftEnv(root), g.parseGiftHash(hash), pin);
      const before = await g.giftContents(adapter), info = await window.__h.quoteVia(adapter, 1, 1_000_000n, to), stages = [];
      const sent = await g.sweepGift(adapter, { asset: 1, to, feeUnits: info.fee, hooks: { onStage: (s) => stages.push(s) } });
      const after = await g.giftContents(adapter);
      return { have: String(before.have[1] ?? 0n), send: String(before.send[1] ?? 0n), fee: info.fee, status: sent?.receipt?.status ?? null, stages, left: String(after.have[1] ?? 0n) };
    }, { hash, pin, to, root: NO_ROOT });
    // the sender takes a gift back: the same sweep, to the sender's own address, from the sender's keys alone
    const takeBack = (p, index, pinned, to) => p.evaluate(async ({ root, index, pinned, to }) => {
      await window.__loadGift();
      const g = window.__gift, gift = await g.giftAt(window.__h.giftEnv(root), index, pinned);
      const info = await window.__h.quoteVia(gift.adapter, 1, 1_000_000n, to);
      const sent = await g.sweepGift(gift.adapter, { asset: 1, to, feeUnits: info.fee });
      return { fee: info.fee, status: sent?.receipt?.status ?? null };
    }, { root: A, index, pinned, to });
    const run = (label, root, call, arg) => sender.evaluate(({ label, root, call, arg }) => window.__h.run(label, (o) => window.__h.wallet(root)[call](...arg, o), { quiet: true }), { label, root, call, arg });

    await t.step('A deposits 1 ETH', async () => assert.equal((await run('A deposit', A, 'deposit', [1, '100000000'])).status, 'landed'));

    // an open gift: made by A, claimed to a Starfish wallet from a browser that remembers nothing
    const open = await t.step(`A makes a gift of ${eth(OPEN)} (a private send to a new one-time wallet)`, () => make(sender, String(OPEN), false));
    log(`    gift number ${open.index}: ${open.hash.slice(0, 24)}…, ${open.state}, ${open.status}`);
    assert.equal(open.state, 'sent');
    assert.equal(open.status, 'landed');
    assert.match(open.hash, /^#gift=g1\.[A-Za-z0-9_-]{43}\.0$/, 'a link that asks for no PIN');
    assert.equal(open.pin, '', 'no PIN asked for, none made');
    assert.match(open.address, /^tacit2:[0-9a-f]{2508}$/, 'the one-time wallet is a whole Starfish address');
    assert.ok(!open.stored.includes(open.hash.split('.')[1]), "the link's secret is in none of the sender's local records");
    assert.deepEqual(open.records.map((r) => [r.i, r.state, r.amount]), [[open.index, 'sent', String(OPEN)]], 'the record says what the gift was for');
    const reader = await t.newPage('gift claimer (a browser that remembers nothing)');
    const seen = await t.step('the claimer opens the link', () => look(reader, open.hash, ''));
    log(`    the link opens a wallet worth ${seen.have}; one spend can send ${seen.send}`);
    within(BigInt(seen.have), OPEN, 1, 'the gift holds what was sent');
    assert.equal(seen.partial, false);
    const c1 = await t.step('the claimer claims it to a Starfish address', () => claim(reader, open.hash, '', claimAddr));
    assert.equal(c1.status, 'landed', 'the claim landed');
    const got1 = await balanceOf(reader, CLAIM);
    log(`    claimed ${c1.send} (fee ${c1.fee}); the gift keeps ${c1.left} behind; the claimer's wallet reads ${got1}`);
    assert.ok(BigInt(c1.left) < BigInt(c1.fee), 'what the gift keeps behind is less than a fee');
    near(got1, BigInt(c1.send), 20, 'the claimer reads what the claim moved, less the exit fee');
    assert.equal((await look(reader, open.hash, '')).send, '0', 'a claimed gift has nothing left to claim');

    // a PIN gift: the wrong PIN and no PIN open wallets that hold nothing; the right one is exited to Ethereum
    const pinned = await t.step(`A makes a PIN gift of ${eth(PINNED)}`, () => make(sender, String(PINNED), true));
    assert.equal(pinned.status, 'landed');
    assert.match(pinned.hash, /\.1$/, 'a link that asks for a PIN');
    assert.match(pinned.pin, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/, 'a PIN of two groups of four');
    assert.ok(!pinned.stored.includes(pinned.pin.replace('-', '')) && !pinned.stored.includes(pinned.pin), "the PIN is in none of the sender's local records");
    assert.equal((await look(reader, pinned.hash, '')).have, '0', 'the link without its PIN opens a wallet that holds nothing');
    assert.equal((await look(reader, pinned.hash, 'AAAA-AAAA')).have, '0', 'a wrong PIN opens a wallet that holds nothing');
    const seenPin = await look(reader, pinned.hash, pinned.pin);
    within(BigInt(seenPin.have), PINNED, 1, 'the right PIN opens the gift');
    const c2 = await t.step('the claimer exits the PIN gift to an Ethereum address', () => claim(reader, pinned.hash, pinned.pin, EXIT));
    assert.equal(c2.status, 'landed', 'the exit landed');
    const paid = await t.waitFor('the exit payout', async () => { const x = BigInt(await rpc('eth_getBalance', [EXIT, 'latest'])); return x > 0n ? x : null; }, { timeout: 240_000 });
    log(`    exited ${c2.send} (fee ${c2.fee}); ${EXIT} received ${paid / UNIT_WEI} units; the gift keeps ${c2.left} behind`);
    assert.ok(BigInt(c2.left) < BigInt(c2.fee), 'what the gift keeps behind is less than a fee');
    near(paid / UNIT_WEI, BigInt(c2.send), 20, 'the Ethereum address receives what the exit moved, less the exit fee');

    // a gift taken back: A's keys alone, no link, no record
    const before = await balanceOf(sender, A);
    const back = await t.step(`A makes a gift of ${eth(BACK)} and takes it back`, async () => {
      const made = await make(sender, String(BACK), false);
      assert.equal(made.status, 'landed');
      const took = await takeBack(sender, made.index, false, senderAddr);
      assert.equal(took.status, 'landed', 'the take-back landed');
      return { made, took };
    });
    const after = await balanceOf(sender, A), feeA = await feeOf(sender, A, claimAddr);
    log(`    A held ${before}, gives ${BACK} and takes it back, and holds ${after}: ${before - after} gone (a fee each way ${feeA} + ${back.took.fee}, and the exit fee's 10 bps on what came back)`);
    assert.ok(before - after > 0n && before - after < feeA + BigInt(back.took.fee) + BACK / 500n, `giving a gift and taking it back costs two fees and a little more (${before - after})`);

    // a gift left unclaimed, found again by a browser that has no record of it: the keys and the chain alone
    const kept = await t.step(`A makes a gift of ${eth(KEPT)} and nobody claims it`, () => make(sender, String(KEPT), false));
    assert.equal(kept.status, 'landed');
    const finder = await t.newPage('gift sender again (a browser with no record)');
    const found = await t.step('findGifts walks A\'s gift numbers in a browser that remembers nothing', () => finder.evaluate(async ({ root }) => {
      await window.__loadGift();
      const g = window.__gift, short = await window.__h.wallet(root).shortAddress(), steps = [];
      const list = await g.findGifts(window.__h.giftEnv(root), { onStep: (i, of) => steps.push(`${i}/${of}`) });
      return { records: g.readGifts(short), steps, list: list.map((f) => ({ index: f.index, pinned: f.pinned, have: String(f.have[1] ?? 0n), hash: g.giftHash(f.link), pin: f.pin })) };
    }, { root: A }));
    log(`    walked ${found.steps.length} numbers (${found.steps[0]} … ${found.steps.at(-1)}); found ${JSON.stringify(found.list.map((f) => [f.index, f.pinned, f.have]))}`);
    assert.deepEqual(found.records, [], 'that browser had no record of any gift');
    const mine = found.list.find((f) => f.index === kept.index && !f.pinned);
    assert.ok(mine, `the unclaimed gift number ${kept.index} is found`);
    assert.equal(mine.hash, kept.hash, 'and its link is rebuilt exactly');
    within(BigInt(mine.have), KEPT, 1, 'with what it was sent');
    for (const f of found.list) if (f.index !== kept.index) assert.ok(BigInt(f.have) < feeA, `a gift that was claimed or taken back holds less than a fee (number ${f.index}: ${f.have})`);
    const c3 = await t.step('the rebuilt link is claimed', () => claim(reader, mine.hash, '', claimAddr));
    assert.equal(c3.status, 'landed');
    within(BigInt(c3.have), KEPT, 1, 'the rebuilt link opens the gift');

    for (const p of [sender, reader, finder]) assert.deepEqual(p.errors, [], 'no page errors');
    assert.equal(controls.length, 9, 'a negative control for each of the nine spends (the deposit is one)');
    for (const x of controls) assert.equal(x.status, 400, 'a spend with a changed proof is refused');
  },

  // The gift screens (gift-ui.js) drawn in a page of the stack, over the real wallet and gift.js, and driven the way a person would: make a PIN gift (the quote it shows, the
  // link and PIN it hands back), open it in another browser (a wrong PIN first, then the right one), claim it to a Starfish address; make a gift with no PIN and exit it to
  // Ethereum; make one more and take it back from the list; and find a gift again from the keys in a browser whose list is empty. What the screens say would land is held
  // to what lands. The page around them is not the card (card.js is wired to mainnet), so the card's env is rebuilt here from the same pieces: the wallet module, readV2Fee, feeShown.
  async giftui() {
    controls.length = 0;
    const sender = await t.newPage('ui sender');
    const A = t.root('UA'), CLAIM = t.root('ui-claimer'), EXIT = t.address('ui-exit');
    const claimAddr = await sender.evaluate((r) => window.__h.wallet(r).address(), CLAIM);
    const balanceOf = async (p, root) => BigInt((await p.evaluate((r) => window.__h.wallet(r).balances(), root))[1]);
    // "0.19838735 ETH" or "0.2" -> value units
    const unitsOf = (s) => { const [i, f = ''] = String(s).replace(/[^0-9.]/g, '').split('.'); return BigInt(i || '0') * 100_000_000n + BigInt(f.padEnd(8, '0').slice(0, 8)); };
    const until = (p, fn, arg) => p.waitForFunction(fn, arg, { timeout: 240_000, polling: 250 });
    const text = (p, sel) => p.locator(sel).first().textContent();
    // a paragraph of the panel that says this (not hidden)
    const says = (p, re) => until(p, (src) => [...document.querySelectorAll('.sfg p')].some((e) => new RegExp(src).test(e.textContent) && !e.closest('[hidden]') && !e.hidden), re.source);
    const LIST = 'ul[aria-label="Gift links you made"]';
    // a panel in a fresh host element, over this page's wallet module (a claimer passes root null: no wallet is connected)
    const mount = (p, kind, root, hash = '') => p.evaluate(async ({ kind, root, hash }) => {
      await window.__h.loadUi();
      const st = window.__uiState = { fee: await window.__v2.readV2Fee(), balances: root ? (await window.__h.wallet(root).view()).balances : null };
      document.getElementById('host')?.remove();
      const host = Object.assign(document.createElement('div'), { id: 'host' });
      document.body.append(host);
      const env = window.__h.uiEnv(root, st);
      if (kind === 'make') window.__ui.mountMakeGift(host, env); else window.__ui.mountClaimGift(host, env, hash);
    }, { kind, root, hash });
    // the sender's screen: one gift made, from the amount typed to the block landing
    const makeOne = async (amount, { pin }) => {
      const go = sender.locator('button.sfg-go');
      if ((await go.textContent()) === 'Make another gift link') await go.click();   // starts the next gift from an empty form, and sends nothing
      const box = sender.locator('.sfg-check input');
      if ((await box.isChecked()) !== pin) await (pin ? box.check() : box.uncheck());
      await sender.getByLabel('Gift amount').fill(amount);
      await until(sender, () => !document.querySelector('button.sfg-go')?.disabled);
      const quote = await text(sender, '.sfg-quote');
      await go.click();
      await until(sender, () => document.querySelector('.sfg-made') && !document.querySelector('.sfg-made').hidden);   // shown when the node has taken the spend
      const url = await sender.locator('.sfg-made input[aria-label="Gift link"]').inputValue();
      const shownPin = (await sender.locator('.sfg-pinbox b').count()) ? await text(sender, '.sfg-pinbox b') : '';
      await until(sender, () => document.querySelector('button.sfg-go')?.textContent === 'Make another gift link');   // its block landed
      return { quote, url, pin: shownPin, say: await text(sender, 'p.sfg-say') };
    };
    // the claimer's screen once it holds a gift: what it says the gift is worth, and what lands
    const seen = async (p) => {
      await until(p, () => { const b = document.querySelector('.sfg-big'); return !!b && !b.closest('[hidden]') && /ETH/.test(b.textContent); });
      return { big: await text(p, '.sfg-big'), quote: await text(p, '.sfg-quote') };
    };

    await t.step('A deposits 1 ETH', async () => assert.equal((await sender.evaluate((r) => window.__h.run('A deposit', (o) => window.__h.wallet(r).deposit(1, '100000000', o), { quiet: true }), A)).status, 'landed'));
    await mount(sender, 'make', A);

    // a PIN gift (the box is ticked until the sender unticks it)
    const g1 = await t.step('the sender makes a gift of 0.2 ETH with a PIN, on the screen', () => makeOne('0.2', { pin: true }));
    log(`    the quote: ${JSON.stringify(g1.quote)}`);
    assert.match(g1.quote, /^You pay 0\.2\d* ETH: the gift and a 0\.00\d+ ETH fee\.\nThey get about 0\.19\d+ ETH after the fee to claim it\./, 'the quote says what is paid and what they get');
    assert.match(g1.url, /^http:\/\/127\.0\.0\.1:\d+\/starfish\/#gift=g1\.[A-Za-z0-9_-]{43}\.1$/, 'a link on this origin that asks for a PIN');
    assert.match(g1.pin, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/, 'and its PIN');
    assert.equal(g1.say, 'Sent. The link works once its block lands.');
    const row1 = await text(sender, `${LIST} li`);
    assert.match(row1, /0\.2 ETH.*Sent.*PIN/s, `the list says what it was for: ${row1}`);

    // the claimer, in a browser that remembers nothing: no wallet connected, a wrong PIN first, then the right one in the same box
    const reader = await t.newPage('ui claimer (a browser that remembers nothing)');
    await mount(reader, 'claim', null, new URL(g1.url).hash);
    await reader.getByLabel('Gift PIN').fill('AAAA-AAAA');
    await reader.getByRole('button', { name: 'Open the gift' }).click();
    await says(reader, /^Nothing is here\. If the PIN is right/);
    log('    a wrong PIN: "Nothing is here. If the PIN is right, …", and the PIN box is still there');
    await reader.getByLabel('Gift PIN').fill(g1.pin);
    await reader.getByRole('button', { name: 'Open the gift' }).click();
    const s1 = await seen(reader);
    log(`    the gift screen: ${JSON.stringify(s1.big)} ${JSON.stringify(s1.quote)}`);
    assert.match(s1.big, /^0\.2\d* ETH$/, 'the screen says what the gift is worth');
    assert.match(s1.quote, /^Fee 0\.00\d+ ETH, taken from the gift\nAbout 0\.19\d+ ETH lands in the wallet you name$/, 'and what lands, after the fee');
    const lands1 = unitsOf(/About ([0-9.]+) ETH/.exec(s1.quote)[1]);
    assert.equal(await reader.getByRole('button', { name: 'Connect wallet to claim' }).count(), 1, 'with no wallet connected, claiming to "my wallet" asks to connect one');
    await reader.getByRole('button', { name: 'Another address' }).click();
    await reader.getByLabel('Where to send it').fill(claimAddr);
    assert.match(await text(reader, '.sfg-fine'), /This pays a Starfish wallet privately\./, 'a Starfish address is a private payment');
    await t.step('the claimer claims it to a Starfish address, on the screen', async () => {
      await reader.getByRole('button', { name: 'Claim', exact: true }).click();
      await says(reader, /^Claimed\. It reaches that Starfish wallet when its block lands/);
    });
    assert.equal(await reader.evaluate(() => window.__uiState.done), true, 'the screen told its host the link was spent (env.done)');
    const got1 = await t.waitFor('the claim to land', async () => { const x = await balanceOf(reader, CLAIM); return x > 0n ? x : null; }, { timeout: 240_000 });
    log(`    the screen said ${lands1} would land; the claimer's wallet reads ${got1}`);
    near(got1, lands1, 20, 'the claimer reads what the screen said would land, less the exit fee');

    // a gift with no PIN, exited to Ethereum
    const g2 = await t.step('the sender makes a gift of 0.15 ETH with no PIN', () => makeOne('0.15', { pin: false }));
    assert.match(g2.url, /#gift=g1\.[A-Za-z0-9_-]{43}\.0$/, 'a link that asks for no PIN');
    assert.equal(g2.pin, '', 'and no PIN is shown');
    await mount(reader, 'claim', null, new URL(g2.url).hash);   // an open link opens by itself
    const s2 = await seen(reader);
    log(`    the gift screen: ${JSON.stringify(s2.big)} ${JSON.stringify(s2.quote)}`);
    await reader.getByRole('button', { name: 'Another address' }).click();
    await reader.getByLabel('Where to send it').fill(EXIT);
    assert.match(await text(reader, '.sfg-fine'), /This pays an Ethereum address in public/, 'an Ethereum address is a public payment, and the screen says so');
    const q2 = await text(reader, '.sfg-quote');
    assert.match(q2, /^Fee 0\.00\d+ ETH, taken from the gift\nAbout 0\.14\d+ ETH lands on Ethereum, after the 0\.1% exit fee$/, `the exit quote: ${q2}`);
    const lands2 = unitsOf(/About ([0-9.]+) ETH/.exec(q2)[1]);
    await t.step('the claimer exits it to an Ethereum address, on the screen', async () => {
      await reader.getByRole('button', { name: 'Claim', exact: true }).click();
      await says(reader, /^Claimed\. It reaches that Ethereum address when its block lands/);
    });
    const paid = await t.waitFor('the exit payout', async () => { const x = BigInt(await rpc('eth_getBalance', [EXIT, 'latest'])); return x > 0n ? x : null; }, { timeout: 240_000 });
    log(`    the screen said ${lands2} would land on Ethereum; ${EXIT} received ${paid / UNIT_WEI} units`);
    within(paid / UNIT_WEI, lands2, 0, 'the address receives what the screen said would land', 2n);

    // a gift taken back, from the list
    const before = await balanceOf(sender, A);
    const g3 = await t.step('the sender makes a gift of 0.1 ETH and takes it back from the list', async () => {
      const made = await makeOne('0.1', { pin: false });
      const row = sender.locator(`${LIST} li`).first();
      await row.getByRole('button', { name: 'Check' }).click();
      await until(sender, (list) => /^Waiting to be claimed: 0\.1\d* ETH\.$/.test(document.querySelector(`${list} li > small`)?.textContent || ''), LIST);
      await row.getByRole('button', { name: 'Take back' }).click();
      await until(sender, (list) => /^Taken back\. It returns to your private balance when its block lands/.test(document.querySelector(`${list} li > small`)?.textContent || ''), LIST);
      return made;
    });
    const back = await t.waitFor('the take-back to land', async () => { const x = await balanceOf(sender, A); return x > before - 1_000_000n ? x : null; }, { timeout: 240_000 });
    log(`    A held ${before} before the gift and holds ${back} after taking it back: ${before - back} gone (two fees)`);
    assert.ok(before - back > 0n && before - back < 1_000_000n, 'a gift taken back costs the two fees and nothing else');
    await mount(reader, 'claim', null, new URL(g3.url).hash);
    await says(reader, /^Nothing is here yet: the gift was already claimed/);
    log('    the taken-back link: "Nothing is here yet: the gift was already claimed, or has not been sent yet."');

    // a gift left alone, found again by a browser whose list is empty
    await t.step('the sender makes a gift of 0.05 ETH and leaves it', () => makeOne('0.05', { pin: false }));
    const finder = await t.newPage('ui sender again (an empty list)');
    await mount(finder, 'make', A);
    await until(finder, (list) => { const u = document.querySelector(list); return !!u && !u.closest('[hidden]'); }, LIST);
    assert.match(await text(finder, `${LIST} li`), /No gift links made on this device\./, 'the list is empty');
    await t.step('"Find my gift links" finds it again from the keys', async () => {
      await finder.getByRole('button', { name: 'Find my gift links' }).click();
      await says(finder, /^Found 1 gift still unclaimed, 1 of them new to this device\.$/);
    });
    assert.match(await text(finder, `${LIST} li`), /0\.05\d* ETH/, 'and the list has it again');

    for (const p of [sender, reader, finder]) assert.deepEqual(p.errors, [], 'no page errors');
    assert.equal(controls.length, 8, 'a negative control for each of the eight spends (the deposit is one)');
    for (const x of controls) assert.equal(x.status, 400, 'a spend with a changed proof is refused');
  },

  // The anchor a gift's number is read from: the notes a wallet has ever held plus the notes it has spent (gift.js: giftIndexOf). It must only grow with every spend, and a
  // wallet opened again with nothing remembered (a new browser, the keys alone) must read the same figure off the chain.
  async rescan() {
    const page = await t.newPage('rescan');
    const A = t.root('RA');
    const balances = (p, root) => p.evaluate((r) => window.__h.wallet(r).balances(), root);
    // `notes()` reads what the wallet has already scanned: a scan (balances) first, as makeGift does
    const anchor = async (p, root) => { await balances(p, root); const notes = await p.evaluate((r) => window.__h.wallet(r).notes(), root); return { notes, k: notes.length, spent: notes.filter((n) => n.spent != null).length, index: notes.length + notes.filter((n) => n.spent != null).length }; };
    const run = (label, root, call, arg) => page.evaluate(({ label, root, call, arg }) => window.__h.run(label, (o) => window.__h.wallet(root)[call](...arg, o), { quiet: true }), { label, root, call, arg });
    const seen = [];
    await t.step('A deposits 1 ETH and makes three spends (two sends, then an exit)', async () => {
      assert.equal((await run('A deposit', A, 'deposit', [1, '100000000'])).status, 'landed');
      seen.push(await anchor(page, A));
      for (const [name, to] of [['send 1', await page.evaluate((r) => window.__h.wallet(r).address(), t.root('RB'))], ['send 2', await page.evaluate((r) => window.__h.wallet(r).address(), t.root('RC'))], ['exit', t.address('rescan-exit')]]) {
        assert.equal((await run(name, A, 'send', [1, '10000000', to])).status, 'landed', `${name} landed`);
        seen.push(await anchor(page, A));
      }
    });
    log(`    anchor (notes held + notes spent) after the deposit and each spend: ${seen.map((x) => `${x.k}+${x.spent}=${x.index}`).join(', ')}`);
    for (let i = 1; i < seen.length; i++) assert.ok(seen[i].index > seen[i - 1].index, `the anchor grew with spend ${i}: ${seen[i - 1].index} -> ${seen[i].index}`);

    // the same root in a browser that remembers nothing: a new context has its own localStorage and IndexedDB
    const again = await t.newPage('rescan (new browser)');
    const fresh = await anchor(again, A);
    log(`    a browser that remembers nothing reads ${fresh.k}+${fresh.spent}=${fresh.index}, as the first did at the end: ${seen.at(-1).k}+${seen.at(-1).spent}=${seen.at(-1).index}`);
    assert.equal(fresh.index, seen.at(-1).index, 'the anchor is the same read from the chain alone');
    assert.deepEqual(fresh.notes.map((n) => [n.leaf, n.spent]).sort(), seen.at(-1).notes.map((n) => [n.leaf, n.spent]).sort(), 'the same notes, spent or not');
    assert.deepEqual(page.errors.concat(again.errors), [], 'no page errors');
  },
};

// ───────────── run ─────────────
let failed = false;
async function cleanup() {
  for (const p of pages) { try { await p.ctx.close(); } catch { /* closed */ } }
  try { await browser?.close(); } catch { /* closed */ }
  try { server.close(); } catch { /* closed */ }
  await stopStack();
  if (stackDir && !failed && !KEEP) rmSync(stackDir, { recursive: true, force: true });
  else if (stackDir) log(`the stack's folder is kept: ${stackDir} (leader log ${join(stackDir, 'leader.log')})`);
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { failed = true; cleanup().finally(() => process.exit(130)); });

const started = Date.now();
try {
  stack = await startStack();
  await listening;
  base = `http://127.0.0.1:${server.address().port}`;
  pageHtml = stackPage({
    walletUrl: WALLET_URL, giftUiUrl: GIFT_UI_URL, v2Url: V2_URL, chainId: stack.chainId, fromBlock: stack.fromBlock, contracts: stack.contracts,
  });
  browser = await chromium.launch({ channel: 'chrome' });
  const names = Object.keys(scenarios).filter((n) => !ONLY || ONLY.split(',').includes(n));
  assert.ok(names.length, `no scenario named ${ONLY}`);
  for (const name of names) {
    log(`\n== ${name}`);
    const t0 = Date.now();
    await scenarios[name]();
    log(`== ${name} passed in ${secs(Date.now() - t0)}`);
  }
  assert.deepEqual(blocked, [], 'the wallet asked nothing of the network beyond this machine');
  log(`\nall passed in ${secs(Date.now() - started)}`);
} catch (e) {
  failed = true;
  log(`\nFAILED: ${e?.stack || e}`);
  if (blocked.length) log(`blocked requests (anything off this machine): ${[...new Set(blocked)].slice(0, 12).join(' | ')}`);
  if (stack?.leaderLog && existsSync(stack.leaderLog)) log(`--- leader log, last lines:\n${readFileSync(stack.leaderLog, 'utf8').trim().split('\n').slice(-14).map((l) => l.slice(0, 260)).join('\n')}`);
} finally {
  await cleanup();
}
process.exit(failed ? 1 : 0);
