// What the Starfish wallet held at the last visit is kept sealed beside the kept wallet (dapp/starfish/wallet/remember.js `saw`), comes back with it, and goes with it.
//   node --test tests/starfish-remember-seen.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// one object store, as the module uses it
const rows = new Map();
const later = (f) => setTimeout(f, 0);
globalThis.indexedDB = { open() {
  const o = { result: { close() {}, createObjectStore() {}, transaction() {
    const t = {}, ask = (run) => { const q = {}; t.left = (t.left || 0) + 1; later(() => { q.result = run(); q.onsuccess?.(); if (!--t.left) later(() => t.oncomplete?.()); }); return q; };
    t.objectStore = () => ({ get: (k) => ask(() => rows.get(k)), put: (v, k) => ask(() => { rows.set(k, v); }), delete: (k) => ask(() => { rows.delete(k); }) });
    return t;
  } } };
  later(() => o.onsuccess());
  return o;
} };
const src = readFileSync(new URL('../dapp/starfish/wallet/remember.js', import.meta.url), 'utf8');
const { keep, saw, recall, forget } = await import('data:text/javascript,' + encodeURIComponent(src));
const A = '0x' + 'a1'.repeat(20), B = '0x' + 'b2'.repeat(20), root = new Uint8Array(32).fill(7);
const evm = (address) => async () => ({ holding: async () => ({ address }) });

test('it comes back with the wallet, and is not readable where it is kept', async () => {
  await keep(A, root);
  assert.equal((await recall(evm(A))).seen, null, 'a wallet just kept has none');
  await saw(A, { balances: { 1: '152340000' } });
  const got = await recall(evm(A));
  assert.deepEqual(got.seen, { balances: { 1: '152340000' } });
  assert.deepEqual([...got.root], [...root]);
  const kept = rows.get('open').seen;
  assert.ok(!Buffer.from(kept.box).toString('latin1').includes('152340000'));
});

test('another account writes nothing into it, and is not shown it', async () => {
  await saw(B, { balances: { 1: '1' } });
  assert.deepEqual((await recall(evm(A))).seen, { balances: { 1: '152340000' } });
  assert.equal(await recall(evm(B)), null);
});

test('it goes when the wallet is let go or replaced, and a late write brings nothing back', async () => {
  const late = saw(A, { balances: { 1: '9' } });
  await forget(); await late;
  assert.equal(rows.size, 0);
  await keep(A, root); await saw(A, { balances: { 1: '5' } }); await keep(B, root);
  assert.equal((await recall(evm(B))).seen, null);
});
