#!/usr/bin/env node
// dapp/trade/rates.js: what a coin was worth at a past moment, from Chainlink's rounds. Against a made-up feed with the two real ones' rhythm (a round an hour, and more when
// the price moves): what is asked for, what is kept, what a second visit asks, and that a rate is never wrong by more than the line between two rounds.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { roundOf, roundsToAsk, backTo, thin, rateAt, makeRates, historyRead, historyOf } from '../dapp/trade/rates.js';

let n = 0;
const ok = (s) => { console.log('  ok -', s); n++; };
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const roundHex = (phase, id, price, t) => '0x' + word((BigInt(phase) << 64n) | BigInt(id)) + word(Math.round(price * 1e8)) + word(t) + word(t) + word((BigInt(phase) << 64n) | BigInt(id));
const FEED = '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419', NOW = 1798800000, DAY = 86400;

// A feed: a round every `gap` seconds on average up to NOW, its price a slow wave with a fast one on it.
function makeFeed({ phase = 7, rounds = 4000, gap = 1640, base = 1500 } = {}) {
  const at = (id) => NOW - (rounds - id) * gap - ((id * 7919) % 600), px = (id) => base * (1 + 0.15 * Math.sin(id / 300) + 0.01 * Math.sin(id / 7));
  const log = [];
  const batch = async (calls) => {
    log.push(calls.length);
    return calls.map(({ to, data }) => {
      assert.equal(to, FEED); assert.equal(data.slice(0, 10), '0x9a6fc8f5');
      const asked = BigInt('0x' + data.slice(10)), ph = Number(asked >> 64n), id = Number(asked & ((1n << 64n) - 1n));
      return ph === phase && id >= 1 && id <= rounds ? roundHex(phase, id, px(id), at(id)) : null;
    });
  };
  const truth = (t) => { let id = rounds; while (id > 1 && at(id) > t) id--; return px(id); };
  return { at, px, log, batch, truth, rounds, latest: (id = rounds) => roundHex(phase, id, px(id), at(id)) };
}
const makeStore = () => { const m = new Map(); return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };

// ── one round ──
{
  const r = roundOf(roundHex(7, 1234, 1733.25, NOW));
  assert.deepEqual(r, { phase: '7', pt: [1234, NOW, 1733.25] });
  for (const bad of [null, '', '0x', '0x1234', roundHex(7, 1, 0, NOW), roundHex(7, 1, 1500, 0), '0x' + 'f'.repeat(320)]) assert.equal(roundOf(bad), null, String(bad).slice(0, 20));
  ok('a round is read as its number, time and price; an empty answer, a price of none and a negative one are not rounds');
}

// ── which rounds are asked for ──
{
  const ask = roundsToAsk(4000, 2300), gaps = ask.slice(1).map((r, i) => ask[i] - r);
  assert.equal(ask[0], 4000); assert.ok(ask.length < 220, `${ask.length} rounds for 2,300`);
  assert.ok(gaps.slice(0, 15).every((g) => g === 1), 'every one of the last hours'); assert.ok(gaps.every((g, i) => i === 0 || g >= gaps[i - 1]) && gaps.at(-1) <= 20, 'then further apart, never more than twenty rounds');
  assert.ok(4000 - ask.at(-1) >= 2300 - 20, 'as far back as asked');
  assert.deepEqual(roundsToAsk(4000, 2300, ask.map((r) => [r, 1, 1])), [], 'what is kept is not asked for again');
  assert.ok(roundsToAsk(5, 300).every((r) => r >= 1), 'never before the feed\'s first round');
  const long = roundsToAsk(40000, 20000); assert.ok(long.length < 420, `a history of years stays one read (${long.length})`);
  ok('the rounds asked for thin out with age, skip the kept ones, and stay a few hundred however far back');
}

// ── the rate at a time ──
{
  const pts = [[1, 100, 10], [2, 200, 20], [3, 300, 40]];
  assert.equal(rateAt(pts, 150), 15); assert.equal(rateAt(pts, 250), 30); assert.equal(rateAt(pts, 200), 20);
  assert.equal(rateAt(pts, 5), 10, 'before the first: the first'); assert.equal(rateAt(pts, 999), 40, 'after the last: the last');
  assert.equal(rateAt(pts), 40, 'with no time given: the last (a book\'s ask and bid are prices of now)');
  assert.equal(rateAt([], 5), null); assert.equal(rateAt(null, 5), null);
  assert.equal(backTo([[900, NOW - 10 * DAY, 1], [1000, NOW, 1]], NOW - 10 * DAY), 100, 'a kept round that old says how far back it is');
  const far = backTo([[900, NOW - 10 * DAY, 1], [1000, NOW, 1]], NOW - 20 * DAY); assert.ok(far >= 200 && far <= 240, `else the pace of the kept ones (${far})`);
  ok('a rate lies on the line between the rounds on either side of it');
}

// ── the whole history in one read ──
// The bytes `historyRead` sends, instruction by instruction (the stack is named from its bottom to its top). tUNTIL is when to stop, i how many rounds back.
const OPS = { ADD: 1, SUB: 3, DIV: 4, LT: 0x10, GT: 0x11, ISZERO: 0x15, OR: 0x17, SHL: 0x1b, TIMESTAMP: 0x42, POP: 0x50, MLOAD: 0x51, MSTORE: 0x52, JUMP: 0x56, JUMPI: 0x57, GAS: 0x5a, PUSH0: 0x5f, RETURN: 0xf3, STATICCALL: 0xfa };
for (let i = 1; i <= 16; i++) { OPS[`DUP${i}`] = 0x7f + i; OPS[`SWAP${i}`] = 0x8f + i; }
const listing = (feed, span, step) => `
  ${feed}                                          // feed
  0xfeaf968c 0xe0 SHL PUSH0 MSTORE                 // latestRoundData()
  0xa0 PUSH0 0x04 PUSH0 DUP5 GAS STATICCALL POP    // its answer at 0x00: number, price, start, time, number
  0x9a6fc8f5 0xe0 SHL 0xa0 MSTORE                  // getRoundData(
  ${span} TIMESTAMP SUB                            // feed until
  PUSH0 MLOAD PUSH0 0x0100                         // feed until newest i out
round:
  0x60 MLOAD                                       // feed until newest i out time
  PUSH0 MLOAD 0x8c SHL DUP2 0x64 SHL OR 0x20 MLOAD OR DUP3 MSTORE      // number << 140 | time << 100 | price, one word
  SWAP1 0x20 ADD SWAP1                             // feed until newest i out+32 time
  DUP5 GT @done JUMPI                              // old enough
  SWAP1 0x12 DUP2 DIV DUP1 ISZERO ADD              // feed until newest out i gap           (i / 18, and at least 1)
  DUP1 ${step} LT @wide JUMPI @next JUMP
wide:
  POP ${step}                                      // (and at most step)
next:
  ADD SWAP1                                        // feed until newest i+gap out
  DUP2 DUP4 SUB 0xa4 MSTORE                        // newest - i)
  0xa0 PUSH0 0x24 0xa0 DUP9 GAS STATICCALL @round JUMPI                // a round that is not there ends it
done:
  0x0100 SWAP1 SUB 0x0100 RETURN`;
function assemble(src) {
  const out = [], at = {}, later = [];
  for (const t of src.replace(/\/\/[^\n]*/g, '').split(/\s+/).filter(Boolean)) {
    if (t.endsWith(':')) { at[t.slice(0, -1)] = out.length; out.push(0x5b); } else if (t[0] === '@') { out.push(0x60, 0); later.push([out.length - 1, t.slice(1)]); } else if (t.startsWith('0x')) { const b = t.slice(2).match(/../g); out.push(0x5f + b.length, ...b.map((x) => parseInt(x, 16))); } else { assert.ok(t in OPS, t); out.push(OPS[t]); }
  }
  for (const [i, l] of later) out[i] = at[l];
  return '0x' + out.map((b) => b.toString(16).padStart(2, '0')).join('');
}
// Enough of the machine to run it: `view(data)` answers a call to the feed with hex, or null when it reverts.
function runs(code, { view, time }) {
  const c = Buffer.from(code.slice(2), 'hex'), st = [], mem = Buffer.alloc(1 << 16), W = 1n << 256n, M = W - 1n; let pc = 0, calls = 0;
  const pop = () => { assert.ok(st.length, 'stack'); return st.pop(); }, push = (v) => st.push(((v % W) + W) % W), n = () => Number(pop());
  for (let steps = 0; steps < 2e5; steps++) {
    const op = c[pc++];
    if (op >= 0x5f && op <= 0x7f) { const k = op - 0x5f; push(k ? BigInt('0x' + c.subarray(pc, pc + k).toString('hex')) : 0n); pc += k; }
    else if (op >= 0x80 && op <= 0x8f) push(st.at(-(op - 0x7f))); else if (op >= 0x90 && op <= 0x9f) { const j = st.length - 1 - (op - 0x8f); [st[j], st[st.length - 1]] = [st.at(-1), st[j]]; }
    else if (op === 1) push(pop() + pop()); else if (op === 3) push(pop() - pop()); else if (op === 4) { const a = pop(), b = pop(); push(b ? a / b : 0n); }
    else if (op === 0x10) push(pop() < pop() ? 1n : 0n); else if (op === 0x11) push(pop() > pop() ? 1n : 0n); else if (op === 0x15) push(pop() === 0n ? 1n : 0n); else if (op === 0x17) push(pop() | pop());
    else if (op === 0x1b) { const k = pop(); push((pop() << k) & M); } else if (op === 0x42) push(BigInt(time)); else if (op === 0x50) pop(); else if (op === 0x5a) push(10n ** 7n); else if (op === 0x5b) { /* a place to jump to */ }
    else if (op === 0x51) push(BigInt('0x' + mem.subarray(...((o) => [o, o + 32])(n())).toString('hex'))); else if (op === 0x52) { const o = n(); mem.write(pop().toString(16).padStart(64, '0'), o, 'hex'); }
    else if (op === 0x56 || op === 0x57) { const to = n(); if (op === 0x56 || pop()) { assert.equal(c[to], 0x5b, 'a jump lands on a place to jump to'); pc = to; } }
    else if (op === 0xfa) { pop(); assert.equal('0x' + pop().toString(16).padStart(40, '0'), FEED.toLowerCase()); const a = n(), al = n(), r = n(), rl = n(), got = view('0x' + mem.subarray(a, a + al).toString('hex')); calls++; if (got) Buffer.from(got.slice(2), 'hex').copy(mem, r, 0, rl); push(got ? 1n : 0n); }
    else if (op === 0xf3) { const o = n(), l = n(); return { out: '0x' + mem.subarray(o, o + l).toString('hex'), calls }; } else assert.fail(`no such instruction 0x${op?.toString(16)} at ${pc - 1}`);
  }
  assert.fail('it does not end');
}
const viewOf = (feed, phase = 7) => (data) => {
  if (data === '0xfeaf968c') return feed.latest();
  const asked = BigInt('0x' + data.slice(10)), id = Number(asked & ((1n << 64n) - 1n));
  return data.startsWith('0x9a6fc8f5') && Number(asked >> 64n) === phase && id >= 1 && id <= feed.rounds ? roundHex(phase, id, feed.px(id), feed.at(id)) : null;
};
const nodeOf = (feed, o = {}) => { const log = []; return { log, run: async (data) => { log.push(data); return o.answer ? o.answer(data) : runs(data, { view: viewOf(feed), time: o.time ?? NOW }).out; } }; };
{
  const pad = (v, n) => '0x' + v.toString(16).padStart(n * 2, '0');
  for (const [days, step] of [[43, 6], [200, 27], [1, 20]]) assert.equal(historyRead(FEED, days, step), assemble(listing(FEED.toLowerCase(), pad(days * DAY, 4), pad(step, 2))), `${days} days`);
  const feed = makeFeed(), { out, calls } = runs(historyRead(FEED, 43), { view: viewOf(feed), time: NOW }), got = historyOf(out), ids = got.pts.map((p) => p[0]), gaps = ids.slice(1).map((r, i) => r - ids[i]).reverse();
  assert.equal(got.phase, '7'); assert.equal(ids.at(-1), 4000, 'from the newest'); assert.ok(calls === ids.length && calls < 480, `${calls} rounds`);
  for (const [id, t, p] of got.pts) assert.ok(t === feed.at(id) && Math.abs(p - feed.px(id)) < 1e-7, `round ${id} as the feed has it`);
  assert.ok(got.pts[0][1] < NOW - 43 * DAY && got.pts[1][1] >= NOW - 43 * DAY, 'back to the first one older than asked, and no further');
  assert.ok(gaps.slice(0, 30).every((g) => g === 1) && gaps.every((g, i) => i === 0 || g >= gaps[i - 1]) && gaps.at(-1) === 6, 'every one of the last hours, then further apart, up to six rounds');
  assert.ok(out.length / 2 < 24576 && !/^0xef/i.test(out), 'small enough to come back as a call\'s answer');
  const young = makeFeed({ rounds: 50 }), all = historyOf(runs(historyRead(FEED, 43), { view: viewOf(young), time: NOW }).out); assert.ok(all.pts.length > 30 && all.pts[0][0] <= 3, 'a feed younger than that is read to its first round');
  assert.equal(historyOf(runs(historyRead(FEED, 43), { view: () => null, time: NOW }).out), null, 'no feed there: no history');
  const w = out.slice(2).match(/.{64}/g);
  for (const bad of [null, '', '0x', '0x' + w[0], '0x' + w.join('').slice(1), '0x' + [w[1], w[0]].join(''), '0x' + [w[0], w[0]].join(''), '0x' + [w[0], w[1].replace(/^0{9}0007/, '0000000000006')].join(''), '0x' + '0'.repeat(128), feed.latest()]) assert.equal(historyOf(bad), null, String(bad).slice(0, 30));
  const head = readFileSync(new URL('../dapp/trade/index.html', import.meta.url), 'utf8');
  assert.ok(head.includes(`["eth_call", [{"data":"${historyRead(FEED, 43)}"},"latest"]],`), 'the page\'s head sends this read (write it again there when it changes)');
  ok(`one call of ${historyRead(FEED, 43).length / 2 - 1} bytes brings six weeks back (${calls} rounds), each as the feed has it, and nothing else is taken for a history`);
}
{
  const feed = makeFeed(), store = makeStore(), since = Math.round(Date.now() / 1000) - 43 * DAY, lag = Math.round(Date.now() / 1000) - NOW;      // (the feed's own clock stands still: what is asked for is counted in days)
  const node = nodeOf(feed), a = makeRates({ feed: FEED, key: 'k', batch: feed.batch, run: node.run, store });
  await a.load(since);
  assert.equal(node.log.length, 1); assert.equal(node.log[0], historyRead(FEED, 43), 'the very call the head sends'); assert.equal(feed.log.length, 0, 'and not one round asked for by itself');
  assert.ok(a.reaches(since - lag), 'read before anything else was known'); assert.ok(Math.abs(a.at(NOW) - feed.px(4000)) < 1e-7); assert.equal(a.add(feed.latest()), true); assert.ok(a.reaches(since - lag));
  let worst = 0; for (let t = NOW - 43 * DAY; t < NOW; t += 3600 * 5) worst = Math.max(worst, Math.abs(a.at(t) / feed.truth(t) - 1)); assert.ok(worst < 0.03, `${(worst * 100).toFixed(2)}%`);
  // back a day and a half later: the chart can be drawn at once from what is kept, and the days since are then read, not drawn as a straight line
  const on = makeFeed({ rounds: 4080 }), old = JSON.parse(store.m.get('k')); old.pts = old.pts.map(([r, t, p]) => [r, t - 80 * 1640, p]); store.setItem('k', JSON.stringify(old));
  const again = nodeOf(on), b = makeRates({ feed: FEED, key: 'k', batch: on.batch, run: again.run, store }); b.add(on.latest());
  assert.ok(b.reaches(since - lag + 2 * DAY) && !b.whole(), 'far enough back, and with a hole in it, which the page waits for'); const mid = NOW - 60 * 1640, off = Math.abs(b.at(mid) / on.truth(mid) - 1); await b.load(since); assert.ok(b.whole()); assert.equal(again.log.length, 1); assert.equal(on.log.length, 0);
  assert.ok(Math.abs(b.at(mid) / on.truth(mid) - 1) < 0.004 && off > 0.004, `the hours in between are the feed's own (off by ${(off * 100).toFixed(2)}% before)`);
  // a tab left alone for the night: the rounds read while it is looked at leave no hole, the night does, and is read when it is looked at again
  const tab = makeRates({ feed: FEED, key: 'k', batch: feed.batch, run: nodeOf(feed).run, store: null }), at = (n, t) => roundHex(7, n, feed.px(n), t);
  await tab.load(since); for (let i = 1; i <= 5; i++) tab.add(at(4000 + i, NOW + i * 3000)); assert.ok(tab.whole(), 'a round every so often is no hole');
  tab.add(at(4030, NOW + 15000 + 10 * 3600)); assert.ok(!tab.whole() && tab.reaches(since - lag), 'ten hours with none is one'); tab.add(at(4031, NOW + 15000 + 11 * 3600)); assert.ok(!tab.whole(), 'and stays one when the next round comes');
  await tab.load(since); assert.ok(tab.whole());
  ok('with that read a first visit asks once, before it knows a thing of the feed, and a later one fills in the time since');
}
{
  // no node runs such a call, or one answers something else: round by round, as ever, and the call is not tried again
  const since = Math.round(Date.now() / 1000) - 43 * DAY, t0 = NOW - 43 * DAY;
  for (const [how, answer] of [['refused', () => { throw new Error('invalid request'); }], ['empty', () => '0x'], ['another question\'s answer', () => roundHex(7, 1, 1500, NOW)]]) {
    const feed = makeFeed(), node = nodeOf(feed, { answer }), r = makeRates({ feed: FEED, key: 'k', batch: feed.batch, run: node.run, store: null });
    await r.load(since); assert.equal(r.size(), 0, how); r.add(feed.latest()); await r.load(t0); assert.ok(r.reaches(t0), how); assert.equal(node.log.length, 1, how); assert.ok(feed.log.length >= 1);
  }
  // one that needs more of the past than the read under way is not answered with less
  const feed = makeFeed({ rounds: 9000 }), node = nodeOf(feed), r = makeRates({ feed: FEED, key: 'k', batch: feed.batch, run: node.run, store: null }), far = since - 60 * DAY;
  const first = r.load(since), same = r.load(since + 3600), more = r.load(far); assert.equal(first, same); assert.notEqual(first, more); await first; assert.equal(node.log.length, 1); await more; assert.equal(node.log.length, 2); assert.ok(r.reaches(t0 - 60 * DAY));
  ok('a node that will not run it costs one try; a longer history asked for meanwhile is read as well');
}

// ── a first visit, a second one, and one after a week away ──
{
  const feed = makeFeed(), store = makeStore(), since = NOW - 43 * DAY;
  const make = () => makeRates({ feed: FEED, key: 'k', batch: feed.batch, store, perHour: 2.6 });
  const a = make();
  assert.equal(a.at(NOW), null); assert.equal(a.reaches(since), false);
  assert.equal(a.add(null), false); assert.equal(a.add(feed.latest()), true); assert.equal(a.reaches(since), false, 'today\'s rate alone is not a history');
  await Promise.all([a.load(since), a.load(since)]);
  assert.equal(feed.log.length, 1, `two that ask at once share one read (${feed.log})`); assert.ok(feed.log[0] < 320, `${feed.log[0]} rounds`);
  assert.ok(a.reaches(since));
  let worst = 0; for (let t = since; t < NOW; t += 3600 * 5) worst = Math.max(worst, Math.abs(a.at(t) / feed.truth(t) - 1));
  assert.ok(worst < 0.03, `never further than ${(worst * 100).toFixed(2)}% from the round in force`);
  const kept = store.m.get('k'); assert.ok(kept.length < 12000, `${kept.length} bytes kept`);

  const b = make(); b.add(feed.latest());
  assert.ok(b.reaches(since), 'a second visit has it all before it asks'); await b.load(since);
  assert.equal(feed.log.length, 1, 'and asks for nothing');

  // a week away: the feed went on, and what is kept ends a week ago
  const on = makeFeed({ rounds: 4000 + 370 }); const shifted = { ...on, latest: () => on.latest() };
  const old = JSON.parse(kept); old.pts = old.pts.map(([r, t, p]) => [r, t - 7 * DAY, p]); store.setItem('k', JSON.stringify(old));
  const c = makeRates({ feed: FEED, key: 'k', batch: on.batch, store, perHour: 2.6 });
  c.add(shifted.latest());
  assert.equal(c.reaches(since), false, 'a week with no rounds in it is a hole, not a straight line');
  await c.load(since); assert.ok(c.reaches(since)); assert.ok(on.log[0] <= 180, `only the week is asked for (${on.log[0]})`);
  ok('the first visit reads the history once, the next one reads nothing, and a week away reads that week');
}

// ── a chain that does not answer, a store that refuses, a new aggregator ──
{
  const feed = makeFeed();
  const down = makeRates({ feed: FEED, key: 'k', batch: async () => { throw new Error('down'); }, store: null });
  down.add(feed.latest()); await assert.rejects(down.load(NOW - 30 * DAY), /down/); assert.ok(Math.abs(down.at(NOW) - feed.px(4000)) < 1e-6, 'today\'s rate still stands'); assert.equal(down.reaches(NOW - 30 * DAY), false);
  const empty = makeRates({ feed: FEED, key: 'k', batch: async (c) => c.map(() => null), store: null }); empty.add(feed.latest()); await empty.load(NOW - 30 * DAY); assert.equal(empty.size(), 1);
  const walls = makeRates({ feed: FEED, key: 'k', batch: feed.batch, store: { getItem() { throw new Error('no storage'); }, setItem() { throw new Error('full'); } } });
  walls.add(feed.latest()); await walls.load(NOW - 30 * DAY); assert.ok(walls.reaches(NOW - 30 * DAY), 'a browser that keeps nothing still gets the history');
  // an answer to another question (a node that mixes them up) is not taken
  const mixed = makeRates({ feed: FEED, key: 'k', batch: async (c) => (await feed.batch(c)).reverse(), store: null }); mixed.add(feed.latest()); await mixed.load(NOW - 30 * DAY); assert.ok(mixed.size() <= 2, `${mixed.size()}`);
  // the feed moves to a new aggregator: its rounds count from one again, and the old ones keep their times and prices
  const s = makeStore(), old = makeRates({ feed: FEED, key: 'k', batch: feed.batch, store: s }); old.add(feed.latest()); await old.load(NOW - 43 * DAY);
  const next = makeFeed({ phase: 8, rounds: 4 }), moved = makeRates({ feed: FEED, key: 'k', batch: next.batch, store: s });
  moved.add(roundHex(8, 4, 1600, NOW + 3600)); assert.ok(moved.reaches(NOW - 43 * DAY)); assert.ok(Math.abs(moved.at(NOW - 20 * DAY) / feed.truth(NOW - 20 * DAY) - 1) < 0.03); assert.equal(moved.at(NOW + 7200), 1600);
  s.setItem('k', '{"v":1,"feed":"another","phase":"7","pts":[[1,1,1],[2,2,2]]}'); assert.equal(makeRates({ feed: FEED, key: 'k', batch: feed.batch, store: s }).size(), 0, 'another feed\'s history is not this one\'s');
  s.setItem('k', 'not json'); assert.equal(makeRates({ feed: FEED, key: 'k', batch: feed.batch, store: s }).size(), 0);
  ok('with the chain down, no storage, mixed-up answers or a new aggregator, a rate is either right or not claimed');
}

// ── what is kept stays small ──
{
  const many = Array.from({ length: 9000 }, (_, i) => [i + 1, NOW - (9000 - i) * 1600, 1500 + i / 10]), few = thin(many);
  assert.ok(few.length <= 1200 && few.at(-1)[0] === 9000, `${few.length} of 9,000`); assert.ok(few.every((p, i) => i === 0 || p[1] > few[i - 1][1]), 'in order');
  ok('a year of visits keeps a few hundred rounds');
}

console.log(`\n${n} trade-rates checks passed`);
