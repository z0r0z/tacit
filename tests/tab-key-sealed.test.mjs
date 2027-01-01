// tab-key.js where the browser has IndexedDB and WebCrypto: the tab's key is stored sealed (ciphertext in session storage, a non-extractable AES key in IndexedDB), never as key text.
// A stand-in IndexedDB keeps the rows in a Map; WebCrypto is Node's. A page load is a fresh import of the module with the stores kept.
//   node tests/tab-key-sealed.test.mjs
import assert from 'node:assert/strict';

const rows = new Map(), store = new Map(), SYM = Symbol.for('tacit.tab-key');
const req = (v) => ({ result: v });
globalThis.indexedDB = {
  open() {
    const o = {};
    setTimeout(() => {
      o.result = {
        createObjectStore() {},
        close() {},
        transaction() {
          const t = {};
          t.objectStore = () => ({
            get: (k) => req(rows.get(k)),
            put: (v, k) => { rows.set(k, v); return req(k); },
            delete: (k) => { rows.delete(k); return req(); },
            openCursor() {
              const keys = [...rows.keys()]; let i = 0; const c = {};
              const step = () => { c.result = i < keys.length ? { value: rows.get(keys[i]), delete: () => rows.delete(keys[i]), continue: () => { i++; setTimeout(step, 0); } } : null; c.onsuccess?.(); };
              setTimeout(step, 0); return c;
            },
          });
          setTimeout(() => setTimeout(() => t.oncomplete?.(), 5), 0);
          return t;
        },
      };
      o.onupgradeneeded?.(); o.onsuccess?.();
    }, 0);
    return o;
  },
};
globalThis.sessionStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.addEventListener = () => {}; globalThis.removeEventListener = () => {};
globalThis.document = { hidden: false, addEventListener() {} };

let n = 0;
const load = async () => { delete globalThis[SYM]; return import('../dapp/tab-key.js?load=' + (++n)); };
const settle = () => new Promise((r) => setTimeout(r, 60));
const until = async (f) => { for (let i = 0; i < 400 && !f(); i++) await new Promise((r) => setTimeout(r, 25)); await settle(); };
const kept = () => until(() => store.has('tacit-tab-key-v2'));
const PRIV = 'ab'.repeat(32), REC = { mode: 'key', priv: PRIV, pubHex: '02' + 'cd'.repeat(32), address: '0x' + 'ef'.repeat(20), label: 'x' };
const dump = () => [...store.values()].join('\n');
let failed = 0;
const test = async (name, fn) => { try { await fn(); console.log('  ok - ' + name); } catch (e) { failed++; console.log('  FAIL - ' + name + '\n' + e.stack); } };

await test('a written key reads back at once, and session storage never holds key text', async () => {
  const m = await load();
  m.tabKeyWrite(REC);
  assert.equal(m.tabKeyRead().priv, PRIV, 'synchronous read');
  await kept();
  assert.ok(store.has('tacit-tab-key-v2'), 'sealed record stored');
  assert.ok(!store.has('tacit-tab-key-v1'));
  assert.ok(!dump().includes(PRIV) && !dump().includes(REC.address) && !dump().includes(REC.pubHex), 'no field in the clear');
  assert.equal(rows.size, 1);
  assert.equal(rows.values().next().value.key.extractable, false, 'the AES key is not extractable');
});
await test('the next page load opens it again, with fields intact', async () => {
  const m = await load();
  assert.deepEqual(m.tabKeyRead(), REC);
});
await test('another copy of the module in the same page sees the same record', async () => {
  const a = await import('../dapp/tab-key.js?load=' + n), b = await import('../dapp/tab-key.js?copy=1');
  assert.equal(b.tabKeyRead().priv, PRIV);
  assert.ok(a);
});
await test('clear removes the sealed record and its key, and the next load is signed out', async () => {
  const m = await load();
  m.tabKeyClear(); await settle();
  assert.equal(store.has('tacit-tab-key-v2'), false);
  assert.equal(rows.size, 0);
  assert.equal((await load()).tabKeyRead(), null);
});
await test('a clear right after a write leaves nothing behind', async () => {
  const m = await load();
  m.tabKeyWrite(REC); m.tabKeyClear(); await settle();
  assert.equal(store.size, 0); assert.equal(rows.size, 0);
  assert.equal(m.tabKeyRead(), null);
});
await test('a plain record from an older build is taken, removed and sealed', async () => {
  store.set('tacit-tab-key-v1', JSON.stringify({ ...REC, at: Date.now() }));
  const m = await load();
  assert.equal(m.tabKeyRead().priv, PRIV);
  assert.ok(!store.has('tacit-tab-key-v1'), 'plain copy gone at once');
  await kept();
  assert.ok(store.has('tacit-tab-key-v2')); assert.ok(!dump().includes(PRIV));
  m.tabKeyClear(); await settle();
});
await test('a changed ciphertext opens nothing and is cleared', async () => {
  const m = await load(); m.tabKeyWrite(REC); await kept();
  const env = JSON.parse(store.get('tacit-tab-key-v2')); env.ct = env.ct.replace(/^../, (h) => (h === '00' ? '01' : '00'));
  store.set('tacit-tab-key-v2', JSON.stringify(env));
  const m2 = await load();
  assert.equal(m2.tabKeyRead(), null);
  assert.equal(store.has('tacit-tab-key-v2'), false);
});
await test('a record idle past the limit is not opened', async () => {
  const m = await load(); m.tabKeyWrite(REC); await kept();
  const env = JSON.parse(store.get('tacit-tab-key-v2')); env.at -= m.IDLE + 1;
  store.set('tacit-tab-key-v2', JSON.stringify(env));
  assert.equal((await load()).tabKeyRead(), null);
});
await test('rows left by tabs that never cleared are pruned after a week', async () => {
  rows.set('stale', { key: {}, at: Date.now() - 8 * 86400e3 });
  const m = await load(); m.tabKeyWrite(REC); await until(() => !rows.has('stale'));
  assert.equal(rows.has('stale'), false);
  m.tabKeyClear(); await settle();
});

console.log(failed ? `\n${failed} failed` : '\nall sealed tab-key checks passed');
process.exit(failed ? 1 : 0);
