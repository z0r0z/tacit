// The chain wallet reads notes from a leader a page at a time. A leader is whoever holds the slot (a seat is open to anyone who locks TAC, and names the endpoint a visitor is sent to), so
// what a page says of where it ends is not trusted: a scan that does not move on, or never ends, stops with an error instead of asking, and opening memos, for ever.
//   node --test tests/chain-scan-bounds.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { poseidon2, poseidon3, poseidon4, poseidon5 } from 'poseidon-lite';
import { makeChainWallet } from '../dapp/tacit-chain-wallet.js';
import { MEMO_LEN } from '../dapp/tacit-chain-memo.js';

const poseidon = (xs) => ({ 2: poseidon2, 3: poseidon3, 4: poseidon4, 5: poseidon5 })[xs.length](xs);
const wallet = () => makeChainWallet({ poseidon, prover: null, chain: '0x' + '11'.repeat(32), asset: 7n, openMany: async (memos) => memos.map(() => null) });
const key = { memo: { secret: new Uint8Array(32) }, zk: {} };
const memo = '0x' + '00'.repeat(MEMO_LEN);
const leaf = (i) => '0x' + (i + 1).toString(16).padStart(64, '0');
// a leader whose pages are `size` leaves from where it was asked, with `nextOf(from)` as the page's next and `total` as its total
const leaderOf = ({ size = 1, total = 5, nextOf = (from) => from + size, spent = false } = {}) => {
  const asked = { notes: [] };
  return { asked, notes: async (from, limit) => { asked.notes.push(from); const n = Math.max(0, Math.min(size, total - from)); return { leaves: Array.from({ length: n }, (_, i) => leaf(from + i)), memos: Array.from({ length: n }, () => memo), next: nextOf(from), total }; }, spent: async () => spent };
};

test('a leader whose pages move on is read to its end', async () => {
  const l = leaderOf({ size: 2, total: 5 });
  const r = await wallet().scan(key, l, { keep: false });
  assert.deepEqual(l.asked.notes, [0, 2, 4], 'three pages, each from where the last ended');
  assert.deepEqual(r.notes, []);
});

test('a page whose next does not move the scan on is an error, after one more request and no loop', async () => {
  const l = leaderOf({ size: 1, total: 1000, nextOf: (from) => from });          // always "next = where you asked"
  await assert.rejects(wallet().scan(key, l, { keep: false }), /do not move on/);
  assert.equal(l.asked.notes.length, 1, 'it stopped at the first page');
  const back = leaderOf({ size: 1, total: 1000, nextOf: () => 0 });               // or back to the start
  await assert.rejects(wallet().scan(key, back, { keep: false }), /do not move on/);
});

test('a list that never ends stops at the cap: twenty thousand pages, then an error', async () => {
  const l = leaderOf({ size: 1, total: Number.MAX_SAFE_INTEGER });                // each page moves on by one, and the leader says it has no end
  const t = Date.now();
  await assert.rejects(wallet().scan(key, l, { keep: false }), /does not end/);
  assert.equal(l.asked.notes.length, 20000);
  assert.ok(Date.now() - t < 20000, 'and it takes seconds, not for ever');
});

// The 5-second poll for incoming payments asks the leader and the slot's announced endpoint for its pending notes and trial-opens every one of them.
import { readFileSync } from 'node:fs';
test('the incoming-payments poll is one ask at a time and opens at most a thousand leaves', () => {
  const client = readFileSync(new URL('../dapp/tacit-chain-client.js', import.meta.url), 'utf8'), main = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8');
  assert.match(client, /const INCOMING_MAX = 1000;\s*async function incomingNotes\(\)/);
  assert.match(client, /if \(!seen\.has\(k\) && r\.leaves\.length < INCOMING_MAX\)/, 'the leaves taken from the endpoints stop at the cap');
  assert.match(main, /let incomingBusy = false;\s*setInterval\(\(\) => \{\s*if \(document\.hidden[^\n]*\|\| incomingBusy\) return;/, 'a poll still waiting is not asked again');
  assert.match(main, /\.finally\(\(\) => \{ incomingBusy = false; \}\);\s*\}, 5e3\);/, 'and the flag is cleared when it ends, on success or failure');
});
