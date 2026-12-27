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
  exitAndCall: true,
  // every read is one word, or two for a pool: a share is worth what it was
  read: async (to, data) => (data.startsWith('0xb5217bb4') ? '0x' + word(10n ** 12n) + word(10n ** 12n) : '0x' + word(data.startsWith('0xf4c04d8f') ? BigInt('0x' + '77'.repeat(20)) : 2n ** 62n)),
});
T.setScanner(async () => ({ incoming: [] }));
const wallet = { shortAddress: () => 'abcd', balance: () => 1000n * 10n ** 8n, height: () => 0 };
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

// ───────────── a swap's sealed copy ─────────────
// What the relay publishes for a swap is a copy only its owner's keys open. These hold it to that: it opens under its own slot and wallet and nothing else,
// it is small enough to publish, it does not show the swap, and a wallet with nothing kept finds its swap again from it.
const ROOT = Uint8Array.from({ length: 32 }, (_, k) => k + 1), OTHER_ROOT = Uint8Array.from({ length: 32 }, (_, k) => 99 - k), LANDER = '0x' + '1a'.repeat(20);
const BOX_A = '0x' + 'a1'.repeat(20), BOX_B = '0x' + 'b2'.repeat(20), RELAY = '0x' + '5e'.repeat(20);
const swapIntent = (from, to, dx = 1234567890123456789n, floor = 987654321098765432n) => {
  const c = T.swapCall(from, to, BOX_A, dx, floor), bounty = 3n * 10n ** 14n;
  return { asset: '0x' + word(from), amount: String(dx + bounty), bounty: String(bounty), calls: [{ ...c, value: String(c.value), amount: String(c.amount) }], outTokens: [], minOuts: [],
    to: BOX_A, refund: BOX_B, deadline: String(1_900_000_000), nonce: String(2n ** 200n + 12345n), canceller: RELAY };
};
const same = (a, b) => assert.equal(T.encodeIntent(a), T.encodeIntent(b));
const PAIRS = [[1, 3], [3, 1], [1, 4], [4, 1], [3, 4], [4, 3]];

test('a sealed copy opens under its own slot and wallet, and under nothing else', async () => {
  for (const [from, to] of PAIRS) {
    const i = swapIntent(from, to), seal = await T.swapSeal(ROOT, 1, LANDER, 7, i);
    assert.match(seal.tag, /^0x[0-9a-f]{40}$/); assert.match(seal.data, /^0x([0-9a-f]{2})+$/);
    same(await T.swapUnseal(ROOT, 1, LANDER, 7, seal.data), i);
    assert.equal(await T.swapUnseal(ROOT, 1, LANDER, 8, seal.data), null, 'another slot');
    assert.equal(await T.swapUnseal(OTHER_ROOT, 1, LANDER, 7, seal.data), null, 'another wallet');
    assert.equal(await T.swapUnseal(ROOT, 5, LANDER, 7, seal.data), null, 'another chain');
    assert.equal(await T.swapUnseal(ROOT, 1, '0x' + '2b'.repeat(20), 7, seal.data), null, 'another pool');
    const flipped = seal.data.slice(0, -2) + (seal.data.endsWith('00') ? '01' : '00');
    assert.equal(await T.swapUnseal(ROOT, 1, LANDER, 7, flipped), null, 'a changed copy');
    assert.equal(await T.swapUnseal(ROOT, 1, LANDER, 7, seal.data.slice(0, 60)), null, 'a cut copy');
  }
  assert.equal(await T.swapUnseal(ROOT, 1, LANDER, 7, '0x'), null);
});

test('a sealed copy is small enough to publish, and shows nothing of its swap', async () => {
  const relay = readFileSync(new URL('../server/starfish-swap.mjs', import.meta.url), 'utf8');
  const most = Number(/export const SEAL_MAX = (\d+);/.exec(relay)[1]);
  for (const [from, to] of PAIRS) {
    const i = swapIntent(from, to), seal = await T.swapSeal(ROOT, 1, LANDER, 3, i), size = (seal.data.length - 2) / 2;
    assert.ok(size <= most - 200, `${from}>${to}: ${size} bytes, the relay takes ${most}`);
    assert.ok(size < T.encodeIntent(i).length / 2 / 2, 'packed to under half the intent');
    // nothing of the swap is readable in it: not its addresses, not its amounts, not the router
    for (const x of [BOX_A, BOX_B, RELAY, T.swapCall(from, to, BOX_A, 1n, 1n).target]) assert.ok(!seal.data.includes(x.slice(2).toLowerCase()));
    assert.ok(!seal.data.includes(word(BigInt(i.amount)).replace(/^0+/, '')));
  }
  // made twice, a copy differs (a fresh nonce), and so does every slot's tag; the tag is the same each time and says nothing of the wallet's other slots
  const i = swapIntent(3, 1), a = await T.swapSeal(ROOT, 1, LANDER, 3, i), b = await T.swapSeal(ROOT, 1, LANDER, 3, i);
  assert.notEqual(a.data, b.data); assert.equal(a.tag, b.tag);
  assert.equal(a.tag, await T.swapSealTag(ROOT, 1, LANDER, 3));
  const tags = new Set(await Promise.all([0, 1, 2, 3, 4, 5].map((n) => T.swapSealTag(ROOT, 1, LANDER, n))));
  assert.equal(tags.size, 6);
  assert.notEqual(await T.swapSealTag(OTHER_ROOT, 1, LANDER, 3), a.tag);
});

test('zeros are packed and come back as they were', () => {
  const cases = [new Uint8Array(0), Uint8Array.of(0), Uint8Array.of(7), new Uint8Array(255), new Uint8Array(256), new Uint8Array(1000), Uint8Array.of(1, 0, 0, 2, 0, 3), Uint8Array.from({ length: 700 }, (_, k) => (k % 37 ? 0 : k & 255))];
  for (const c of cases) assert.deepEqual([...T.unpackZeros(T.packZeros(c))], [...c]);
  assert.equal(T.packZeros(new Uint8Array(255)).length, 2); assert.equal(T.packZeros(new Uint8Array(256)).length, 4);
  assert.throws(() => T.unpackZeros(Uint8Array.of(0, 0)), /malformed/);
  assert.throws(() => T.unpackZeros(Uint8Array.of(5, 0)), /malformed/);
  assert.throws(() => T.unpackZeros(Uint8Array.from({ length: 400 }, (_, k) => (k % 2 ? 255 : 0))), /too long/);
});

test('a wallet with nothing kept finds its swap again from the sealed copy on Ethereum', async () => {
  store.clear();
  const i = swapIntent(3, 1), seal = await T.swapSeal(ROOT, 1, LANDER, 4, i), tag = seal.tag, ZERO = '0x' + '00'.repeat(20);
  // what the relay publishes: a record that names no swap, addressed to the tag (`carrierOf` in server/starfish-swap.mjs)
  const carrier = (s) => ({ asset: '0x' + word(0), amount: '0', bounty: '0', calls: [{ target: ZERO, value: '0', token: ZERO, amount: '0', push: false, data: s.data }], outTokens: [], minOuts: [], to: s.tag, refund: s.tag, deadline: '0', nonce: '0', canceller: ZERO });
  const log = (rec) => ({ topics: ['0x29802826b60e7aa4419bb439d68eacfa5e2f74bb202d97fd6760f43706669481', '0x' + word(BigInt('0x' + '99'.repeat(20)))], data: '0x' + word(32) + T.encodeIntent(rec) });
  const stranger = await T.swapSeal(OTHER_ROOT, 1, LANDER, 4, swapIntent(1, 3));
  const forged = { tag, data: stranger.data };   // someone else's copy under this wallet's tag: it does not open
  const logs = [log(carrier(stranger)), log(carrier(forged)), log(carrier(seal)), log(carrier(seal))];
  T.configure({ getLogs: async () => logs });
  const tags = new Map([[tag, 4]]);
  const unseal = async (rec) => { const n = tags.get(String(rec.to).toLowerCase()); return n == null || rec.calls?.length !== 1 ? null : T.swapUnseal(ROOT, 1, LANDER, n, rec.calls[0].data); };
  // without the keys' help nothing is found: the record pays nobody this wallet knows
  assert.deepEqual(await T.recoverIntents(wallet, { addresses: [BOX_A, BOX_B] }), []);
  const found = await T.recoverIntents(wallet, { addresses: [BOX_A, BOX_B], unseal });
  assert.equal(found.length, 2, 'the copy, each time it was published');
  same(found[0].intent, i);
  assert.equal(found[0].escrow, '0x' + '77'.repeat(20), 'the escrow the router derives for the opened intent, not the record’s');
  assert.equal(rows().length, 1, 'kept once');
  same(rows()[0].intent, i);
  // a copy the wallet's key opens is its own whatever it pays: it needs no address of the account's to vouch for it
  store.clear();
  assert.equal((await T.recoverIntents(wallet, { unseal })).length, 2);
  assert.equal(rows().length, 1);
});

test('a withdrawal swapped on its way out saves a sealed copy, never the swap itself', async () => {
  store.clear();
  const sent = [];
  T.configure({ owner: () => '0x' + '5a'.repeat(20), sendTx: async (tx) => { sent.push(tx); return '0x' + 'ab'.repeat(32); }, txStatus: async () => 'mined' });
  T.setSpender(async (_w, _asset, _value, _escrow, options) => { await options.beforePost(); return { id: 'x' }; });
  const sealOut = (intent) => T.swapSeal(ROOT, 1, LANDER, T.OUT_SEAL_SLOT, intent);
  const out = await swap(100n * 10n ** 8n, { publishIntent: async () => true, sealOut });
  assert.equal(out.published, true); assert.equal(sent.length, 1);
  const data = String(sent[0].data).toLowerCase(), plain = T.encodeIntent(out.intent);
  assert.match(sent[0].label, /sealed copy/);
  assert.ok(data.startsWith('0xaff907e9'), 'the router\u2019s announce');
  assert.ok(!data.includes(plain) && !data.includes(TO.slice(2)) && !data.includes(out.escrow.slice(2).toLowerCase()), 'nothing of the swap is in it');
  // and what was sent opens, with the wallet's key, to exactly the swap
  const record = T.decodeIntent(data.slice(10 + 64));
  assert.equal(record.to.toLowerCase(), await T.swapSealTag(ROOT, 1, LANDER, T.OUT_SEAL_SLOT));
  same(await T.swapUnseal(ROOT, 1, LANDER, T.OUT_SEAL_SLOT, record.calls[0].data), out.intent);
  // a copy that cannot be made stops the withdrawal before anything is sent
  store.clear(); sent.length = 0;
  await assert.rejects(swap(100n * 10n ** 8n, { publishIntent: async () => true, sealOut: async () => { throw new Error('no crypto'); } }), /could not seal the swap details/);
  assert.equal(sent.length, 0);
  // a caller with no sealer (this module used directly) publishes as before
  store.clear();
  const plainOut = await swap(100n * 10n ** 8n, { publishIntent: async () => true });
  assert.equal(String(sent[0].data).toLowerCase(), T.intentCall('announce', plainOut.intent).toLowerCase());
});
