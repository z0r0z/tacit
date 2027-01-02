// Private ETH sent to an address (dapp/btc/payout.js) is paid once, however the first try ended. The real module over a stand-in of the pool: a try whose end was not seen may have been
// carried out, so the next one spends that try's own note or nothing; a refusal leaves the next try free; a second payment asked for on purpose goes out.
//   node --test tests/btc-payout-once.test.mjs
import './register-site-loader.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); } };
const { makePayout } = await import('../dapp/btc/payout.js');

const ETH = '0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34', to = `0x${'11'.repeat(20)}`, key = { priv: new Uint8Array(32).fill(7), pubHex: `02${'ab'.repeat(32)}` };
// `end`: how the next withdrawal ends. 'ok'; 'lost' and 'unseen' land and are not reported; 'late' never lands; 'refused' is turned down before it is taken; 'failed' after
function pool(values) {
  const p = { end: 'ok', paid: [], n: 0, notes: [] };
  p.add = (v) => { p.notes.push({ value: BigInt(v), cx: BigInt(1000 + p.n), leaf: `0x${(++p.n).toString(16).padStart(64, '0')}` }); };
  values.forEach(p.add);
  const pay = (note, amount, waitOpts) => {
    const end = p.end; p.end = 'ok';
    if (end === 'refused') throw Object.assign(new Error('relay 400: bad op'), { httpStatus: 400 });
    if (end === 'unseen') { p.notes.splice(p.notes.indexOf(note), 1); p.paid.push(amount); throw Object.assign(new Error('settle timed out: the relay did not answer the request, which it may have taken all the same'), { unanswered: true }); }
    waitOpts?.onJob?.('0xjob', 'unwrap');
    if (end === 'failed') throw new Error('settle failed: bad proof');
    if (end === 'late') throw new Error('settle timed out (box offline or backlogged)');
    p.notes.splice(p.notes.indexOf(note), 1); p.paid.push(amount);
    if (BigInt(note.value) > amount) p.add(BigInt(note.value) - amount);
    if (end === 'lost') throw new Error('settle timed out (box offline or backlogged)');
    return { status: 'settled', txHash: `0x${'aa'.repeat(32)}`, fee: 0n, net: amount };
  };
  p.ux = {
    balance: async () => ({ byAsset: { [ETH]: { notes: [...p.notes] } } }),
    unwrap: async ({ note, waitOpts }) => pay(note, BigInt(note.value), waitOpts),
    sendUnwrap: async ({ note, amount, waitOpts }) => pay(note, amount, waitOpts),
  };
  return p;
}
const made = (p) => { store.clear(); return makePayout({ getUx: async () => p.ux }); };
const A = 5_000_000n, sum = (xs) => xs.reduce((a, b) => a + b, 0n);

test('a withdrawal that landed after the page stopped waiting is not paid again by the next press', async () => {
  const p = pool([A, 40_000_000n]), a = made(p);
  for (const end of ['lost', 'unseen']) {
    p.notes.length = 0; p.paid.length = 0; p.add(A); p.add(40_000_000n);
    p.end = end;
    await assert.rejects(a.sendOnce({ key, units: A, to }), (e) => e.unsure === true && /may still go through/.test(e.message), end);
    await assert.rejects(a.sendOnce({ key, units: A, to }), (e) => e.left === true, `${end}: the note is gone, so nothing else is spent`);
    assert.equal(sum(p.paid), A, end);
  }
});

test('the same holds across a reload, and when the amount came out of a bigger note', async () => {
  const p = pool([40_000_000n, 90_000_000n]), a = made(p);
  p.end = 'lost';
  await assert.rejects(a.sendOnce({ key, units: A, to }), (e) => e.unsure);
  const again = makePayout({ getUx: async () => p.ux });
  await assert.rejects(again.sendOnce({ key, units: A, to }), (e) => e.left);
  assert.equal(sum(p.paid), A);
});

test('a try that never landed goes on with the same note', async () => {
  const p = pool([A, A, 40_000_000n]), a = made(p), first = p.notes[0].leaf;
  p.end = 'late';
  await assert.rejects(a.sendOnce({ key, units: A, to }), (e) => e.unsure);
  await a.sendOnce({ key, units: A, to });
  assert.equal(sum(p.paid), A);
  assert.ok(!p.notes.some((n) => n.leaf === first) && p.notes.length === 2, 'the first note is the one spent');
});

test('a refusal is no payment: the next press chooses freely; and a second payment asked for on purpose goes out', async () => {
  const p = pool([A, 40_000_000n]), a = made(p);
  for (const end of ['refused', 'failed']) { p.end = end; await assert.rejects(a.sendOnce({ key, units: A, to }), (e) => !e.unsure && !e.left, end); }
  assert.equal(a.want(key.pubHex, `send:${to}:${A}`), null, 'nothing is kept of it');
  await a.sendOnce({ key, units: A, to });
  await a.sendOnce({ key, units: A, to });
  assert.equal(sum(p.paid), 2n * A);
});

test('after the address was looked at, the same payment can be sent again', async () => {
  const p = pool([A, 40_000_000n]), a = made(p);
  p.end = 'lost';
  await assert.rejects(a.sendOnce({ key, units: A, to }), (e) => e.unsure);
  await assert.rejects(a.sendOnce({ key, units: A, to }), (e) => e.left);
  await a.sendOnce({ key, units: A, to });
  assert.equal(sum(p.paid), 2n * A);
});

test('a record that does not name its note takes one of exactly the amount, or none', async () => {
  const p = pool([40_000_000n]), a = made(p);
  await assert.rejects(a.send({ key, units: A, to, again: true }), (e) => e.left);
  assert.equal(p.paid.length, 0);
  p.add(A);
  await a.send({ key, units: A, to, again: true });
  assert.equal(sum(p.paid), A);
  const q = pool([1_000_000n]), b = made(q);
  await assert.rejects(b.send({ key, units: A, to }), (e) => e.retry === true && !e.left, 'not there yet is not gone');
});

test('a withdrawal that landed with its memo unread counts as sent', async () => {
  const p = pool([40_000_000n]), a = made(p);
  p.ux.sendUnwrap = async () => { throw Object.assign(new Error('Payment settled but memos could not be verified.'), { settleResult: { txHash: `0x${'bb'.repeat(32)}` } }); };
  assert.equal((await a.sendOnce({ key, units: A, to })).txHash, `0x${'bb'.repeat(32)}`);
});
