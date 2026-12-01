// The dot on $TAC is for a governance vote that is open and that this browser has not shown (dapp/gov-open.js keeps the two lists, dapp/chrome.js
// reads them). What is open is what the API lists as active and not yet over; listing or opening a proposal is showing it; a page that is not the
// Govern page asks at most once in half an hour.
//   node --test tests/gov-open.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { GOV_OPEN, GOV_SEEN, openOf, keepOpen, markSeen, unseen, refreshOpen } from '../dapp/gov-open.js';

const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, _m: m }; };
const NOW = 1_800_000_000_000, S = NOW / 1000;
const P = (id, o = {}) => ({ id, status: 'active', voting_ends_at: S + 3600, ...o });
const A = 'aa'.repeat(32), B = 'bb'.repeat(32), C = 'cc'.repeat(32);

test('open is active and not yet over', () => {
  assert.deepEqual(openOf([P(A), P(B, { status: 'closed' }), P(C, { voting_ends_at: S - 1 }), null, { status: 'active' }], NOW), [{ id: A, ends: S + 3600 }]);
  assert.deepEqual(openOf(null, NOW), []);
});

test('an open vote counts until the Govern page has shown it, and stops counting when it ends', () => {
  const m = mem();
  assert.equal(unseen({ mem: m, now: NOW }), 0, 'nothing read yet: no dot');
  keepOpen([P(A), P(B)], { mem: m, now: NOW });
  assert.equal(unseen({ mem: m, now: NOW }), 2);
  markSeen([A], { mem: m });
  assert.equal(unseen({ mem: m, now: NOW }), 1);
  assert.equal(unseen({ mem: m, now: NOW + 2 * 3600e3 }), 0, 'a vote that has ended since it was read is not open');
  markSeen([B, B], { mem: m });
  assert.equal(unseen({ mem: m, now: NOW }), 0);
  assert.deepEqual(JSON.parse(m.getItem(GOV_SEEN)), [A, B], 'each id once');
});

test('a new proposal brings the dot back; what was seen stays seen', () => {
  const m = mem();
  keepOpen([P(A)], { mem: m, now: NOW }); markSeen([A], { mem: m });
  keepOpen([P(A), P(C)], { mem: m, now: NOW + 60e3 });
  assert.equal(unseen({ mem: m, now: NOW + 60e3 }), 1);
});

test('a page that is not the Govern page asks once in half an hour, and a failed read changes nothing', async () => {
  const m = mem(), asked = [];
  const answer = (list, ok = true) => async (u) => { asked.push(String(u)); return { ok, json: async () => ({ proposals: list }) }; };
  assert.equal(await refreshOpen({ api: 'https://api.test', mem: m, fetchImpl: answer([P(A)]), now: NOW }), true);
  assert.match(asked[0], /^https:\/\/api\.test\/governance\/proposals\?status=active&network=mainnet$/);
  assert.equal(unseen({ mem: m, now: NOW }), 1);
  assert.equal(await refreshOpen({ api: 'https://api.test', mem: m, fetchImpl: answer([]), now: NOW + 29 * 60e3 }), false, 'read 29 minutes ago: not asked');
  assert.equal(asked.length, 1);
  assert.equal(await refreshOpen({ api: 'https://api.test', mem: m, fetchImpl: answer([], false), now: NOW + 31 * 60e3 }), false, 'the API said no');
  assert.equal(JSON.parse(m.getItem(GOV_OPEN)).at, NOW, 'what was kept stays');
  assert.equal(await refreshOpen({ api: 'https://api.test', mem: m, fetchImpl: answer([]), now: NOW + 31 * 60e3 }), true);
  assert.equal(unseen({ mem: m, now: NOW + 31 * 60e3 }), 0);
});
