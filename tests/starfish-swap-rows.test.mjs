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
// every read is one word, or two for a pool: a share is worth what it was
const READ = async (to, data) => (data.startsWith('0xb5217bb4') ? '0x' + word(10n ** 12n) + word(10n ** 12n) : '0x' + word(data.startsWith('0xf4c04d8f') ? BigInt('0x' + '77'.repeat(20)) : 2n ** 62n));
T.configure({ exitAndCall: true, read: READ });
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
  const sizes = new Set();
  for (const [from, to] of PAIRS) {
    const i = swapIntent(from, to), seal = await T.swapSeal(ROOT, 1, LANDER, 3, i), size = (seal.data.length - 2) / 2;
    sizes.add(size);
    assert.equal(size, 476, `${from}>${to}: one size for every pair, so the length says nothing of what is bought`);
    assert.ok(size <= most, `the relay takes ${most}`);
    assert.ok(size < T.encodeIntent(i).length / 2, 'smaller than the intent');
    // nothing of the swap is readable in it: not its addresses, not its amounts, not the router
    for (const x of [BOX_A, BOX_B, RELAY, T.swapCall(from, to, BOX_A, 1n, 1n).target]) assert.ok(!seal.data.includes(x.slice(2).toLowerCase()));
    assert.ok(!seal.data.includes(word(BigInt(i.amount)).replace(/^0+/, '')));
  }
  assert.equal(sizes.size, 1);
  // a larger intent still seals to a round size, and opens again; one too large to open again is refused when it is made, not saved and lost
  const big = swapIntent(3, 1); big.calls = [0, 1, 2].map((k) => ({ ...big.calls[0], data: '0x' + Array.from({ length: 300 }, (_, j) => ((j * 13 + k + 1) % 251 + 1).toString(16).padStart(2, '0')).join('') }));
  const bigSeal = await T.swapSeal(ROOT, 1, LANDER, 3, big), bigSize = (bigSeal.data.length - 2) / 2;
  assert.ok(bigSize > 476 && (bigSize - 28) % 64 === 0, `a round size: ${bigSize}`);
  same(await T.swapUnseal(ROOT, 1, LANDER, 3, bigSeal.data), big);
  const huge = swapIntent(3, 1); huge.calls = [0, 1, 2, 3].map((k) => ({ ...huge.calls[0], data: '0x' + Array.from({ length: 1000 }, (_, j) => ((j * 7 + k + 1) % 251 + 1).toString(16).padStart(2, '0')).join('') }));
  await assert.rejects(T.swapSeal(ROOT, 1, LANDER, 3, huge), /too large to seal/);
  const zeros = swapIntent(3, 1); zeros.calls = [{ ...zeros.calls[0], data: '0x' + '00'.repeat(17_000) }];
  await assert.rejects(T.swapSeal(ROOT, 1, LANDER, 3, zeros), /too large to seal/);
  // a copy an account saves itself is tagged with that account too: two accounts of one wallet are not joined by it, and the copy opens whichever sent it
  const A = '0x' + '5a'.repeat(20), B = '0x' + '6b'.repeat(20);
  const fromA = await T.swapSeal(ROOT, 1, LANDER, T.OUT_SEAL_SLOT, swapIntent(3, 1), A), fromB = await T.swapSeal(ROOT, 1, LANDER, T.OUT_SEAL_SLOT, swapIntent(3, 1), B);
  assert.notEqual(fromA.tag, fromB.tag);
  assert.equal(fromA.tag, await T.swapSealTag(ROOT, 1, LANDER, T.OUT_SEAL_SLOT, A));
  assert.notEqual(fromA.tag, await T.swapSealTag(ROOT, 1, LANDER, T.OUT_SEAL_SLOT));
  same(await T.swapUnseal(ROOT, 1, LANDER, T.OUT_SEAL_SLOT, fromB.data), swapIntent(3, 1));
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
  assert.equal(found.length, 1, 'one swap, though its copy was published twice');
  same(found[0].intent, i);
  assert.equal(found[0].escrow, '0x' + '77'.repeat(20), 'the escrow the router derives for the opened intent, not the record’s');
  assert.equal(rows().length, 1, 'kept once');
  same(rows()[0].intent, i);
  // a copy the wallet's key opens is its own whatever it pays: it needs no address of the account's to vouch for it
  store.clear();
  assert.equal((await T.recoverIntents(wallet, { unseal })).length, 1);
  assert.equal(rows().length, 1);
  // `only` is told which records the key opened; and a copy that opens but whose escrow cannot be placed ends the search with an error: it is never "none"
  store.clear();
  const told = [];
  await T.recoverIntents(wallet, { addresses: [BOX_A, BOX_B], unseal, only: async (x) => { told.push(x.sealed); return true; } });
  assert.deepEqual(told, [true]);
  store.clear();
  T.configure({ read: async () => { throw new Error('node down'); } });
  await assert.rejects(T.recoverIntents(wallet, { unseal }), /could not be read from Ethereum just now/);
  assert.equal(rows().length, 0);
  T.configure({ read: READ });
});

test('an escrow is computed here as the router computes it, and asked of no node', async () => {
  const { keccak_256 } = await import('../dapp/vendor/tacit-deps.min.js');
  const relay = await import('../server/starfish-swap.mjs');
  const ROUTER = '0x000000000001d6c63b3b5a3013ab50215c407afb', IMPL = '0x' + 'c1'.repeat(20), asked = [];
  // a router that answers as the real one does: its box code, and for an escrow the clone address at the intent's salt (the relay's own, separately written, rule)
  const router = async (to, data) => {
    asked.push(data);
    if (data.startsWith('0x' + relay.SEL.boxImpl)) return '0x' + word(BigInt(IMPL));
    if (data.startsWith('0xf4c04d8f')) return '0x' + word(BigInt(relay.escrowAddress(data.slice(10 + 64), IMPL)));
    return '0x' + word(0);
  };
  T.configure({ keccak: keccak_256, read: router });
  try {
    const i = swapIntent(3, 1), j = swapIntent(1, 4);
    const e = await T.escrowFor(i);
    assert.equal(e, relay.escrowAddress(T.encodeIntent(i), IMPL), 'the wallet and the relay compute the same address');
    assert.equal(await T.escrowFor(j), relay.escrowAddress(T.encodeIntent(j), IMPL));
    assert.notEqual(e, await T.escrowFor(j));
    // the router was asked for its box code and for the escrow of an intent that is nobody's, once each: never about a swap
    const body = asked.join('').toLowerCase();
    for (const x of [BOX_A, BOX_B, RELAY]) assert.ok(!body.includes(x.slice(2)), 'no swap address reached a node');
    assert.ok(!body.includes(T.encodeIntent(i)) && !body.includes(T.encodeIntent(j)));
    assert.equal(asked.filter((d) => d.startsWith('0xf4c04d8f')).length, 1);
    await T.escrowFor(i);
    assert.equal(asked.filter((d) => d.startsWith('0xf4c04d8f')).length, 1, 'checked once');
    assert.equal(T.escrowLocal(ROUTER, IMPL, T.encodeIntent(i)), e);
  } finally { T.configure({ keccak: undefined, read: READ }); }
  // a router whose answer is not the address computed here: nothing is trusted, nothing is sent
  T.configure({ keccak: keccak_256, contracts: { calls: '0x' + '0d'.repeat(20) }, read: async (to, data) => (data.startsWith('0xf4c04d8f') ? '0x' + word(BigInt('0x' + 'ee'.repeat(20))) : '0x' + word(BigInt(IMPL))) });
  try { await assert.rejects(T.escrowFor(swapIntent(3, 1)), /could not confirm the swap address/); }
  finally { T.configure({ keccak: undefined, contracts: undefined, read: READ }); }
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

test('looking for lost swaps: a sealed copy counts while its exit may still land; a record in the open counts only when its escrow holds the coin', async () => {
  store.clear();
  const { keccak_256 } = await import('../dapp/vendor/tacit-deps.min.js');
  const relay = await import('../server/starfish-swap.mjs');
  const IMPL = '0x' + 'c1'.repeat(20), DAI_TOKEN = '0x6b175474e89094c44da98b954eedeac495271d0f', held = new Map();
  // this wallet's swap addresses: one per slot and coin
  const boxOf = (i, a) => Uint8Array.from({ length: 20 }, (_, k) => (k === 0 ? 0xb0 : k === 1 ? a : k === 2 ? (i - T.SWAP_BASE) & 255 : 0x44));
  const w = { shortAddress: () => 'abcd', boxAt: boxOf };
  const boxHex = (n, a) => '0x' + [...boxOf(T.SWAP_BASE + n, a)].map((x) => x.toString(16).padStart(2, '0')).join('');
  const later = String(Math.floor(Date.now() / 1000) + 3600);
  const mine = (n, nonce) => {
    const dx = 1500n * 10n ** 18n, floor = 9n * 10n ** 17n, c = T.swapCall(3, 1, boxHex(n, 1), dx, floor), bounty = 10n ** 18n;
    return { asset: '0x' + word(3), amount: String(dx + bounty), bounty: String(bounty), calls: [{ ...c, value: String(c.value), amount: String(c.amount) }], outTokens: [], minOuts: [], to: boxHex(n, 1), refund: boxHex(n, 3), deadline: later, nonce: String(nonce), canceller: RELAY };
  };
  const escrowOf = (i) => relay.escrowAddress(T.encodeIntent(i), IMPL);
  T.configure({
    keccak: keccak_256,
    read: async (to, data) => {
      if (data.startsWith('0x' + relay.SEL.boxImpl)) return '0x' + word(BigInt(IMPL));
      if (data.startsWith('0xf4c04d8f')) return '0x' + word(BigInt(relay.escrowAddress(data.slice(10 + 64), IMPL)));
      if (data.startsWith('0x70a08231') && String(to).toLowerCase() === DAI_TOKEN) return '0x' + word(held.get('0x' + data.slice(-40)) || 0n);
      return '0x' + word(0);
    },
  });
  try {
    const TOPIC = '0x29802826b60e7aa4419bb439d68eacfa5e2f74bb202d97fd6760f43706669481', ZERO = '0x' + '00'.repeat(20);
    const plainLog = (i) => ({ topics: [TOPIC, '0x' + word(BigInt(escrowOf(i)))], data: '0x' + word(32) + T.encodeIntent(i) });
    const sealedLog = async (n, i) => { const seal = await T.swapSeal(ROOT, 1, LANDER, n, i); return { topics: [TOPIC, '0x' + word(1)], data: '0x' + word(32) + T.encodeIntent(T.sealCarrier(seal)) }; };
    // slot 2: a record in the open that pays this wallet's (public, once used) addresses, with nothing in its escrow: anyone could have written it
    const planted = mine(2, 901);
    // slot 3: this wallet's own sealed copy, its exit not landed yet
    const waiting = mine(3, 902);
    // slot 4: a record in the open whose escrow holds the coin (a swap from before copies were sealed)
    const funded = mine(4, 903); held.set(escrowOf(funded), BigInt(funded.amount));
    assert.ok(T.swapMetaOf(w, planted, new Map([[boxHex(2, 1), { n: 2, asset: 1 }], [boxHex(2, 3), { n: 2, asset: 3 }]])), 'the planted record does look like a swap of this wallet');
    const logs = [plainLog(planted), await sealedLog(3, waiting), await sealedLog(3, waiting), plainLog(funded)];
    T.configure({ getLogs: async () => logs });
    const seal = { tag: (n) => T.swapSealTag(ROOT, 1, LANDER, n), open: (n, data) => T.swapUnseal(ROOT, 1, LANDER, n, data) };
    assert.equal(await T.swapRecover(w, seal), 2, 'the sealed one (once) and the funded one');
    const kept = rows().map((r) => r.escrow).sort();
    assert.deepEqual(kept, [escrowOf(waiting), escrowOf(funded)].sort());
    assert.ok(!kept.includes(escrowOf(planted)), 'the planted record made no row');
    assert.ok(rows().every((r) => r.swap && r.swap.from === 3 && r.swap.to === 1));
    // found again: nothing new
    assert.equal(await T.swapRecover(w, seal), 0);
    // with no keys to open copies, only the funded record in the open is found
    store.clear();
    assert.equal(await T.swapRecover(w, null), 1);
  } finally { T.configure({ keccak: undefined, read: READ }); }
});

test('send keeps the escrow on local swap activity only, never in the leader request', async () => {
  const { keccak_256 } = await import('../dapp/vendor/tacit-deps.min.js');
  T.configure({ keccak: keccak_256 });
  const escrow = '0x' + 'AB'.repeat(20);
  const w = { ...wallet, exit: () => ({ payload: () => new Uint8Array(400), body: () => new Uint8Array(32) }) };
  const requests = [];
  (globalThis.__tacitV2 ||= {}).routeFetch = async (url, init) => {
    const post = String(url).endsWith('/spend');
    if (post) requests.push(init.body);
    return Response.json(post ? { id: 'ab12', status: 'queued' } : {}, { status: post ? 200 : 404 });
  };
  for (const kind of ['swap', 'withdraw']) {
    store.clear();
    requests.length = 0;
    await T.send(w, 3, 100n * 10n ** 8n, escrow, { timeoutMs: 0, activityKind: kind === 'swap' ? kind : undefined });
    const [row] = JSON.parse(store.get('tacit-v2-activity:abcd'));
    assert.equal(row.kind, kind);
    assert.equal(row.swapEscrow, kind === 'swap' ? escrow.toLowerCase() : undefined);
    assert.ok(requests.length > 0);
    assert.doesNotMatch(JSON.stringify(requests), /swapEscrow|abababab/i);
  }
});
