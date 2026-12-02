// A scan can stop at `to` and go on later from where it stopped, so a client reads a long note list in stretches and keeps each one: a phone closed part way through resumes
// from its last stretch instead of the start. Read in stretches, the notes found are the notes a whole scan finds.
//   node --test tests/chain-scan-stretch.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { poseidon2, poseidon3, poseidon4, poseidon5 } from 'poseidon-lite';
import { makeChainWallet } from '../dapp/tacit-chain-wallet.js';
import { chainSeed } from '../dapp/tacit-chain-lane.js';

const poseidon = (xs) => ({ 2: poseidon2, 3: poseidon3, 4: poseidon4, 5: poseidon5 })[xs.length](xs);
const hx = (b) => '0x' + Buffer.from(b).toString('hex');
const w = makeChainWallet({ poseidon, prover: null, chain: '0x' + '11'.repeat(32), asset: 7n });
const key = (byte) => w.keys(chainSeed(new Uint8Array(32).fill(byte)));
const mine = key(1), theirs = key(2);
const made = [
  w.makeNote(w.address(mine), 500_000_000n), w.makeNote(w.address(theirs), 900_000_000n), w.makeNote(w.address(mine), 200_000_000n),
  w.makeNote(w.address(theirs), 1n), w.makeNote(w.address(mine), 100_000_000n), w.makeNote(w.address(theirs), 3n), w.makeNote(w.address(mine), 7n),
];
const leaves = made.map((n) => '0x' + n.leaf.toString(16).padStart(64, '0')), memos = made.map((n) => hx(n.memo));
// pages of `size`, whatever was asked for, so a page can run past `to`
const leaderOf = ({ size = 3 } = {}) => {
  const asked = [];
  return { asked, notes: async (from, limit) => { asked.push([from, limit]); const to = Math.min(from + size, leaves.length); return { leaves: leaves.slice(from, to), memos: memos.slice(from, to), next: to, total: leaves.length }; }, spent: async () => false };
};
const sum = (r) => r.notes.reduce((a, n) => a + n.value, 0n);

test('read in stretches of two, each handed on, the scan finds what a whole scan finds', async () => {
  const whole = await w.scan(mine, leaderOf(), { keep: false });
  assert.equal(whole.done, true);
  let from = 0, known = [], stops = [], last;
  for (let i = 0; i < 10; i++) {
    last = await w.scan(mine, leaderOf(), { from, known, to: from + 2, keep: false });
    stops.push(last.next); from = last.next; known = last.notes;
    if (last.done) break;
  }
  assert.deepEqual(stops, [2, 4, 6, 7], 'each stretch stops at its `to`, the last at the end');
  assert.equal(last.done, true);
  assert.deepEqual(last.notes.map((n) => n.index), whole.notes.map((n) => n.index));
  assert.equal(sum(last), sum(whole));
  assert.equal(sum(whole), 800_000_007n);
});

test('a page that runs past `to` is read only up to it, and the next stretch takes the rest', async () => {
  const l = leaderOf({ size: 5 });
  const first = await w.scan(mine, l, { to: 3, keep: false });
  assert.equal(first.next, 3);
  assert.equal(first.done, false);
  assert.deepEqual(first.notes.map((n) => n.index), [0, 2], 'the note at index 4 is past `to`, so not yet');
  assert.equal(l.asked[0][1], 3, 'and the leader is asked for no more than the stretch');
  const rest = await w.scan(mine, leaderOf({ size: 5 }), { from: first.next, known: first.notes, keep: false });
  assert.deepEqual(rest.notes.map((n) => n.index), [0, 2, 4, 6]);
});

test('onPage says where the scan is after each page', async () => {
  const seen = [];
  await w.scan(mine, leaderOf({ size: 3 }), { keep: false, onPage: (p) => seen.push(p) });
  assert.deepEqual(seen, [{ next: 3, total: 7, found: 2 }, { next: 6, total: 7, found: 3 }, { next: 7, total: 7, found: 4 }]);
});

test('without `to` the scan is as before: to the end, one page size at a time', async () => {
  const l = leaderOf({ size: 3 });
  const r = await w.scan(mine, l, { keep: false });
  assert.deepEqual(l.asked, [[0, 200], [3, 200], [6, 200]]);
  assert.equal(r.next, 7);
});
