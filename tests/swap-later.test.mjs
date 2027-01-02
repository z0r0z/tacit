// dapp/swap/later.js, the parts that need no chain: the deposit for "Swap privately" is not an amount of its own (the swap, the relay's fee
// twice and an extra drawn around the slider's share, never under a twentieth of the swap, rounded up to two significant figures).
//   node --test tests/swap-later.test.mjs
import { test } from 'node:test';
import assert from 'node:assert';
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`const D = ${JSON.stringify(new URL('../dapp', import.meta.url).href)};
export async function resolve(spec, ctx, next) { if (spec.startsWith('/') && !spec.startsWith('//')) return next(D + spec.split('?')[0], ctx); return next(spec, ctx); }`));
const { depositFor } = await import('../dapp/swap/later.js');

const sig = (v) => v.toString().replace(/0+$/, '').length;
const E = 10n ** 18n;

test('a deposit is a round amount: two significant figures, at least the swap, the fee twice and its extra', () => {
  for (const [swap, fee, pct] of [[5n * E / 10n, 30n ** 10n, 25], [2n * E / 100n, 12_345_678_901_234n, 60], [3n * E, 9n * 10n ** 14n, 100], [123_456_789_000_000n, 1n, 5]]) {
    for (const rand of [() => 0, () => 0.5, () => 0.999]) {
      const { depositWei, extraWei } = depositFor({ swapWei: swap, feeWei: fee, pct, rand });
      assert.ok(sig(depositWei) <= 2, `${depositWei} has more than two significant figures`);
      assert.strictEqual(depositWei, swap + 2n * fee + extraWei, 'the parts add up to the deposit');
      assert.ok(extraWei * 100n >= swap * 5n, `the extra ${extraWei} is at least a twentieth of the swap ${swap}`);
    }
  }
});

test('the extra is drawn around the slider: three quarters to one and a quarter of its share', () => {
  const swap = 10n ** 18n, at = (r) => depositFor({ swapWei: swap, feeWei: 0n, pct: 40, rand: () => r });
  assert.ok(at(0).depositWei < at(0.999).depositWei, 'a different draw makes a different deposit');
  assert.ok(at(0).extraWei >= (swap * 30n) / 100n && at(0.999).extraWei <= (swap * 51n) / 100n + swap / 10n, 'within the range around 40%');
});

test('a zero share is not offered: the floor keeps the deposit from being the swap and its fee', () => {
  const { depositWei } = depositFor({ swapWei: 10n ** 17n, feeWei: 10n ** 14n, pct: 0, rand: () => 0 });
  assert.ok(depositWei >= 10n ** 17n + 2n * 10n ** 14n + 5n * 10n ** 15n);
});

test('a swap into a private balance sets aside the gas to make it private, on top of the fee and the extra', () => {
  const swap = 10n ** 17n, fee = 10n ** 14n, gas = 15n * 10n ** 14n;
  const a = depositFor({ swapWei: swap, feeWei: fee, pct: 25, rand: () => 0.5 }), b = depositFor({ swapWei: swap, feeWei: fee, pct: 25, rand: () => 0.5, gasWei: gas });
  assert.ok(b.depositWei >= a.depositWei + gas - 10n ** 16n, 'the deposit grows by about the gas');
  assert.strictEqual(b.depositWei, swap + 2n * fee + gas + b.extraWei, 'the parts, with the gas, add up to the deposit');
  assert.ok(b.extraWei * 100n >= swap * 5n, 'the extra still keeps its floor');
});

// ── making a swap's TAC private (shield): only what the swap paid, and a wrap already sent is never sent twice ──
const { makeLater } = await import('../dapp/swap/later.js');
const TAC = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279', ACCT = '0x' + 'ac'.repeat(20), SCALE = 10n ** 10n, TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const SWAP_TX = '0x' + '5a'.repeat(32), WRAP_TX = '0x' + 'a7'.repeat(32);
// a node that knows the swap (paying the account `paid` TAC) and, once mined, the wrap (`wrapStatus`: null = not mined yet)
function chainWith({ paid, wrapStatus = '0x1' }) {
  globalThis.fetch = async (_url, init) => {
    const j = JSON.parse(init.body), one = (x) => {
      if (x.method !== 'eth_getTransactionReceipt') return { jsonrpc: '2.0', id: x.id, result: null };
      const h = x.params[0];
      if (h === SWAP_TX) return { jsonrpc: '2.0', id: x.id, result: { status: '0x1', logs: [{ address: TAC, topics: [TRANSFER, '0x' + '0'.repeat(64), '0x' + ACCT.slice(2).padStart(64, '0')], data: '0x' + paid.toString(16) }] } };
      if (h === WRAP_TX) return { jsonrpc: '2.0', id: x.id, result: wrapStatus ? { status: wrapStatus, logs: [] } : null };
      return { jsonrpc: '2.0', id: x.id, result: null };
    };
    return new Response(JSON.stringify(Array.isArray(j) ? j.map(one) : one(j)), { headers: { 'content-type': 'application/json' } });
  };
}
const WRAP_INDEX = 7, DEPOSIT_STATUS = '0x7da9874f';
// `deposit`: the pool's status for the wrap's deposit (1 pending, 2 settled, 0 not shown); `settleErr`: what the relay's settle fails with
function setup({ paid, held, wrapStatus, plan: over = {}, sendFails = false, deposit = 1, settleErr = null }) {
  chainWith({ paid, wrapStatus });
  const mem = new Map(), store = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)) };
  const M = { wraps: [], sends: [], settles: [], order: [], deposit, held };
  const t = { assetByTicker: { TAC: { assetId: '0x' + '7a'.repeat(32), unitScale: String(SCALE) } }, account: () => ({ address: ACCT }), cfg: { pool: '0xpool' },
    ethCall: async (to, data) => (data.startsWith(DEPOSIT_STATUS) ? '0x' + M.deposit.toString(16).padStart(64, '0') : '0x' + M.held.toString(16)),
    routerWrap: async ({ amountWei }) => { M.order.push('wrap'); M.wraps.push(BigInt(amountWei)); M.held -= BigInt(amountWei); return { txHash: WRAP_TX, index: WRAP_INDEX }; }, waitReceipt: async () => {},
    buildWrap: (a) => ({ ...a, depositId: '0x' + a.index.toString(16).padStart(64, 'd'), wrapOp: {} }),
    submitWrapSettle: async (a) => { M.order.push('settle'); M.settles.push(a); if (settleErr) throw new Error(settleErr); M.deposit = 2; } };
  const sendPrivate = async (o) => { M.order.push('send'); M.sends.push(o); if (sendFails) throw new Error('the relay is busy'); return { sent: { txHash: '0x' + 'ee'.repeat(32) } }; };
  const L = makeLater({ keyHex: async () => '11'.repeat(32), signer: { address: '0x' + '01'.repeat(20) }, ethCall: async () => '0x', ux: async () => t, sendPrivate, store, chain: { chainId: 1, rpc: ['http://127.0.0.1:9'], keeper: null, deployBlock: 0, confirmations: 0 } });
  const plan = { id: 'p', at: Date.now(), swapWei: '1', depositWei: '2', token: TAC, sym: 'TAC', dec: 18, to: ACCT, dest: { kind: 'tacit', pubHex: '02' + 'cd'.repeat(32), name: 'bob.wei' }, state: 'shielding', swapTx: SWAP_TX, tacBefore: '0', min: '1', ...over };
  return { L, M, plan };
}

test('the wrap takes what the swap paid the account, not other TAC that arrived there meanwhile', async () => {
  const paid = 123n * SCALE + 7n, { L, M, plan } = setup({ paid, held: paid + 999n * SCALE });
  const done = await L.shield(plan);
  assert.deepStrictEqual(M.wraps, [123n * SCALE], 'exactly the swap\'s TAC, rounded down to the pool\'s unit');
  assert.strictEqual(done.state, 'done');
  assert.strictEqual(M.sends[0].units, 123n, 'and that note is what is sent on');
});

test('a send-on that stopped after the wrap is pressed again: the wrap is not made twice, the note is sent', async () => {
  const paid = 50n * SCALE, s1 = setup({ paid, held: paid, sendFails: true });
  await assert.rejects(s1.L.shield(s1.plan), /relay is busy/);
  assert.strictEqual(s1.plan.state, 'held');
  assert.strictEqual(s1.plan.shieldTx, WRAP_TX, 'the wrap is kept on the plan');
  const s2 = setup({ paid, held: 0n, deposit: 2, plan: { ...s1.plan } });
  const done = await s2.L.shield(s2.plan);
  assert.strictEqual(s2.M.wraps.length, 0, 'no second wrap');
  assert.strictEqual(s2.M.settles.length, 0, 'and the deposit, settled the first time, is not settled again');
  assert.strictEqual(s2.M.sends[0].units, 50n);
  assert.strictEqual(done.state, 'done');
});

test('the wrap is settled once, and a swap sent on is sent only after it: a pending deposit is no note', async () => {
  const paid = 30n * SCALE, s = setup({ paid, held: paid });
  const done = await s.L.shield(s.plan);
  assert.deepStrictEqual(s.M.order, ['wrap', 'settle', 'send']);
  assert.strictEqual(s.M.settles.length, 1);
  assert.strictEqual(s.M.settles[0].depositTx, WRAP_TX, 'the relay is told which transaction made the deposit');
  assert.strictEqual(s.M.settles[0].built.index, WRAP_INDEX);
  assert.strictEqual(BigInt(s.M.settles[0].built.amountWei), 30n * SCALE, 'the deposit of the amount wrapped');
  assert.strictEqual(done.state, 'done');
  const me = setup({ paid, held: paid, plan: { dest: { kind: 'me' } } });
  assert.strictEqual((await me.L.shield(me.plan)).state, 'done');
  assert.deepStrictEqual(me.M.order, ['wrap', 'settle'], 'into the balance: settled, nothing sent on');
});

test('a press after a reload between the wrap being mined and settled settles it, and wraps nothing again', async () => {
  const paid = 12n * SCALE, kept = { shieldTx: WRAP_TX, shielded: String(paid), shieldIndex: WRAP_INDEX, state: 'held' };
  const s = setup({ paid, held: 0n, plan: kept });
  const done = await s.L.shield(s.plan);
  assert.deepStrictEqual(s.M.order, ['settle', 'send']);
  assert.strictEqual(s.M.settles[0].built.index, WRAP_INDEX);
  assert.strictEqual(done.state, 'done');
  const settled = setup({ paid, held: 0n, deposit: 2, plan: kept });
  await settled.L.shield(settled.plan);
  assert.deepStrictEqual(settled.M.order, ['send'], 'a deposit the relay already settled is not settled again');
});

test('a settle that stops leaves the wrap on the plan: the next press settles it, with no second wrap', async () => {
  const paid = 8n * SCALE, a = setup({ paid, held: paid, settleErr: 'settle timed out (box offline or backlogged)' });
  await assert.rejects(a.L.shield(a.plan), /settle timed out/);
  assert.deepStrictEqual([a.plan.state, a.plan.shieldTx, a.plan.shieldIndex], ['held', WRAP_TX, WRAP_INDEX]);
  assert.strictEqual(a.M.sends.length, 0, 'nothing is sent on from a deposit that is no note yet');
  const b = setup({ paid, held: 0n, plan: { ...a.plan } });
  assert.strictEqual((await b.L.shield(b.plan)).state, 'done');
  assert.deepStrictEqual(b.M.order, ['settle', 'send']);
});

test('a deposit the pool does not show yet is not settled or sent on: the press says so, and keeps the wrap', async () => {
  const paid = 8n * SCALE, s = setup({ paid, held: 0n, deposit: 0, plan: { shieldTx: WRAP_TX, shielded: String(paid), shieldIndex: WRAP_INDEX, state: 'held' } });
  await assert.rejects(s.L.shield(s.plan), /does not show the deposit yet/);
  assert.deepStrictEqual(s.M.order, []);
  assert.strictEqual(s.plan.shieldTx, WRAP_TX);
});

test('a wrap not mined yet is waited for, never sent again; one that reverted is made again', async () => {
  const paid = 9n * SCALE, base = { shieldTx: WRAP_TX, shielded: String(paid), state: 'held' };
  const a = setup({ paid, held: paid, wrapStatus: null, plan: base });
  await assert.rejects(a.L.shield(a.plan), /still being mined/);
  assert.strictEqual(a.M.wraps.length, 0);
  const b = setup({ paid, held: paid, wrapStatus: '0x0', plan: base });
  const done = await b.L.shield(b.plan);
  assert.deepStrictEqual(b.M.wraps, [paid], 'reverted: wrapped again');
  assert.strictEqual(done.state, 'done');
});

test('a swap that went out while the tab was closed (no hash on the plan) is made private from what it paid, not from all the TAC the account holds', async () => {
  const paid = 40n * SCALE, older = 500n * SCALE;
  // the plan was marked as sending with the TAC the account held before it and the floor, and a later check found the balance down: shielding, with no swap hash
  const s = setup({ paid, held: older + paid, plan: { swapTx: undefined, swapDoneAt: Date.now(), tacBefore: String(older), min: String(paid - SCALE), dest: { kind: 'me' } } });
  const done = await s.L.shield(s.plan);
  assert.deepStrictEqual(s.M.wraps, [paid], 'only what the swap paid: not the 500 held before');
  assert.strictEqual(done.state, 'done');
  const none = setup({ paid, held: paid, plan: { swapTx: undefined, swapDoneAt: undefined, dest: { kind: 'me' } } });
  await assert.rejects(none.L.shield(none.plan), /not been made yet/);
  assert.strictEqual(none.M.wraps.length, 0, 'a swap not made is not shielded');
});

// ── a swap out of what a pool already holds (adopt): refused before anything is read or kept when it cannot go ──
const { heldSwapMax } = await import('../dapp/swap/later.js');
test('the most a pool balance can swap leaves the relay’s fee twice, and nothing when the balance is no more than that', () => {
  assert.strictEqual(heldSwapMax(1000n, 100n), 800n);
  assert.strictEqual(heldSwapMax(200n, 100n), 0n);
  assert.strictEqual(heldSwapMax('1000', '100'), 800n, 'strings read as amounts');
});

test('a held swap with no amount, no address or a pool not open is refused, and no plan is kept', async () => {
  const mem = new Map(), store = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)) };
  const L = makeLater({ keyHex: async () => { throw new Error('the key must not be opened'); }, signer: {}, ethCall: async () => '0x', store, chain: { chainId: 1, rpc: ['http://127.0.0.1:1'] } });
  const base = { swapWei: 5n, token: TAC, sym: 'TAC', dec: 18, to: ACCT, feeWei: 1n };
  await assert.rejects(L.adopt({ ...base, swapWei: 0n }), /enter an amount/);
  await assert.rejects(L.adopt({ ...base, to: 'bob.eth' }), /address/);
  await assert.rejects(L.adopt({ ...base, hop: { state: { pool: true, router: false } }, pay: { sym: 'USDC', dec: 6 } }), /USDC pool is not open/);
  assert.strictEqual(L.plans().length, 0, 'nothing was kept');
});

// ── a deposit proved ahead of the press: proofs run one at a time, and of the deposits asked for the latest is the one proved ──
const { oneAtATime } = await import('../dapp/swap/later.js');
test('oneAtATime runs one call at a time in the order asked, and a failure does not stop the next', async () => {
  let running = 0, peak = 0;
  const order = [], f = oneAtATime(async (x) => { running++; peak = Math.max(peak, running); await new Promise((r) => setTimeout(r, 10)); order.push(x); running--; if (x === 'bad') throw new Error('stopped'); return x; });
  const done = await Promise.allSettled([f('a'), f('bad'), f('c')]);
  assert.strictEqual(peak, 1);
  assert.deepStrictEqual(order, ['a', 'bad', 'c']);
  assert.strictEqual(done[1].status, 'rejected');
  assert.strictEqual(done[2].value, 'c');
});

function aheadLater(walletOf) {
  const mem = new Map(), store = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)) };
  return makeLater({ keyHex: async () => '11'.repeat(32), signer: {}, ethCall: async () => '0x', store, walletOf, chain: { chainId: 1, rpc: ['http://127.0.0.1:1'] } });
}
test('ahead proves the latest deposit asked for on the pool it goes into, and one run serves every ask meanwhile', async () => {
  let open; const gate = new Promise((r) => { open = r; });
  const proved = [], L = aheadLater(async (hop) => { await gate; return { prepareDeposit: async (a) => { proved.push([hop?.id ?? null, a]); } }; });
  const first = L.ahead({ depositWei: 1n });
  L.ahead({ depositWei: 2n });
  const last = L.ahead({ depositWei: 3n, hop: { id: 'usdc' } });
  assert.strictEqual(first, last, 'one run');
  open();
  await last;
  assert.deepStrictEqual(proved, [['usdc', 3n]], 'only the latest, on its pool');
  await L.ahead({ depositWei: '40' });
  assert.deepStrictEqual(proved[1], [null, 40n], 'a new ask after the run ended starts another, and an amount may be a string');
});

test('ahead: a wallet that cannot be opened ends the run with that error, and the next ask tries again', async () => {
  let n = 0;
  const closed = Object.assign(new Error('Cancelled.'), { unlockCancelled: true }), proved = [];
  const L = aheadLater(async () => { if (!n++) throw closed; return { prepareDeposit: async (a) => { proved.push(a); } }; });
  await assert.rejects(L.ahead({ depositWei: 5n }), (e) => e === closed);
  await L.ahead({ depositWei: 6n });
  assert.deepStrictEqual(proved, [6n]);
});

test('ahead: a figure that fails does not stop a newer one asked for meanwhile', async () => {
  let open; const gate = new Promise((r) => { open = r; });
  const proved = [], L = aheadLater(async () => ({ prepareDeposit: async (a) => { if (a === 1n) { await gate; throw new Error('Proving stopped on this device'); } proved.push(a); } }));
  const run = L.ahead({ depositWei: 1n });
  await new Promise((r) => setTimeout(r, 20));
  L.ahead({ depositWei: 2n });
  open();
  await run;
  assert.deepStrictEqual(proved, [2n]);
});

test('ahead: a failure with nothing newer asked is the run\'s, and a key that could not be opened ends it even with a newer figure waiting', async () => {
  const L1 = aheadLater(async () => ({ prepareDeposit: async () => { throw new Error('Proving stopped on this device'); } }));
  await assert.rejects(L1.ahead({ depositWei: 1n }), /Proving stopped/);
  let open; const gate = new Promise((r) => { open = r; });
  const closed = Object.assign(new Error('Cancelled.'), { unlockCancelled: true }), proved = [];
  let n = 0;
  const L2 = aheadLater(async () => { if (!n++) { await gate; throw closed; } return { prepareDeposit: async (a) => { proved.push(a); } }; });
  const run = L2.ahead({ depositWei: 1n });
  L2.ahead({ depositWei: 2n });
  open();
  await assert.rejects(run, (e) => e === closed);
  assert.deepStrictEqual(proved, [], 'the sheet is not shown a second time for the newer figure');
  await L2.ahead({ depositWei: 3n });
  assert.deepStrictEqual(proved, [3n]);
});

// ── a swap or a send-back whose first hash is not the one that landed: a speed-up in the wallet, or a gas bump by the relay, sent another transaction in its place ──
// The router's log names the transaction that ran a swap's escrowed call, the wallet's trace says what became of a send-back's transaction; neither needs the first hash.
const DEAD = '0x' + 'dd'.repeat(32), MINED = '0x' + 'a1'.repeat(32), CANCEL = '0x' + 'ca'.repeat(32), BOX = '0x' + '0b'.repeat(20), REFUND = '0x' + '0e'.repeat(20);
function node(over = {}) {                                  // every read answers with nothing (a receipt not found, a zero balance); `over` answers a method of its own
  globalThis.fetch = async (_url, init) => {
    const one = (x) => { const o = over[x.method]; return o ? { jsonrpc: '2.0', id: x.id, ...(o(x.params) instanceof Error ? { error: { code: -32000, message: o(x.params).message } } : { result: o(x.params) }) } : { jsonrpc: '2.0', id: x.id, result: x.method === 'eth_getBalance' ? '0x0' : x.method === 'eth_estimateGas' ? '0x61a80' : null }; };
    const j = JSON.parse(init.body);
    return new Response(JSON.stringify(Array.isArray(j) ? j.map(one) : one(j)), { headers: { 'content-type': 'application/json' } });
  };
}
function later({ signer = {}, walletOf = null, knows = null, callRan = null, plans = [] } = {}) {
  const mem = new Map([['tacit-swap-later-v1', JSON.stringify(plans)]]), store = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)) };
  return makeLater({ keyHex: async () => '11'.repeat(32), signer, ethCall: async () => '0x', store, walletOf, knows, callRan, prove: async () => ({}), chain: { chainId: 1, rpc: ['http://127.0.0.1:9'], keeper: null } });
}
const fakePool = (hash) => ({ sync: async () => ({ balance: 10n ** 18n, block: 123, leaves: 0 }), notes: () => [], refundBox: async () => REFUND, withdrawAndCall: async () => hash });
const swapPlan = (o = {}) => ({ id: 'sw', at: Date.now(), state: 'waiting', swapWei: '1000', depositWei: '2000', token: '0x' + '70'.repeat(20), sym: 'USDC', dec: 6, to: ACCT, dest: { kind: 'address' }, gasWei: '0', depositedAt: Date.now(), ...o });
const shownFor = () => ({ min: 1n, out: 1n, name: 'a route', at: Date.now(), callData: '0x01', deadline: BigInt(Math.floor(Date.now() / 1000) + 3600), standData: '0x02' });

test('a swap whose first hash never mined is the swap the router\'s log says ran, and the plan keeps that transaction', async () => {
  node();
  const L = later({ walletOf: () => fakePool(DEAD), knows: () => false, callRan: () => ({ tx: MINED }), plans: [swapPlan()] });
  await L.boxHolds({ boxed: true, box: BOX, boxIntent: {} });                                 // (opens the page's node, as the first press does)
  const plan = await L.swapOut(swapPlan(), { shown: shownFor(), via: 'self' });
  assert.strictEqual(plan.swapTx, MINED, 'the transaction that ran the call, not the one the pool wallet was given');
  assert.strictEqual(plan.state, 'done');
});
test('a swap that no log shows ran, and whose hash is unknown, is still said to be unsure: nothing is claimed that was not seen', async () => {
  node();
  const L = later({ walletOf: () => fakePool(DEAD), knows: () => false, callRan: () => null, plans: [swapPlan()] });
  await L.boxHolds({ boxed: true, box: BOX, boxIntent: {} });
  await assert.rejects(L.swapOut(swapPlan(), { shown: shownFor(), via: 'self' }), /sent but is not in a block yet; it may still have sent/);
  assert.strictEqual(L.plans().find((p) => p.id === 'sw').state, 'unsure');
});
test('a later check takes the router\'s log as the swap\'s transaction, over a hash the plan was given that never mined', async () => {
  node();
  const plan = swapPlan({ swapTx: DEAD, escrow: '0x' + 'e5'.repeat(20), state: 'unsure', swapAt: Date.now() - 60e3, balBefore: String(10n ** 18n), swapBlock: 100 });
  const L = later({ walletOf: () => fakePool(DEAD), callRan: () => ({ tx: MINED }), plans: [plan] });
  const done = await L.check(plan);
  assert.strictEqual(done.swapTx, MINED); assert.strictEqual(done.state, 'done');
  const none = swapPlan({ swapTx: DEAD, escrow: '0x' + 'e5'.repeat(20), state: 'unsure', swapAt: Date.now() - 60e3, balBefore: String(10n ** 18n), swapBlock: 100 });
  const L2 = later({ walletOf: () => fakePool(DEAD), callRan: () => null, plans: [none] });
  assert.strictEqual((await L2.check(none)).swapTx, DEAD, 'a call no log shows ran leaves the plan\'s transaction as it was');
});

const boxPlan = (o = {}) => ({ id: 'bx', at: Date.now(), state: 'stopped', boxed: true, box: BOX, boxIntent: { amount: '1', outLeaf0: '1', outLeaf1: '1', memo0Hash: '0x' + '00'.repeat(32), memo1Hash: '0x' + '00'.repeat(32), refund: REFUND, deadline: '1', nonce: '1' }, reclaimTx: DEAD, reclaimAt: Date.now() - 5 * 60e3, reclaimWei: '1000', ...o });
test('a send-back a speed-up landed is a send-back that is done, under the hash that landed', async () => {
  node();
  const seen = [], L = later({ signer: { trace: async (h) => { seen.push(h); return { landed: { status: '0x1', transactionHash: MINED } }; } }, plans: [boxPlan()] });
  const r = await L.reclaimBox(boxPlan());
  assert.deepStrictEqual(seen, [DEAD]); assert.strictEqual(r.hash, MINED); assert.strictEqual(r.again, true);
  const kept = L.plans().find((p) => p.id === 'bx'); assert.strictEqual(kept.reclaimTx, MINED); assert.ok(kept.reclaimedAt, 'and the plan says it was sent back');
});
test('a send-back a cancel took the place of never ran: it is let go at once, not waited on for half an hour', async () => {
  node();
  const L = later({ signer: { trace: async () => ({ replaced: CANCEL }) }, plans: [boxPlan()] });
  await assert.rejects(L.reclaimBox(boxPlan()), (e) => !/still being mined/.test(e.message), 'it went on to the box checks rather than saying it is still being mined');
  assert.strictEqual(L.plans().find((p) => p.id === 'bx').reclaimTx, null, 'and the plan no longer holds the cancelled transaction');
});
test('a send-back still on its way, or one nothing is known of, is waited on as before; a wallet with no trace the same', async () => {
  for (const signer of [{ trace: async () => ({ pending: true }) }, { trace: async () => ({ unknown: true }) }, {}, { trace: async () => { throw new Error('unreadable'); } }]) {
    node();
    const L = later({ signer, plans: [boxPlan()] });
    await assert.rejects(L.reclaimBox(boxPlan()), /The send-back is still being mined\. Check again in a few minutes; nothing more was sent\./);
    assert.strictEqual(L.plans().find((p) => p.id === 'bx').reclaimTx, DEAD);
  }
});
test('a box record\'s send-back follows a speed-up and a cancel the same way', async () => {
  const rec = { box: BOX, router: '0x' + 'f0'.repeat(20), token: '0x' + '0'.repeat(40), intent: boxPlan().boxIntent, reclaimTx: DEAD, reclaimAt: Date.now() - 60e3, reclaimHeld: '1000' };
  node();
  const done = await later({ signer: { trace: async () => ({ landed: { status: '0x1', transactionHash: MINED } }) } }).reclaimIntoBox(rec);
  assert.deepStrictEqual([done.hash, done.again], [MINED, true]);
  await assert.rejects(later({ signer: { trace: async () => ({ replaced: CANCEL }) } }).reclaimIntoBox(rec), (e) => !/still being mined/.test(e.message));
  await assert.rejects(later({ signer: { trace: async () => ({ unknown: true }) } }).reclaimIntoBox(rec), /still being mined/);
});

// the send itself, from the wallet: the plan keeps the hash that landed, and a cancel clears it
const sendBack = (receipt) => {
  const sent = [], signer = { address: '0x' + '01'.repeat(20), ready: async () => {}, send: async (tx) => { sent.push(tx); return DEAD; }, receipt };
  node({ eth_call: (p) => (p[0]?.data?.startsWith('0x') && sent.length === 0 ? '0x' + '00'.repeat(12) + '0b'.repeat(20) : '0x'), eth_getBalance: () => '0x3e8' });
  return { sent, L: later({ signer, plans: [boxPlan({ reclaimTx: null, reclaimAt: null })] }) };
};
test('a send-back a speed-up landed: the plan and the answer hold the hash that landed', async () => {
  const { L, sent } = sendBack(async (h) => ({ status: '0x1', transactionHash: MINED }));
  const plan = boxPlan({ reclaimTx: null, reclaimAt: null, boxIntent: { ...boxPlan().boxIntent, deadline: '1' } });
  const r = await L.reclaimBox(plan);
  assert.strictEqual(sent.length, 1); assert.strictEqual(r.hash, MINED);
  const kept = L.plans().find((p) => p.id === 'bx'); assert.strictEqual(kept.reclaimTx, MINED); assert.ok(kept.reclaimedAt);
});
test('a send-back a cancel took the place of is not kept as sent: the plan can send it again', async () => {
  const { L } = sendBack(async () => { throw Object.assign(new Error('It was replaced in your wallet, by a cancel or another transaction, before it was mined.'), { replaced: true, hash: CANCEL }); });
  await assert.rejects(L.reclaimBox(boxPlan({ reclaimTx: null, reclaimAt: null })), /replaced in your wallet/);
  const kept = L.plans().find((p) => p.id === 'bx'); assert.strictEqual(kept.reclaimTx, null); assert.strictEqual(kept.reclaimedAt, undefined);
});
