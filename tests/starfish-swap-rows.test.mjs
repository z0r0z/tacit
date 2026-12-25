// "Receive as" saves a swap row before its spend is made. A row must stay once the spend may reach a leader, and must not stay when nothing left
// this device. Also: a recovery-phrase account has no wallet connected, and the withdrawal does not need one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, String(v)), removeItem: (k) => void store.delete(k), key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
const glue = await import('../dapp/starfish/wallet/tacit_wallet_v2.js');
glue.initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });
const { __test: T } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');

const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const TO = '0x' + '11'.repeat(20);
T.configure({
  exitAndCall: true, keccak: () => word(1),
  // every read is one word, or two for a pool: a share is worth what it was
  read: async (to, data) => (data.startsWith('0xb5217bb4') ? '0x' + word(10n ** 12n) + word(10n ** 12n) : '0x' + word(data.startsWith('0xf4c04d8f') ? BigInt('0x' + '77'.repeat(20)) : 2n ** 62n)),
});
T.setScanner(async () => ({ incoming: [] }));
const wallet = { shortAddress: () => 'abcd', notes: () => JSON.stringify([{ asset: 3, value: '100000000000' }]), balance: () => 1000n * 10n ** 8n, height: () => 0 };
const rows = () => JSON.parse(store.get('tacit-v2-intents:abcd') || '[]');
const swap = (value = 100n * 10n ** 8n, options = {}) => T.exitAndCall(wallet, 3, value, { calls: [], outTokens: [], minOuts: [], to: TO, refund: TO, deadline: BigInt(Math.floor(Date.now() / 1000) + 6 * 3600) }, options);

test('a spend that fails before the leader is asked leaves no swap behind', async () => {
  store.clear();
  T.setSpender(async () => { throw new Error('The proof could not be made. Nothing was sent.'); });
  await assert.rejects(swap(), /proof could not be made/);
  assert.equal(rows().length, 0);
});

test('a spend handed to the leader keeps its swap, whatever the leader answers', async () => {
  store.clear();
  T.setSpender(async (_w, _asset, _value, _escrow, options) => { await options.beforePost(); throw new Error('The leader did not answer.'); });
  await assert.rejects(swap(), /did not answer/);
  assert.equal(rows().length, 1);
});

test('no wallet connected: the withdrawal goes on, and asks before publishing', async () => {
  store.clear();
  let asked = 0;
  T.setSpender(async (_w, _asset, _value, _escrow, options) => { await options.beforePost(); return { id: 'x' }; });
  const out = await swap(100n * 10n ** 8n, { publishIntent: async () => { asked++; return false; } });
  assert.equal(out.published, false);
  assert.equal(asked, 1);
  assert.equal(rows().length, 1);
  // looking for published swaps needs no wallet either: the typed address is enough
  T.configure({ getLogs: async () => [] });
  assert.deepEqual(await T.recoverIntents(wallet, { addresses: [TO] }), []);
});

test('more than the private balance stops before anything is reviewed or saved', async () => {
  store.clear();
  let reviewed = 0;
  await assert.rejects(swap(5000n * 10n ** 8n, { confirm: async () => { reviewed++; return true; } }), /more than your private/);
  assert.equal(reviewed, 0);
  assert.equal(rows().length, 0);
});
