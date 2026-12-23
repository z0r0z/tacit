// Starfish deposit points (worker-relay/src/lib/points-starfish.js and -service.js): scoring, unlock, cap, reclaim exclusion, Zap and Box
// attribution, exit netting, the retention bound, the read routes, and that season 1's ledger, split and reward tree are the same with this on or off.
//   node tests/points-starfish.test.mjs
import assert from 'node:assert';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import Database from '../worker-relay/node_modules/better-sqlite3/lib/index.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeAbiParameters, keccak256, toBytes } from '../worker-relay/node_modules/viem/_esm/index.js';
import * as P from '../worker-relay/src/lib/points-starfish.js';
import { startStarfishPoints, loadExcluded, priceWeiAt } from '../worker-relay/src/lib/points-starfish-service.js';
import { openStore } from '../worker-relay/src/lib/points-store.js';
import { makeCounted } from '../worker-relay/src/lib/points-counted.js';
import { splitDayBudget } from '../worker-relay/src/lib/points-day-board.js';
import { build as buildMerkleTree, rewardEntries } from '../worker-relay/src/lib/points-merkle.js';

const DAY = 86400, D0 = 20900, WAD = 10n ** 18n;
const A = '0x' + 'aa'.repeat(20), B = '0x' + 'bb'.repeat(20);
const p = P.parseParams(JSON.stringify({ startDay: D0, bonusScale: 0, minEth: 0.01 }));
const near = (got, want, eps = 1e-3) => assert.ok(Math.abs(got - want) < eps, `${got} != ${want}`);
let seq = 0;
const eth = (x) => BigInt(Math.round(x * 1e8));
function dep(x, { payer = A, day = D0, asset = 1, refund = payer ?? A, shares, price = WAD } = {}) {
  const d = { asset, shares: String(shares ?? eth(x)), amount: String(eth(x)), body: '0x' + (++seq).toString(16).padStart(64, '0'), refund };
  return { ...d, block: seq, logIndex: 0, time: day * DAY + 100, payer, priceWei: String(price), key: P.depositKey(d) };
}
// A landed block. `pool` is what each asset's pool holds afterwards, in ETH; shares equal to the pool keep the rate at one.
function land(deps, { day = D0, pool = 1000, exits = [], chain = p.chain } = {}) {
  const u = String(eth(pool));
  return { chain, block: ++seq, logIndex: 0, time: day * DAY + 200, keys: deps.map((d) => d.key), exits, pools: [[u, u], [u, u], [u, u], [u, u]] };
}
const boot = () => ({ ...land([], { day: D0 - 1 }), block: 0 });
const rows = (deposits, blocks, day, params = p, excluded = new Set()) => P.dayRows({ deposits, blocks: [boot(), ...blocks], params, excluded, day });
const pts = (r, a = A) => r.find((x) => x.address === a)?.points ?? 0;
let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log(`ok ${name}`); };

await test('scoring: points are the ETH counted times the rate, over the unlock', () => {
  const d = dep(3), b = land([d]);
  near(pts(rows([d], [b], D0 + 1)), 100);
  let total = 0;
  for (let day = D0; day <= D0 + 40; day++) total += pts(rows([d], [b], day));
  near(total, 3000, 0.01);
});

await test('scoring: early bonus shrinks, and splitting a deposit changes nothing', () => {
  const q = { ...p, bonusScale: 1, bonusHalfEth: 50 };
  near(P.lotPoints(0, 1, q), 1000 * (1 + 50 * Math.log1p(1 / 50)));
  assert.ok(P.lotPoints(100, 1, q) < P.lotPoints(0, 1, q));
  near(P.lotPoints(0, 1, q) + P.lotPoints(1, 2, q), P.lotPoints(0, 3, q), 1e-6);
  const one = dep(3), parts = [dep(1), dep(2)];
  near(pts(rows(parts, [land(parts)], D0 + 1, q)), pts(rows([one], [land([one])], D0 + 1, q)), 1e-4);
});

await test('boost: a boostFrom step starts where the bonus was, never rises, keeps splitting free, and stops at its floor', () => {
  const q = P.parseParams(JSON.stringify({ startDay: D0, bonusScale: 4, bonusHalfEth: 50, boostFrom: [{ day: D0 + 2, halfEth: 200, floor: 1.5 }] }));
  const k0 = P.firstCurve(q), k1 = P.nextCurve(k0, 240, q.boostFrom[0]);
  near(P.extraAt(k1, 240), P.extraAt(k0, 240), 1e-12);
  let prev = Infinity;
  for (let c = 240; c < 5000; c += 7) { const e = P.extraAt(k1, c); assert.ok(e <= prev + 1e-12); assert.ok(e >= 0.5 - 1e-12); prev = e; }
  near(P.extraAt(k1, 1e7), 0.5, 1e-9);
  near(P.lotPoints(240, 30, q, k1) + P.lotPoints(270, 400, q, k1), P.lotPoints(240, 430, q, k1), 1e-6);
  near(P.lotPoints(1e6, 2, q, k1), 1000 * 2 * 1.5, 1e-6);
  // A floor above where the bonus already is cannot lift it.
  const k2 = P.nextCurve(k0, 1e6, { halfEth: 50, floor: 3 });
  near(P.extraAt(k2, 2e6), P.extraAt(k0, 1e6), 1e-12);
});

await test('boost: adding a boostFrom step changes no deposit that landed before its day', () => {
  const base = { startDay: D0, bonusScale: 4, bonusHalfEth: 50 };
  const q0 = P.parseParams(JSON.stringify(base)), q1 = P.parseParams(JSON.stringify({ ...base, boostFrom: [{ day: D0 + 3, halfEth: 300, floor: 2 }] }));
  const early = [dep(4), dep(3, { payer: B })], late = dep(2, { day: D0 + 3 });
  const blocks = [boot(), land(early), land([late], { day: D0 + 3 })], deposits = [...early, late];
  const r0 = P.replay({ deposits, blocks, params: q0, excluded: new Set() }), r1 = P.replay({ deposits, blocks, params: q1, excluded: new Set() });
  for (let i = 0; i < 2; i++) near(r1.lots[i].points, r0.lots[i].points, 1e-9);
  assert.ok(r1.lots[2].points > r0.lots[2].points);
  assert.ok(r1.lots[2].points / r1.lots[2].eth <= r1.lots[1].points / r1.lots[1].eth);
});

await test('boxes: a Box deposit moves the bonus when it lands, so crediting it later leaves everyone else as they were', () => {
  const q = P.parseParams(JSON.stringify({ startDay: D0, bonusScale: 4, bonusHalfEth: 50 }));
  const BOX = '0x' + 'cc'.repeat(20);
  const open = { ...dep(2, { payer: null, refund: BOX }), why: 'box' }, after = dep(3, { payer: B });
  const blocks = [boot(), land([open]), land([after])];
  const r0 = P.replay({ deposits: [open, after], blocks, params: q, excluded: new Set() });
  const r1 = P.replay({ deposits: [{ ...open, payer: A, why: 'box-claim' }, after], blocks, params: q, excluded: new Set() });
  near(r0.lots.find((l) => l.address === B).points, r1.lots.find((l) => l.address === B).points, 1e-9);
  near(r0.lots[0].points, P.lotPoints(2, 3, q), 1e-9);
  near(r1.lots.find((l) => l.address === A).points, P.lotPoints(0, 2, q), 1e-9);
  // Before boxCurveDay a Box deposit does not move the bonus, credited or not.
  const old = P.parseParams(JSON.stringify({ startDay: D0, bonusScale: 4, bonusHalfEth: 50, boxCurveDay: D0 + 1 }));
  const r2 = P.replay({ deposits: [{ ...open, payer: A, why: 'box-claim' }, after], blocks, params: old, excluded: new Set() });
  near(r2.lots.find((l) => l.address === B).points, P.lotPoints(0, 3, q), 1e-9);
});

await test('cap rounds: open on their day at the ladder, slide across the caps room, a raise opens the next, earlier deposits are topped up', () => {
  const q = P.parseParams(JSON.stringify({ startDay: D0, bonusScale: 4, bonusHalfEth: 50, rounds: { day: D0 + 2, ladder: [2, 1.75, 1.6, 1.5] } }));
  const capsAt = (day, ethCap) => ({ block: ++seq, logIndex: 0, time: day * DAY + 50, caps: [String(eth(ethCap)), null, null, null], priceWei: [String(WAD), '0', '0', '0'] });
  const c0 = capsAt(D0 - 1, 1200);
  // 200 ETH before the rounds (the launch curve ends near 1.9x), then 100 ETH into a 1200-ETH cap with 1000 in the pool: room 200.
  const early = [dep(5, { payer: B }), ...Array.from({ length: 39 }, () => dep(5, { payer: B }))];
  const e2 = early.map((d, i) => ({ ...d, time: (D0) * DAY + 100 + i, payer: '0x' + (i + 1).toString(16).padStart(40, '0') }));
  const inRound = dep(4, { day: D0 + 2 }), later = dep(4, { day: D0 + 2, payer: B });
  const blocks = [boot(), land(e2), land([inRound], { day: D0 + 2 }), land([later], { day: D0 + 2 })];
  const r = P.replay({ deposits: [...e2, inRound, later], blocks, caps: [c0], params: q, excluded: new Set() });
  assert.equal(r.round.index, 0); near(r.round.start, 2, 1e-12); near(r.round.end, 1.75, 1e-12); near(r.round.room, 200, 1e-6);
  const real = r.lots.filter((l) => !l.topUp), ups = r.lots.filter((l) => l.topUp);
  near(real.find((l) => l.key === inRound.key).points, 1000 * 4 * (2 + (2 - 0.25 * 4 / 200)) / 2, 1e-6);
  // every earlier deposit ends at or above the per-ETH rate of every later one
  const rate = new Map(real.map((l) => [l.key, l.points / l.eth]));
  for (const u of ups) { const k = u.key.split(':to:')[0]; rate.set(k, rate.get(k) + u.points / real.find((l) => l.key === k).eth); }
  const seqRates = real.map((l) => rate.get(l.key));
  for (let i = 1; i < seqRates.length; i++) assert.ok(seqRates[i] <= seqRates[i - 1] + 1e-9, `deposit ${i} earns more per ETH than ${i - 1}`);
  assert.ok(ups.length > 0 && ups.every((u) => u.landed === blocks[2].time), 'top-ups land with the deposit that set the higher rate');
  // a raise opens round 2 from the rate in force, sliding to the next rung
  const raise = capsAt(D0 + 3, 2000), after = dep(2, { day: D0 + 3, payer: A });
  const r2 = P.replay({ deposits: [...e2, inRound, later, after], blocks: [...blocks, land([after], { day: D0 + 3 })], caps: [c0, raise], params: q, excluded: new Set() });
  assert.equal(r2.round.index, 1); near(r2.round.start, P.roundLevel(r.round, r.counted), 1e-9); near(r2.round.end, 1.6, 1e-12);
  // the rows of a day before the rounds began are the same with rounds on or off
  const off = P.parseParams(JSON.stringify({ startDay: D0, bonusScale: 4, bonusHalfEth: 50 }));
  const rowsOf = (params, day) => P.dayRows({ deposits: [...e2, inRound, later], blocks, caps: [c0], params, excluded: new Set(), day });
  assert.deepEqual(rowsOf(q, D0 + 2), rowsOf(off, D0 + 2));
  // a top-up adds to what unlocks from the next day on, never takes from a day before
  for (let day = D0 + 1; day <= D0 + 40; day++) {
    const on = rowsOf(q, day), base = rowsOf(off, day);
    for (const row of base) assert.ok((on.find((x) => x.address === row.address)?.points ?? 0) >= row.points - 1e-6);
  }
});

await test('cap rounds: off by default, and a ladder that rises is refused', () => {
  assert.equal(P.parseParams('{}').rounds, null);
  assert.throws(() => P.parseParams(JSON.stringify({ rounds: { day: 20807, ladder: [1.5, 2] } })), /never rising/);
  assert.deepEqual(P.decodeCaps('0x' + '0000000000000001' + 'ffffffffffffffff' + '0000000000000003' + '0000000000000004'), ['1', null, '3', '4']);
});

await test('scoring: priced in ETH at the deposit (TAC, DAI, wstETH)', () => {
  const tac = dep(3000, { asset: 2, price: WAD / 1000n });
  const big = { ...land([tac]), pools: [['0', '0'], [String(eth(100000)), String(eth(100000))], ['0', '0'], ['0', '0']] };
  const before = { ...big, keys: [], block: 0, time: (D0 - 1) * DAY };
  near(pts(P.dayRows({ deposits: [tac], blocks: [before, big], params: p, excluded: new Set(), day: D0 + 1 })), 100);
  const wst = dep(2, { asset: 4, price: WAD * 3n / 2n });
  near(pts(rows([wst], [land([wst])], D0 + 1)), 100);
});

await test('scoring: only what the pool took counts, not what was sent', () => {
  const d = dep(3, { shares: eth(0.3) });
  near(pts(rows([d], [land([d])], D0 + 1)), 10);
});

await test('pricing: TAC is the lower of spot and the median of earlier readings', async () => {
  assert.equal(P.tacPrice(100n, [10n, 11n, 12n]), 11n);
  assert.equal(P.tacPrice(5n, [10n, 11n, 12n]), 5n);
  const asked = [];
  const client = { readContract: async ({ blockNumber }) => { asked.push(Number(blockNumber)); return blockNumber === 10000n ? 999n : 7n; } };
  assert.equal(await priceWeiAt(client, 2, 10000, p), 7n);
  assert.equal(asked.length, 25);
  assert.equal(Math.min(...asked), 10000 - 24 * 300);
  assert.equal(await priceWeiAt({ readContract: async () => [0n, 2000_00000000n, 0n, 0n, 0n] }, 3, 1, p), WAD / 2000n);
});

await test('unlock: nothing on the landing day, 1/30 on each of the next 30 days, nothing after', () => {
  const d = dep(3), b = land([d]);
  assert.equal(pts(rows([d], [b], D0)), 0);
  near(pts(rows([d], [b], D0 + 1)), 100);
  near(pts(rows([d], [b], D0 + 30)), 100);
  assert.equal(pts(rows([d], [b], D0 + 31)), 0);
});

await test('unlock: counted from the landing, not the deposit', () => {
  const d = dep(3), b = land([d], { day: D0 + 4 });
  assert.equal(pts(rows([d], [b], D0 + 4)), 0);
  near(pts(rows([d], [b], D0 + 5)), 100);
});

await test('unlock: no rows before startDay', () => {
  const d = dep(3), b = land([d]);
  assert.deepEqual(rows([d], [b], D0 + 1, { ...p, startDay: D0 + 2 }), []);
});

await test('cap: an address counts capEth a day, across its deposits; another day and another address have their own', () => {
  const a1 = dep(4), a2 = dep(4), a3 = dep(4), other = dep(4, { payer: B }), next = dep(4, { day: D0 + 1 });
  const r = rows([a1, a2, a3, other, next], [land([a1, a2, a3, other]), land([next], { day: D0 + 1 })], D0 + 2);
  near(pts(r), (5000 + 4000) / 30, 0.01);
  near(pts(r, B), 4000 / 30, 0.01);
});

await test('minimum: dust earns nothing', () => {
  const d = dep(0.005);
  assert.deepEqual(rows([d], [land([d])], D0 + 1), []);
});

await test('reclaim: a deposit no block took in earns nothing, pending or reclaimed', () => {
  const taken = dep(3), never = dep(3, { payer: B });
  const r = rows([taken, never], [land([taken])], D0 + 1);
  assert.equal(r.length, 1);
  assert.equal(pts(r, B), 0);
});

await test('reclaim: the same record under another refund address is another deposit', () => {
  const mine = dep(3), copy = { ...mine, refund: B, payer: B, block: ++seq, key: P.depositKey({ ...mine, refund: B }) };
  assert.notEqual(mine.key, copy.key);
  assert.equal(pts(rows([mine, copy], [land([mine])], D0 + 1), B), 0);
});

await test('reclaim: a landing with no Deposited event stops scoring', () => {
  assert.throws(() => rows([], [land([dep(1)])], D0 + 1), /history is incomplete/);
});

await test('published: keys, exits and pools decode from the event data as the contract encodes them', () => {
  const d = dep(3), word = (v) => BigInt(v).toString(16).padStart(64, '0');
  const rec = word(d.asset) + word(d.shares) + d.body.slice(2) + word(d.amount);
  const words = Array.from({ length: 18 }, () => word(0));
  words[13] = word((11n << 192n) | (12n << 128n) | (21n << 64n) | 22n);
  words[14] = word((31n << 192n) | (32n << 128n) | (41n << 64n) | 42n);
  const lists = { leaves: '0x', memos: '0x', nullifiers: [], anchors: [], deposits: '0x' + rec, exits: '0x' + word(2) + word(500) + word(BigInt(B)), refunds: [d.refund], migrations: '0x', migrationTotals: '0x' };
  const data = encodeAbiParameters([{ type: 'bytes' }, { type: 'tuple', components: [
    { name: 'leaves', type: 'bytes' }, { name: 'memos', type: 'bytes' }, { name: 'nullifiers', type: 'bytes32[]' }, { name: 'anchors', type: 'bytes32[]' }, { name: 'deposits', type: 'bytes' },
    { name: 'exits', type: 'bytes' }, { name: 'refunds', type: 'address[]' }, { name: 'migrations', type: 'bytes' }, { name: 'migrationTotals', type: 'bytes' },
  ] }], ['0x' + words.join(''), lists]);
  assert.deepEqual(P.decodePublished(data), { keys: [d.key], exits: [{ asset: 2, units: '500', to: B }], pools: [['11', '12'], ['21', '22'], ['31', '32'], ['41', '42']] });
});

const T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const topic = (a) => '0x' + '0'.repeat(24) + a.slice(2);
const xfer = (from, asset, amount, logIndex = 3) => ({ address: p.tokens[asset], logIndex, topics: [T, topic(from), topic(p.zap)], data: '0x' + (BigInt(amount) * P.UNIT).toString(16).padStart(64, '0') });
const who = (from, asset, tx, logs) => P.attribute({ from, asset, amount: '500', logIndex: 9 }, tx, logs, p);

await test('attribution: direct deposit is the signer', () => {
  assert.deepEqual(who(A, 1, { from: A, to: p.chain }, []), { payer: A, why: 'direct' });
});
await test('attribution: a contract calling the chain is nobody', () => {
  assert.deepEqual(who(B, 1, { from: A, to: B }, []), { payer: null, why: 'contract' });
});
await test('attribution: a Box completion is nobody, whoever sends it', () => {
  assert.deepEqual(who(p.boxes, 1, { from: A, to: p.boxes }, []), { payer: null, why: 'box' });
});
await test('attribution: a Zap token deposit is whoever the Zap pulled from, when that is the signer', () => {
  for (const asset of [2, 3, 4]) assert.deepEqual(who(p.zap, asset, { from: A, to: p.zap }, [xfer(A, asset, 500)]), { payer: A, why: 'zap' });
  assert.deepEqual(who(p.zap, 2, { from: A, to: B }, [xfer(B, 2, 500)]), { payer: null, why: 'zap-contract' });
  assert.deepEqual(who(p.zap, 2, { from: A, to: p.zap }, [xfer(A, 2, 499)]), { payer: null, why: 'zap-contract' });
  assert.deepEqual(who(p.zap, 2, { from: A, to: p.zap }, []), { payer: null, why: 'zap-unfunded' });
  assert.deepEqual(who(p.zap, 2, { from: A, to: p.zap }, [xfer(A, 2, 500, 12)]), { payer: null, why: 'zap-unfunded' });
  assert.deepEqual(who(p.zap, 2, { from: A, to: B }, [xfer(A, 2, 500, 2), xfer(B, 2, 500, 6)]), { payer: null, why: 'zap-contract' });
});
await test('attribution: ETH -> wstETH through the Zap is the signer only when the signer called it', () => {
  const mint = xfer('0x' + '00'.repeat(20), 4, 510);
  assert.deepEqual(who(p.zap, 4, { from: A, to: p.zap }, [mint]), { payer: A, why: 'zap-eth' });
  assert.deepEqual(who(p.zap, 4, { from: A, to: A }, [mint]), { payer: A, why: 'zap-eth' });
  assert.deepEqual(who(p.zap, 4, { from: A, to: B }, [mint]), { payer: null, why: 'zap-contract' });
  assert.deepEqual(who(p.zap, 2, { from: A, to: p.zap }, [xfer('0x' + '00'.repeat(20), 2, 510)]), { payer: null, why: 'zap-contract' });
});

const SZ = '0x' + '5a'.repeat(20), OTHER = '0x' + 'cc'.repeat(20);
const ps = P.parseParams(JSON.stringify({ startDay: D0, bonusScale: 0, minEth: 0.01, swapZaps: [SZ] }));
const viaSwap = (asset, { from = SZ, signer = A, to = SZ, refund = A, params = ps } = {}) =>
  P.attribute({ from, asset, amount: '500', logIndex: 9, refund }, { from: signer, to }, [], params);
await test('attribution: a swap zap deposit of DAI, TAC or wstETH is the signer who called it', () => {
  for (const asset of [2, 3, 4]) assert.deepEqual(viaSwap(asset), { payer: A, why: 'swap-zap' });
  assert.deepEqual(viaSwap(3, { to: A }), { payer: A, why: 'swap-zap' });
  assert.deepEqual(viaSwap(3, { from: '0x' + '5A'.repeat(20), to: '0x' + '5A'.repeat(20) }), { payer: A, why: 'swap-zap' });
});
await test('attribution: swap zap spoofs earn nobody anything', () => {
  const no = { payer: null, why: 'swap-zap-contract' };
  assert.deepEqual(viaSwap(3, { refund: B }), no);                         // refund is not the sender
  assert.deepEqual(viaSwap(3, { refund: OTHER, to: OTHER }), no);          // a contract called the zap and is its own refund
  assert.deepEqual(viaSwap(3, { to: OTHER }), no);                         // reached through another contract, naming the signer
  assert.deepEqual(viaSwap(3, { refund: null }), no);
  for (const asset of [1, 5]) assert.deepEqual(viaSwap(asset), no);        // assets the zap does not take
  assert.deepEqual(viaSwap(3, { from: OTHER, to: OTHER }), { payer: null, why: 'contract' }); // a look-alike that is not listed
  assert.deepEqual(viaSwap(3, { from: ps.boxes }), { payer: null, why: 'box' });
});
await test('attribution: with no swap zap listed, its deposits are any contract\'s, and the other paths do not change with one listed', () => {
  assert.deepEqual(P.DEFAULT_PARAMS.swapZaps, []);
  assert.deepEqual(viaSwap(3, { params: p }), { payer: null, why: 'contract' });
  const cases = [[A, 1, { from: A, to: p.chain }, []], [B, 1, { from: A, to: B }, []], [p.boxes, 1, { from: A, to: p.boxes }, []], [p.zap, 3, { from: A, to: p.zap }, [xfer(A, 3, 500)]], [p.zap, 4, { from: A, to: p.zap }, [xfer('0x' + '00'.repeat(20), 4, 510)]], [p.zap, 2, { from: A, to: B }, [xfer(B, 2, 500)]]];
  for (const [from, asset, tx, logs] of cases) assert.deepEqual(P.attribute({ from, asset, amount: '500', logIndex: 9, refund: A }, tx, logs, ps), who(from, asset, tx, logs));
});
await test('config: swapZaps takes addresses only, and none of the chain, the Zap or the Boxes', () => {
  assert.deepEqual(P.parseParams(JSON.stringify({ swapZaps: ['0x' + '5A'.repeat(20)] })).swapZaps, [SZ]);
  for (const bad of [['nope'], SZ, [p.zap], [p.boxes], [p.chain]]) assert.throws(() => P.parseParams(JSON.stringify({ swapZaps: bad })), /swapZaps/);
});
await test('scoring: a swap zap deposit earns what the same direct deposit earns, once', () => {
  for (const [asset, price] of [[3, WAD / 2000n], [4, WAD * 3n / 2n]]) {
    const x = asset === 3 ? 4000 : 2, big = (ds) => ({ ...land(ds), pools: Array(4).fill([String(eth(1e6)), String(eth(1e6))]) });
    const score = (payer) => { const d = dep(x, { asset, price, payer }), b = big([d]); return P.dayRows({ deposits: [d], blocks: [{ ...big([]), block: 0, time: (D0 - 1) * DAY }, b], params: ps, excluded: new Set(), day: D0 + 1 }); };
    const direct = score(P.attribute({ from: A, asset, amount: '500', logIndex: 9, refund: A }, { from: A, to: p.chain }, [], ps).payer);
    const swapped = score(viaSwap(asset).payer);
    assert.equal(swapped.length, 1);
    assert.ok(swapped[0].points > 0);
    assert.deepEqual(swapped, direct);
  }
});

await test('nobody credited: a deposit without a payer earns nothing', () => {
  const d = dep(3, { payer: null });
  assert.deepEqual(rows([d], [land([d])], D0 + 1), []);
});

await test('exclusion: an excluded payer or refund address earns nothing and does not use up the bonus', () => {
  const q = { ...p, bonusScale: 1 }, bot = dep(5, { payer: B }), viaRefund = dep(5, { refund: B }), mine = dep(1);
  const x = new Set([B]);
  const r = rows([bot, viaRefund, mine], [land([bot, viaRefund, mine])], D0 + 1, q, x);
  assert.equal(r.length, 1);
  near(pts(r), P.lotPoints(0, 1, q) / 30);
});

await test('exclusion: scoring does not start without the private list', () => {
  assert.throws(() => loadExcluded({ inline: '' }), /no private exclusion list/);
  const s = loadExcluded({ inline: B, also: [A] });
  assert.ok(s.has(A) && s.has(B) && s.has(P.BUILTIN_EXCLUDED[0]));
});

await test('recycling: an exit paid to the depositor before the deposit nets against it, within the lookback', () => {
  const exit = [{ asset: 1, units: String(eth(2)), to: A }], d = dep(3, { day: D0 + 2 });
  near(pts(rows([d], [land([], { exits: exit }), land([d], { day: D0 + 2 })], D0 + 3)), 1000 / 30, 0.01);
  const all = dep(2, { day: D0 + 2 });
  assert.deepEqual(rows([all], [land([], { exits: exit }), land([all], { day: D0 + 2 })], D0 + 3), []);
  const late = dep(3, { day: D0 + 40 });
  near(pts(rows([late], [land([], { exits: exit }), land([late], { day: D0 + 40 })], D0 + 41)), 100);
  const b = dep(3, { day: D0 + 2, payer: B });
  near(pts(rows([b], [land([], { exits: exit }), land([b], { day: D0 + 2 })], D0 + 3), B), 100);
});

await test('recycling: an exit of an earlier chain nets the same way', () => {
  const exit = [{ asset: 1, units: String(eth(3)), to: A }], d = dep(3, { day: D0 + 2 });
  assert.deepEqual(rows([d], [land([], { exits: exit, chain: p.exitChains[0] }), land([d], { day: D0 + 2 })], D0 + 3), []);
});

await test('duration: an exit paid to the depositor later stops that much unlocking from the next day', () => {
  const d = dep(3), blocks = [land([d]), land([], { day: D0 + 10, exits: [{ asset: 1, units: String(eth(2)), to: A }] })];
  near(pts(rows([d], blocks, D0 + 10)), 100);
  near(pts(rows([d], blocks, D0 + 11)), 100 / 3, 0.01);
});

await test('retention: what is unlocking beyond the pool is scaled down', () => {
  const a = dep(4), b = dep(4, { payer: B, day: D0 + 1 });
  const blocks = [land([a], { pool: 4 }), land([], { day: D0 + 1, pool: 0 }), land([b], { day: D0 + 1, pool: 4 })];
  const r = rows([a, b], blocks, D0 + 2);
  near(pts(r), 4000 / 30 / 2, 0.01);
  near(pts(r, B), 4000 / 30 / 2, 0.01);
});

await test('a day depends only on what happened before it began', () => {
  const d = dep(3), blocks = [land([d])], later = land([], { day: D0 + 5, pool: 0, exits: [{ asset: 1, units: String(eth(3)), to: A }] });
  assert.deepEqual(rows([d], blocks, D0 + 5), rows([d], [...blocks, later], D0 + 5));
});

// A chain of one landed block holding a direct deposit by A, one by an excluded B, one a Box completed and one a contract made.
function fakeChain() {
  const C = '0x' + 'cc'.repeat(20), start = p.startBlock, w = (v) => BigInt(v).toString(16).padStart(64, '0');
  const made = [
    { from: A, signer: A, x: 3 }, { from: B, signer: B, x: 2 }, { from: p.boxes, signer: A, x: 2 }, { from: C, signer: A, x: 2 },
  ].map((m, i) => ({ ...m, hash: '0x' + w(i + 1), d: { asset: 1, shares: String(eth(m.x)), amount: String(eth(m.x)), body: '0x' + w(700 + i), refund: m.from === p.boxes || m.from === C ? A : m.from } }));
  const depTopic = keccak256(toBytes('Deposited(bytes32,uint256,uint256,bytes32,address,address)'));
  const pubTopic = keccak256(toBytes('Published(uint256,bytes,(bytes,bytes,bytes32[],bytes32[],bytes,bytes,address[],bytes,bytes))'));
  const logs = made.map((m, i) => ({
    address: p.chain, blockNumber: '0x' + (start + 1).toString(16), logIndex: '0x' + i.toString(16), transactionHash: m.hash,
    topics: [depTopic, '0x' + w(1), topic(m.from)], data: '0x' + w(m.d.shares) + w(m.d.amount) + m.d.body.slice(2) + w(BigInt(m.d.refund)),
  }));
  const words = Array.from({ length: 18 }, () => w(0));
  words[13] = w((eth(1000) << 192n) | (eth(1000) << 128n));
  const lists = { leaves: '0x', memos: '0x', nullifiers: [], anchors: [], deposits: '0x' + made.map((m) => w(1) + w(m.d.shares) + m.d.body.slice(2) + w(m.d.amount)).join(''), exits: '0x', refunds: made.map((m) => m.d.refund), migrations: '0x', migrationTotals: '0x' };
  logs.push({
    address: p.chain, blockNumber: '0x' + (start + 2).toString(16), logIndex: '0x0', topics: [pubTopic, '0x' + w(1)],
    data: encodeAbiParameters([{ type: 'bytes' }, { type: 'tuple', components: [
      { name: 'leaves', type: 'bytes' }, { name: 'memos', type: 'bytes' }, { name: 'nullifiers', type: 'bytes32[]' }, { name: 'anchors', type: 'bytes32[]' }, { name: 'deposits', type: 'bytes' },
      { name: 'exits', type: 'bytes' }, { name: 'refunds', type: 'address[]' }, { name: 'migrations', type: 'bytes' }, { name: 'migrationTotals', type: 'bytes' },
    ] }], ['0x' + words.join(''), lists]),
  });
  return {
    getBlockNumber: async () => BigInt(start + 100 + p.confirmations),
    getBlock: async ({ blockNumber }) => ({ timestamp: BigInt(D0 * DAY + (Number(blockNumber) < start ? 0 : 300)) }),
    getTransaction: async ({ hash }) => { const m = made.find((x) => x.hash === hash); return { from: m.signer, to: p.chain }; },
    request: async ({ params: [q] }) => logs.filter((l) => Number(l.blockNumber) >= Number(q.fromBlock) && Number(l.blockNumber) <= Number(q.toBlock)),
  };
}
const get = (mounted, path) => {
  let body = null;
  const res = { statusCode: 200, setHeader() {}, end(b) { body = b; } };
  const handled = mounted.handle(new URL(path, 'http://x'), res);
  return { handled, status: res.statusCode, body: body && JSON.parse(body) };
};

const dir = mkdtempSync(join(tmpdir(), 'sf-points-'));
const exitStart = p.startBlock - 1;
const env = { POINTS_STARFISH: '1', POINTS_STARFISH_EXCLUDE: B, POINTS_STARFISH_PARAMS: JSON.stringify({ startDay: D0, bonusScale: 0, exitStartBlock: exitStart }) };
try {
  await test('service: off without the flag, and without the private list', () => {
    assert.equal(startStarfishPoints({ env: {}, pointsDbPath: join(dir, 'x.db') }), null);
    assert.equal(startStarfishPoints({ env: { POINTS_STARFISH: '1' }, pointsDbPath: join(dir, 'x.db') }), null);
    assert.deepEqual(readdirSync(dir), []);
  });

  await test('service: it will not open the points database as its own', () => {
    assert.equal(startStarfishPoints({ env: { ...env, POINTS_STARFISH_DB_PATH: join(dir, 'p.db') }, pointsDbPath: join(dir, 'p.db') }), null);
  });

  await test('service: from chain logs to the read routes; bots, Boxes and contracts are not in it', async () => {
    const m = startStarfishPoints({ env, client: fakeChain(), pointsDbPath: join(dir, 'points.db'), run: false });
    assert.equal(get(m, '/starfish').status, 503);
    for (const other of ['/leaderboard', '/rewards', `/claim/${A}`, `/points/${A}`, '/starfishx']) assert.equal(get(m, other).handled, false);
    await m.service.cycle();
    let r = get(m, '/starfish').body;
    assert.deepEqual(r.accounts, [{ address: A, points: 0, unlocking: 3000 }]);
    assert.equal(r.totals.deposits, 1);
    assert.equal(r.totals.addresses, 1);
    assert.equal(get(m, `/starfish/${B}`).body.points, 0);
    // three days on
    const later = m.service.cursor().block + 1;
    const db = new Database(join(dir, 'points-starfish.db'));
    db.prepare("UPDATE sf_meta SET value = ? WHERE key = 'cursor'").run(`${later}:${(D0 + 3) * DAY + 5}`);
    db.close();
    const realNow = Date.now;
    Date.now = () => ((D0 + 3) * DAY + 500) * 1000;
    try { m.service.refresh(); } finally { Date.now = realNow; }
    r = get(m, `/starfish/${A}`).body;
    near(r.points, 300, 0.05);
    near(r.unlocking, 2700, 0.05);
  });

  await test('service: POINTS_STARFISH_SWAP_ZAPS credits a listed swap zap\'s caller, and nothing without it', async () => {
    const client = () => {
      const w = (v) => BigInt(v).toString(16).padStart(64, '0'), c = fakeChain(), req = c.request;
      return {
        ...c,
        readContract: async () => [0n, 2000_00000000n, 0n, 0n, 0n],
        getTransaction: async () => ({ from: A, to: SZ }),
        request: async (q) => (await req(q)).filter((l) => l.topics.length === 3).slice(0, 1).map((l) => ({
          ...l, topics: [l.topics[0], '0x' + w(3), topic(SZ)], data: '0x' + w(eth(100)) + w(eth(100)) + w(9) + w(BigInt(A)),
        })),
      };
    };
    const run = async (name, extra) => {
      const m = startStarfishPoints({ env: { ...env, ...extra, POINTS_STARFISH_DB_PATH: join(dir, name) }, client: client(), pointsDbPath: join(dir, 'points.db'), run: false });
      await m.service.cycle();
      return m.service.events().deposits.map(({ asset, payer, priceWei }) => ({ asset, payer, priceWei }));
    };
    assert.deepEqual(await run('sz-off.db', {}), [{ asset: 3, payer: null, priceWei: '0' }]);
    assert.deepEqual(await run('sz-empty.db', { POINTS_STARFISH_SWAP_ZAPS: '' }), [{ asset: 3, payer: null, priceWei: '0' }]);
    assert.deepEqual(await run('sz-on.db', { POINTS_STARFISH_SWAP_ZAPS: `${OTHER}, ${SZ}` }), [{ asset: 3, payer: A, priceWei: String(WAD / 2000n) }]);
    assert.equal(startStarfishPoints({ env: { ...env, POINTS_STARFISH_SWAP_ZAPS: 'typo' }, pointsDbPath: join(dir, 'points.db') }), null);
  });

  // Season 1: what its store counts, what a day's split pays and the root that would be published, plus the database file's own bytes.
  await test('season 1 is byte-for-byte the same with Starfish points on or off', async () => {
    const path = join(dir, 's1.db');
    const seed = openStore(path);
    for (const [i, who_, points] of [[1, A, 120.5], [2, B, 44.25], [3, A, 7]]) {
      seed.recordDeposit({ txHash: '0x' + String(i).repeat(64), blockNumber: 100 + i, blockTime: (D0 + 1) * DAY + i, depositor: who_, amountWei: String(WAD), priorDepositCount: 0, points, activity: 'wrap' });
    }
    const read = (store) => {
      const counted = [D0, D0 + 1, D0 + 2, D0 + 3].map((d) => makeCounted({ store }).rows(d));
      const split = [...splitDayBudget(counted[1], 1000n * WAD, 3n * 10n ** 16n)].map(([a, v]) => [a, String(v)]);
      const tree = buildMerkleTree(rewardEntries(split.map(([address, v]) => ({ address, cumulativeWei: v }))));
      return JSON.stringify({ counted, split, tree, board: store.leaderboard(500), settle: store.loadSettleState() ?? null }, (k, v) => (typeof v === 'bigint' ? String(v) : v));
    };
    const off = read(seed);
    seed.db.pragma('wal_checkpoint(TRUNCATE)');
    const bytes = () => createHash('sha256').update(readFileSync(path)).update(existsSync(path + '-wal') ? readFileSync(path + '-wal') : '').digest('hex');
    const before = bytes();
    const m = startStarfishPoints({ env: { ...env, POINTS_STARFISH_DB_PATH: join(dir, 's1-starfish.db') }, client: fakeChain(), pointsDbPath: path, run: false });
    await m.service.cycle();
    m.service.refresh();
    assert.ok(get(m, '/starfish').body.totals.unlocking > 0, 'the run scored something');
    assert.equal(bytes(), before);
    assert.equal(read(seed), off);
    assert.equal(seed.countByActivity('starfish'), 0);
  });

  await test('season 1: the points service touches Starfish points only to mount their read routes (and, when the bucket is switched on, to feed it)', () => {
    const src = readFileSync(new URL('../worker-relay/src/points-indexer.js', import.meta.url), 'utf8');
    const code = src.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//'));
    const lines = code.filter((l) => /starfish/i.test(l));
    // The Starfish bucket (lib/points-sfbucket.js) is set up once in main(), only when POINTS_SFBUCKET_SCHEDULE, _POCKET_WEI and _END_SEC are all set, and then reads the ledger's service.
    const bucket = (l) => /sfbucket|SfBucket|SFBUCKET|Starfish bucket/.test(l);
    // Only the primary argument mentions Starfish. Check the surrounding fallback separately.
    const primary = 'process.env.POINTS_STARFISH_RPC_URL ? createPublicClient({ transport: http(process.env.POINTS_STARFISH_RPC_URL) }) : publicClient,';
    const at = code.indexOf(primary);
    assert.deepEqual(code.slice(at - 1, at + 3), [
      'client: withNotFoundFallback(',
      primary,
      'CFG.rpcUrls.slice(1).map((u) => createPublicClient({ transport: http(u) })),',
      '),',
    ]);
    assert.deepEqual(lines.filter((l) => !bucket(l)), [
      "import { startStarfishPoints } from './lib/points-starfish-service.js';",
      'let starfishPoints = null;',
      'if (starfishPoints?.handle(url, res, req)) return;',
      'starfishPoints = startStarfishPoints({',
      // Only the primary argument names Starfish. The wrapper and fallback list are checked above.
      primary,
    ]);
    assert.deepEqual(lines.filter(bucket), [
      "if (!starfishPoints) { log('Starfish bucket not started: it pays from the Starfish points, which are off (POINTS_STARFISH=1 and a private exclusion list)'); return null; }",
      "if (schedule.some((e) => e.createWei > 0n)) log('Starfish bucket: create= in POINTS_SFBUCKET_SCHEDULE pays nothing, only daily= and cap= are used');",
      'const b = createSfBucket({ ...lpDeps(store), ledger: starfishPoints.service, cfg: { schedule, pocketWei: set.pocketWei, endSec: set.endSec, minDay: Math.floor(CFG.pointsProgramStartSec / 86400) } });',
      'log(`Starfish bucket on: pocket ${formatTac(set.pocketWei)} TAC, until ${new Date(set.endSec * 1000).toISOString()}`);',
      "try { sfbucket = setupSfBucket(store); } catch (err) { log('Starfish bucket not started:', err?.message || err); sfbucket = null; }",
    ]);
    // the bucket's set-up leaves before it reads or creates anything unless all three settings are there
    const setup = src.slice(src.indexOf('function setupSfBucket('), src.indexOf('\n}\n', src.indexOf('function setupSfBucket(')));
    assert.match(setup, /if \(!set \|\| !CFG\.pointsProgramStartSec \|\| !schedule\.length\) return null;[\s\S]*createSfBucket\(/);
    const svc = readFileSync(new URL('../worker-relay/src/lib/points-starfish-service.js', import.meta.url), 'utf8');
    assert.doesNotMatch(svc, /points-store|recordDeposit|points-merkle|DISTRIBUTOR|writeContract|sendTransaction/);
  });
} finally { rmSync(dir, { recursive: true, force: true }); }

console.log(`\n${n} passed`);
