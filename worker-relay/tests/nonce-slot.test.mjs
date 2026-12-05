// lib/nonce-slot.js: the fees a second send at an unused nonce offers, and how a wait on the sends at one nonce ends.
//
// Run: node --test tests/nonce-slot.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { makeNonceSlot, awaitSend, OUTBID_FOR_MS } from '../src/lib/nonce-slot.js';

const asked = { maxFeePerGas: 2_100_000_000n, maxPriorityFeePerGas: 100_000_000n };
const outbids = (a, b) => a.maxFeePerGas * 10n >= b.maxFeePerGas * 11n && a.maxPriorityFeePerGas * 10n >= b.maxPriorityFeePerGas * 11n;

test('a send at the same unused nonce outbids the last by a node’s replacement rule; another nonce, or a stale one, does not', () => {
  let t = 0;
  const slot = makeNonceSlot({ now: () => t });
  assert.deepEqual(slot.fees(5, asked), asked);
  slot.sent(5, asked, '0xa', 'one');
  const second = slot.fees(5, asked);
  assert.ok(outbids(second, asked), `${second.maxFeePerGas} ${second.maxPriorityFeePerGas}`);
  slot.sent(5n, second, '0xb', 'two');
  assert.ok(outbids(slot.fees(5, asked), second));
  assert.deepEqual(slot.sends().map((x) => x.tag), ['one', 'two']);
  assert.deepEqual(slot.fees(6, asked), asked, 'a nonce of its own pays what is asked');
  t = OUTBID_FOR_MS + 1;
  assert.deepEqual(slot.fees(5, asked), asked, 'the endpoint has let the old one go');
});

test('retries cannot run the price away', () => {
  const slot = makeNonceSlot({ now: () => 0 });
  let f = asked;
  for (let i = 0; i < 60; i++) { slot.sent(5, f, `0x${i}`, i); f = slot.fees(5, asked); }
  assert.equal(f.maxPriorityFeePerGas, 1_000_000_000n);
  assert.equal(f.maxFeePerGas, asked.maxFeePerGas * 2n);
  assert.equal(slot.sends().length, 16);
});

// A clock that only the waits move.
function rig({ receiptAt = {}, nonceAt = Infinity, revertsAt = Infinity } = {}) {
  let t = 0;
  return {
    now: () => t, sleep: async (ms) => { t += ms; },
    getReceipt: async (h) => { if (t >= (receiptAt[h] ?? Infinity)) return { status: 'success' }; throw new Error('not found'); },
    getNonce: async () => (t >= nonceAt ? 6 : 5),
    wouldRevert: async () => t >= revertsAt,
  };
}
const wait = (r, extra = {}) => awaitSend({ sends: [{ hash: '0xa', tag: 'one' }, { hash: '0xb', tag: 'two' }], nonce: 5, ...r, ...extra }).then((x) => ({ ...x, t: r.now() }));

test('any of the sends at the nonce can be the one that lands', async () => {
  const x = await wait(rig({ receiptAt: { '0xa': 8000 }, nonceAt: 8000 }));
  assert.equal(x.state, 'landed');
  assert.equal(x.tag, 'one');
});

test('a call that would revert is not waited on, and one that only looks so once is', async () => {
  const dead = await wait(rig({ revertsAt: 20_000 }));
  assert.equal(dead.state, 'dead');
  assert.ok(dead.t < 60_000, `${dead.t}`);
  let n = 0;
  const once = await wait(rig(), { wouldRevert: async () => ++n === 1 });
  assert.equal(once.state, 'timeout');
});

test('our own landing, which also makes the call revert, reads as landed', async () => {
  const x = await wait(rig({ receiptAt: { '0xb': 24_000 }, nonceAt: 12_000, revertsAt: 12_000 }));
  assert.equal(x.state, 'landed');
  assert.equal(x.tag, 'two');
});

test('a nonce used by another transaction ends the wait; an unused one times out', async () => {
  assert.equal((await wait(rig({ nonceAt: 4000 }))).state, 'taken');
  const x = await wait(rig());
  assert.equal(x.state, 'timeout');
  assert.ok(x.t >= 180_000 && x.t < 200_000, `${x.t}`);
});
