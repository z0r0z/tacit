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
// one "tab": its own module and memory over the same real storage
let tabs = 0;
async function tab() {
  Object.defineProperty(globalThis, 'localStorage', { value: STORE, configurable: true, enumerable: true });
  const S = await import('../build/tacit-v2-dapp/src/shared-store.js?tab=' + (++tabs) + '-' + Date.now());
  return { S, ls: globalThis.localStorage };
}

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
  const one = await tab(); await one.S.openSealed(root);
  let said = 0; events.push(() => said++);
  globalThis.__full = true;
  one.ls.setItem('tacit-v2-pending:y', 'cd'.repeat(1000));
  await one.S.flushSealed(); await one.S.flushSealed();
  assert.equal(said, 1);
  globalThis.__full = false;
});

test('a second tab writes what it has beside what the first one saved, and brings back nothing the first removed', async () => {
  const who = new Uint8Array(32).fill(8), rows = (t) => JSON.parse(t.ls.getItem('tacit-v2-pending:z') || '[]').map((r) => r.id);
  const put = (t, list) => t.ls.setItem('tacit-v2-pending:z', JSON.stringify(list));
  const a = await tab(), b = await tab();
  await a.S.openSealed(who); await b.S.openSealed(who);
  put(a, [{ id: 'dep', payload: 'aa', status: 'queued' }]); a.ls.setItem('tacit-v2-counters:z', '["5","2"]'); await a.S.flushSealed();
  // the older tab has not heard of it and writes its own
  put(b, [{ id: 'send', payload: 'bb' }]); b.ls.setItem('tacit-v2-counters:z', '["3","4"]'); await b.S.flushSealed();
  let c = await tab(); await c.S.openSealed(who);
  assert.deepEqual(rows(c), ['dep', 'send']);
  assert.equal(c.ls.getItem('tacit-v2-counters:z'), '["5","4"]');
  // the first drops its row (it landed) while the second still holds it and changes its own
  await a.S.flushSealed(); put(a, rows(a).filter((id) => id !== 'dep').map((id) => ({ id, payload: 'bb' }))); await a.S.flushSealed();
  put(b, JSON.parse(b.ls.getItem('tacit-v2-pending:z')).map((r) => (r.id === 'send' ? { ...r, status: 'refused' } : r))); await b.S.flushSealed();
  c = await tab(); await c.S.openSealed(who);
  assert.deepEqual(rows(c), ['send']);
  assert.equal(JSON.parse(c.ls.getItem('tacit-v2-pending:z'))[0].status, 'refused');
  // and nothing new is written when there is nothing new (or two open tabs would answer each other for ever)
  const before = [...real.values()].join(); await c.S.flushSealed(); await b.S.flushSealed();
  assert.equal([...real.values()].join(), before);
});

test('a file of records puts back what is missing and writes over nothing newer', async () => {
  const t = await tab(), ls = t.ls, get = (k) => ls.getItem(k);
  ls.setItem('tacit-v2-pending:r', JSON.stringify([{ id: 'kept', payload: 'aa', status: 'refused' }]));
  ls.setItem('tacit-v2-counters:r', '["9","1"]');
  const rows = {
    'tacit-v2-pending:r': JSON.stringify([{ id: 'kept', payload: 'aa', status: 'queued' }, { id: 'gone', payload: 'bb' }]),
    'tacit-v2-counters:r': '["4","3"]',
    'tacit-v2-intents:r': '[{"escrow":"0xe","intent":{}}]',
    'tacit-v2-box:r:1': 'not json', 'tacit-v2-activity:r': '[]', 'tacit-v2-dapp-settings': '{}', 'tacit-v2-exodus-payout:r': 5,
  };
  Object.defineProperty(globalThis, 'localStorage', { value: ls, configurable: true, enumerable: true });
  assert.ok(t.S.restoreRecords(rows) > 0);
  assert.deepEqual(JSON.parse(get('tacit-v2-pending:r')).map((r) => [r.id, r.status]), [['kept', 'refused'], ['gone', undefined]]);
  assert.equal(get('tacit-v2-counters:r'), '["9","3"]');
  assert.ok(get('tacit-v2-intents:r'));
  assert.equal(get('tacit-v2-box:r:1'), null);
  assert.equal(get('tacit-v2-activity:r'), null);
  assert.equal(get('tacit-v2-dapp-settings'), null);
  assert.equal(get('tacit-v2-exodus-payout:r'), null);
  assert.equal(t.S.restoreRecords(rows), 0);
});

test('a file of records cannot name a deposit address the page cannot check, nor replace the recovery address written down here', async () => {
  const t = await tab(), ls = t.ls, get = (k) => ls.getItem(k);
  Object.defineProperty(globalThis, 'localStorage', { value: ls, configurable: true, enumerable: true });
  const mine = '0x' + '11'.repeat(20), theirs = '0x' + 'bad0'.repeat(10);
  ls.setItem('tacit-v2-exodus-payout:q', mine);
  const box = (o) => JSON.stringify({ v: 1, asset: 1, index: 3, address: mine, ...o });
  t.S.restoreRecords({
    'tacit-v2-exodus-payout:q': theirs,            // another recovery address for an account that has one
    'tacit-v2-box:q:1': theirs,                    // a bare address: nothing to make it again from
    'tacit-v2-box:q:2': box({}),                   // a record for another coin than its key says
    'tacit-v2-box:q:3': box({ asset: 3, index: -1 }),
    'tacit-v2-box:q:4': box({ asset: 4, index: 0xffffffff }),
  });
  assert.equal(get('tacit-v2-exodus-payout:q'), mine, 'the address written down here stays');
  for (const k of ['tacit-v2-box:q:1', 'tacit-v2-box:q:2', 'tacit-v2-box:q:3', 'tacit-v2-box:q:4']) assert.equal(get(k), null, k);
  // a well-formed record is taken (the page still makes its address again from the key before it shows it), and so is a recovery address where none is kept
  assert.equal(t.S.restoreRecords({ 'tacit-v2-box:q:1': box({}), 'tacit-v2-exodus-payout:fresh': mine }), 2);
  assert.equal(get('tacit-v2-box:q:1'), box({}));
  assert.equal(get('tacit-v2-exodus-payout:fresh'), mine);
});
