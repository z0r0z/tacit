// The BOLD page's flows (dapp/bold/bold.js) over the shared Starfish wallet (dapp/starfish/wallet/starfish-v2-wallet.js), against a fake chain, a fake leader and a stand-in
// Ethereum wallet: no key, no network, no transaction. ENTER is the real `enter()` driving the wallet's real `zapDeposit` (asset 3, paid as the slot's token) and the
// real pool arithmetic (the wasm AssetTerms): the deposit goes to slot 3's deposit zap only once Ethereum says it is slot 3's; BOLD's own EIP-2612 permit is read from its
// eip712Domain() (BOLD names no PERMIT_TYPEHASH) and signed for exactly the deposit, to the zap, after the reader says yes and the deposit is proved. A cancel, too little
// BOLD, or a zap that is not slot 3's leaves nothing proved, signed, posted or sent. SEND and EXIT: where each may go, and what each asks.
//   node --test tests/bold-tide.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
const { keccak_256 } = await import('../dapp/vendor/tacit-deps.min.js');
const tw = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
tw.initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });   // the real pool arithmetic (AssetTerms)
const { __test: T } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const B = await import('../dapp/bold/bold.js');
test('BOLD warns before repeating a deposit with an unknown outcome', () => {
  const info = { amount: '100000000' };
  const original = B.confirmText('enter', info, { approve: true });
  assert.doesNotMatch(original, /separate deposit/);
  const retry = B.confirmText('enter', { ...info, uncertain: { amount: info.amount } }, { approve: true });
  assert.match(retry, /may already have been sent.*separate deposit/);
  assert.ok(retry.endsWith(original));
});
const { TIDE } = await import('../dapp/spx/tide.js');

const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const lc = (x) => String(x).toLowerCase();
const UNIT = 10n ** 10n;
const ME = '0x' + '5a'.repeat(20);
const BOLD = '0x6440f144b7e50d6a8439336510312d2f54beb01d', CHAIN = '0x0000000042f1e6b752c846853c337fa0d767004d', PERMIT2 = '0x000000000022d473030f116ddee9f6b43ac78ba3';
const ZAP = lc(TIDE.zap), BOXES = lc(TIDE.boxes), BZAP = lc(TIDE.slots[3].lpZap);
const BOLD_DOMAIN = '0x4bc4ce1997dc7d91a63e453771983863e2dfd7ca38a1ace27e991ce200b2f032';
// BOLD's eip712Domain() as mainnet answers it (12-24): fields 0x0f, "BOLD Stablecoin", "1", chain 1, the token, no salt, no extensions
const BOLD_EIP712 = '0x0f0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000e0000000000000000000000000000000000000000000000000000000000000012000000000000000000000000000000000000000000000000000000000000000010000000000000000000000006440f144b7e50d6a8439336510312d2f54beb01d00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000160000000000000000000000000000000000000000000000000000000000000000f424f4c4420537461626c65636f696e0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000131000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000';

test('the page names the Tide Pool\'s BOLD slot as Ethereum has it: slot 3 is BOLD, on the Tide Pool contract (tokenOf(3), read from mainnet)', () => {
  assert.equal(B.SLOT, 3); assert.equal(B.BOLD, BOLD); assert.equal(B.CHAIN, CHAIN);
  assert.equal(lc(TIDE.tokens[2]), BOLD, 'the wallet\'s fourth-of-four token list puts BOLD third, where tokenOf(3) answers it');
});

// ---- a fake chain, a fake leader, a stand-in Ethereum wallet --------------------------------------------------------------------------------------
const ev = [];
const chain = {};
const resetChain = () => Object.assign(chain, { bal: 1_000n * 10n ** 18n, allow: {}, pool: 0n, shares: 0n, stale: 0n, approveFails: null, approveReverts: false, reads: [], zapLp: BOLD });
const read = async (to, data) => {
  const t = lc(to), d = String(data).replace(/^0x/, ''), s = d.slice(0, 8);
  chain.reads.push(s);
  if (s === 'bae667bc') return '0x' + lc(TIDE.tokens[Number(BigInt('0x' + d.slice(8, 72))) - 1]).replace(/^0x/, '').padStart(64, '0');   // tokenOf(i)
  if (t === BOXES && s === '34ec6c91') return '0x' + '11'.repeat(32);                                     // boxHash
  if (t === CHAIN && s === 'b5217bb4') return '0x' + word(chain.pool) + word(chain.shares);              // pools(3)
  if (t === CHAIN && s === 'a7c7a872') throw new Error('no such getter');                                 // MAX_FORCED_LEN: the wallet's own limit stands
  if (t === CHAIN && s === '4e03f8ed') return '0x' + word(chain.stale);                                   // stale(asset, shares, amount)
  if (t === CHAIN && s === '0ef26743') return '0x' + word(4);                                             // height()
  if (t === BOLD && s === '70a08231') return '0x' + word(chain.bal);                                      // balanceOf
  if (t === BZAP) {   // slot 3's deposit zap: CHAIN, ASSET, LP, WRAPPER, PERMIT2, LP_PER_UNIT
    const z = { '43ee8213': CHAIN, '4800d97f': 3n, 'b6fccf8a': chain.zapLp, 'e1eb13c1': BOLD, '6afdd850': PERMIT2, '33586de9': 10n ** 10n }[s];
    if (z != null) return '0x' + (typeof z === 'bigint' ? word(z) : z.slice(2).padStart(64, '0'));
  }
  if (t === BOLD && s === '30adf81f') throw Object.assign(new Error('execution reverted'), { revert: true });   // PERMIT_TYPEHASH(): BOLD has none
  if (t === BOLD && s === '84b0196e') return BOLD_EIP712;                                                       // eip712Domain()
  if (t === BOLD && s === '3644e515') return BOLD_DOMAIN;                                                       // DOMAIN_SEPARATOR()
  if (t === BOLD && s === '06fdde03') return '0x' + word(32) + word(15) + Buffer.from('BOLD Stablecoin').toString('hex').padEnd(64, '0');   // name()
  if (t === BOLD && s === '7ecebe00') return '0x' + word(0);                                                    // nonces(owner)
  if (t === BOLD && s === 'dd62ed3e') return '0x' + word(chain.allow['0x' + d.slice(8 + 64 + 24, 8 + 128)] || 0n);   // allowance(owner, spender)
  throw new Error('unexpected read ' + s + ' of ' + to);
};
const c = { read, rpc: async (method, params) => {
  if (method === 'eth_getTransactionReceipt') return { status: chain.approveReverts ? '0x0' : '0x1' };
  if (method === 'eth_call') return read(params[0].to, params[0].data);
  if (method === 'eth_getCode') return lc(params[0]) === BZAP ? '0x6080' : '0x';
  throw new Error('unexpected rpc ' + method);
} };
const node = async (url, init = {}) => {
  const path = String(url).replace(/^https:\/\/node\.test\/tide/, '');
  const ok = (j) => ({ ok: true, status: 200, json: async () => j });
  // asset 3 as the live tide node quotes it (GET /tide/fee, 12-24): least 0.02 BOLD, a deposit fee of 0.1725 BOLD at the current tip
  if (path === '/fee') return ok({ feeTo: '0x' + '9'.repeat(40), height: 4, estimateSeconds: 300, assets: [{ asset: 3, name: 'BOLD', least: '2000000', leastFee: '2000000', tip: '17235167', fee: '19252420', depositFee: '17252420', floor: '2', pool: String(chain.pool), shares: String(chain.shares), cap: '18446744073709551615' }] });
  if (path === '/state') return ok({ height: 4, deposits: 0, pending: 0, pools: [] });
  if (path === '/spend' && init.method === 'POST') { ev.push('post-spend'); return ok({ id: 'ab'.repeat(32), status: 'queued' }); }
  if (path.startsWith('/receipt/')) return ok({ id: path.slice(9), status: 'queued' });
  return { ok: false, status: 404, json: async () => ({}) };
};
(globalThis.__tacitV2 ||= {}).routeFetch = node;
globalThis.__tacitV2.nodeUrl = 'https://node.test/tide';
const sentTx = [], signed = [], approvals = [];
const wasmWallet = { shortAddress: () => 'beef', counters: () => [0n, 0], deposit: (terms, shares, value, fee, refund) => { ev.push('prove'); return { depositShares: () => shares, depositAmount: () => value, body: () => Uint8Array.from({ length: 32 }, () => 0x22), payload: () => Uint8Array.from({ length: 600 }, (_, i) => (i === 64 ? 1 : 7)) }; } };
// the adapter's own wrapping (forRoot(...).deposit / .send), over the fake wasm wallet
const w = { deposit: (a, amt, o) => T.deposit(wasmWallet, Number(a), BigInt(amt), o), zapDeposit: (a, amt, o) => T.zapDeposit(wasmWallet, Number(a), BigInt(amt), o), send: async (a, amt, to, o) => { ev.push(`send:${a}:${amt}:${to}`); if (!(await o.confirm({ amount: String(amt), fee: '19252420', recipient: to, exitProceeds: String(BigInt(amt) * 999n / 1000n) }))) throw new Error('Cancelled. Nothing was sent.'); return { id: 'cd'.repeat(32) }; } };
// the connected Ethereum wallet: answers its network, and sends the approval (which the fake chain then holds), or refuses it
const provider = { request: async ({ method, params }) => {
  if (method === 'eth_chainId') return '0x1';
  if (method === 'eth_sendTransaction') {
    const [tx] = params; approvals.push(tx); ev.push('approve');
    if (chain.approveFails) throw chain.approveFails;
    if (!chain.approveReverts && lc(tx.to) === BOLD && tx.data.startsWith('0x095ea7b3')) chain.allow['0x' + tx.data.slice(10 + 24, 10 + 64)] = BigInt('0x' + tx.data.slice(10 + 64, 10 + 128));
    return '0x' + 'aa'.repeat(32);
  }
  throw new Error('unexpected wallet call ' + method);
} };
const host = { address: () => ME, provider: () => provider };
function configure(extra = {}) {
  T.configure({
    keccak: keccak_256, chainId: 1, pollMs: 1, owner: () => ME, read, readEach: async (to, data) => [await read(to, data), await read(to, data)],
    contracts: { chain: CHAIN, boxes: BOXES, zap: ZAP, registry: lc(TIDE.registry), tokens: TIDE.tokens.map(lc), noCaps: true, lpZaps: { 3: BZAP }, lpTokens: { 3: BOLD }, deadEnds: [ZAP, BZAP, PERMIT2, '0x' + '0'.repeat(40)], ...extra },
    sendTx: async (tx) => { const sel = String(tx.data).slice(2, 10); ev.push(sel === '095ea7b3' ? 'tx:approve' : `tx:${sel}`); sentTx.push(tx); return '0x' + 'ab'.repeat(32); },
    txStatus: async () => 'mined',
    signTypedData: async (typed) => { ev.push('sign:' + typed.primaryType); signed.push(typed); if (chain.signFails) throw chain.signFails; return '0x' + '11'.repeat(32) + '22'.repeat(32) + '1b'; },
  });
}
const asked = [];
const ask = async (text) => { ev.push('ask'); asked.push(text); return true; };
const reset = () => { ev.length = 0; sentTx.length = 0; signed.length = 0; approvals.length = 0; asked.length = 0; store.clear(); resetChain(); configure(); };
const order = () => ev.join(' > ');
const enter = (units, o = {}) => B.enter({ w, host, c, units, ask, pollMs: 1, ...o });

test('BOLD deposit review is scoped to the current account and preserves recovery', async t => {
  reset();
  const { JSDOM } = await import('./_jsdom.mjs');
  const { refreshDeposits, reviewControls } = await import('../dapp/spx/tide.js');
  const { window } = new JSDOM('<main></main>');
  globalThis.document = window.document;
  t.after(() => { delete globalThis.document; delete globalThis.confirm; window.close(); reset(); });
  T.configure({ sendTx: async tx => { tx.onWalletPhase('submit'); throw Error('disconnected'); } });
  await assert.rejects(enter(1000000000n), /may have been sent/);
  const [row] = T.pendingRead('beef');
  assert.ok(row.uncertain);
  let account = ME, review;
  const state = {}, panel = () => ({ address: () => account, pub: () => 'public', root: () => true });
  const wallet = { pending: async () => T.pendingRead('beef'),
    reviewDeposit: async (id, expected) => T.reviewDeposit(wasmWallet, id, expected) };
  await refreshDeposits(state, panel, wallet, B.SLOT);
  const controls = () => reviewControls(state, fn => { review = fn(); }, n => n + ' BOLD', 'bd-link');
  const button = controls()[0].querySelector('button');
  globalThis.confirm = () => true;
  account = '0x' + '01'.repeat(20);
  assert.equal(controls().length, 0);
  button.click(); await review;
  assert.deepEqual(T.pendingRead('beef'), [row]);
  account = ME;
  button.click(); await review;
  assert.deepEqual(T.pendingRead('beef'), [{ ...row, reviewed: true }]);
  assert.equal(controls().length, 0);
  let message;
  await assert.rejects(enter(1000000000n, { ask: text => { message = text; return false; } }), /Cancelled/);
  assert.doesNotMatch(message, /separate deposit/);
});

test('ENTER by BOLD\'s permit: asked, proved, one permit signed for exactly the deposit to slot 3\'s zap, posted to the leader, and one transaction to the zap', async () => {
  reset();
  const stages = [];
  await enter(25_00000000n, { onStage: (st) => stages.push(st) });    // 25 BOLD
  assert.equal(order(), 'ask > prove > sign:Permit > post-spend > tx:' + sentTx[0].data.slice(2, 10), 'nothing is signed before the reader says yes and the deposit is proved');
  const [typed] = signed;
  assert.deepEqual(typed.domain, { name: 'BOLD Stablecoin', version: '1', chainId: 1, verifyingContract: BOLD }, 'BOLD\'s own domain, as its eip712Domain() names it');
  assert.equal(lc(typed.message.owner), ME); assert.equal(lc(typed.message.spender), BZAP, 'the permit is to slot 3\'s deposit zap, never the chain or Permit2');
  assert.equal(typed.message.value, String(25n * 10n ** 18n), 'exactly 25 BOLD');
  assert.equal(approvals.length, 0, 'no approval transaction');
  const [dep] = sentTx;
  assert.equal(lc(dep.to), BZAP, 'the deposit goes to the zap'); assert.equal(BigInt(dep.value || 0), 0n);
  assert.ok(dep.data.includes(word(3)) && dep.data.includes(word(25_00000000n)), 'asset 3, 25 BOLD in units');
  assert.ok(stages.includes('sent'));
  assert.match(asked[0], /^Enter the Tide Pool with 25(\.0+)? BOLD, plus network gas\./);
  assert.match(asked[0], /leader's fee of 0\.172\d BOLD/);
  assert.match(asked[0], /asks for one signature, then the deposit: a permit for exactly 25(\.0+)? BOLD to the deposit zap, once\. Signing sends nothing and costs no gas\./);
});

test('ENTER with the zap already allowed that much: nothing to sign, one transaction, and the reader is told it is one', async () => {
  reset(); chain.allow[BZAP] = 10n ** 30n;
  await enter(5_00000000n);
  assert.equal(signed.length, 0); assert.equal(approvals.length, 0); assert.equal(lc(sentTx[0].to), BZAP);
  assert.match(asked[0], /asks once: the deposit/);
});

test('ENTER refused before anything is proved, signed, posted or sent: a cancel, a refused signature, too little BOLD, no BOLD, no wallet, nothing typed, a zap that is not slot 3\'s', async () => {
  reset(); await assert.rejects(enter(5_00000000n, { ask: async () => { ev.push('ask'); return false; } }), /Cancelled\. Nothing was sent\./); assert.equal(order(), 'ask');
  reset(); chain.signFails = Object.assign(new Error('User rejected the request.'), { code: 4001 });
  await assert.rejects(enter(5_00000000n)); assert.ok(!ev.includes('post-spend')); assert.equal(sentTx.length, 0, 'nothing sent after a refused signature');
  reset(); chain.bal = 4n * 10n ** 18n; await assert.rejects(enter(5_00000000n), /Your wallet has 4(\.0+)? BOLD: less than that\. Nothing was sent\./); assert.equal(order(), '');
  reset(); chain.bal = 0n; await assert.rejects(enter(5_00000000n), /Your wallet has no BOLD\. Nothing was sent\./); assert.equal(order(), '');
  reset(); await assert.rejects(B.enter({ w, host: { address: () => null, provider: () => provider }, c, units: 5n, ask }), /Connect an Ethereum wallet/); assert.equal(order(), '');
  reset(); await assert.rejects(enter(0n), /Enter an amount/); assert.equal(order(), '');
  reset(); chain.zapLp = '0x' + '77'.repeat(20); await assert.rejects(enter(5_00000000n), /BOLD deposits are not open just now/); assert.equal(order(), '');
  assert.equal(sentTx.length, 0);
});

test('ENTER of less than the leader\'s fee is refused by the wallet before the proof or any signature', async () => {
  reset();
  await assert.rejects(enter(10_000_000n), /too small for the .* node fee/);    // 0.1 BOLD, under the 0.1725 BOLD deposit fee
  assert.equal(signed.length, 0); assert.equal(sentTx.length, 0); assert.ok(!ev.includes('prove'));
});

test('BOLD\'s permit is taken only for exactly its own EIP-5267 domain: another chain, name, version or contract is not', () => {
  const ok = { name: 'BOLD Stablecoin', chainId: 1, token: BOLD };
  assert.equal(T.eip712DomainIs(BOLD_EIP712, ok), true);
  assert.equal(T.eip712DomainIs(BOLD_EIP712, { ...ok, chainId: 10 }), false);
  assert.equal(T.eip712DomainIs(BOLD_EIP712, { ...ok, name: 'BOLD' }), false);
  assert.equal(T.eip712DomainIs(BOLD_EIP712, { ...ok, token: ZAP }), false);
  assert.equal(T.eip712DomainIs(BOLD_EIP712.replace(/^0x0f/, '0x1f'), ok), false, 'a salt or other field named');
});

test('an exit pays 10 bps under the shares\' worth: the "0.1% of every exit stays in the pool" the page says is the wasm AssetTerms\' own arithmetic', () => {
  // the block program (contracts/starfish/block/src/lib.rs): the rate is (pool + VIRTUAL) / (shares + VIRTUAL), VIRTUAL = 1e8 for this slot, and an exit pays the worth at it
  // less EXIT_FEE_BPS = 10 of it, rounded up
  const V = 100_000_000n;
  for (const [pool, shares] of [[10n ** 12n, 10n ** 12n], [123_456_789_000n, 100_000_000_000n], [2n * 10n ** 12n, 10n ** 12n], [0n, 0n]]) {
    const t = new tw.AssetTerms(3, pool, shares);
    for (const s of [10n ** 6n, 10n ** 10n, 12_345_678_901n]) {
      const worth = s * (pool + V), fee = worth / 10_000n * 10n + (worth % 10_000n * 10n + 9_999n) / 10_000n;
      assert.equal(BigInt(t.paidOut(s)), (worth - fee) / (shares + V), `pool ${pool}, shares ${shares}: ${s} shares`);
    }
  }
});

test('SEND goes only to a Tide Pool address, EXIT only to an Ethereum address that is not the pool or BOLD; each asks first and spends slot 3', async () => {
  assert.throws(() => B.screenSendTo(''), /Paste the Tide Pool address/);
  assert.throws(() => B.screenSendTo(ME), /That is an Ethereum address\. To pay BOLD out to it, use Exit/);
  assert.throws(() => B.screenSendTo('tacit1abc'), /starts with tacit2:/);
  assert.equal(B.screenSendTo('  tacit2:' + 'ab'.repeat(40) + ' '), 'tacit2:' + 'ab'.repeat(40));
  assert.throws(() => B.screenExitTo('tacit2:' + 'ab'.repeat(40)), /use Send/);
  for (const bad of [CHAIN, BOLD, '0x' + '0'.repeat(40), BOLD.toUpperCase().replace('0X', '0x')]) assert.throws(() => B.screenExitTo(bad), /BOLD paid there is lost/, bad);
  assert.throws(() => B.screenExitTo('0x1234'), /not an Ethereum address/);
  assert.throws(() => B.screenExitTo('', null), /Connect an Ethereum wallet, or type the address/);
  assert.equal(B.screenExitTo('', ME), ME, 'no address typed: the connected account');
  reset();
  const to = 'tacit2:' + 'ab'.repeat(40);
  await B.send({ w, to, units: 3_00000000n, ask });
  assert.equal(order(), `send:3:300000000:${to} > ask`);
  assert.match(asked[0], /^Send 3(\.0+)? BOLD inside the Tide Pool to tacit2:/); assert.match(asked[0], /Fee: 0\.1925 BOLD, from your private balance\./); assert.match(asked[0], /who sent what to whom does not show on Ethereum/);
  reset();
  const out = await B.exit({ w, host, to: '', units: 2_00000000n, ask });
  assert.equal(order(), `send:3:200000000:${ME} > ask`); assert.equal(out.to, ME);
  assert.match(asked[0], /^Exit 2(\.0+)? BOLD to 0x5a5a/); assert.match(asked[0], /Paid to that address: 1\.998 BOLD, as the block that takes it lands\./);
  reset(); await assert.rejects(B.send({ w, to, units: 1n, ask: async () => false }), /Cancelled/);
});

test('the wallet itself refuses an exit to the Tide Pool or to any of its four tokens (BOLD among them), before anything is proved', async () => {
  reset();
  for (const bad of [CHAIN, BOLD, ...TIDE.tokens]) await assert.rejects(T.assertPayable(bad), /can never be taken out/, bad);
  await T.assertPayable(ME);
});

test('amounts, deposits waiting for a block, and the page\'s own record of what is in flight', () => {
  assert.equal(B.unitsOf('12.5'), 12_50000000n); assert.equal(B.unitsOf('0.00000001'), 1n);
  for (const bad of ['', '0', '-1', '1.123456789', 'abc', '1e3']) assert.equal(B.unitsOf(bad), null, bad);
  assert.equal(B.boldText(12_34567890n), '12.34'); assert.equal(B.baseText(10n ** 18n, 2), '1');
  const t0 = 1_800_000_000, rows = [
    { kind: 'deposit', asset: 3, id: 'a', reclaim: { amount: '500000000', refund: ME.toUpperCase().replace('0X', '0x') }, reclaimAt: t0 + 100, onChain: true },
    { kind: 'deposit', asset: 3, id: 'b', reclaim: { amount: '700000000', refund: ME }, reclaimAt: t0 - 1, onChain: true },
    { kind: 'deposit', asset: 1, id: 'c', reclaim: { amount: '1', refund: ME }, reclaimAt: t0, onChain: true },
    { kind: 'deposit', asset: 3, id: 'd', reclaim: { amount: '1', refund: ME }, reclaimAt: t0, onChain: false },
    { kind: 'send', asset: 3, id: 'e' },
  ];
  assert.deepEqual(B.refundRows(rows, t0).map((r) => [r.id, r.units, r.refund, r.now]), [['a', 5_00000000n, ME, false], ['b', 7_00000000n, ME, true]], 'BOLD deposits on Ethereum only; due once the chain\'s 7 days are up');
  assert.equal(B.refundRows(rows, t0)[0].madeAt, t0 + 100 - 7 * 86400);
  store.clear(); B.WAIT_STORE.setItem('k', 'v');
  assert.deepEqual([...store.keys()], ['bold:k'], 'kept apart from the SPX page\'s list'); assert.equal(B.WAIT_STORE.getItem('k'), 'v');
  assert.match(B.stageText({ kind: 'exit', stage: 'done', box: ME }), /^Landed on Ethereum\. The BOLD is paid to 0x5a5a…5a5a\.$/);
});

test('mounted BOLD disables review during a refresh and discards a reply after an account switch', { timeout: 5000 }, async t => {
  reset();
  const { JSDOM } = await import('./_jsdom.mjs');
  const { window } = new JSDOM('<main></main>');
  globalThis.document = window.document;
  t.mock.method(globalThis, 'setInterval', () => 0);
  t.after(() => {
    delete globalThis.document;
    delete globalThis.__tacitTide;
    delete globalThis.confirm;
    window.close();
    reset();
  });
  const row = { id: 'original', kind: 'deposit', asset: B.SLOT, uncertain: true,
    reclaim: { amount: '100000000', refund: ME, body: 'ab' } };
  let account = ME, confirms = 0;
  globalThis.confirm = () => { confirms++; return false; };
  const wallet = { balances: async () => ({}), sendable: async () => ({ send: 0n }), pending: async () => [row] };
  globalThis.__tacitTide = { chain: { read }, walletFactory: { forRoot: () => wallet },
    nodeFetch: async () => ({ ok: false }) };
  const root = document.querySelector('main');
  const panel = B.mountBold(root, { pub: () => 'pub', address: () => account, root: () => true });
  const button = label => [...root.querySelectorAll('button')].find(b => b.textContent === label);
  await new Promise(resolve => {
    const observer = new window.MutationObserver(() => {
      if (panel.state.reviews?.length || panel.state.readFail) { observer.disconnect(); resolve(); }
    });
    observer.observe(root, { childList: true, subtree: true });
  });
  assert.equal(button('Review deposit')?.disabled, false, root.textContent);
  const refresh = async () => {
    let release, started;
    const ready = new Promise(resolve => { started = resolve; });
    wallet.pending = () => new Promise(resolve => { release = resolve; started(); });
    panel.state.refundsAt = 0;
    const done = panel.look();
    await ready;
    const checking = button('Checking deposit…');
    assert.equal(checking?.disabled, true);
    checking.click();
    assert.equal(confirms, 0);
    return async rows => { release(rows); await done; };
  };
  const finish = await refresh();
  await finish([row]);
  assert.equal(button('Review deposit')?.disabled, false);
  wallet.pending = async () => { throw Error('offline'); };
  panel.state.refundsAt = 0;
  await panel.look();
  assert.equal(button('Review unavailable')?.disabled, true);
  wallet.pending = async () => [row];
  panel.state.refundsAt = 0;
  await panel.look();
  assert.equal(button('Review deposit')?.disabled, false);
  const finishOld = await refresh();
  account = '0x' + 'cc'.repeat(20);
  await finishOld([{ ...row, id: 'late' }]);
  assert.equal(button('Review deposit'), undefined);
  assert.ok(!panel.state.reviews.some(r => r.id === 'late'));
  assert.ok(!panel.state.refunds.some(r => r.id === 'late'));
  assert.equal(confirms, 0);
});

test('Tide checks and reviews this wallet’s receiving addresses without a connected account', async () => {
  const { readInbox, refreshDeposits } = await import('../dapp/spx/tide.js');
  const box = '0x' + 'ab'.repeat(20), foreign = '0x' + 'cc'.repeat(20);
  const chain = { rpc: async name => name === 'eth_getCode' ? '0x' : '0x0', read: async () => '0x' + '0'.repeat(64) };
  const state = {}, panel = () => ({ address: () => null, pub: () => 'public', root: () => true });
  let checked;
  const wallet = { boxAt: async () => box, pending: async options => {
    checked = options.refundAddresses;
    return [box, box, foreign].map((refund, i) => ({
      kind: 'deposit', asset: B.SLOT, id: String(i), uncertain: true, onChain: i === 0,
      reclaim: { amount: '10', refund, body: 'body' },
    }));
  } };
  await refreshDeposits(state, panel, wallet, B.SLOT);
  assert.deepEqual(state.reviews, []);
  await readInbox(wallet, chain, B.SLOT);
  await refreshDeposits(state, panel, wallet, B.SLOT);
  assert.deepEqual([...checked], [box]);
  assert.deepEqual(state.refunds.map(r => r.id), ['0']);
  assert.deepEqual(state.reviews.map(r => [r.id, r.account]), [['1', box]]);
  const [review] = state.reviews;
  assert.ok(review.current());
  await refreshDeposits(state, panel, { ...wallet }, B.SLOT);
  assert.ok(!review.current());
  assert.deepEqual(state.reviews, []);
  assert.deepEqual(state.refunds, []);
});

test('Tide only acknowledges a shelving warning for this slot and current wallet', async () => {
  const { refreshDeposits } = await import('../dapp/spx/tide.js');
  const account = '0x' + 'ab'.repeat(20), state = {};
  let pub = 'original', notify;
  const host = () => ({ address: () => account, pub: () => pub, root: () => true });
  const wallet = { pending: async ({ onStage }) => { notify = onStage; return []; } };
  await refreshDeposits(state, host, wallet, B.SLOT);
  const row = { asset: B.SLOT, shelved: true, reclaim: { refund: account }, message: 'Check your wallet.' };
  assert.equal(notify('dropped', { ...row, asset: B.SLOT + 1 }), false);
  assert.equal(notify('dropped', { ...row, reclaim: { refund: '0x' + 'cc'.repeat(20) } }), false);
  assert.equal(notify('dropped', row), true);
  assert.equal(state.shelfNotice, row.message);
  pub = 'other';
  assert.equal(notify('dropped', row), false);
});
