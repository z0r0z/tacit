// The Tide Pool panel (dapp/spx/tide-lp-ui.js) drawn for the TAC Tide Pool page's slot (4: TAC/ETH liquidity of Tacit's Precision pool, held as tTACLP, a unit 1e11 LP wei) in
// jsdom, over a fake chain that answers only slot 4's zap, LP deposit zap, exit boxes and Precision pool, with the pool's state as read on mainnet (a read of an SPX or PEPE
// contract fails the test), and a fake wallet that records what it is asked and sends nothing.
//   node tests/tac-tide-panel.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import * as L from '../dapp/spx/tide-lp.js';
import * as deps from '../dapp/vendor/tacit-deps.min.js';

const dom = new JSDOM('<!doctype html><html data-page="tac-tide"><body><b id="tac-tide-apr">—</b><b id="spx-apr">—</b><b id="pepe-apr">—</b><div id="root"></div></body></html>', { url: 'https://tacit.finance/tac/tide/' });
Object.defineProperty(dom.window.document, 'hidden', { get: () => false, configurable: true });
Object.assign(globalThis, { document: dom.window.document, window: dom.window, localStorage: dom.window.localStorage });
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
const sel = L.selectorsWith(deps.keccak_256);
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const lc = (a) => String(a).toLowerCase();
const ME = '0x' + '5a'.repeat(20), PUB = 'pubkey0123456789abcdef';

// the Precision pool as read on mainnet (ETH is reserve0, TAC reserve1), and a week of swap fees on top of it for the yield
const LIVE = { r0: 46068546709388110595n, r1: 54397193198170472858695n, S: 1420086873780743416206n, lo: 3779257685557097674n, hi: 3779257685557097674402n };
const NOW = { ...LIVE, r0: LIVE.r0 + 2n * 10n ** 17n, r1: LIVE.r1 + 300n * 10n ** 18n };   // the week's fees kept in the reserves (the price about where it was), the supply unchanged
const T0 = Math.floor(Date.now() / 1000), HEAD = 24_100_000, PER = 10n ** 11n, HELD = 25n * 10n ** 17n + 5n * 10n ** 10n;   // 2.5 LP and 5e10 wei under one unit
let S4, OTHER, CHAIN;
let inWallet = HELD, inFarm = 0n, lpDown = false;   // the reader's LP: in the wallet, still staked in the old farm, and whether a read of it fails
const reads = [], quotes = [], archive = [];
let poolHeight = 0n;
const atTag = (tag) => (tag === 'latest' || parseInt(tag, 16) >= HEAD ? NOW : LIVE);
// what slot 4's zap pays: two set figures for the small exits a plan quotes; for anything larger (the rate the panel reads amounts in, and the whole position) in proportion, at the pool's reserves
const zapPays = (data, st = NOW) => {
  const amount = BigInt('0x' + data.slice(10, 74)), kind = BigInt('0x' + data.slice(74, 138));
  if (amount < 10n ** 14n) return kind === 1n ? 9n * 10n ** 15n : 11n * 10n ** 18n;   // ETH 0.009, TAC 11
  const lp = amount / 10n ** 10n * PER;
  return kind === 1n ? 2n * st.r0 * lp / st.S : kind === 2n ? 2n * st.r1 * lp / st.S : lp;
};
const chain = {
  rpc: async (m, p) => {
    reads.push([m, lc(p?.[0]?.to || p?.[0] || '')]);
    if (m === 'eth_call' && OTHER.has(lc(p?.[0]?.to))) throw new Error('read of another slot\'s contract');
    if (m === 'eth_getCode') return lc(p[0]) === S4.lpZap ? '0x6001' : '0x';
    if (m === 'eth_blockNumber') return '0x' + HEAD.toString(16);
    if (m === 'eth_getBlockByNumber') { const b = p[0] === 'latest' ? HEAD : parseInt(p[0], 16); return { timestamp: '0x' + (T0 - (HEAD - b) * 12).toString(16) }; }   // 12 s a block, the head now
    if (m === 'eth_call') {
      const to = lc(p[0].to), s = p[0].data.slice(2, 10), st = atTag(p[1]);
      archive.push([to, s, p[1]]);
      if (to === S4.pool && s === sel.reserve0) return '0x' + word(st.r0);
      if (to === S4.pool && s === sel.reserve1) return '0x' + word(st.r1);
      if (to === S4.pool && s === sel.totalSupply) return '0x' + word(st.S);
      if (to === CHAIN && s === sel.pools) return '0x' + word(0) + word(0);   // the chain's pool for slot 4: no shares yet, so no rule yield to read
      if (to === S4.zap && s === sel.quoteOut) {   // an exit's quote is read at its reference block, a multiple of 8 at or under the head
        reads.push(['read', to, s, p[1]]); assert.match(p[1], /^0x[0-9a-f]+$/); assert.equal(BigInt(p[1]) % 8n, 0n); assert.ok(BigInt(p[1]) <= BigInt(HEAD));
        return '0x' + word(zapPays(p[0].data, st));
      }
      if (to === S4.exitBoxes) return '0x';
    }
    if (m === 'eth_getTransactionReceipt') return { status: '0x1' };
    throw new Error('unexpected ' + m);
  },
  read: async (to, data) => {
    const s = data.slice(2, 10), t = lc(to); reads.push(['read', t, s]);
    if (OTHER.has(t)) throw new Error('read of another slot\'s contract ' + to);
    if (s === sel.height || s === sel.state) return '0x' + word(poolHeight);
    if (t === S4.zap) {
      if (s === sel.quoteInPrecision) { quotes.push(data); return '0x' + word(12n * 10n ** 16n); }   // 0.12 LP
      if (s === sel.lpPerUnit) return '0x' + word(PER);
      if (s === sel.quoteOut) return '0x' + word(zapPays(data));
    }
    if (t === S4.lpZap) {
      if (s === sel.lpZapChain) return '0x' + word(BigInt(CHAIN));
      if (s === sel.lpZapAsset) return '0x' + word(4);
      if (s === sel.lpZapLp) return '0x' + word(BigInt(S4.pool));
      if (s === sel.lpZapWrapper) return '0x' + word(BigInt(S4.wrapper));
      if (s === sel.lpZapPermit2) return '0x' + word(BigInt(L.PERMIT2));
      if (s === sel.lpPerUnit) return '0x' + word(PER);
    }
    if (t === S4.exitBoxes) {
      if (s === sel.boxCodeHash) return '0x' + '11'.repeat(32);
      if (s === sel.boxOf) { const e = data.slice(10), x = { kind: Number(BigInt('0x' + e.slice(0, 64))), recipient: '0x' + e.slice(88, 128), minOut: BigInt('0x' + e.slice(128, 192)), deadline: BigInt('0x' + e.slice(192, 256)), salt: '0x' + e.slice(256, 320), tip: BigInt('0x' + e.slice(320, 384)), settler: '0x' + e.slice(408, 448) }; return '0x' + word(BigInt(L.boxOfLocal(x, { exitBoxes: to, codeHash: '0x' + '11'.repeat(32), keccak: deps.keccak_256 }))); }
    }
    if (t === S4.pool) {
      if (s === sel.reserve0) return '0x' + word(NOW.r0);
      if (s === sel.reserve1) return '0x' + word(NOW.r1);
      if (s === sel.totalSupply) return '0x' + word(NOW.S);
      if (s === sel.sqrtPLow) return '0x' + word(LIVE.lo);
      if (s === sel.sqrtPHigh) return '0x' + word(LIVE.hi);
      if (s === sel.balanceOf) { assert.equal(data.slice(34), ME.slice(2), 'the LP held is read for the connected account'); if (lpDown) throw new Error('http 503'); return '0x' + word(inWallet); }
    }
    if (t === S4.farm && s === sel.staked) { assert.equal(data.slice(34), ME.slice(2)); return '0x' + word(inFarm); }
    if (t === CHAIN && s === sel.pools) return '0x' + word(4_000_000_000n) + word(4_000_000_000n);   // 4e9 units in the slot: 400 LP
    throw new Error(`unexpected read ${s} of ${to}`);
  },
};
const calls = { deposit: [], send: [], asked: [] };
const wallet = {
  balances: async () => ({ 1: '300000000000', 2: '30000000', 3: '0', 4: '30000000' }),
  sendable: async (id) => ({ send: id === 4 ? 1000n : 0n }),
  // the real wallet's exitTrim at one unit a share less one of exit fee, and its key's salts
  exitTrim: async (id, u, mod, r) => { for (let x = BigInt(u); x > 1n; x--) if ((x - 1n) % BigInt(mod) === BigInt(r)) return { shares: x, paid: x - 1n, heldShares: BigInt(u) - x, heldUnits: BigInt(u) - x }; return null; },
  exitSalt: async (k) => '0x' + (BigInt(k) + 0x5a17n).toString(16).padStart(64, '0'),
  pending: async () => pendingRows, reclaim: async (id) => { calls.reclaim = id; return { outcome: 'mined' }; },
  register: async () => ({ short: 'tacit2:' + 'ab'.repeat(32) }), shortAddress: async () => 'tacit2:' + 'ab'.repeat(32),
  exitPays: async (id, v) => v - 1n,
  // as the page's wallet does (dapp/starfish/wallet/starfish-v2-wallet.js): an LP deposit's confirmation names the way the wallet will take it (the Precision LP has no permit of its
  // own, and Permit2 already holds its allowance: one Permit2 signature) and the exact amount
  zapDeposit: async (id, units, o) => {
    calls.deposit.push([id, units, o]);
    const lp = o.pay?.kind === 'lp';
    if (o.confirm && !o.confirm({ kind: 'deposit', amount: String(units), note: o.note, pay: o.payText, more: o.more, ...(lp ? { via: 'permit2', payAmount: String(o.pay.amount) } : {}) })) throw new Error('Cancelled. Nothing was sent.');
    const rid = String(calls.deposit.length).padStart(2, '0').repeat(32); o.onStage?.('wallet', { id: rid }); o.onStage?.('sent', { id: rid, txHash: '0x' + 'cd'.repeat(32) }); return { ok: true };
  },
  send: async (id, units, to, o) => { calls.send.push([id, units, to, o]); if (o.confirm && !o.confirm({ kind: 'send', amount: String(units), recipient: to })) throw new Error('Cancelled. Nothing was sent.'); o.onStage?.('accepted', { id: 'ee'.repeat(32), receipt: { status: 'queued' } }); return {}; },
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

const s4 = T.TIDE.slots[4];
S4 = { zap: lc(s4.zap), lpZap: lc(s4.lpZap), exitBoxes: lc(s4.exitBoxes), pool: lc(s4.pool), wrapper: lc(s4.wrapper), farm: lc(s4.farm) };
CHAIN = lc(T.TIDE.chain);
OTHER = new Set([1, 2].flatMap((i) => { const s = T.TIDE.slots[i]; return [s.zap, s.pair, s.wrapper, s.exitBoxes, s.token, s.lpZap]; }).filter(Boolean).map(lc));

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tick = async () => { for (let i = 0; i < 12; i++) await sleep(60); };
const text = (root) => root.textContent.replace(/\s+/g, ' ');
const btn = (root, label) => [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
const type = (input, v) => { input.value = v; input.dispatchEvent(new dom.window.Event('input', { bubbles: true })); };
const pick = (name, value) => { const r = root.querySelector(`input[name="tl-${name}"][value="${value}"]`); r.checked = true; r.dispatchEvent(new dom.window.Event('change')); };
const noOther = (t) => !/\bSPX\b|\bPEPE\b/.test(t);

await check('the page\'s config names the TAC slot as deployed on chain: the Precision pool, TAC at 18 decimals shown to 2 places, its own zaps, wrapper and exit boxes, a 0.1% limit', async () => {
  assert.equal(lc(s4.token), '0xa1313eb9f3a445606d9583bcac3ebeb56a858279'); assert.equal(s4.tokenSymbol, 'TAC'); assert.equal(s4.tokenDecimals, 18); assert.equal(s4.tokenPlaces, 2);
  assert.equal(S4.pool, '0x0155358241411db868ba714ae7c83a27087e3d6e'); assert.equal(S4.zap, '0x00000015260cf6bca2af92b72ea04275a2a1502d');
  assert.equal(S4.wrapper, '0x0000000ca78696ca0b994db9def34da83b3a5df0'); assert.equal(S4.exitBoxes, '0x00000087de4cc3f44d9a8140965636be8b040123'); assert.equal(S4.lpZap, '0xb24d3fdb731ec918abc1022aff886ac958da24b5');
  const slot = L.slotsOf(T.TIDE)[4];
  assert.equal(slot.kindOfPair, 'precision'); assert.equal(slot.lp, S4.pool); assert.equal(slot.bps, 10n); assert.notEqual(slot.lp, S4.wrapper, 'the LP is wrapped (1 unit of tTACLP is 10 LP wei)');
  assert.equal(T.TIDE_ASSETS.find((a) => a.id === 4).decimals, 17);
});

let signed = false;
const host = { pub: () => (signed ? PUB : null), root: () => (signed ? new Uint8Array(32) : null), canResign: () => false, resign: async () => {}, address: () => (signed ? ME : null), provider: () => null, signIn: () => { signed = true; } };
const root = document.getElementById('root');
const HEAD_TEXT = { tag: '// TIDE POOL :: TAC/ETH', before: 'The ', nb: 'quantum-resistant', after: ' privacy pool for TAC.' };
let yields = 0;
document.addEventListener('tide-yield', () => { yields++; });
const m = UI.mountTideLp(root, host, { slot: 4, aprId: 'tac-tide-apr', head: HEAD_TEXT, lead: 'Private TAC/ETH liquidity that pays you on every spend and exit.' });

await check('signed out: the TAC heading and lead, sign-in buttons, TAC as the token, the Precision pool named, and no SPX or PEPE anywhere', async () => {
  await tick(); await tick();
  const t = text(root);
  assert.match(t, /\/\/ TIDE POOL :: TAC\/ETH/); assert.match(t, /The quantum-resistant privacy pool for TAC\./); assert.match(t, /Private TAC\/ETH liquidity that pays you on every spend and exit\./);
  assert.ok(btn(root, 'SIGN IN TO ENTER')); assert.ok(btn(root, 'SIGN IN TO EXIT'));
  assert.ok(root.querySelector('input[name="tl-pay"][value="token"]').closest('label').textContent.includes('TAC'), 'pay with TAC');
  assert.ok(root.querySelector('input[name="tl-pay"][value="lp"]').closest('label').textContent.includes('I already have TAC/ETH LP'));
  assert.match(t, /The Precision pool's swap fees/); assert.doesNotMatch(t, /the pair's/);
  assert.match(t, /IN THE POOL\s*≈ 30,\d{3}(\.\d+)? TAC, its ETH side counted too/, 'what the slot holds, said in TAC');
  assert.ok(noOther(t), 'no SPX or PEPE on the TAC panel');
  const mig = root.querySelector('.tl-mig'); assert.ok(!mig || mig.hidden, 'no V1 move button');
});
await check('the yield: the Precision pool\'s swap fees over a week, read from its reserves and band at a week back and now; the hero figure is written, SPX\'s and PEPE\'s are not', async () => {
  const want = L.aprOf(L.precisionValue(LIVE.r0, LIVE.r1, LIVE.S, LIVE.lo, LIVE.hi), L.precisionValue(NOW.r0, NOW.r1, NOW.S, LIVE.lo, LIVE.hi), 50400 * 12);
  assert.ok(want > 0.05 && want < 0.5, `the fixture's rate (${want})`);
  const t = text(root);
  const pct = (want * 100).toFixed(want < 0.1 ? 1 : 0);
  assert.match(t, new RegExp(`YIELD\\s*≈ ${pct}% APR`)); assert.match(t, /The Precision pool's swap fees over the last 7 days\./);
  assert.equal(document.getElementById('tac-tide-apr').textContent, pct);
  assert.equal(document.getElementById('spx-apr').textContent, '—'); assert.equal(document.getElementById('pepe-apr').textContent, '—');
  assert.ok(yields > 0 && Math.abs(globalThis.__tideYield.swapApr - want) < 1e-12);
  assert.ok(archive.some(([to, s, tag]) => to === S4.pool && s === sel.reserve0 && tag !== 'latest') && archive.some(([to, s, tag]) => to === S4.pool && s === sel.totalSupply && tag === 'latest'), 'the pool was read a week back and now');
});
await check('signed in: the slot-4 position only, its LP at 18 decimals and worth in TAC (2 places) and ETH at the Precision pool\'s reserves', async () => {
  signed = true; m.refresh(); await tick(); await tick();
  const t = text(root);
  assert.match(t, /YOUR PRIVATE TAC ?≈ 231(\.\d+)? TAC/, 'the whole position said in TAC'); assert.match(t, /as ≈ 3 LP\./, '30,000,000 units x 1e11 = 3 LP, not SPX\'s scale');
  assert.match(t, /≈ 115\.\d\d TAC \+ 0\.09\d+ ETH/, '3 / 1,420.09 of 54,697 TAC and 46.27 ETH, TAC to 2 places, ETH to 3 figures');
  assert.match(t, /It moves with the price\./); assert.match(t, /in the TAC\/ETH Precision pool/); assert.ok(noOther(t));
});
await check('ETH in: the Precision zap is asked quoteIn(true, wei); ENTER hands slot 4 and that quote, 0.1% under, to the wallet', async () => {
  const input = root.querySelector('input[aria-label="Amount to pay"]');
  pick('pay', 'eth'); type(input, '0.01'); await sleep(500); await tick();
  const q = quotes.at(-1);
  assert.equal(q.slice(2, 10), sel.quoteInPrecision); assert.equal(q.slice(10, 74), word(1), 'ETH in is `true`'); assert.equal(BigInt('0x' + q.slice(74, 138)), 10n ** 16n);
  const t = text(root); assert.match(t, /YOU GET, AT LEAST/); assert.match(t, /≈ [\d,.]+ TAC in the pool/); assert.match(t, /Price limit 0\.1%/); assert.doesNotMatch(t, /This pool is thin/);
  btn(root, 'ENTER THE POOL').click(); await tick();
  const [id, units, o] = calls.deposit.at(-1);
  assert.equal(id, 4); assert.equal(o.pay.kind, 'eth'); assert.equal(o.pay.amount, 10n ** 16n);
  assert.equal(units, 12n * 10n ** 16n * 9990n / 10000n / PER, '0.12 LP quoted, 0.1% under, in units of 1e11');
  assert.match(calls.asked.at(-1), /You pay: 0\.01 ETH, plus network gas\./); assert.match(calls.asked.at(-1), /Price limit 0\.1%/);
  const w = root.querySelector('[data-tide-wait]'); assert.match(text(w), /Deposit · /, 'the deposit is followed');
  assert.equal(L.readWaits(PUB).at(-1).slot, 4, 'and its wait is filed under slot 4');
});
await check('the thin pool: over 1 ETH in, or over 1 ETH\'s worth of TAC at the pool\'s reserves, the panel says so; under it, it does not', async () => {
  const input = root.querySelector('input[aria-label="Amount to pay"]');
  type(input, '1.5'); await sleep(500); await tick();
  assert.match(text(root), /This pool is thin: .* Try less than 1 ETH at a time\./);
  pick('pay', 'token');
  type(input, '2000'); await sleep(500); await tick();
  assert.match(text(root), /This pool is thin: .* Try less than 1 ETH's worth of TAC at a time\./, '2,000 TAC is about 1.69 ETH here');
  type(input, '500'); await sleep(500); await tick();
  assert.doesNotMatch(text(root), /This pool is thin/, '500 TAC is about 0.42 ETH');
  type(input, '');
});
await check('TAC in: 18 decimals are taken, the Precision zap is asked quoteIn(false, amount), and the wallet is asked to approve TAC for Permit2', async () => {
  const input = root.querySelector('input[aria-label="Amount to pay"]');
  type(input, '250.5'); await sleep(500); await tick();
  const q = quotes.at(-1);
  assert.equal(q.slice(10, 74), word(0), 'TAC in is `false`'); assert.equal(BigInt('0x' + q.slice(74, 138)), 2505n * 10n ** 17n);
  btn(root, 'ENTER THE POOL').click(); await tick();
  const [id, , o] = calls.deposit.at(-1);
  assert.equal(id, 4); assert.equal(o.pay.kind, 'token'); assert.equal(o.pay.amount, 2505n * 10n ** 17n); assert.match(o.more, /250\.5 TAC for Permit2/);
  type(input, '1.' + '1'.repeat(19)); await sleep(500); await tick();
  assert.match(text(root), /at most 18 decimals/);
  type(input, ''); await tick();
});
await check('LP in: the LpDepositZap is checked against slot 4 (chain, asset 4, the Precision LP, tTACLP, Permit2, the unit), the LP held is read, and exactly what is typed goes in by one Permit2 signature', async () => {
  pick('pay', 'lp'); await tick(); await tick();
  let t = text(root);
  assert.match(t, /You hold 2\.5 LP: 25000000 whole units\./); assert.match(t, /YOU DEPOSIT, EXACTLY\s*2\.5 LP\s*No swap and no price\. 0\.00000005 LP, under one unit, stays in your wallet\./, 'all of it, by default, but the dust under one unit');
  const input = root.querySelector('input[aria-label="Liquidity tokens to deposit"]');
  type(input, '1.2'); await tick();
  t = text(root); assert.match(t, /YOU DEPOSIT, EXACTLY\s*1\.2 LP/); assert.match(t, /No swap and no price\./);
  type(input, '3'); await tick();
  assert.match(text(root), /You hold less than that\. The most you can deposit is 2\.5 LP\./); assert.ok(btn(root, 'ENTER WITH MY LP').disabled);
  type(input, '1.2'); await tick();
  btn(root, 'ENTER WITH MY LP').click(); await tick();
  const [id, units, o] = calls.deposit.at(-1);
  assert.equal(id, 4); assert.equal(units, 12_000_000n); assert.deepEqual(o.pay, { kind: 'lp', amount: 12n * 10n ** 17n, via: 'auto' }); assert.equal(o.payText, 'TAC/ETH LP, plus network gas');
  const asked = calls.asked.at(-1);
  assert.match(asked, /Enter the Tide Pool with your LP\./); assert.match(asked, /You pay: 1\.2 TAC\/ETH liquidity tokens, plus network gas\./);
  assert.match(asked, /Sign a Permit2 transfer of exactly 1\.2 TAC\/ETH liquidity tokens to the deposit zap, once\. Signing sends nothing and costs no gas\./);
  const lpz = reads.filter((r) => r[0] === 'read' && r[1] === S4.lpZap).map((r) => r[2]);
  for (const k of ['lpZapChain', 'lpZapAsset', 'lpZapLp', 'lpZapWrapper', 'lpZapPermit2', 'lpPerUnit']) assert.ok(lpz.includes(sel[k]), `the LP zap's ${k} was checked`);
  type(input, ''); pick('pay', 'eth'); await tick();
});
// ---- LP the reader already has, wherever it is: the button is never dead without a reason beside it, and never dead when there is something it can do -------------------------------
const mountAs = async (o) => {
  const box = document.createElement('div'); document.body.append(box);
  const st = { account: ME, farmTx: [], connects: 0, ...o };
  const h4 = { ...host, pub: () => PUB, root: () => new Uint8Array(32), address: () => st.account, connect: async () => { st.connects++; st.account = ME; },
    provider: () => ({ request: async ({ method, params }) => { if (method === 'eth_chainId') return '0x1'; assert.equal(method, 'eth_sendTransaction'); st.farmTx.push(params[0]); st.onFarm?.(params[0]); return '0x' + 'fa'.repeat(32); } }) };
  const inst = UI.mountTideLp(box, h4, { slot: 4, aprId: 'none', head: HEAD_TEXT });
  await tick(); const lpR = box.querySelector('input[name="tl-pay"][value="lp"]'); lpR.checked = true; lpR.dispatchEvent(new dom.window.Event('change')); await tick();
  return { box, st, inst, enter: () => btn(box, 'ENTER WITH MY LP') };
};
await check('LP still staked in the old farm: the panel says where it is, ENTER is on, and one press takes it out of the farm and deposits it', async () => {
  inWallet = 0n; inFarm = 25n * 10n ** 17n;
  const { box, st, enter } = await mountAs({ onFarm: (tx) => { assert.equal(lc(tx.to), S4.farm); assert.equal(tx.from, ME); assert.equal(tx.data, '0x2e1a7d4d' + word(25n * 10n ** 17n)); setTimeout(() => { inWallet = inFarm; inFarm = 0n; }, 50); } });
  const t = text(box);
  assert.match(t, /You hold 2\.5 LP, staked in the old TAC\/ETH farm\./); assert.match(t, /YOU DEPOSIT, EXACTLY\s*2\.5 LP/);
  assert.match(t, /Two transactions: the first takes 2\.5 LP out of the farm, the second enters the pool\. What the farm owes you stays there for you to claim\./);
  assert.equal(enter().disabled, false);
  const n0 = calls.deposit.length, a0 = calls.asked.length;
  enter().click(); await tick();
  assert.equal(st.farmTx.length, 1); await sleep(3200); await tick();   // the page looks for the LP every 3 s
  assert.equal(calls.deposit.length, n0 + 1); assert.deepEqual(calls.deposit.at(-1)[2].pay, { kind: 'lp', amount: 25n * 10n ** 17n, via: 'auto' });
  assert.match(calls.asked[a0], /^Your LP is staked in the old TAC\/ETH farm, so entering takes two transactions\.\n\n1\. Take 2\.5 LP out of the farm, into your wallet\.\n2\. Deposit it in the Tide Pool\./);
  assert.match(calls.asked[a0], /It keeps earning the daily TAC .*for the account that deposits it, until it is paid out to that account\. Claim on the Rewards page\./);
  assert.match(calls.asked[a0 + 1], /Enter the Tide Pool with your LP\./); assert.match(calls.asked[a0 + 1], /It keeps earning the daily TAC that LP in your wallet earns, for the account that deposits it, until it is paid out to that account\. Claim on the Rewards page\./);
});
await check('LP in both places: what the wallet holds goes first, and only the rest leaves the farm', async () => {
  inWallet = 10n ** 18n; inFarm = 2n * 10n ** 18n;
  const { box, st, enter } = await mountAs({ onFarm: () => { setTimeout(() => { inWallet = 15n * 10n ** 17n; inFarm = 15n * 10n ** 17n; }, 50); } });
  assert.match(text(box), /You hold 3 LP: 1 in your wallet and 2 staked in the old TAC\/ETH farm\./);
  const input = box.querySelector('input[aria-label="Liquidity tokens to deposit"]');
  type(input, '0.8'); await tick(); assert.doesNotMatch(text(box), /Two transactions/);
  enter().click(); await tick(); assert.equal(st.farmTx.length, 0, 'the wallet has enough: the farm is left alone'); assert.equal(calls.deposit.at(-1)[2].pay.amount, 8n * 10n ** 17n);
  type(input, '1.5'); await tick(); assert.match(text(box), /the first takes 0\.5 LP out of the farm/);
  enter().click(); await tick(); assert.equal(st.farmTx.length, 1); assert.equal(st.farmTx[0].data, '0x2e1a7d4d' + word(5n * 10n ** 17n));
  await sleep(3200); await tick(); assert.equal(calls.deposit.at(-1)[2].pay.amount, 15n * 10n ** 17n);
});
await check('a deposit cancelled after the LP has left the farm says the LP is in the wallet, and the next press needs one transaction', async () => {
  inWallet = 0n; inFarm = 2n * 10n ** 18n;
  const { box, st, enter } = await mountAs({ onFarm: () => { setTimeout(() => { inWallet = inFarm; inFarm = 0n; }, 50); } });
  const was = globalThis.confirm; let k = 0; globalThis.confirm = (t) => { calls.asked.push(t); return ++k === 1; };   // yes to the farm, no to the deposit
  const n0 = calls.deposit.length; enter().click(); await tick(); await sleep(3200); await tick(); globalThis.confirm = was;
  assert.match(text(box.querySelector('.td-say')), /^Cancelled\. Your LP is out of the farm and in your wallet: press again to enter\.$/);
  assert.match(text(box), /You hold 2 LP: 20000000 whole units\./); assert.equal(enter().disabled, false);
  enter().click(); await tick(); assert.equal(st.farmTx.length, 1); assert.equal(calls.deposit.length, n0 + 2);
});
await check('a lost deposit reply after unstaking gives no assurance of wallet balance or instruction to resubmit', async () => {
  inWallet = 0n; inFarm = 2n * 10n ** 18n;
  const { box, st, enter } = await mountAs({ onFarm: () => { inWallet = inFarm; inFarm = 0n; } });
  const original = wallet.zapDeposit;
  let attempts = 0;
  wallet.zapDeposit = async (id, units, o) => {
    attempts++;
    o.onStage('wallet', {});
    throw Object.assign(new Error('Your wallet did not answer.'), { said: true });
  };
  try {
    enter().click(); await tick();
    assert.equal(st.farmTx.length, 1);
    assert.equal(attempts, 1);
    const message = text(box.querySelector('.td-say'));
    assert.match(message, /deposit may already have been sent.*Check your wallet’s activity and the pool/);
    assert.match(message, /If it was sent, it shows here once Ethereum has it/);
    assert.doesNotMatch(message, /in your wallet|press again|nothing was sent/i);
  } finally { wallet.zapDeposit = original; }
});
for (const [stage, reason, expected, reverted = false] of [
  ['wallet', 'You cancelled the deposit in your wallet. No funds moved.', /press again to enter/],
  ['wallet', 'The connected account changed, so nothing was sent. Press Deposit again.', /Press Deposit again/],
  ['sent', 'Ethereum ran the deposit and refused it, so nothing moved (only its network fee was paid). Your liquidity tokens are still in your wallet. Try again.', /Ethereum ran the deposit and refused it.*Try again/, true],
  ['sent', 'Connection lost.', /returned a transaction hash.*shows here once Ethereum has it/],
  ['accepted', 'Connection lost.', /returned a transaction hash.*shows here once Ethereum has it/],
]) {
  await check(`after unstaking: ${stage} – ${reason}`, async () => {
    inWallet = 0n; inFarm = 2n * 10n ** 18n;
    const { box, enter } = await mountAs({ onFarm: () => { inWallet = inFarm; inFarm = 0n; } });
    const original = wallet.zapDeposit;
    wallet.zapDeposit = async (id, units, o) => {
      o.onStage('wallet', {});
      if (stage !== 'wallet') o.onStage(stage, { id: 'ab'.repeat(32), txHash: '0x' + 'ac'.repeat(32) });
      throw Object.assign(new Error(reason), { said: true, dropped: stage === 'wallet' || reverted, reverted });
    };
    try {
      enter().click(); await tick();
      const message = text(box.querySelector('.td-say'));
      assert.match(message, expected);
      assert.equal((message.match(/(?:press (?:deposit )?|try )again/ig) || []).length, stage === 'wallet' || reverted ? 1 : 0);
      assert.doesNotMatch(message, /may already have been sent/);
      if (reverted) assert.doesNotMatch(message, /returned a transaction hash/);
    } finally { wallet.zapDeposit = original; }
  });
}
await check('no LP anywhere: the account that was looked at is named, with what to do instead', async () => {
  inWallet = 0n; inFarm = 0n;
  const { box, enter } = await mountAs({});
  assert.match(text(box), /0x5a5a…5a5a has no TAC\/ETH LP, in its wallet or in the old TAC\/ETH farm\. Switch to the account that has it, or pay with TAC or ETH\./); assert.equal(enter().disabled, true);
});
await check('signed in with no Ethereum account (a passkey): the button connects one, and the LP shows with no other press; another account is read at once', async () => {
  inWallet = HELD; inFarm = 0n;
  const { box, st, enter } = await mountAs({ account: null });
  assert.match(text(box), /Connect the Ethereum wallet that holds your TAC\/ETH LP\./);
  const go = btn(box, 'CONNECT YOUR WALLET'); assert.ok(go && !go.disabled); go.click(); await tick(); await tick();
  assert.equal(st.connects, 1); assert.match(text(box), /You hold 2\.5 LP/); assert.equal(enter().disabled, false);
  st.account = null; await sleep(1200); await tick(); assert.doesNotMatch(text(box), /You hold 2\.5 LP/, 'the last account\'s LP is not left on the panel'); assert.ok(btn(box, 'CONNECT YOUR WALLET'));
  st.account = ME; await sleep(1200); await tick(); assert.match(text(box), /You hold 2\.5 LP/, 'a wallet that comes back late is picked up by itself'); assert.equal(enter().disabled, false);
});
await check('a balance that cannot be read: asked again by itself, then said, with a button that asks again; the choice of LP is kept', async () => {
  inWallet = HELD; inFarm = 0n; lpDown = true;
  const { box, enter } = await mountAs({});
  assert.match(text(box), /Reading your LP…/); await sleep(3600); await tick();
  assert.match(text(box), /Your LP could not be read just now\./); const again = btn(box, 'READ MY LP AGAIN'); assert.ok(again && !again.disabled);
  lpDown = false; again.click(); await tick(); assert.match(text(box), /You hold 2\.5 LP/); assert.equal(enter().disabled, false);
  assert.ok(box.querySelector('input[name="tl-pay"][value="lp"]').checked);
});
await check('EXIT to ETH, TAC or LP: the quote is slot 4\'s zap\'s quoteOut, the box comes from slot 4\'s exit boxes, the record and SETTLE are slot 4\'s', async () => {
  btn(root, 'EXIT').click(); await tick(); await tick();
  let t = text(root);
  assert.match(t, /as TAC\/ETH LP/); assert.ok(noOther(t));
  pick('kind', 'eth'); await tick(); await tick();
  assert.match(text(root), /YOU GET, AT LEAST\s*0\.008991 ETH/, 'the zap\'s ETH quote, 0.1% under');
  pick('kind', 'token'); await tick(); await tick();
  t = text(root); assert.match(t, /YOU GET, AT LEAST\s*10\.98 TAC/, '11 TAC less 0.1%, to 2 places');
  btn(root, 'EXIT THE POOL').click(); await tick();
  const [id, units, to] = calls.send.at(-1);
  assert.equal(id, 4); assert.equal(units, 1000n); assert.match(to, /^0x[0-9a-f]{40}$/);
  assert.match(calls.asked.at(-1), /You get, at least: 10\.98 TAC\. Price limit 0\.1%/);
  const qo = reads.filter((r) => r[0] === 'read' && r[1] === S4.zap && r[2] === sel.quoteOut);
  assert.ok(qo.length >= 2, 'the payout was quoted by slot 4\'s zap');
  assert.ok(reads.some((r) => r[0] === 'read' && r[1] === S4.exitBoxes && r[2] === sel.boxOf), 'the box was asked of slot 4\'s exit boxes');
  const recs = L.readExits(PUB, globalThis.localStorage); assert.equal(recs.at(-1).slot, 4); assert.equal(recs.at(-1).box, to); assert.equal(recs.at(-1).terms?.kind ?? L.exitTerms(recs.at(-1)).kind, L.KIND.token);
  assert.match(text(root), /Exit: at least 10\.98 TAC/); assert.ok(btn(root, 'SETTLE ONCE IT LANDS')?.disabled, 'the exit is listed, and cannot be settled before its block lands');
});
await check('the in-flight list shows slot 4\'s spends only: a slot-1 or slot-2 deposit filed by the SPX or PEPE page is not shown here', async () => {
  const w = root.querySelector('[data-tide-wait]'), before = w.querySelectorAll('.td-wait-row').length;
  L.addWait(PUB, { id: 'f1'.repeat(32), kind: 'join', slot: 1, at: Date.now() });
  L.addWait(PUB, { id: 'f3'.repeat(32), kind: 'join', slot: 2, at: Date.now() });
  w.__wait.refresh(); await tick();
  assert.equal(w.querySelectorAll('.td-wait-row').length, before, 'the other slots\' rows are not added');
  L.addWait(PUB, { id: 'f4'.repeat(32), kind: 'join', slot: 4, at: Date.now() });
  w.__wait.refresh(); await tick();
  assert.equal(w.querySelectorAll('.td-wait-row').length, before + 1, 'a slot-4 row is');
});
await check('deposits waiting to come back: only slot 4\'s (asset 4) are offered here, read as TAC and ETH, and said to come back as Tide Pool LP that unwraps to TAC/ETH LP', async () => {
  const at = Math.floor(Date.now() / 1000) - 60;
  pendingRows = [{ id: 'aa'.repeat(32), kind: 'deposit', asset: 2, amount: '5000', reclaim: { amount: '5000', refund: ME }, onChain: true, reclaimAt: at },
    { id: 'bb'.repeat(32), kind: 'deposit', asset: 4, amount: '20000000', reclaim: { amount: '20000000', refund: ME }, onChain: true, reclaimAt: at }];
  assert.deepEqual((await T.refundsOf(wallet, undefined, 4)).map((r) => r.id), ['bb'.repeat(32)]);
  m.state.refundsAt = 0; m.refresh(); await tick(); await tick();
  const t = text(root);
  assert.match(t, /YOUR DEPOSITS WAITING/); assert.match(t, /≈ 15\d\.\d\d TAC was not taken in by a block/, '2 LP read as the TAC it is worth'); assert.ok(noOther(t));
  btn(root, 'SEND IT BACK TO MY WALLET').click(); await tick();
  assert.equal(calls.reclaim, 'bb'.repeat(32));
  assert.match(calls.asked.at(-1), /It comes back as Tide Pool LP tokens, which unwrap to TAC\/ETH LP on their own contract\./);
  pendingRows = [];
});
await check('an amount handed over in the address opens ENTER with it typed, after the # or (an older link) in the query, and is taken off the address; one that is no amount is not typed', async () => {
  const held = { location: globalThis.location, history: globalThis.history }, { window } = dom;
  Object.assign(globalThis, { location: window.location, history: window.history });
  try {
    let usual = null;      // what the panel opens on by itself
    for (const [from, amount, pay, left] of [
      ['', '', null, ''], ['#enter=0.25&with=eth', '0.25', 'eth', ''], ['#enter=1200&with=token', '1200', 'token', ''], ['?enter=0.25&with=eth', '0.25', 'eth', ''], ['?enter=1200&with=token', '1200', 'token', ''],
      ['?poolv2=1#enter=3&with=token', '3', 'token', '?poolv2=1'], ['?exit=token#enter=2&with=eth', '2', 'eth', ''], ['#enter=1e9&with=eth', '', null, ''], ['#enter=0&with=token', '', null, ''], ['#tide', '', null, '#tide'],
    ]) {
      window.history.replaceState(null, '', '/tac/tide/' + from);
      const box = document.createElement('div'); document.body.append(box);
      UI.mountTideLp(box, host, { slot: 4, aprId: 'none', head: HEAD_TEXT }); await tick();
      assert.equal(box.querySelector('input[aria-label="Amount to pay"]').value, amount, `${from}: the amount`);
      const paid = box.querySelector('input[name="tl-pay"]:checked').value; usual ??= paid;
      assert.equal(paid, pay ?? usual, `${from}: paid with`);
      assert.equal(window.location.pathname + window.location.search + window.location.hash, '/tac/tide/' + left, `${from}: what is left of the address`);
      box.remove();
    }
  } finally { Object.assign(globalThis, held); }
});
await check('every read went to slot 4\'s contracts, the pool or its chain, never to SPX\'s or PEPE\'s, and the animation got only stages it knows', () => {
  assert.ok(reads.length > 8);
  const tos = new Set(reads.filter((r) => r[0] === 'read').map((r) => r[1]));
  assert.ok([...tos].every((a) => !OTHER.has(a)), `no read of another slot's contracts: ${[...tos].join(' ')}`);
  for (const k of ['zap', 'lpZap', 'pool', 'exitBoxes']) assert.ok(tos.has(S4[k]), `slot 4's ${k} was read`);
  assert.ok(lunaSeen.every((x) => ['fee', 'sending', 'approve', 'sign', 'proof', 'wallet', 'sent', 'accepted', 'waiting', 'proving', 'landing', 'done', 'stop'].includes(x)), lunaSeen.join(','));
});
console.log(`${n} passed`);
process.exit(0);
