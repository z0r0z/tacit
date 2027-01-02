// A collection's vault on the shop: its arithmetic and its calls (dapp/shop/vault-core.js), against what the live contracts answered, took and changed on a fork of mainnet, recorded in
// tests/fixtures/shop-vault-2026-12-29.json (what each part of that file is, is said where it is read below).   node --test tests/shop-vault-core.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keccak_256 } from '@noble/hashes/sha3';
import * as V from '../dapp/shop/vault-core.js';
import { routeOf, hashOf, VAULT_KINDS } from '../dapp/shop/book-core.js';

const E = V.E18, ME = '0x' + 'a1'.repeat(20), X = '0x' + 'b2'.repeat(20);
const live = JSON.parse(readFileSync(new URL('./fixtures/shop-vault-2026-12-29.json', import.meta.url), 'utf8'), (k, v) => (typeof v === 'string' && /^-?\d+$/.test(v) ? BigInt(v) : v));
const words = (data) => (data.slice(10).match(/.{64}/g) || []).map((x) => BigInt('0x' + x)), listAt = (w, i) => { const at = Number(w[i] / 32n); return w.slice(at + 1, at + 1 + Number(w[at])); };
const start = live.done.find((d) => d.what === 'take one with ETH').S, rich = { address: ME, shares: 50n * E, tac: 90000n * E, eth: 50n * E, lp: 0n, allow: {}, nfts: {} }, o = { slip: 10, deadline: 7n };

test('each call starts with the selector of the function it is for', () => {
  const sel = (s) => '0x' + Buffer.from(keccak_256(s)).toString('hex').slice(0, 8), z = V.ETH, one = [1n];
  for (const [sig, data] of [
    ['deposit(uint256[],address)', V.depositData(one, z)], ['withdraw(uint256[],address)', V.withdrawData(one, z)],
    ['seed(address,bytes32,uint256[],address,uint256,uint256,address,uint256)', V.seedData({ nft: z, ids: one, amount: 1n, to: z, deadline: 1n })],
    ['add(address,address,address,uint256,uint256[],uint256,uint256,uint256,address,uint256)', V.addData({ nft: z, pool: z, minLP: 1n, to: z, deadline: 1n })],
    ['buy(address,address,address,uint256,uint256,uint256,uint256[],uint256,address,uint256)', V.buyData({ nft: z, pool: z, minShares: 1n, to: z, deadline: 1n })],
    ['remove(address,address,uint256,uint8,uint256[],uint256,uint256,address,uint256)', V.removeData({ nft: z, pool: z, lp: 1n, to: z, deadline: 1n })],
    ['swapExactIn(address,uint256,uint256,address)', V.swapData(z, 1n, 1n, z)], ['approve(address,uint256)', V.approveData(z, 1n)], ['setApprovalForAll(address,bool)', V.approveAllData(z)],
    ['balanceOf(address)', V.balanceData(z)], ['allowance(address,address)', V.allowanceData(z, z)], ['isApprovedForAll(address,address)', V.allowedAllData(z, z)], ['getEthBalance(address)', V.ethBalanceData(z)],
    ['ownerOf(uint256)', V.ownerData(1n)], ['routeOf(address)', V.routeData(z)], ['tape(uint256,uint256)', V.tapeData(300)], ['poolsForPairSlice(address,address,uint256,uint256)', V.pairData(z, z)],
    ...['reserve0()', 'reserve1()', 'totalSupply()', 'fee()', 'sqrtPLow()', 'sqrtPHigh()', 'hook()', 'creatorFeeBps()'].map((s, i) => [s, V.poolCalls(z)[i].data]), ...['totalSupply()', 'held()'].map((s, i) => [s, V.vaultCalls(z)[i].data]),
  ]) assert.equal(data.slice(0, 10), sel(sig), sig);
  assert.equal(V.refusal(sel('Slippage()')), 'The price moved past what you allowed.'); assert.equal(V.refusal(sel('InsufficientOutput()') + '0'.repeat(64)), 'The price moved past what you allowed.');
  assert.equal(V.refusal(sel('Expired()')), 'It waited too long. Try again.'); assert.equal(V.refusal(sel('PriceOutOfRange()')), 'That is more than the pool can fill.'); assert.equal(V.refusal('0x'), null); assert.equal(V.refusal(null), null);
});

// quotes: a pool as it stood, an amount in, and what the pool said comes out. costs: a vault as it stood, and its own figures for taking `n` out and for putting `n` in.
test('what the pools and the vault answer, to the last unit', () => {
  assert.ok(live.quotes.length >= 36 && live.costs.length >= 12);
  for (const { pool, zeroIn, amount, out } of live.quotes) {
    assert.equal(V.swap(pool, zeroIn, amount)?.out ?? 0n, out);
    const least = V.amountFor(pool, zeroIn, out); assert.ok(least <= amount && V.swap(pool, zeroIn, least).out >= out && (V.swap(pool, zeroIn, least - 1n)?.out ?? 0n) < out, 'the least that buys it');
  }
  for (const { vault, n, out, in: put } of live.costs) { assert.equal(V.costOf(vault, Number(n)), out); assert.equal(V.sharesFor(vault, Number(n)), put); }
});

// (what the live vault answered at block 26732723, with two inside: previewWithdraw(1) = 1.008 to take one out, 0.0096 of it the protocol's)
test('the TAC buyback is due once its part of the fees pays for a whole one', () => {
  const v = { supply: 1920000000000000000n, held: 2n }; assert.equal(V.costOf(v, 1), 1008000000000000000n); assert.equal(V.toSell(v), 1008000000000000000n - 9600000000000000n);
  assert.equal(V.toSell({ supply: 100n * E, held: 100n }), (104n * E) / 100n); assert.equal(V.toSell({ supply: E, held: 1n }), null, 'the last one never leaves');
});

test('a list of words is read as it is, and one that is cut short or is no list gives nothing that was not there', () => {
  const w = (x) => BigInt(x).toString(16).padStart(64, '0'); assert.deepEqual(V.wordsIn('0x' + w(32) + w(3) + w(7) + w(0) + w(9)), [7n, 0n, 9n]); assert.deepEqual(V.wordsIn('0x' + w(32) + w(3) + w(7)), [7n]);
  assert.deepEqual(V.wordsIn('0x' + w(32) + w(0)), []); assert.deepEqual(V.wordsIn('0x'), []); assert.deepEqual(V.wordsIn(null), []); assert.deepEqual(V.wordsIn('0x' + w(32) + w(1001) + w(1)), []); assert.deepEqual(words(V.tapeData(14400)), [14400n, 256n]);
});

// done: one of each thing the page does. `S` and `me`: what was read before; `args`: what was asked; `sent`: the calls the contracts took; `got`: how the wallet and the vault changed.
test('each plan is the calls the contracts took, and comes to what they did', () => {
  assert.deepEqual([...new Set(live.done.map((d) => d.plan))].sort(), ['planAdd', 'planBuyShares', 'planOpen', 'planPut', 'planRemove', 'planSellShares', 'planTake']);
  for (const { what, plan, S, me, args, sent, got } of live.done) {
    const a = { ...args, slip: Number(args.slip), ...(args.side === undefined ? {} : { side: Number(args.side) }) }, n = BigInt(a.ids?.length || 0), p = V[plan](S, me, a);
    assert.equal(p.error, undefined, what); assert.deepEqual(p.calls.map((c) => ({ to: c.to, data: c.data, value: c.value || 0n })), sent, what);
    const want = {
      planOpen: () => ({ eth: 0n, held: n }), planTake: () => ({ shares: p.over - p.use, tac: -p.tac, eth: -p.eth, lp: 0n, held: -n }),
      planBuyShares: () => ({ shares: p.got, tac: a.pay === 'tac' ? -a.amount : 0n, eth: a.pay === 'eth' ? -a.amount : 0n, lp: 0n, held: 0n }), planPut: () => ({ shares: a.sell ? 0n : p.shares, tac: p.tac, eth: 0n, lp: 0n, held: n }),
      planSellShares: () => ({ shares: -a.amount, tac: p.tac, eth: 0n, lp: 0n, held: 0n }), planAdd: () => ({ shares: p.back.shares - (a.shares || 0n), tac: p.back.tac - (a.tac || 0n), eth: -(a.eth || 0n), lp: p.lp, held: n }),
      planRemove: () => ({ shares: p.shares, tac: p.tac, eth: 0n, lp: -a.lp, held: -n }),
    }[plan]();
    for (const [k, v] of Object.entries(want)) assert.equal(got[k], v, `${what}: ${k}`);
    if (plan === 'planOpen') assert.ok(got.lp > 0n && got.shares < 10n ** 6n && got.tac + p.tac < 10n ** 6n, 'all of it went in, but for the dust of the first division');
  }
});

test('every trade carries a floor, and the one that is to be trusted: the quote less what was allowed', () => {
  const take = V.planTake(start, rich, { ids: [5n, 9n], pay: 'eth', own: false, ...o }), w = words(take.calls.at(-1).data);
  assert.equal(take.calls.length, 1); assert.deepEqual(listAt(w, 6), [5n, 9n]); assert.equal(w[7], take.need, 'the shares the NFTs cost, all of them'); assert.equal(w[3], V.tacFor(start.pool, take.need), 'TAC enough to buy them'); assert.equal(w[9], 7n);
  const sell = V.planPut(start, rich, { ids: [1n], sell: true, ...o }).calls.at(-1), quote = V.sellShares(start.pool, E).out; assert.equal(words(sell.data)[2], (quote * 990n) / 1000n); assert.ok(V.same(sell.to, start.pool.address));
  for (const [pay, minQuote] of [['tac', 0n], ['eth', (V.tacForEth(start.te, E) * 995n) / 1000n]]) { const p = V.planBuyShares(start, rich, { amount: E, pay, slip: 5, deadline: 7n }), b = words(p.calls.at(-1).data); assert.equal(b[3], minQuote); assert.equal(b[7], (p.got * 995n) / 1000n); assert.equal(p.least, b[7]); }
  const add = V.planAdd(start, rich, { ids: [3n], eth: E, ...o }), d = words(add.calls.at(-1).data); assert.deepEqual(listAt(d, 4), [3n]); assert.equal(d[7], (add.lp * 990n) / 1000n); assert.equal(d[3], (V.tacForEth(start.te, E) * 990n) / 1000n);
  const S = live.done.find((x) => x.plan === 'planRemove').S, me = { ...rich, lp: S.pool.supply / 3n };
  for (const side of [0, 1, 2]) { const q = V.quoteRemove(S.pool, me.lp, side), r = words(V.planRemove(S, me, { lp: me.lp, side, ...o }).calls.at(-1).data); assert.equal(r[3], BigInt(side)); assert.equal(r[5], side === 2 ? 0n : (q.shares * 990n) / 1000n); assert.equal(r[6], side === 1 ? 0n : (q.tac * 990n) / 1000n); }
});

test('what is sent never asks for more, nor settles for less, than what was on the screen', () => {
  const moved = 'The price has moved. Look at it again.', at = (tac) => ({ ...start, pool: tac > 0n ? V.buyShares(start.pool, tac).next : V.sellShares(start.pool, -tac).next }), up = at(20n * E), high = at(900n * E), low = at(-E), end = (p) => words(p.calls.at(-1).data);
  for (const pay of ['eth', 'tac']) {
    const a = { ids: [5n], pay, own: false, ...o }, seen = V.planTake(start, rich, a), now = V.planTake(up, rich, { ...a, seen }), then = V.planTake(low, rich, { ...a, seen });
    assert.ok(V.planTake(up, rich, a)[pay] > seen[pay], 'it costs more by now'); assert.equal(now[pay], seen[pay], 'and what was shown is what is paid'); assert.ok(now.over < seen.over && now.over >= 0n); assert.ok(then[pay] < seen[pay], 'less when it costs less');
    assert.equal(V.planTake(high, rich, { ...a, seen }).error, moved); assert.equal(V.planTake(start, rich, { ...a, seen: { ...seen, eth: 0n, tac: 0n } }).error, moved, 'nothing was to be paid, and now something is');
    const b = { amount: pay === 'eth' ? E / 2n : 500n * E, pay, ...o }, saw = V.planBuyShares(start, rich, b); assert.equal(end(V.planBuyShares(up, rich, { ...b, seen: saw }))[7], saw.least); assert.ok(end(V.planBuyShares(low, rich, { ...b, seen: saw }))[7] > saw.least); assert.equal(V.planBuyShares(high, rich, { ...b, seen: saw }).error, moved);
  }
  const s = { ids: [5n], sell: true, ...o }, sold = V.planPut(start, rich, s), dip = at(-E / 5n), dive = at(-9n * E); assert.equal(end(V.planPut(dip, rich, { ...s, seen: sold }))[2], sold.least); assert.ok(end(V.planPut(up, rich, { ...s, seen: sold }))[2] > sold.least); assert.equal(V.planPut(dive, rich, { ...s, seen: sold }).error, moved);
  const q = { tac: 400n * E, ...o }, add = V.planAdd(start, rich, q); assert.equal(end(V.planAdd(dip, rich, { ...q, seen: { ...add, least: add.lp } }))[7] >= add.lp, true); assert.equal(V.planAdd(high, rich, { ids: [1n], ...o, seen: V.planAdd(start, rich, { ids: [1n], ...o }) }).calls.length > 0, true); assert.equal(V.planAdd(high, rich, { ...q, seen: add }).error, moved);
  const S = live.done.find((x) => x.plan === 'planRemove').S, me = { ...rich, lp: S.pool.supply / 9n }, r = { lp: me.lp, side: 0, ...o }, out = V.planRemove(S, me, r), T = { ...S, pool: V.buyShares(S.pool, 5n * E).next }; assert.deepEqual(end(V.planRemove(T, me, { ...r, seen: out })).slice(5, 7), [out.least.shares, V.less(V.quoteRemove(T.pool, me.lp).tac, 10)]);
  assert.equal(V.planRemove({ ...S, pool: V.buyShares(S.pool, 900n * E).next }, me, { ...r, seen: out }).error, moved); assert.ok(V.planRemove(S, me, { ...r, seen: { error: 'x' } }).calls, 'a plan that was only words holds it to nothing');
});

test('a permission is asked for once, for the amount, and only when it is missing', () => {
  const me = { ...rich, shares: E / 2n }, steps = (p) => p.calls.filter((c) => c.step).map((c) => c.what);
  assert.deepEqual(steps(V.planTake(start, me, { ids: [1n], pay: 'tac', ...o })).length, 2, 'its own token, and TAC for the rest'); assert.equal(steps(V.planTake(start, { ...me, allow: { sharesSeeder: E, tacSeeder: 10n ** 30n } }, { ids: [1n], pay: 'tac', ...o })).length, 0);
  assert.equal(steps(V.planPut(start, me, { ids: [1n], ...o })).length, 1); assert.equal(steps(V.planPut(start, { ...me, nfts: { vault: true } }, { ids: [1n], ...o })).length, 0);
  assert.equal(steps(V.planPut(start, { ...me, nfts: { vault: true } }, { ids: [1n], sell: true, ...o })).length, 1); assert.equal(steps(V.planPut(start, { ...me, nfts: { vault: true }, allow: { sharesPool: E } }, { ids: [1n], sell: true, ...o })).length, 0);
  const tac = V.planBuyShares(start, me, { amount: 3n * E, pay: 'tac', ...o }).calls[0]; assert.ok(V.same(tac.to, V.TAC)); assert.deepEqual(words(tac.data), [BigInt(V.SEEDER), 3n * E], 'the amount, not everything');
});

test('what cannot be done is said, and nothing is sent for it', () => {
  const none = { ...start, pool: null }, err = (p) => { assert.equal(p.calls, undefined); return p.error; };
  assert.equal(err(V.planTake(start, rich, { ids: [], ...o })), 'Pick a nun.'); assert.equal(err(V.planPut(start, rich, { ids: [], ...o })), 'Pick a nun of yours.');
  assert.equal(err(V.planTake({ ...start, vault: { ...start.vault, supply: 2n * E, held: 2n } }, rich, { ids: [1n, 2n], ...o })), 'One nun always stays in the vault.'); assert.match(err(V.planTake(start, rich, { ids: Array(101).fill(1n), ...o })), /^Take up to 100/);
  assert.equal(err(V.planTake(none, { ...rich, shares: E }, { ids: [1n], ...o })), 'You need 1.05 vHABIT for that, and there is no pool to buy it in yet.'); assert.equal(V.planTake(none, { ...rich, shares: 2n * E }, { ids: [1n], ...o }).calls.length, 1, 'with enough of its own it needs no pool');
  assert.equal(err(V.planTake({ ...start, pool: { ...start.pool, r0: E } }, { ...rich, shares: 0n }, { ids: [1n], pay: 'tac', ...o })), 'The pool holds 1 vHABIT, and this takes 1.05.'); assert.match(err(V.planSellShares(start, { ...rich, shares: E }, { amount: 2n * E, ...o })), /^You hold 1 vHABIT/);
  assert.match(err(V.planBuyShares(start, rich, { amount: 1n, pay: 'eth', ...o })), /too small/); assert.equal(err(V.planBuyShares(start, rich, { amount: 0n, ...o })), 'Name an amount.'); assert.equal(err(V.planSellShares(none, rich, { amount: E, ...o })), 'There is no pool to sell in yet.');
  assert.match(err(V.planAdd(start, rich, { tac: 10n ** 24n, ...o })), /^You hold 90,000 TAC/); assert.match(err(V.planAdd(start, rich, o)), /^Add nuns, vHABIT, TAC or ETH/); assert.equal(err(V.planAdd(none, rich, { tac: E, ...o })), 'There is no pool yet.');
  const S = live.done.find((x) => x.plan === 'planRemove').S, lp = S.pool.supply / 20n, q = V.quoteRemove(S.pool, lp, 1); assert.equal(err(V.planRemove(S, { ...rich, lp: lp - 1n }, { lp, ...o })), 'Name how much to take out.');
  const many = V.coveredBy(S.vault, V.less(q.shares, 10)) + 1; assert.match(err(V.planRemove(S, { ...rich, lp }, { lp, side: 1, ids: Array(many).fill(1n), ...o })), new RegExp(`enough for ${many - 1} nuns`));
  assert.equal(V.planRemove(S, { ...rich, lp }, { lp, side: 1, ids: Array(many - 1).fill(1n), ...o }).error, undefined);
});

test('opening the pool: the price asked is the price it opens at, and one too small to trade in is not opened', () => {
  const S = { ...start, pool: null, vault: { ...start.vault, supply: 0n, held: 0n } }, open = (n, price, me = rich) => V.planOpen(S, me, { ids: Array.from({ length: n }, (_, i) => BigInt(i + 1)), price, ...o });
  const p = open(12, (965n * E) / 10n); assert.equal(p.shares, 12n * E); assert.equal(p.tac, 1158n * E); const w = words(p.calls.at(-1).data); assert.equal(listAt(w, 2).length, 12); assert.deepEqual([w[4], w[5]], [1158n * E, V.POOL_FEE]);
  assert.equal(open(3, 100n * E).error, 'At that price a pool needs 4 nuns to be worth trading in.'); assert.equal(open(4, 100n * E).error, undefined); assert.equal(open(100, 10n ** 14n).error, 'At that price the pool would be too small to trade in.');
  assert.equal(open(12, 0n).error, 'Name the price of one nun in TAC.'); assert.equal(open(0, E).error, 'Pick the nuns to deposit.'); assert.match(open(12, (965n * E) / 10n, { ...rich, tac: E }).error, /^That needs 1,158 TAC, and you hold 1\.$/);
  assert.match(V.planOpen(start, rich, { ids: [1n], price: E, ...o }).error, /already/);
});

test('the page trades in the pool the lister names, else in the deepest plain one; a small or costly one is not there', () => {
  const p = (address, k, more = {}) => ({ ...start.pool, address, r0: start.pool.r0 * k, r1: start.pool.r1 * k, plain: true, mine: 0n, ...more }), a = p(ME, 1n), b = p(X, 2n), id = (x) => x?.address;
  assert.equal(id(V.pickPool([a, b])), X); assert.equal(id(V.pickPool([b, a])), X); assert.equal(id(V.pickPool([a, b], [ME])), ME, 'the lister’s own choice'); assert.equal(id(V.pickPool([a, b], [V.ETH])), X, 'none chosen');
  assert.equal(id(V.pickPool([a, b], [ME, X])), ME, 'the first named is the one'); assert.equal(id(V.pickPool([a, b], [V.ETH, ME])), ME, 'one named that is not there is passed over'); assert.equal(id(V.pickPool([{ ...a, r0: 1n, r1: 1n }, b], [ME])), ME, 'however small'); assert.equal(id(V.pickPool([{ ...a, supply: 0n }, b], [ME])), X, 'but not once it is empty');
  assert.equal(id(V.pickPool([a, { ...b, plain: false }])), ME); assert.equal(id(V.pickPool([a, { ...b, fee: 30001n }])), ME); assert.equal(id(V.pickPool([a, { ...b, supply: 0n }])), ME); assert.equal(V.pickPool([null, { ...a, r1: 0n }]), null); assert.equal(V.pickPool([]), null);
  // a pool of dust at a silly price, one of the shares alone in all but name, and the smallest that counts
  assert.equal(V.pickPool([{ ...a, r0: E / 1000n, r1: 10n ** 6n }]), null); assert.equal(V.pickPool([{ ...a, r0: 40n * E, r1: 39n * E }]), null); assert.equal(id(V.pickPool([{ ...a, r0: 4n * E, r1: 400n * E }])), ME);
  assert.equal(V.pickPool([{ ...a, r0: 4n * E, r1: 400n * E - 1n }]), null);
  // (a trade does not take a pool under that, however large: the two sides multiplied only grow by the fee)
  const least = { ...a, r0: 4n * E, r1: 400n * E }; for (const [zeroIn, x] of [[true, 3n * E], [false, 300n * E]]) assert.ok(V.depth(V.swap({ ...least, lo: 0n, hi: 10n ** 40n }, zeroIn, x).next) >= V.DEEP);
  assert.equal(V.otherPool([a, b], b), null, 'nothing of this wallet’s in it'); assert.equal(id(V.otherPool([{ ...a, mine: 1n }, b], b)), ME); assert.equal(id(V.otherPool([{ ...a, mine: 1n }], null)), ME); assert.equal(V.otherPool([{ ...b, mine: 1n }], b), null);
});

test('a pool that holds the two the other way round prices the same', () => {
  const p = start.pool, back = { ...p, first: false, r0: p.r1, r1: p.r0, lo: 10n ** 36n / p.hi, hi: 10n ** 36n / p.lo }, close = (x, y, what) => assert.ok((x > y ? x - y : y - x) * 10n ** 9n <= y, `${what}: ${x} ${y}`);
  close(V.priceOf(back), V.priceOf(p), 'price'); close(V.sellShares(back, 2n * E).out, V.sellShares(p, 2n * E).out, 'sell'); close(V.buyShares(back, 300n * E).out, V.buyShares(p, 300n * E).out, 'buy'); close(V.tacFor(back, 3n * E), V.tacFor(p, 3n * E), 'for');
  close(V.quoteAdd(back, 3n * E, 50n * E).lp, V.quoteAdd(p, 3n * E, 50n * E).lp, 'add'); for (const side of [0, 1, 2]) for (const k of ['shares', 'tac']) { const x = V.quoteRemove(back, p.supply / 9n, side)[k], y = V.quoteRemove(p, p.supply / 9n, side)[k]; if (y || x) close(x, y, `remove ${side} ${k}`); }
});

test('what a trade loses to the fee and the price it moves is counted, and adding both sides loses nothing', () => {
  const at = (p) => V.priceOf(p), n = 4n * E, both = V.planAdd(start, rich, { ids: [1n, 2n, 3n, 4n], tac: (n * at(start.pool)) / E, ...o }); assert.ok(both.lost < 0.0001 && Math.abs(both.move) < 0.0001);
  const alone = V.planAdd(start, rich, { ids: [1n, 2n, 3n, 4n], ...o }); assert.ok(alone.lost > 0.005 && alone.move < 0); const lots = V.planAdd(start, rich, { ids: Array.from({ length: 80 }, (_, i) => BigInt(i)), ...o }); assert.ok(lots.lost > alone.lost && lots.lost > 0.1);
  const small = V.planSellShares(start, rich, { amount: E / 100n, ...o }); assert.ok(small.lost > 0.0099 && small.lost < 0.0105, 'the pool’s 1%'); assert.ok(V.planSellShares(start, rich, { amount: 30n * E, ...o }).lost > 0.3);
  assert.equal(V.planPut(start, rich, { ids: [1n], ...o }).lost, 0); assert.equal(V.lost(10n, 11n), 0); assert.equal(V.lost(0n, 0n), 0); assert.equal(V.lost(100n, 97n), 0.03);
});

test('amounts to read: cut, never rounded up; and how a part of the whole is written', () => {
  assert.deepEqual([0n, 1n, E, 1050000000000000000n, 1234567890123456789012n, 99999999999999999999n, -E / 2n].map((v) => V.text(v)), ['0', '0.000000000000000001', '1', '1.05', '1,234.56', '99.9999', '-0.5']);
  assert.equal(V.text(123456789012345678n), '0.1234'); assert.equal(V.text(1234567890123456789n, 18), '1.234567890123456789'); assert.equal(V.text(965n * E / 10n, 0), '96');
  assert.deepEqual([0.0005, 0.03, 0.055, 0.1, 0.256, 1].map(V.percent), ['0.1%', '3%', '5.5%', '10%', '26%', '100%']);
});

test('the vault has an address of its own on the shop, for the collections that have one', () => {
  assert.deepEqual(Object.keys(V.VAULTS), VAULT_KINDS); const kinds = ['all', 'face', 'habit'], v = { kind: 'habit', pane: 'vault', id: null, whole: false };
  assert.equal(hashOf(v), '#habit/vault'); assert.deepEqual(routeOf('#habit/vault', kinds), { ...routeOf('#habit', kinds), pane: 'vault' }); assert.equal(routeOf('#face/vault', kinds).pane, 'items'); assert.equal(routeOf('#all/vault', kinds).pane, 'items');
  const ask = (h) => routeOf(`#habit/vault/${h}`, kinds).ask;
  for (const [h, x] of Object.entries({ add: ['eth', ''], 'add/eth/0.1': ['eth', '0.1'], 'add/tac': ['tac', ''], 'add/tac/500': ['tac', '500'], 'add/vhabit/2': ['token', '2'], 'add/nuns/10': ['nft', '10'], 'add/nfts': ['nft', ''], 'add/nuns/1.5': ['nft', ''], 'add/nuns/0': ['nft', ''], 'add/eth/-1': ['eth', ''], 'add/eth/0.0': ['eth', ''], 'add/tac/1e9': ['tac', ''], 'add/constructor/5': ['eth', ''], 'add/%3Cb%3E': ['eth', ''] })) assert.deepEqual(ask(h), { add: x[0], n: x[1] }, h);
  for (const h of ['', 'nonsense', '10', 'bid/nuns/3']) { assert.equal(ask(h), undefined, h); assert.equal(routeOf(`#habit/vault/${h}`, kinds).pane, 'vault', h); } assert.equal(routeOf('#face/vault/add/nuns/3', kinds).ask, undefined);
  for (const { vault } of Object.values(V.VAULTS)) assert.match(vault, /^0x[0-9a-fA-F]{40}$/);
});

test('one Milady or one AEON is enough to open its pool; a cheap collection still needs more', () => {
  const E = V.E18, S = { nft: '0x' + '1'.repeat(40), vault: { address: '0x' + '2'.repeat(40), supply: 0n, held: 0n }, pool: null }, me = { address: '0x' + '3'.repeat(40), tac: 10n ** 30n, allow: {}, nfts: {} };
  for (const k of ['milady', 'aeon']) assert.ok(!V.planOpen(S, me, { ids: [1n], price: 1000n * E, deadline: 1n, name: V.VAULTS[k] }).error, k);
  assert.match(V.planOpen(S, me, { ids: [1n], price: 1000n * E, deadline: 1n, name: V.VAULTS.habit }).error, /needs 2 nuns/);
  const thin = { address: '0x' + '4'.repeat(40), supply: 1n, r0: E, r1: 200n * E, plain: true, fee: 10000n };
  assert.equal(V.pickPool([thin]), null); assert.equal(V.pickPool([thin], [], V.VAULTS.milady.deep), thin);
});

test('the page of every vault has its own address, and the collection rail stays All', () => {
  const kinds = ['all', ...VAULT_KINDS];
  assert.equal(hashOf({ kind: 'all', pane: 'vaults' }), '#vaults');
  assert.deepEqual(routeOf('#vaults', kinds), { kind: 'all', pane: 'vaults', id: null, whole: false });
  assert.equal(routeOf('#zombi/vaults', kinds).pane, 'items');
});

test('every vault is read at once: its NFTs and the price of one at its pool, or none while it has no pool', async () => {
  const word = (v) => BigInt(v).toString(16).padStart(64, '0'), list = (xs) => '0x' + word(32) + word(xs.length) + xs.map(word).join('');
  const pool = V.VAULTS.habit.pool, E = 10n ** 18n;
  const many = async (calls) => calls.map(({ to, data }) => {
    const sel = data.slice(0, 10);
    if (V.same(to, pool)) return '0x' + word(sel === '0x443cb4bc' ? 10n * E : sel === '0x5a76f25e' ? 1000n * E : sel === '0x18160ddd' ? E : sel === '0x5c5ac485' ? 1n : sel === '0x87e43840' ? 10n ** 40n : sel === '0xddca3f43' ? 10000n : 0n);
    if (sel === '0x18160ddd') return '0x' + word(12n * E);
    if (sel === '0xa285aed7') return '0x' + word(12n);
    if (V.same(to, V.POOLS)) return list([]);
    return '0x' + word(0n) + word(0n);
  });
  const got = await V.readVaults(many);
  assert.deepEqual(Object.keys(got), VAULT_KINDS);
  assert.equal(got.habit.held, 12); assert.equal(got.habit.price / E, 100n, '1,000 TAC against 10 shares: a hundred a nun');
  assert.equal(got.milady.price, null);
});

test('the chart fills its width: each point is the last trade by then, and the last is the price now', () => {
  const bars = [{ t: 1000, open: 3.5, close: 3.4, vol: 2, n: 1 }, { t: 1300, open: 3.4, close: 3.7, vol: 3, n: 2 }];
  const p = V.linePoints(bars, 1000, 1600, null, 3.6, 7);
  assert.deepEqual(p.map((b) => b.t), [1000, 1100, 1200, 1300, 1400, 1500, 1600]);
  assert.deepEqual(p.map((b) => b.close), [3.5, 3.4, 3.4, 3.7, 3.7, 3.7, 3.6]);
  assert.equal(p.reduce((s, b) => s + b.vol, 0), 5); assert.equal(p.reduce((s, b) => s + b.n, 0), 3);
  assert.equal(V.linePoints(bars, 1200, 1600, 3.0, 3.6, 5)[0].close, 3.4, 'a trade before the window sets where it starts');
  assert.deepEqual(V.linePoints([], 1000, 1600, null, 3.6), []);
});

test('a trade’s own price is had from what it paid: the price each left, back from the price now', () => {
  const fee = 10000n, h = (n) => '0x' + BigInt(n).toString(16), pad = (n) => BigInt(n).toString(16).padStart(64, '0');
  for (const first of [true, false]) {
    let s = 100n * E, t = 400n * E, block = 7; const logs = [], left = [];
    for (const [buy, amount] of [[false, 7n * E], [true, 2n * E], [true, 30n * E], [false, E / 100n]]) {
      const net = (amount * (1000000n - fee)) / 1000000n, out = buy ? (s * net) / (t + net) : (t * net) / (s + net); if (buy) { t += net; s -= out; } else { s += net; t -= out; }
      logs.unshift({ blockNumber: h(++block), logIndex: '0x0', blockTimestamp: h(1000 + block), topics: [V.SWAPPED, '0x' + pad(buy ? V.TAC : 5)], data: '0x' + pad(amount) + pad(out) }); left.push([buy, Number(t) / Number(s)]);
    }
    const got = V.tradesOf(logs, { r0: first ? s : t, r1: first ? t : s, fee }, first); assert.equal(got.length, 4);
    got.forEach((x, i) => { assert.ok(Math.abs(x.close / left[i][1] - 1) < 0.001, `${x.close} for ${left[i][1]}`); assert.equal(x.close > x.open, left[i][0], 'a buy raises it, a sale lowers it'); });
  }
  assert.deepEqual(V.tradesOf([], { r0: E, r1: E, fee }, true), []);
});

test('a signature stands in for a token approval: the call that takes it asks for exactly what the approval would have', () => {
  const sig = { v: 27, r: '0x' + '11'.repeat(32), s: '0x' + '22'.repeat(32) }, o = { slip: 10, deadline: 7n };
  const S = live.done.find((x) => x.plan === 'planRemove').S, me = { ...rich, lp: S.pool.supply / 3n, allow: {} };
  const signs = (plan) => { const c = plan.calls.filter((x) => x.permit); assert.equal(c.length, 1); return [c[0].permit, plan.calls.at(-1)]; };
  for (const [plan, token, selector] of [
    [V.planSellShares(start, { ...rich, allow: {} }, { amount: E, ...o }), start.vault.address, '0xac9650d8'],
    [V.planBuyShares(start, { ...rich, allow: {} }, { amount: E, pay: 'tac', ...o }), V.TAC, '0xac9650d8'],
    [V.planRemove(S, me, { lp: me.lp, side: 0, ...o }), S.pool.address, '0xc6e77512'],
  ]) {
    const [permit, last] = signs(plan), act = permit.use(last, sig, 7n);
    assert.equal(permit.token.toLowerCase(), token.toLowerCase());
    assert.equal(act.data.slice(0, 10), selector);
    assert.ok(act.data.includes(sig.r.slice(2)) && act.data.includes(sig.s.slice(2)));
    assert.equal(permit.spender, selector === '0xac9650d8' ? V.ZROUTER : V.SEEDER);
    assert.equal(act.to, permit.spender);
  }
});

test('the shelf quotes one out and one in only where the pool makes a fair price of it, as the vault page would', () => {
  const S = { ...start, nft: start.nft }, p = S.pool, grow = (k) => ({ ...p, r0: p.r0 * k, r1: p.r1 * k, supply: p.supply * k }), o = { ids: [1n], slip: 0, deadline: 0n }, nobody = { shares: 0n, tac: 10n ** 30n, eth: 0n, lp: 0n, allow: {}, nfts: {} };
  const deep = { ...S, pool: grow(1000n) }, q = V.oneFor(deep);
  assert.equal(q.buy, V.planTake(deep, nobody, { ...o, pay: 'tac' }).tac); assert.equal(q.sell, V.planPut(deep, nobody, { ...o, sell: true }).tac);
  assert.ok(q.buy > q.sell, 'taking one out costs more than putting one in brings');
  assert.deepEqual(V.oneFor({ ...S, pool: null }), { buy: null, sell: null });
  const thin = { ...S, pool: { ...p, r0: V.E18, r1: V.E18, supply: V.E18 } };
  assert.equal(V.oneFor(thin).buy, null);
  assert.deepEqual([routeOf('#habit/vault/sell/12', ['habit']).ask, routeOf('#habit/vault/buy', ['habit']).ask], [{ mode: 'sell', n: '12' }, { mode: 'buy', n: '' }]);
  assert.deepEqual(['take/7', 'take', 'take/x'].map((h) => routeOf(`#habit/vault/${h}`, ['habit']).ask), [{ mode: 'take', n: '7' }, undefined, undefined]);
});

test('a buy from Starfish asks for what it must get, spends all it is sent, and is the call the relay takes', async () => {
  const { parseIntent } = await import('../server/starfish-swap.mjs');
  const S = { ...start, nft: V.VAULTS.habit.vault && '0xcbd7eee922ae52f536ac0589e0f8d768975e5649' };
  const deadline = 1_900_000_000n, to = '0x' + 'b7'.repeat(20), bounty = 10n ** 15n;
  for (const pay of ['eth', 'tac']) for (const what of ['nft', 'token']) {
    const p = V.planStar(S, { what, pay, ids: what === 'nft' ? [5n] : [], amount: pay === 'eth' ? 10n ** 16n : 50n * E, slip: 50 });
    assert.equal(p.error, undefined, `${pay} ${what}: ${p.error}`);
    assert.ok(p.got >= p.least && p.least > 0n);
    if (what === 'nft') assert.equal(p.least, V.costOf(S.vault, 1));
    const wei = p.spend + 12n, calls = V.starCalls(S, p, { wei, to, deadline });
    const intent = { asset: '0x' + (pay === 'eth' ? '1' : '2').padStart(64, '0'), amount: String(wei + bounty), bounty: String(bounty), outTokens: [], minOuts: [], to, refund: to, deadline: String(deadline), nonce: '1', canceller: V.ETH,
      calls: calls.map((c) => ({ ...c, value: String(c.value), amount: String(c.amount) })) };
    assert.equal(parseIntent(intent, { buys: true }).buy, true, `${pay} ${what}`);
  }
  assert.match(V.planStar(S, { ids: [1n, 2n, 3n, 4n] }).error, /up to 3/);
  assert.match(V.planStar(S, { ids: [] }).error, /Pick/);
});
