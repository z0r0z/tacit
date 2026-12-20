// Keep the address and shared box index recoverable across browser storage failures.
// Run with node --test tests/starfish-box-persistence.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

// Resolve the wallet's browser imports as in starfish-wallet-retry.test.mjs.
const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const glue = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
glue.initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });

const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const originalFetch = globalThis.fetch;
test.afterEach(() => {
  if (storage) Object.defineProperty(globalThis, 'localStorage', storage);
  else delete globalThis.localStorage;
  globalThis.fetch = originalFetch;
});

const rootKey = new Uint8Array(32).fill(7);
let seq = 0;
async function reopen() {
  const m = await import(`../dapp/starfish/wallet/starfish-v2-wallet.js?migration-test=${++seq}`);
  m.configureV2Wallet({ chainId: 1, read: async () => '0x' + '11'.repeat(32) });
  const a = m.v2WalletFactory().forRoot(rootKey); await a.ready; return a;
}
function setup() {
  const map = new Map(); let fault = '';
  const store = { getItem: k => {
    if (fault === 'read') throw new Error('SecurityError');
    return map.get(k) ?? null;
  }, setItem: (k, v) => {
    if ((fault === 'box' && k.startsWith('tacit-v2-box:')) || (fault === 'counter' && k.startsWith('tacit-v2-counters:'))) throw new Error('QuotaExceededError');
    if (fault !== 'silent') map.set(k, String(v));
  } };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: store });
  globalThis.fetch = async () => { throw new Error('network forbidden'); };
  return { map, fail: value => { fault = value; } };
}
test('box record and counters survive fresh adapter without changing address', async () => {
  const f = setup(); let a = await reopen();
  const box = await a.newBox(1); assert.equal(await a.newBox(1), box);
  const r = JSON.parse([...f.map].find(([k]) => k.startsWith('tacit-v2-box:'))[1]);
  assert.deepEqual(r, { v: 1, asset: 1, index: 0, address: box });
  a = await reopen(); assert.equal(await a.newBox(1), box);
});
for (const failure of ['box', 'silent', 'read']) test(`${failure} storage failure refuses to expose a new address`, async () => {
  const f = setup(), a = await reopen(); f.fail(failure);
  await assert.rejects(a.newBox(1), /could not save.*No new address/);
});
test('record-first write recovers after counter failure, including another asset', async () => {
  const f = setup(); let a = await reopen(); f.fail('counter');
  await assert.rejects(a.newBox(1), /could not save/);
  const record = JSON.parse([...f.map].find(([k]) => k.startsWith('tacit-v2-box:'))[1]);
  assert.equal(record.index, 0);
  f.fail(''); a = await reopen(); const dai = await a.newBox(3);
  const { wallet } = await a.ready;
  assert.equal(dai, '0x' + Buffer.from(wallet.boxAt(1, 3)).toString('hex'));
  assert.equal(await a.newBox(1), record.address);
});
test('legacy address cache remains available without replacement', async () => {
  const f = setup(); let a = await reopen(); const box = await a.newBox(1);
  const key = [...f.map.keys()].find(k => k.startsWith('tacit-v2-box:')); f.map.set(key, box);
  a = await reopen(); assert.equal(await a.newBox(1), box); assert.equal(f.map.get(key), box);
});
test('malformed or incorrect recovery record is not silently replaced', async () => {
  const f = setup(); const a = await reopen(); await a.newBox(1);
  const key = [...f.map.keys()].find(k => k.startsWith('tacit-v2-box:'));
  const record = JSON.parse(f.map.get(key)); record.address = '0x' + '99'.repeat(20); f.map.set(key, JSON.stringify(record));
  await assert.rejects(a.newBox(1), /could not save/);
  f.map.set(key, '{'); await assert.rejects(a.newBox(1), /could not save/);
});
test('missing browser storage refuses a new address', async () => {
  setup(); const a = await reopen(); globalThis.localStorage = undefined;
  await assert.rejects(a.newBox(1), /could not save/);
});
test('a requested fresh address advances the index and survives reload', async () => {
  const f = setup(); let a = await reopen();
  const first = await a.newBox(1), fresh = await a.newBox(1, true);
  assert.notEqual(fresh, first);
  const record = JSON.parse([...f.map].find(([k]) => k.startsWith('tacit-v2-box:'))[1]);
  assert.equal(record.index, 1);
  a = await reopen(); assert.equal(await a.newBox(1), fresh);
});
test('failed fresh record write preserves the previously supplied address', async () => {
  const f = setup(); let a = await reopen(); const first = await a.newBox(1);
  f.fail('box'); await assert.rejects(a.newBox(1, true), /could not save/);
  f.fail(''); a = await reopen(); assert.equal(await a.newBox(1), first);
});
