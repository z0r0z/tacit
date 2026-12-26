// The one-file wallet's price line under "Receive as" (src/quotes.js): a coin picked is priced at once, typing waits for a pause, an amount typed over
// is never priced, and a price read in the last twenty seconds is not asked for again.
//   node --test tests/tacit-v2-dapp-quotes.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeQuotes } from '../build/tacit-v2-dapp/src/quotes.js';

// a clock and timers moved by hand
function bench(opts = {}) {
  let now = 1_000, n = 0; const timers = new Map();
  const quotes = makeQuotes({ now: () => now, later: (f, ms) => { timers.set(++n, { f, at: now + ms }); return n; }, never: (t) => { timers.delete(t); }, ...opts });
  const pass = async (ms) => { now += ms; for (const [k, t] of [...timers]) if (t.at <= now) { timers.delete(k); await t.f(); } };
  return { quotes, pass, waiting: () => timers.size, at: () => now };
}

test('a coin picked is priced at once; an amount being typed waits for a pause, and only the last one typed is priced', async () => {
  const { quotes, pass, waiting } = bench();
  const read = [], done = [];
  const ask = (key, typing) => quotes.ask(key, typing, async () => { read.push(key); return { q: 99n }; }, (p) => done.push(p));
  ask('usdc:100', false);
  await pass(0);
  assert.deepEqual(read, ['usdc:100'], 'no wait for a press on a coin');
  assert.deepEqual(done.map((p) => [p.key, p.q]), [['usdc:100', 99n]]);
  ask('usdc:1', true); await pass(100); ask('usdc:12', true); await pass(100); ask('usdc:125', true);
  assert.equal(waiting(), 1, 'one ask waits, the newest');
  await pass(249);
  assert.deepEqual(read, ['usdc:100'], 'nothing is read while the typing goes on');
  await pass(1);
  assert.deepEqual(read, ['usdc:100', 'usdc:125'], 'the amounts typed over were never priced');
  quotes.ask('usdc:9', true, async () => { read.push('usdc:9'); return { q: 1n }; }, () => done.push('late'));
  quotes.drop(); await pass(1000);
  assert.ok(!read.includes('usdc:9') && !done.includes('late'), 'an ask that was dropped reads nothing');
});

test('a price is kept twenty seconds and given again without asking; one that could not be read is not kept', async () => {
  const { quotes, pass, at } = bench();
  const done = [];
  quotes.ask('usdc:100', false, async () => ({ q: 99n, asked: 5n }), (p) => done.push(p));
  await pass(0);
  assert.deepEqual(quotes.fresh('usdc:100'), { q: 99n, thin: false, asked: 5n, key: 'usdc:100', at: at() });
  assert.equal(quotes.fresh('usdt:100'), null, 'another coin has its own price');
  await pass(19_999);
  assert.equal(quotes.fresh('usdc:100')?.q, 99n, 'still given just under twenty seconds on');
  await pass(1);
  assert.equal(quotes.fresh('usdc:100'), null, 'and not after');
  // a pool too thin is an answer, and is kept; no answer is not
  quotes.ask('bold:5', false, async () => ({ thin: true }), (p) => done.push(p)); await pass(0);
  assert.equal(quotes.fresh('bold:5')?.thin, true);
  quotes.ask('usde:5', false, async () => { throw new Error('no endpoint answered'); }, (p) => done.push(p)); await pass(0);
  assert.deepEqual([done.at(-1).key, done.at(-1).q, done.at(-1).thin], ['usde:5', null, false], 'the caller is told there is no price');
  assert.equal(quotes.fresh('usde:5'), null, 'so the next look asks again');
  quotes.ask('usds:5', false, async () => ({ q: 0n }), (p) => done.push(p)); await pass(0);
  assert.equal(quotes.fresh('usds:5'), null, 'an empty price is not kept either');
});

test('old prices are thrown away once there are many', async () => {
  const { quotes, pass } = bench({ most: 5 });
  for (let i = 0; i < 5; i++) { quotes.ask(`usdc:${i}`, false, async () => ({ q: 1n }), () => {}); await pass(0); }
  await pass(20_000);
  quotes.ask('usdc:new', false, async () => ({ q: 2n }), () => {}); await pass(0);
  assert.equal(quotes.fresh('usdc:new')?.q, 2n);
  // (the five old ones are past their time whether or not they are still held; what matters is that none is given)
  for (let i = 0; i < 5; i++) assert.equal(quotes.fresh(`usdc:${i}`), null);
});
