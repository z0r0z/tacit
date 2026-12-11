// The chain client's own key record against a stubbed leader (no node): a record that could not be read is never taken for none, and a device
// publishes its address only over no record, its own, or (holding a PQ ID) the one from before it.
//   node tests/tacit-chain-key-record-read.test.mjs
import assert from 'node:assert';
import { keccak_256 } from '@noble/hashes/sha3';
import { makeChainClient, chainSeed, keyMessage } from '../dapp/tacit-chain-client.js';
import { makeChainWallet } from '../dapp/tacit-chain-wallet.js';
import { rootSeed, keepRoot } from '../dapp/tacit-chain-lane.js';
import { secp } from '../dapp/vendor/tacit-deps.min.js';
import { poseidon2, poseidon3, poseidon4, poseidon5 } from '../dapp/vendor/tacit-poseidon.min.js';

const sel = (s) => Buffer.from(keccak_256(new TextEncoder().encode(s)).slice(0, 4)).toString('hex');
const BLOCKS = '0x00000000000000000000000000000000000b10c5';
const w32 = (v) => '0x' + BigInt(v).toString(16).padStart(64, '0');
const rpcCall = async (m, [{ data }]) => {
  if (data.startsWith('0x' + sel('CHAIN()'))) return w32(7);
  if (data.startsWith('0x' + sel('TAC_ASSET()'))) return w32(9);
  return w32(0);
};
const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), m }; };
const res = (status, body) => ({ ok: status < 400, status, json: async () => body });
const hexOf = (b) => '0x' + Buffer.from(b).toString('hex');
const PO = { 2: poseidon2, 3: poseidon3, 4: poseidon4, 5: poseidon5 };
const gen = makeChainWallet({ poseidon: (x) => PO[x.length](x), prover: null, chain: w32(7), asset: 9n });
const addrHex = (seed) => '0x' + gen.encodeAddress(gen.address(gen.keys(seed))).slice(3);

const PRIV = new Uint8Array(32).fill(0x11), KEY = secp.getPublicKey(PRIV, true), ROOT = new Uint8Array(32).fill(0x77);
const CLASSIC = addrHex(chainSeed(PRIV)), PQ = addrHex(rootSeed(ROOT)), OTHER = addrHex(rootSeed(new Uint8Array(32).fill(0x78)));
const signed = async (a) => ({ address: a, sig: hexOf((await secp.signAsync(keyMessage(KEY, Buffer.from(a.slice(2), 'hex')), PRIV)).toCompactRawBytes()) });

// record: a body for GET /address/key (null: 404), or a number (that status, no record read)
function leader(record) {
  const posts = [];
  const f = async (url, o = {}) => {
    if (url.includes('/address/key/')) {
      if (typeof record === 'number') return res(record, { error: 'busy' });
      return record ? res(200, record) : res(404, { error: 'no chain address for that key' });
    }
    if (o.method === 'POST' && url.endsWith('/address')) { posts.push(JSON.parse(o.body).address); return res(200, { hash: w32(1) }); }
    return res(404, { error: 'x' });
  };
  return { f, posts };
}
const client = (f, { root = false } = {}) => {
  const st = store();
  if (root) keepRoot(PRIV, ROOT, null, st);
  return makeChainClient({ cfg: { blocks: BLOCKS, leader: 'http://x' }, rpcCall, priv: PRIV, system: () => null, storage: st, fetchImpl: f, memoWorkers: null });
};

// 1. a record that could not be read: nothing is published, and the read is tried again next time
{
  const l = leader(503), c = client(l.f);
  await assert.rejects(c.publish(), /did not say which address/);
  assert.deepEqual(l.posts, [], 'no address posted over an unread record');
  const s = await c.pqState();
  assert.equal(s.elsewhere, false, 'an unread record is not taken as one held elsewhere');
  await assert.rejects(c.harden(ROOT), /did not say which address/, 'a PQ ID is not taken while the record is unread');
  assert.deepEqual(l.posts, []);
  console.log('  ok   an unread record publishes nothing');
}
// 2. no record at all: the address is published
{
  const l = leader(null), c = client(l.f);
  await c.publish();
  assert.deepEqual(l.posts, [CLASSIC]);
  console.log('  ok   no record: published');
}
// 3. a device without the PQ ID leaves the record naming it alone
{
  const l = leader(await signed(PQ)), c = client(l.f);
  assert.equal(await c.publish(), null);
  assert.deepEqual(l.posts, []);
  assert.equal((await c.pqState()).elsewhere, true);
  console.log('  ok   a record naming a PQ ID held elsewhere is kept');
}
// 4. a device with the PQ ID moves the record from the address before it
{
  const l = leader(await signed(CLASSIC)), c = client(l.f, { root: true });
  await c.publish();
  assert.deepEqual(l.posts, [PQ]);
  console.log('  ok   a record naming the address from before the PQ ID moves to it');
}
// 5. a device with another PQ ID does not replace the one the record names
{
  const l = leader(await signed(OTHER)), c = client(l.f, { root: true });
  assert.equal(await c.publish(), null);
  assert.deepEqual(l.posts, []);
  const s = await c.pqState();
  assert.equal(s.on, true);
  assert.equal(s.conflict, true, 'the other PQ ID is told');
  console.log('  ok   a record naming another PQ ID is kept, and told');
}
console.log('tacit chain key record read: all passed');
