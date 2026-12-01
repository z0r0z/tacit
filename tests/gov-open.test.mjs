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

test('a page that is not the Govern page asks once in six hours, whether or not it got an answer', async () => {
  const m = mem(), asked = [], H = 3600e3;
  const answer = (list, ok = true) => async (u) => { asked.push(String(u)); return { ok, json: async () => ({ proposals: list }) }; };
  assert.equal(await refreshOpen({ api: 'https://api.test', mem: m, fetchImpl: answer([P(A)]), now: NOW }), true);
  assert.match(asked[0], /^https:\/\/api\.test\/governance\/proposals\?status=active&network=mainnet$/);
  assert.equal(unseen({ mem: m, now: NOW }), 1);
  assert.equal(await refreshOpen({ api: 'https://api.test', mem: m, fetchImpl: answer([]), now: NOW + 5 * H }), false, 'read 5 hours ago: not asked');
  assert.equal(asked.length, 1);
  // the API says no, then does not answer at all: what was kept stays, and neither is asked again by the next page
  assert.equal(await refreshOpen({ api: 'https://api.test', mem: m, fetchImpl: answer([], false), now: NOW + 7 * H }), false);
  assert.equal(JSON.parse(m.getItem(GOV_OPEN)).open.length, 1, 'what was kept stays');
  assert.equal(await refreshOpen({ api: 'https://api.test', mem: m, fetchImpl: answer([]), now: NOW + 8 * H }), false, 'a failed read is not made again at once');
  assert.equal(asked.length, 2);
  await assert.rejects(refreshOpen({ api: 'https://api.test', mem: m, fetchImpl: async () => { asked.push('x'); throw new Error('offline'); }, now: NOW + 14 * H }));
  assert.equal(await refreshOpen({ api: 'https://api.test', mem: m, fetchImpl: answer([]), now: NOW + 15 * H }), false, 'nor one that threw');
  assert.equal(await refreshOpen({ api: 'https://api.test', mem: m, fetchImpl: answer([]), now: NOW + 21 * H }), true);
  assert.equal(unseen({ mem: m, now: NOW + 21 * H }), 0);
});

test('a browser that refuses the page its storage gets no dot, and nothing throws', async () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new DOMException('Access is denied for this document.', 'SecurityError'); } });
  try {
    assert.doesNotThrow(() => keepOpen([P(A)]));
    assert.doesNotThrow(() => markSeen([A]));
    assert.equal(unseen(), 0);
    assert.equal(await refreshOpen({ api: 'https://api.test', fetchImpl: async () => { throw new Error('should not be asked'); } }), false);
  } finally { if (real) Object.defineProperty(globalThis, 'localStorage', real); else delete globalThis.localStorage; }
});

test('a seen list that is not a list is no list', () => {
  const m = mem();
  keepOpen([P(A)], { mem: m, now: NOW });
  m.setItem(GOV_SEEN, '5');
  assert.equal(unseen({ mem: m, now: NOW }), 1);
});
