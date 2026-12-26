// The main site's card says what a waiting spend is doing from what the leader told it (GET /fee `estimateSeconds`, GET /state `height` and `pending`): no stage is made up
// from the clock, and without an estimate the card says "usually a few minutes" rather than a number of its own.
//   node --test tests/starfish-perf-card.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const src = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
const part = (a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)));
const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);
const S = { fee: null, leader: null };
const { progressAt, queueLine, usual } = runInNewContext(part('const USUAL =', 'function tickBars(') + ';({ progressAt, queueLine, usual })', { S, Date: { now: () => NOW } });
const at = (secondsAgo, sent = false) => progressAt(NOW - secondsAgo * 1000, sent);
const reset = (o = {}) => { S.fee = null; S.leader = null; Object.assign(S, o); };

test('without an estimate from the leader the card promises no number', () => {
  reset();
  assert.equal(usual(), 5.5 * 60e3);
  assert.equal(at(60).left, 'usually a few minutes');
  assert.equal(at(60).label, 'In the queue for a block');
});

test('the leader\'s estimate sets the bar and the time left', () => {
  reset({ fee: { estimateSeconds: 120 } });
  assert.equal(usual(), 120_000);
  assert.equal(at(30).left, '~2 min');
  assert.equal(at(100).left, 'about a minute');
  assert.equal(at(150).left, '2 min so far');
  assert.ok(at(30).p > 0.04 && at(30).p < at(100).p, 'the bar moves on');
});

test('the queue line is the leader\'s next block and the spends waiting, and only what it gave', () => {
  reset({ leader: { height: 357, pending: 3, time: 1 } });
  assert.equal(queueLine(), 'block 358 \u00b7 3 waiting');
  assert.equal(at(60).label, 'In the queue for a block (block 358 \u00b7 3 waiting)');
  reset({ leader: { height: 357, pending: 0 } });
  assert.equal(queueLine(), 'block 358');
  reset({ leader: { pending: 2 } });
  assert.equal(queueLine(), '2 waiting');
  reset({ leader: { height: '', pending: null } });
  assert.equal(queueLine(), '');
  reset();
  assert.equal(queueLine(), '');
});

test('a wait far past the estimate is said plainly and calmly, and a deposit waiting for Ethereum says so', () => {
  reset({ fee: { estimateSeconds: 120 } });
  assert.equal(at(120 * 2.74).label, 'In the queue for a block');
  assert.equal(at(120 * 2.75).label, 'Taking longer than usual. Still safe');
  assert.equal(at(30, true).label, 'Waiting for Ethereum to confirm');
});

test('the card no longer shows stages it made up from the clock', () => {
  reset();
  for (const s of [1, 20, 60, 200, 330, 900]) assert.doesNotMatch(at(s).label, /Securing|Proving privately|Settling on Ethereum/);
});
