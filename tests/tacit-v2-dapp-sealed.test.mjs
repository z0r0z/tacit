// The one-file dapp's sealed copy of a wallet's records on a shared origin: a large record set (one pending spend is about 250 KB)
// is sealed, comes back after a reload, and a seal the browser refuses is said aloud once.
import test from 'node:test';
import assert from 'node:assert/strict';

// a shared origin: a gateway host, with a real localStorage stand-in
const real = new Map();
globalThis.location = { protocol: 'https:', hostname: '0xabc.w4eth.io', origin: 'https://0xabc.w4eth.io', pathname: '/' };
const STORE = globalThis.localStorage = { getItem: (k) => (real.has(k) ? real.get(k) : null), setItem: (k, v) => { if (globalThis.__full) throw new Error('quota'); real.set(k, String(v)); }, removeItem: (k) => real.delete(k), key: (i) => [...real.keys()][i] ?? null, get length() { return real.size; } };
const events = [];
globalThis.addEventListener = (t, f) => { if (t === 'tacit:seal-failed') events.push(f); };
globalThis.dispatchEvent = (e) => { for (const f of events) f(e); return true; };
const S = await import('../build/tacit-v2-dapp/src/shared-store.js?x=' + Date.now());
const root = new Uint8Array(32).fill(7);

test('a 300 KB record is sealed and comes back after a reload', async () => {
  assert.equal(await S.openSealed(root), 'sealed');
  const big = 'ab'.repeat(150_000);
  globalThis.localStorage.setItem('tacit-v2-pending:x', big);
  await S.flushSealed();
  const sealed = [...real.entries()].find(([k]) => k.startsWith('tacit-v2-dapp-sealed:'));
  assert.ok(sealed && sealed[1].length > 300_000, 'the sealed entry holds the record');
  // a reload: a fresh module and a fresh memory, the real storage kept
  Object.defineProperty(globalThis, 'localStorage', { value: STORE, configurable: true, enumerable: true });
  const S2 = await import('../build/tacit-v2-dapp/src/shared-store.js?y=' + Date.now());
  await S2.openSealed(root);
  assert.equal(globalThis.localStorage.getItem('tacit-v2-pending:x'), big);
});

test('a seal the browser refuses is said aloud, once', async () => {
  let said = 0; events.push(() => said++);
  globalThis.__full = true;
  globalThis.localStorage.setItem('tacit-v2-pending:y', 'cd'.repeat(1000));
  await S.flushSealed(); await S.flushSealed();
  assert.equal(said, 1);
  globalThis.__full = false;
});
