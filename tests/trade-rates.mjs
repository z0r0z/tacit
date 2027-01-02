#!/usr/bin/env node
// dapp/trade/rates.js: what a coin was worth at a past moment, from Chainlink's rounds. Against a made-up feed with the two real ones' rhythm (a round an hour, and more when
// the price moves): what is asked for, what is kept, what a second visit asks, and that a rate is never wrong by more than the line between two rounds.
import assert from 'node:assert';
import { roundOf, roundsToAsk, backTo, thin, rateAt, makeRates } from '../dapp/trade/rates.js';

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
