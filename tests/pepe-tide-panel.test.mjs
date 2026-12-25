// The Tide Pool panel (dapp/spx/tide-lp-ui.js) drawn for the PEPE page's slot (2, PEPE/WETH held raw, PEPE with 18 decimals) in jsdom, over a fake chain that answers
// only slot 2's zap, exit boxes and pair (a read of SPX's contracts fails the test) and a fake wallet that records what it is asked and sends nothing.
//   node tests/pepe-tide-panel.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import * as L from '../dapp/spx/tide-lp.js';
import * as deps from '../dapp/vendor/tacit-deps.min.js';

const dom = new JSDOM('<!doctype html><html data-page="pepe"><body><b id="pepe-apr">—</b><b id="spx-apr">—</b><div id="root"></div></body></html>', { url: 'https://tacit.finance/pepe/' });
Object.defineProperty(dom.window.document, 'hidden', { get: () => false, configurable: true });
Object.assign(globalThis, { document: dom.window.document, window: dom.window, localStorage: dom.window.localStorage });
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
const sel = L.selectorsWith(deps.keccak_256);
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const lc = (a) => String(a).toLowerCase();
const ME = '0x' + '5a'.repeat(20), PUB = 'pubkey0123456789abcdef';

// the slot's contracts, read from the page's own config (loaded below), and SPX's, which the panel must never touch
let S2, SPX_ADDRS;
const reads = [], quotes = [];
let poolHeight = 0n;
// what slot 2's zap pays: one set figure for the small exits a plan quotes; for anything larger (the rate the panel reads amounts in, and the whole position) in proportion, at the pair's reserves
const zapPays = (data) => {
  const amount = BigInt('0x' + data.slice(10, 74)), kind = BigInt('0x' + data.slice(74, 138));
  if (amount < 10n ** 14n) return 5n * 10n ** 14n;
  const lp = amount / 10n ** 10n * 10n ** 10n, all = 28n * 10n ** 24n;
  return kind === 1n ? 2n * 75n * 10n ** 20n * lp / all : kind === 2n ? 2n * 3n * 10n ** 30n * lp / all : lp;
};
const chain = {
  rpc: async (m, p) => {
    reads.push([m, p?.[0]?.to]);
    if (m === 'eth_call' && SPX_ADDRS.has(lc(p?.[0]?.to))) throw new Error('read of an SPX contract');
    if (m === 'eth_getCode') return '0x6001';
    // an exit is planned at a reference block (tide-lp.js planLeave): a head, its block's time, and the slot zap's quote at that block
    if (m === 'eth_blockNumber') return '0x' + (8n * (4093n * 9000n + 990n) + 3n).toString(16);
    if (m === 'eth_getBlockByNumber') return { timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16) };
    if (m === 'eth_call' && p[0].data.startsWith('0x' + sel.quoteOut)) { return '0x' + word(zapPays(p[0].data)); }
    if (m === 'eth_call') return '0x' + word(1);
    if (m === 'eth_getTransactionReceipt') return { status: '0x1' };
    throw new Error('unexpected ' + m);
  },
  read: async (to, data) => {
    const s = data.slice(2, 10); reads.push(['read', lc(to), s]);
    if (SPX_ADDRS.has(lc(to))) throw new Error('read of an SPX contract ' + to);
    if (s === sel.height || s === sel.state) return '0x' + word(poolHeight);
    if (lc(to) === S2.zap) {
      if (s === sel.quoteInV2) { quotes.push(data); return '0x' + word(18n * 10n ** 18n); }
      if (s === sel.lpPerUnit) return '0x' + word(10n ** 10n);
      if (s === sel.quoteOut) return '0x' + word(zapPays(data));
    }
    if (lc(to) === S2.exitBoxes) {
      if (s === sel.boxCodeHash) return '0x' + '11'.repeat(32);
      if (s === sel.boxOf) { const e = data.slice(10), t = { kind: Number(BigInt('0x' + e.slice(0, 64))), recipient: '0x' + e.slice(88, 128), minOut: BigInt('0x' + e.slice(128, 192)), deadline: BigInt('0x' + e.slice(192, 256)), salt: '0x' + e.slice(256, 320), tip: BigInt('0x' + e.slice(320, 384)), settler: '0x' + e.slice(408, 448) }; return '0x' + word(BigInt(L.boxOfLocal(t, { exitBoxes: to, codeHash: '0x' + '11'.repeat(32), keccak: deps.keccak_256 }))); }
    }
    if (lc(to) === S2.pair) {
      // PEPE is token0 (0x69… < WETH 0xc0…): 3e30 PEPE and 7.5e21 wei, 2.8e25 LP
      if (s === sel.getReserves) return '0x' + word(3n * 10n ** 30n) + word(75n * 10n ** 20n) + word(0);
      if (s === sel.totalSupply) return '0x' + word(28n * 10n ** 24n);
    }
    throw new Error(`unexpected read ${s} of ${to}`);
  },
};
const calls = { deposit: [], send: [], asked: [] };
const wallet = {
  balances: async () => ({ 1: '300000000000', 2: '30000000', 3: '0', 4: '0' }),
  sendable: async (id) => ({ send: id === 2 ? 1000n : 0n }),
  pending: async () => pendingRows, reclaim: async (id) => { calls.reclaim = id; return { outcome: 'mined' }; },
  register: async () => ({ short: 'tacit2:' + 'ab'.repeat(32) }), shortAddress: async () => 'tacit2:' + 'ab'.repeat(32),
  // the real wallet's exitTrim at one unit a share less one of exit fee, and its key's salts
  exitTrim: async (id, u, mod, r) => { for (let x = BigInt(u); x > 1n; x--) if ((x - 1n) % BigInt(mod) === BigInt(r)) return { shares: x, paid: x - 1n, heldShares: BigInt(u) - x, heldUnits: BigInt(u) - x }; return null; },
  exitSalt: async (k) => '0x' + (BigInt(k) + 0x5a17n).toString(16).padStart(64, '0'),
  zapDeposit: async (id, units, o) => {
    calls.deposit.push([id, units, o]);
    if (o.confirm && !await o.confirm({ kind: 'deposit', amount: String(units), note: o.note, pay: o.payText, more: o.more })) throw new Error('Cancelled. Nothing was sent.');
    const rid = String(calls.deposit.length).padStart(2, '0').repeat(32); o.onStage?.('wallet', { id: rid }); o.onStage?.('sent', { id: rid, txHash: '0x' + 'cd'.repeat(32) }); return { ok: true };
  },
  send: async (id, units, to, o) => { calls.send.push([id, units, to, o]); if (o.confirm && !await o.confirm({ kind: 'send', amount: String(units), recipient: to })) throw new Error('Cancelled. Nothing was sent.'); o.onStage?.('accepted', { id: 'ee'.repeat(32), receipt: { status: 'queued' } }); return {}; },
};
let pendingRows = [];
const nodeFetch = async (url) => {
  const path = new URL(url).pathname.replace(/^\/tide/, '');
  const body = path === '/state' ? { height: 0, deposits: 0, pending: 0 } : path.startsWith('/receipt/') ? { status: 'queued', expectedHeight: 1 } : null;
  return body ? { ok: true, status: 200, json: async () => body } : { ok: false, status: 404, json: async () => ({}) };
};
globalThis.__tacitTide = { deployment: {}, chain, nodeFetch, walletFactory: { forRoot: () => wallet } };
globalThis.confirm = (t) => { calls.asked.push(t); return true; };
const lunaSeen = [];
globalThis.lunaWait = { show: (st) => lunaSeen.push(st), stop: () => lunaSeen.push('stop') };
globalThis.__tideStubs = { walletRpcFetch: () => 'routed', apiFetch: () => () => Promise.reject(new Error('unused')), jsonRpc: () => async () => { throw new Error('no'); }, poolLive: L.poolLive, selectorsWith: L.selectorsWith,
  stepWait: L.stepWait, liveWaits: L.liveWaits, waitText: L.waitText, readWaits: L.readWaits, patchWait: L.patchWait, addWait: L.addWait, stateText: L.stateText, ensureMainnet: L.ensureMainnet };
const tideSrc = readFileSync(new URL('../dapp/spx/tide.js', import.meta.url), 'utf8').replace(/^import .*\n/gm, '').replaceAll("import('/vendor/tacit-deps.min.js')", 'Promise.resolve(globalThis.__ui.deps)');
const T = await import('data:text/javascript;base64,' + Buffer.from(`const { ${Object.keys(globalThis.__tideStubs).join(', ')} } = globalThis.__tideStubs;\n` + tideSrc).toString('base64'));
globalThis.__ui = { ...T, selectors: async () => sel, deps, L };
const uiSrc = readFileSync(new URL('../dapp/spx/tide-lp-ui.js', import.meta.url), 'utf8')
  .replace(/^import \{ ([^}]*) \} from '\/spx\/tide\.js[^']*';\n/m, 'const { $1 } = globalThis.__ui;\n')
  .replace(/^import \{ ([^}]*) \} from '\/spx\/tide-lp\.js[^']*';\n/m, 'const { $1 } = globalThis.__ui.L;\n')
  .replace("import('/vendor/tacit-deps.min.js')", 'Promise.resolve(globalThis.__ui.deps)');
const UI = await import('data:text/javascript;base64,' + Buffer.from(uiSrc).toString('base64'));

S2 = { zap: lc(T.TIDE.slots[2].zap), exitBoxes: lc(T.TIDE.slots[2].exitBoxes), pair: lc(T.TIDE.slots[2].pair) };
SPX_ADDRS = new Set([T.TIDE.slots[1].zap, T.TIDE.slots[1].pair, T.TIDE.slots[1].wrapper, T.TIDE.slots[1].exitBoxes, T.TIDE.slots[1].token].map(lc));

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tick = async () => { for (let i = 0; i < 12; i++) await sleep(60); };
const text = (root) => root.textContent.replace(/\s+/g, ' ');
const btn = (root, label) => [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
const type = (input, v) => { input.value = v; input.dispatchEvent(new dom.window.Event('input', { bubbles: true })); };
const noSpx = (t) => !/\bSPX\b/.test(t);

await check('the page\'s config names the PEPE slot as deployed on chain: the pair as the slot token, PEPE with 18 decimals, its own zap and exit boxes', async () => {
  const s = T.TIDE.slots[2];
  assert.equal(lc(s.token), '0x6982508145454ce325ddbe47a25d4ec3d2311933'); assert.equal(s.tokenDecimals, 18); assert.equal(s.tokenSymbol, 'PEPE');
  assert.equal(lc(s.pair), '0xa43fe16908251ee70ef74718545e4fe6c5ccec9f'); assert.equal(lc(s.wrapper), lc(s.pair), 'the LP is held raw');
  assert.equal(lc(s.zap), '0x00000021bd2c6a18c53d3eeeaded21cecf08cbc1'); assert.equal(lc(s.exitBoxes), '0x00000061df62aa831bc4371bb4ff63fe21f72f1c');
  assert.equal(lc(T.TIDE.tokens[1]), lc(s.pair)); assert.equal(T.TIDE_ASSETS.find((a) => a.id === 2).decimals, 18);
});

let signed = false;
const host = { pub: () => (signed ? PUB : null), root: () => (signed ? new Uint8Array(32) : null), canResign: () => false, resign: async () => {}, address: () => (signed ? ME : null), provider: () => null, signIn: () => { signed = true; } };
const root = document.getElementById('root');
const HEAD = { tag: '// TIDE POOL :: PEPE/ETH', before: 'The ', nb: 'quantum-resistant', after: ' privacy pool for PEPE.' };   // as the page passes them (front/main.js)
const m = UI.mountTideLp(root, host, { slot: 2, aprId: 'pepe-apr', head: HEAD, lead: 'Private PEPE/ETH liquidity that pays you on every spend and exit.' });

await check('signed out: the PEPE heading and lead, sign-in buttons, PEPE as the token, and no SPX anywhere', async () => {
  await tick();
  const t = text(root);
  assert.match(t, /\/\/ TIDE POOL :: PEPE\/ETH/); assert.match(t, /The quantum-resistant privacy pool for PEPE\./); assert.match(t, /Private PEPE\/ETH liquidity that pays you on every spend and exit\./);
  assert.ok(btn(root, 'SIGN IN TO ENTER')); assert.ok(btn(root, 'SIGN IN TO EXIT'));
  assert.ok(root.querySelector('input[name="tl-pay"][value="token"]').closest('label').textContent.includes('PEPE'), 'pay with PEPE');
  assert.ok(noSpx(t), 'no SPX on the PEPE panel');
  assert.equal(document.getElementById('spx-apr').textContent, '—', 'the SPX hero figure is not written');
  const mig = root.querySelector('.tl-mig'); assert.ok(!mig || mig.hidden, 'no V1 move button');
});
await check('signed in: the slot-2 position only, its LP at 18 decimals and worth in PEPE and ETH at the pair\'s reserves', async () => {
  signed = true; m.refresh(); await tick(); await tick();
  const t = text(root);
  assert.match(t, /YOUR PRIVATE PEPE/); assert.match(t, /0\.3 LP/, '30,000,000 units x 1e10 = 0.3 LP (18 decimals), not SPX\'s 22');
  assert.match(t, /32,142 PEPE|32,143 PEPE/, '0.3 / 28,000,000 of 3e12 PEPE'); assert.ok(noSpx(t));
});
await check('ETH in: the zap quote is read from the PEPE zap with WETH and the wei typed; ENTER hands slot 2 and that quote to the wallet', async () => {
  const input = root.querySelector('input[aria-label="Amount to pay"]'), eth = root.querySelector('input[name="tl-pay"][value="eth"]');
  eth.checked = true; eth.dispatchEvent(new dom.window.Event('change'));
  type(input, '0.01'); await sleep(500); await tick();
  const q = quotes.at(-1);
  assert.equal(q.slice(10, 74), word(BigInt(T.TIDE.weth)), 'WETH is the token in'); assert.equal(BigInt('0x' + q.slice(74, 138)), 10n ** 16n);
  const t = text(root); assert.match(t, /YOU GET, AT LEAST/); assert.match(t, /≈ [\d,]+ PEPE in the pool/);
  btn(root, 'ENTER THE POOL').click(); await tick();
  const [id, units, o] = calls.deposit.at(-1);
  assert.equal(id, 2); assert.equal(o.pay.kind, 'eth'); assert.equal(o.pay.amount, 10n ** 16n);
  assert.equal(units, 18n * 10n ** 18n * 997n / 1000n / 10n ** 10n, '18 LP quoted, 0.3% under, in units of 1e10');
  assert.match(calls.asked.at(-1), /You pay: 0\.01 ETH, plus network gas\./);
  const w = root.querySelector('[data-tide-wait]'); assert.match(text(w), /Deposit · /, 'the deposit is followed');
  assert.equal(L.readWaits(PUB).at(-1).slot, 2, 'and its wait is filed under slot 2');
});
await check('PEPE in: 18 decimals are taken, the quote names PEPE, and the wallet is asked to approve PEPE for Permit2', async () => {
  const input = root.querySelector('input[aria-label="Amount to pay"]'), r = root.querySelector('input[name="tl-pay"][value="token"]');
  r.checked = true; r.dispatchEvent(new dom.window.Event('change'));
  type(input, '1000000.5'); await sleep(500); await tick();
  const q = quotes.at(-1);
  assert.equal(q.slice(10, 74), word(BigInt(T.TIDE.slots[2].token)), 'PEPE is the token in'); assert.equal(BigInt('0x' + q.slice(74, 138)), 10000005n * 10n ** 17n);
  btn(root, 'ENTER THE POOL').click(); await tick();
  const [id, , o] = calls.deposit.at(-1);
  assert.equal(id, 2); assert.equal(o.pay.kind, 'token'); assert.equal(o.pay.amount, 10000005n * 10n ** 17n); assert.match(o.more, /PEPE for Permit2/);
  type(input, '1.' + '1'.repeat(19)); await sleep(500); await tick();
  assert.match(text(root), /at most 18 decimals/);
  type(input, ''); await tick();
});
await check('EXIT: the payout box comes from slot 2\'s exit boxes, the private exit goes out as slot 2, and its record and SETTLE are slot 2\'s', async () => {
  btn(root, 'EXIT').click(); await tick(); await tick();
  const t = text(root);
  assert.match(t, /as PEPE\/ETH LP/); assert.match(t, /YOU GET, AT LEAST/); assert.ok(noSpx(t));
  btn(root, 'EXIT THE POOL').click(); await tick();
  const [id, units, to] = calls.send.at(-1);
  assert.equal(id, 2); assert.equal(units, 1000n); assert.match(to, /^0x[0-9a-f]{40}$/);
  assert.ok(reads.some((r) => r[0] === 'read' && r[1] === S2.exitBoxes && r[2] === sel.boxOf), 'the box was asked of slot 2\'s exit boxes');
  const recs = L.readExits(PUB, globalThis.localStorage); assert.equal(recs.at(-1).slot, 2); assert.equal(recs.at(-1).box, to);
  assert.ok(btn(root, 'SETTLE ONCE IT LANDS')?.disabled, 'the exit is listed, and cannot be settled before its block lands');
});
await check('the in-flight list shows slot 2\'s spends only: a slot-1 deposit filed by the SPX page is not shown here', async () => {
  const w = root.querySelector('[data-tide-wait]'), before = w.querySelectorAll('.td-wait-row').length;
  L.addWait(PUB, { id: 'f1'.repeat(32), kind: 'join', slot: 1, at: Date.now() });
  w.__wait.refresh(); await tick();
  assert.equal(w.querySelectorAll('.td-wait-row').length, before, 'the slot-1 row is not added');
  L.addWait(PUB, { id: 'f2'.repeat(32), kind: 'join', slot: 2, at: Date.now() });
  w.__wait.refresh(); await tick();
  assert.equal(w.querySelectorAll('.td-wait-row').length, before + 1, 'a slot-2 row is');
});
await check('deposits waiting to come back: only slot 2\'s (asset 2) are offered here, read as PEPE and ETH', async () => {
  const at = Math.floor(Date.now() / 1000) - 60;
  pendingRows = [{ id: 'aa'.repeat(32), kind: 'deposit', asset: 1, amount: '5000', reclaim: { amount: '5000', refund: ME }, onChain: true, reclaimAt: at },
    { id: 'bb'.repeat(32), kind: 'deposit', asset: 2, amount: '20000000', reclaim: { amount: '20000000', refund: ME }, onChain: true, reclaimAt: at }];
  const rs = await T.refundsOf(wallet, undefined, 2);
  assert.deepEqual(rs.map((r) => r.id), ['bb'.repeat(32)]);
  assert.deepEqual((await T.refundsOf(wallet)).map((r) => r.id), ['aa'.repeat(32)], 'the default stays slot 1 (the SPX page)');
  m.state.refundsAt = 0; m.refresh(); await tick(); await tick();
  assert.match(text(root), /YOUR DEPOSITS WAITING/); assert.match(text(root), /≈ [\d,]+ PEPE was not taken in by a block/, 'the refund reads as the PEPE it is worth, not LP'); assert.doesNotMatch(text(root), /SPX/);
  btn(root, 'SEND IT BACK TO MY WALLET').click(); await tick();
  assert.equal(calls.reclaim, 'bb'.repeat(32));
  pendingRows = [];
});
await check('every read went to slot 2\'s contracts or the pool, never to SPX\'s, and the animation got only stages it knows', () => {
  assert.ok(reads.length > 8);
  const tos = new Set(reads.filter((r) => r[0] === 'read').map((r) => r[1]));
  assert.ok([...tos].every((a) => !SPX_ADDRS.has(a)), `no read of SPX's contracts (a held SPX/ETH balance is not read or shown on this page): ${[...tos].join(' ')}`);
  assert.ok(tos.has(S2.zap) && tos.has(S2.pair) && tos.has(S2.exitBoxes));
  assert.ok(lunaSeen.every((x) => ['fee', 'sending', 'approve', 'sign', 'proof', 'wallet', 'sent', 'accepted', 'waiting', 'proving', 'landing', 'done', 'stop'].includes(x)), lunaSeen.join(','));
});
console.log(`${n} passed`);
process.exit(0);
