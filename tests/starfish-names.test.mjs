// Paying a name privately: .wei names are read from WNS, .gwei names from GNS (the same calls), .eth names from the name's ENS resolver.
// The name's `tacit2` text record is taken first, else the Starfish address its owner registered; every read needs two endpoints that agree,
// and the short address goes to a leader for the whole one. The chain is a mock (no network).
//   node --test tests/starfish-names.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { keccak_256 } from '@noble/hashes/sha3';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
const asked = [];
let missing = null;   // the body of a 404 the node answers with, when set
(globalThis.__tacitV2 ||= {}).routeFetch = async (url) => { asked.push(String(url)); if (missing) return { ok: false, status: 404, json: async () => missing }; return { ok: true, status: 200, json: async () => ({ address: 'tacit2:not-the-whole-one' }) }; };
const { __test: T } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');

const WNS = '0x0000000000696760e15f265e828db644a0c242eb', GNS = '0x9d51d507bc7264d4fe8ad1cf7fe191933a0a81d6', ENS = '0x00000000000c2e074ec69a0dfb2997ba6c7d2e1e', RESOLVER = '0x' + '4b'.repeat(20);
const hex = (u) => Buffer.from(u).toString('hex');
const node = (name) => { let n = new Uint8Array(32); for (const l of name.split('.').reverse()) n = keccak_256(Buffer.concat([n, keccak_256(Buffer.from(l))])); return hex(n); };
const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const text = (s) => '0x' + word(32) + word(Buffer.byteLength(s)) + Buffer.from(s).toString('hex').padEnd(Math.ceil(Buffer.byteLength(s) / 32) * 64, '0');
const SHORT = 'tacit2:' + 'ab'.repeat(32);
let records, reads;
T.configure({
  keccak: keccak_256,
  // two endpoints, both answering from `records` (keyed by contract and selector)
  readEach: async (to, data) => { reads.push([to.toLowerCase(), data.slice(2, 10), data.slice(10, 74)]); const r = records[`${to.toLowerCase()} ${data.slice(2, 10)}`]; return [r ?? null, r ?? null]; },
});
const reset = (r) => { records = r; reads = []; asked.length = 0; };

test('a .gwei name is read from GNS, not WNS, by its text record', async () => {
  reset({ [`${GNS} 59d1d43c`]: text(SHORT) });
  await assert.rejects(T.resolveRecipient('alice.gwei'));
  assert.deepEqual(reads.map((r) => r[0]), [GNS]);
  assert.equal(reads[0][2], node('alice.gwei'));
  assert.ok(asked.some((u) => u.endsWith(`/address/${SHORT}`)), 'the short address is asked for its whole one');
});

test('a .wei name is still read from WNS', async () => {
  reset({ [`${WNS} 59d1d43c`]: text(SHORT) });
  await assert.rejects(T.resolveRecipient('alice.wei'));
  assert.deepEqual(reads.map((r) => r[0]), [WNS]);
  assert.ok(asked.some((u) => u.endsWith(`/address/${SHORT}`)));
});

test('an .eth name goes through its ENS resolver, for the text record', async () => {
  reset({ [`${ENS} 0178b8bf`]: '0x' + word(BigInt(RESOLVER)), [`${RESOLVER} 59d1d43c`]: text(SHORT) });
  await assert.rejects(T.resolveRecipient('alice.eth'));
  assert.deepEqual(reads.map((r) => r[0] + ' ' + r[1]), [`${ENS} 0178b8bf`, `${RESOLVER} 59d1d43c`]);
  assert.ok(asked.some((u) => u.endsWith(`/address/${SHORT}`)));
});

test('an .eth name with no resolver, or a name with no record and no owner, is refused before anything is asked of a leader', async () => {
  reset({ [`${ENS} 0178b8bf`]: '0x' + word(0) });
  await assert.rejects(T.resolveRecipient('nobody.eth'), /no resolver on ENS/);
  reset({ [`${GNS} 59d1d43c`]: text(''), [`${GNS} 4f896d4f`]: '0x' + word(0) });
  await assert.rejects(T.resolveRecipient('empty.gwei'), /has not added a Starfish address/);
  assert.equal(asked.length, 0);
});

test('one endpoint alone is not enough', async () => {
  reset({});
  T.configure({ readEach: async () => [text(SHORT), null] });
  await assert.rejects(T.resolveRecipient('alice.gwei'), /two Ethereum endpoints/);
});

// A withdrawal typed as a name goes to the Ethereum address the name points to.
const OWNER = '0x' + '9a'.repeat(20);
const checksum = (a) => { const h = hex(keccak_256(Buffer.from(a.slice(2)))); return '0x' + [...a.slice(2)].map((c, i) => (parseInt(h[i], 16) >= 8 ? c.toUpperCase() : c)).join(''); };

test('a name resolves to the address it points to, from the registry its ending names, in checksum form', async () => {
  T.configure({ readEach: async (to, data) => { reads.push([to.toLowerCase(), data.slice(2, 10), data.slice(10, 74)]); const r = records[`${to.toLowerCase()} ${data.slice(2, 10)}`]; return [r ?? null, r ?? null]; } });
  for (const [name, reg] of [['alice.wei', WNS], ['alice.gwei', GNS]]) {
    reset({ [`${reg} 4f896d4f`]: '0x' + word(BigInt(OWNER)) });
    assert.equal(await T.resolveNameAddress(` ${name.toUpperCase()} `), checksum(OWNER));
    assert.deepEqual(reads, [[reg, '4f896d4f', node(name)]]);
  }
  reset({ [`${ENS} 0178b8bf`]: '0x' + word(BigInt(RESOLVER)), [`${RESOLVER} 3b3b57de`]: '0x' + word(BigInt(OWNER)) });
  assert.equal(await T.resolveNameAddress('alice.eth'), checksum(OWNER));
  assert.equal(asked.length, 0, 'no leader is asked');
});

test('a name that points nowhere, or that only one endpoint answers for, is refused', async () => {
  reset({ [`${WNS} 4f896d4f`]: '0x' + word(0) });
  await assert.rejects(T.resolveNameAddress('nobody.wei'), /does not point to an Ethereum address/);
  await assert.rejects(T.resolveNameAddress('alice.com'), /Enter an Ethereum \(0x\) address/);
  T.configure({ readEach: async () => ['0x' + word(BigInt(OWNER)), '0x' + word(BigInt(OWNER) + 1n)] });
  await assert.rejects(T.resolveNameAddress('alice.wei'), /two Ethereum endpoints/);
});

test('the address a name points to is the one most endpoints give: two that agree are not taken over three that agree on another', async () => {
  const mine = '0x' + word(BigInt(OWNER)), theirs = '0x' + word(BigInt('0x' + 'bad0'.repeat(10)));
  T.configure({ quorum: () => 2, readEach: async () => [theirs, theirs, mine, mine, mine] });
  assert.equal((await T.resolveNameAddress('pay.wei')).toLowerCase(), OWNER.toLowerCase());
  // an even split is no answer
  T.configure({ readEach: async () => [theirs, theirs, mine, mine] });
  await assert.rejects(T.resolveNameAddress('pay.wei'), /could not be checked on two Ethereum endpoints/);
});

// Who is about to be paid is read through the private route or not at all: a node in the open would see it asked next to the connected account (dapp/private-route.js, `namesBox`).
test('the node of a name and the address it points to are held from open nodes, and so is a typed recipient', async () => {
  const held = () => [...(globalThis.__tacitBoxes || [])];
  globalThis.__tacitBoxes = new Set();
  reset({ [`${WNS} 4f896d4f`]: '0x' + word(BigInt(OWNER)) });
  T.configure({ readEach: async (to, data) => { reads.push([to.toLowerCase(), data.slice(2, 10), held()]); const r = records[`${to.toLowerCase()} ${data.slice(2, 10)}`]; return [r ?? null, r ?? null]; } });
  await T.resolveNameAddress('alice.wei');
  assert.ok(reads[0][2].includes(node('alice.wei')), 'the name is held before it is first read');
  assert.ok(held().includes(OWNER.slice(2)), 'and the address it gives');
  const TYPED = '0x' + 'Ab'.repeat(20);
  assert.equal(await T.resolveRecipient(TYPED), null);
  assert.ok(held().includes('ab'.repeat(20)));
});

test('the connected account, this page\'s own contracts and addresses that are nearly all zeros are not held: they are in the page\'s other reads', async () => {
  const ME = '0x' + '3e'.repeat(20), LANDER = '0x' + '1a'.repeat(20), TOKEN = '0x' + '2b'.repeat(20);
  globalThis.__tacitBoxes = new Set();
  T.configure({ owner: () => ME, contracts: { chain: LANDER, tokens: [TOKEN] } });
  try {
    for (const a of [ME, LANDER, TOKEN, WNS, GNS, ENS, '0xcA11bde05977b3631167028862bE2a173976CA11', '0x' + '00'.repeat(20), '0x' + '00'.repeat(19) + '01', '0x' + 'ee'.repeat(19)]) await T.resolveRecipient(a).catch(() => null);
    assert.deepEqual([...globalThis.__tacitBoxes], []);
  } finally { T.configure({ owner: undefined, contracts: undefined }); }
});

test('a name that no node was let see says the private route is down, not that the name is wrong', async () => {
  reset({});
  T.configure({ readEach: async () => [null, null, null] });   // (what the pages' readers give when every read was held back)
  await assert.rejects(T.resolveNameAddress('alice.wei'), (e) => { assert.equal(e.message, 'The private route is not answering, so this was not checked. Try again in a minute.'); return e.routeDown === true; });
});

test('a short address the leader does not hold is said in words, and a host that is not there is not blamed on the payee', async () => {
  T.configure({ readEach: async (to, data) => { const r = records[`${to.toLowerCase()} ${data.slice(2, 10)}`]; return [r ?? null, r ?? null]; } });
  reset({ [`${WNS} 59d1d43c`]: text(SHORT) });
  missing = { error: 'no address with that hash here' };
  await assert.rejects(T.resolveRecipient('alice.wei'), /does not have the full address for alice\.wei yet.*Nothing was sent/);
  await assert.rejects(T.resolveRecipient(SHORT), /full address for this short address/);
  missing = {};
  await assert.rejects(T.resolveRecipient('alice.wei'), /is not answering right now.*Nothing was sent/);
  missing = null;
});
