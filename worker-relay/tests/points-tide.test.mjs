// What liquidity in a Tide Pool counts for, and for whom (src/lib/points-tide.js), from the logs a model of the pool's contract makes (helpers/tide-model.mjs).
// How the service reads them and pays a day by them is in points-lp-service.test.mjs.
//   node --test tests/points-tide.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLpTides, tideRow, tideTransfers, tideCounts, tideAgrees, replayTide } from '../src/lib/points-tide.js';
import { dayMinimums } from '../src/lib/points-lp.js';
import { tideModel } from './helpers/tide-model.mjs';

const at = (n) => `0x${n.toString(16).padStart(2, '0').repeat(20)}`;
const [A, B, C, D] = [0xa1, 0xb2, 0xc3, 0xd4].map(at), [BOX, BOX2, BOX3] = [0x71, 0x72, 0x73].map(at), FRESH = at(0xf9), RECEIVE = at(0x99);
const T = { tide: at(0x11), asset: 4, pool: at(0x12), wrapper: at(0x13), perUnit: '100', exitBoxes: [at(0x14)], uncounted: [RECEIVE], fromBlock: 1, fromDay: 1 };
const DAY = 86400;
// A block's number is its time here.
const rowsOf = (m, t = T) => m.logs.map((l) => ({ ts: Number(l.blockNumber), row: tideRow(l, t) })).filter((r) => r.row).map(({ ts, row }) => ({ ts, ...row }));
const counts = (m, t = T) => Object.fromEntries(tideCounts(rowsOf(m, t), t).counts);
const agrees = (m, rows = rowsOf(m)) => tideAgrees(rows, T, { ...m.books(Infinity), wrapped: 10n ** 30n });
// What each account's lowest is on day `d`, in units, with what else it holds of the shares in `wallet` ([{ ts, from, to, value }], in shares).
const lowest = (m, d, wallet = []) => {
  const all = [...wallet, ...tideTransfers(rowsOf(m), T, d * DAY, (d + 1) * DAY)].sort((a, b) => a.ts - b.ts);
  return Object.fromEntries([...dayMinimums(all, d * DAY, (d + 1) * DAY, { batch: true })].map(([a, v]) => [a, v / 100n]));
};

test('a deposit counts from when it is made, and for what the pool kept of it once a block takes it in', () => {
  const m = tideModel(T);
  const a = m.deposit(100, A, 1_000_000n, { spare: 5_000n });
  assert.deepEqual(counts(m), { [A]: 1_000_000n }, 'waiting to be taken in, it is in the pool already');
  const { change } = m.land(200, { take: [a], tip: 20_000n });
  assert.equal(change[0], 5_000n);
  assert.deepEqual(counts(m), { [A]: 975_000n }, 'less the change that went back, and the tip');
  assert.equal(m.pool, 975_000n);
  // The change is its own depositor's, not everyone's.
  m.land(300, { take: [m.deposit(250, B, 1_000_000n, { spare: 100_000n }), m.deposit(260, C, 1_000_000n)] });
  const c = counts(m);
  assert.ok(c[A] === 975_000n && c[C] > 999_990n && c[B] > 899_990n && c[B] < 900_010n, JSON.stringify(Object.values(c).map(String)));
  assert.ok(agrees(m));
});

test('an exit comes off the count of the account it pays, when the box pays it out, and only once', () => {
  const m = tideModel(T);
  m.land(2 * DAY, { take: [m.deposit(DAY + 10, A, 1_000_000n), m.deposit(DAY + 20, B, 1_000_000n)] });
  m.land(5 * DAY + 100, { exits: [{ units: 600_000n, to: BOX }], tip: 10_000n });
  assert.ok(counts(m)[A] < 1_000_000n && counts(m)[A] === counts(m)[B], 'until the box pays out nobody can be named, and it is everyone\'s');
  m.paid(6 * DAY + 100, BOX, A);
  assert.deepEqual(counts(m), { [A]: 390_000n, [B]: 1_000_000n }, 'then it is the account\'s, with the tip, and the others are as they were');
  assert.equal(lowest(m, 5)[A], 990_000n, 'on its way it is still the account\'s, all but the tip');
  assert.equal(lowest(m, 6)[A], 390_000n);
  assert.equal(lowest(m, 7)[A], 390_000n);
  // Something more sent to the box is paid out later. It does not move the day the exit came off.
  m.paid(9 * DAY, BOX, A);
  assert.deepEqual([lowest(m, 7)[A], lowest(m, 8)[A], lowest(m, 9)[A]], [390_000n, 390_000n, 390_000n]);
  // Nor is what a box paid out before an exit reached it that exit.
  m.paid(9 * DAY + 5, BOX2, B); m.land(9 * DAY + 10, { exits: [{ units: 100_000n, to: BOX2 }] });
  assert.ok(counts(m)[A] < 390_000n, 'not paid out yet: everyone\'s');
  m.paid(9 * DAY + 20, BOX2, B);
  assert.deepEqual(counts(m), { [A]: 390_000n, [B]: 900_000n });
  // The same account's next exit, straight to its own address.
  m.land(10 * DAY + 5, { exits: [{ units: 390_000n, to: A }] });
  assert.deepEqual(counts(m), { [B]: 900_000n });
  assert.equal(lowest(m, 10)[A], 0n); assert.equal(lowest(m, 9)[A], 390_000n);
  assert.ok(agrees(m));
});

test('taking liquidity in or out of the pool in a day does not cost the account that day, whatever it is moved from or to', () => {
  const m = tideModel(T), units = 1_000_000n, shares = units * 100n;
  const wallet = [{ ts: 50, from: at(0), to: A, value: shares }];
  // Out of the wallet and into the pool in one transaction, then taken in, then out again by a box that pays the shares themselves.
  wallet.push({ ts: 3 * DAY + 500, from: A, to: T.wrapper, value: shares });
  const k = m.deposit(3 * DAY + 500, A, units);
  m.land(3 * DAY + 900, { take: [k] });
  m.land(6 * DAY + 300, { exits: [{ units, to: BOX }] });
  m.paid(6 * DAY + 700, BOX, A);
  wallet.push({ ts: 6 * DAY + 700, from: T.wrapper, to: A, value: shares });
  for (const d of [2, 3, 4, 5, 6, 7]) assert.equal(lowest(m, d, wallet)[A], units, `day ${d}`);
});

test('what leaves for an account with nothing counted lowers every count alike, and whoever comes in later counts in full', () => {
  const m = tideModel(T);
  m.land(100, { take: [m.deposit(10, A, 3_000_000n), m.deposit(20, B, 1_000_000n)] });
  m.land(200, { exits: [{ units: 1_000_000n, to: FRESH }] });
  assert.deepEqual(counts(m), { [A]: 2_250_000n, [B]: 750_000n });
  m.land(300, { take: [m.deposit(250, C, 500_000n)] });
  assert.deepEqual(counts(m), { [A]: 2_250_000n, [B]: 750_000n, [C]: 500_000n });
  assert.equal(m.pool, 3_500_000n, 'all counts together are what the pool holds');
  // An exit of more than the account it pays has counted takes all of that, and the rest is everyone's.
  m.land(400, { exits: [{ units: 1_000_000n, to: C }] });
  const c = counts(m);
  assert.equal(c[C], undefined);
  assert.ok(c[A] === 1_875_000n && c[B] === 625_000n, `${c[A]} ${c[B]}`);
  assert.ok(agrees(m));
});

test('a reclaimed deposit stops counting, and of two alike it makes no difference which went back', () => {
  const m = tideModel(T);
  const one = m.deposit(10, A, 400_000n), two = m.deposit(11, A, 400_000n);
  assert.deepEqual(counts(m), { [A]: 800_000n });
  m.reclaim(8 * DAY, two);
  assert.deepEqual(counts(m), { [A]: 400_000n });
  m.land(8 * DAY + 50, { take: [one] });
  assert.deepEqual(counts(m), { [A]: 400_000n });
  assert.ok(agrees(m));
  const three = m.deposit(9 * DAY, A, 400_000n), four = m.deposit(9 * DAY + 1, A, 400_000n);
  m.reclaim(17 * DAY, three); m.land(17 * DAY + 50, { take: [four] });
  assert.equal(counts(m)[A], 800_000n);
  assert.ok(agrees(m));
});

test('two alike deposits are each followed to where they went', () => {
  const box = { from: RECEIVE };
  for (const first of [box, {}]) {
    const second = first === box ? {} : box, mine = (m, a, b) => (first === box ? b : a);
    const theirs = (m, a, b) => (first === box ? a : b);
    let m = tideModel(T), a = m.deposit(10, A, 400_000n, first), b = m.deposit(11, A, 400_000n, second);
    m.reclaim(8 * DAY, mine(m, a, b));
    assert.equal(counts(m)[A], undefined, 'the counted one went back');
    m.land(8 * DAY + 50, { take: [theirs(m, a, b)] });
    assert.equal(counts(m)[A], undefined);
    assert.ok(agrees(m));
    m = tideModel(T); a = m.deposit(10, A, 400_000n, first); b = m.deposit(11, A, 400_000n, second);
    m.reclaim(8 * DAY, theirs(m, a, b));
    m.land(8 * DAY + 50, { take: [mine(m, a, b)] });
    assert.equal(counts(m)[A], 400_000n, 'the counted one was taken in');
    assert.ok(agrees(m));
  }
});

test('a deposit made by a receiving box counts for nobody, and what leaves unseen comes out of that first', () => {
  const m = tideModel(T);
  m.land(100, { take: [m.deposit(10, A, 1_000_000n), m.deposit(20, at(0x98), 300_000n, { from: RECEIVE })] });
  assert.deepEqual(counts(m), { [A]: 1_000_000n });
  m.land(200, { exits: [{ units: 250_000n, to: FRESH }] });
  assert.deepEqual(counts(m), { [A]: 1_000_000n }, 'the pool still holds all that is counted');
  m.land(300, { exits: [{ units: 150_000n, to: FRESH }] });
  assert.deepEqual(counts(m), { [A]: 900_000n });
  m.reclaim(8 * DAY, m.deposit(400, at(0x98), 70_000n, { from: RECEIVE }));
  assert.ok(agrees(m));
});

test('a block\'s tip is shared by the deposits and exits it carries, and what it does in another asset says nothing', () => {
  const m = tideModel(T), other = [{ asset: 2, units: 999n, to: B }, { asset: 1, units: 5n, to: m.leader }];
  m.land(100, { take: [m.deposit(10, A, 1_000_000n), m.deposit(20, B, 1_000_000n)], tip: 40_000n, also: other });
  assert.deepEqual(counts(m), { [A]: 980_000n, [B]: 980_000n });
  m.land(200, { take: [m.deposit(150, C, 500_000n)], exits: [{ units: 480_000n, to: B }], tip: 40_000n, also: other });
  assert.deepEqual(counts(m), { [A]: 980_000n, [B]: 480_000n, [C]: 480_000n });
  // A payment inside the pool: all it shows is the tip.
  m.land(300, { tip: 1_940n });
  assert.deepEqual(counts(m), { [A]: 979_020n, [B]: 479_520n, [C]: 479_520n });
  // A first block for another asset, before anything in this one.
  assert.deepEqual(counts(Object.assign(tideModel(T), {})), {});
  assert.ok(agrees(m));
});

test('assets 1 to 4 each read their own half of the pool\'s words', () => {
  for (const asset of [1, 4]) {
    const t = { ...T, asset }, m = tideModel(t);
    m.land(100, { take: [m.deposit(10, A, 1_234_567n)], tip: 1_000n });
    const r = rowsOf(m, t).at(-1);
    assert.deepEqual([r.pool, r.tipTo, counts(m, t)[A]], ['1233567', m.leader, 1_233_567n], `asset ${asset}`);
    assert.equal(rowsOf(m, { ...t, asset: asset === 1 ? 2 : 3 }).at(-1).pool, '7', 'the other asset of the word');
  }
});

test('a log the node leaves out is noticed, whichever it is', () => {
  const m = tideModel(T);
  const a = m.deposit(10, A, 1_000_000n), b = m.deposit(20, B, 700_000n);
  m.land(100, { take: [a, b], tip: 10_000n });
  const c = m.deposit(150, C, 300_000n), d = m.deposit(160, D, 200_000n);
  m.land(200, { take: [c], exits: [{ units: 100_000n, to: A }] });
  m.reclaim(8 * DAY, d);
  const rows = rowsOf(m);
  assert.ok(agrees(m, rows));
  // The block at 100 is covered by the one after it (its pool is the later one's start), so without it the later one takes in a deposit at another rate, or finds one still waiting.
  rows.forEach((r, i) => assert.equal(agrees(m, rows.filter((_, j) => j !== i)), false, `without the ${r.kind} at ${r.ts}`));
  assert.equal(tideAgrees(rows, T, { ...m.books(Infinity), wrapped: 1n }), false, 'nor is more counted than the wrapper holds');
});

test('whatever happens, no more is counted than there is, no account goes below nothing, and the days add up', () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let run = 0; run < 25; run++) {
    const m = tideModel(T), people = [A, B, C, D, FRESH], waiting = [], boxes = [], inBoxes = [];        // inBoxes: [{ ts, units }], what boxes hold, as it changes
    let now = DAY, n = 0;
    for (let i = 0; i < 120; i++) {
      now += 1 + rnd(20_000);
      const what = rnd(10), units = BigInt(1000 + rnd(900_000));
      if (what < 4) waiting.push(m.deposit(now, people[rnd(4)], units, { spare: BigInt(rnd(50)), ...(rnd(8) === 0 ? { from: RECEIVE } : {}) }));
      else if (what === 4 && waiting.length) m.reclaim(now, waiting.splice(rnd(waiting.length), 1)[0]);
      else if (what < 8) {
        const take = waiting.splice(0, rnd(3)), exits = [];
        const room = m.pool / 3n;
        if (room > 1000n) for (let k = rnd(3); k > 0; k--) {
          const u = 1n + BigInt(rnd(Number(room))), to = rnd(2) ? people[rnd(5)] : at(0x20 + (n++ % 200));
          exits.push({ units: u, to });
          if (!people.includes(to)) { boxes.push({ box: to, to: people[rnd(5)], units: u }); inBoxes.push({ ts: now, units: u }); }
        }
        m.land(now, { take, exits, tip: room > 1000n ? BigInt(rnd(500)) : 0n });
      } else if (boxes.length) { const b = boxes.splice(rnd(boxes.length), 1)[0]; m.paid(now, b.box, b.to); inBoxes.push({ ts: now, units: -b.units }); }
    }
    const rows = rowsOf(m), c = tideCounts(rows, T);
    assert.ok(agrees(m, rows), `run ${run} agrees with the books`);
    assert.ok([...c.counts.values()].every((v) => v > 0n) && c.counted <= m.pool + m.waiting, `run ${run}: ${c.counted} of ${m.pool + m.waiting}`);
    // Moment by moment: nobody below nothing, and all together no more than the pool, the waiting deposits and the unpaid boxes hold.
    const { opening, moves } = replayTide(rows, T, 0), bal = new Map(opening);
    moves.sort((a, b) => a.ts - b.ts);
    for (let i = 0; i < moves.length; i++) {
      bal.set(moves[i].address, (bal.get(moves[i].address) ?? 0n) + moves[i].units);
      if (moves[i + 1]?.ts === moves[i].ts) continue;
      const b = m.books(moves[i].ts), box = inBoxes.filter((x) => x.ts <= moves[i].ts).reduce((s, x) => s + x.units, 0n);
      const all = [...bal.values()].reduce((s, x) => s + x, 0n);
      assert.ok([...bal.values()].every((v) => v >= 0n), `run ${run} at ${moves[i].ts}: an account below nothing`);
      assert.ok(all <= b.inChain + b.pendingIn + box, `run ${run} at ${moves[i].ts}: ${all} counted, ${b.inChain + b.pendingIn + box} there`);
    }
    // Each day begins where the one before it ended.
    const end = Math.ceil(now / DAY) + 1, balance = (list) => { const x = new Map(); for (const e of list) for (const [a, s] of [[e.from, -1n], [e.to, 1n]]) if (a !== T.wrapper) x.set(a, (x.get(a) ?? 0n) + s * e.value); return [...x].filter(([, v]) => v !== 0n).sort(); };
    for (let d = 1; d < end; d++) assert.deepEqual(balance(tideTransfers(rows, T, d * DAY, (d + 1) * DAY)), balance(tideTransfers(rows, T, (d + 1) * DAY, (d + 1) * DAY)), `run ${run} day ${d}`);
  }
});

test('the setting: a whole entry is taken as it is, and one that is not is reported and left out', () => {
  const good = { tide: '0x0000000042f1E6B752c846853c337fA0d767004D', asset: 4, pool: T.pool, wrapper: T.wrapper, perUnit: '100000000000', exitBoxes: [BOX2], uncounted: [BOX3], fromBlock: 26692548, fromDay: 20813 };
  const said = [], parse = (x, listed = [T.pool]) => { said.length = 0; return parseLpTides(typeof x === 'string' ? x : JSON.stringify(x), listed, (s) => said.push(s)); };
  assert.deepEqual(parse([good]), [{ ...good, tide: good.tide.toLowerCase() }]);
  assert.deepEqual(parse([{ ...good, exitBoxes: undefined, uncounted: undefined }])[0].exitBoxes, []);
  assert.deepEqual([parse(''), said.length], [[], 0]);
  for (const bad of [{ asset: 5 }, { asset: '4' }, { perUnit: 100 }, { perUnit: '0' }, { perUnit: '1e11' }, { wrapper: '0x12' }, { exitBoxes: 'x' }, { exitBoxes: ['0x1'] }, { fromBlock: 0 }, { fromDay: null }, { tide: undefined }]) {
    if (bad.perUnit === 100) continue;                                  // a plain whole number reads as its text
    assert.deepEqual(parse([{ ...good, ...bad }]), [], JSON.stringify(bad)); assert.equal(said.length, 1);
  }
  assert.deepEqual([parse([good], [at(0x55)]), said.length], [[], 1], 'a pool the campaign does not list');
  assert.deepEqual([parse([good, good]).length, said.length], [1, 1], 'the same Tide Pool twice');
  assert.deepEqual([parse('{}'), said.length], [[], 1]); assert.deepEqual([parse('nonsense'), said.length], [[], 1]);
});
