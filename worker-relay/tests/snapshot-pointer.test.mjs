// The header relay's step that points snapshot.tacit.wei at tacit-api's newest pool snapshot (src/lib/snapshot-pointer.js), with the API, the
// gateway, the pool's storage and the wallet stood in for: a record already current or less than a day behind is left; dear gas waits; a
// gateway's other bytes, a root the pool never had or a count past the pool's are refused; a manifest that checks out is named.
// The node box's checkpoint (src/lib/checkpoint-stamp.js) is dated in the same record only when it matches both chains.
//   node --test tests/snapshot-pointer.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { keccak256 as vk } from 'viem';
import { pointSnapshot, parseRecord, cidSha, POINTER } from '../src/lib/snapshot-pointer.js';
import { readStamp } from '../src/lib/checkpoint-stamp.js';
import { readPointer } from '../../dapp/pool-snapshot.js';

const keccak256 = (b) => Buffer.from(vk(b).slice(2), 'hex');
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
function rawCid(bytes) {
  const b = Buffer.concat([Buffer.from([1, 0x55, 0x12, 0x20]), createHash('sha256').update(bytes).digest()]);
  let out = '', bits = 0, acc = 0;
  for (const x of b) { acc = (acc << 8) | x; bits += 8; while (bits >= 5) { out += B32[(acc >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits) out += B32[(acc << (5 - bits)) & 31];
  return 'b' + out;
}
const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const root = (n) => '0x' + word(n);
const TREES = { note: { count: 100, root: root(1) }, lock: { count: 3, root: root(2) }, cdp: { count: 0, root: root(3) } };

function world({ trees = TREES, record = '', gwei = 1, lie = false, known = [root(1), root(2)], counts = { 3: 120, 84: 3, 128: 0 }, to = 30_000 } = {}) {
  const manifest = Buffer.from(JSON.stringify({ v: 1, to, trees }));
  const cid = rawCid(manifest);
  const sent = [];
  const knownSlots = new Set();
  for (const [k, [, slot]] of Object.entries(POINTER.slots)) for (const r of known) knownSlots.add('0x' + keccak256(Buffer.from(word(BigInt(r)) + word(slot), 'hex')).toString('hex') + '|' + k);
  const deps = {
    apiBase: 'https://api.test',
    fetchImpl: async (url) => {
      if (url === 'https://api.test/pool/snapshot') return new Response(JSON.stringify({ v: 1, cid, to }));
      if (url.endsWith(cid)) return new Response(lie ? Buffer.from('not it') : manifest);
      return new Response('', { status: 404 });
    },
    readText: async () => record,
    getStorageAt: async (slot) => {
      const n = Number(BigInt(slot));
      if (n in counts) return '0x' + word(counts[n]);
      return [...knownSlots].some((s) => s.startsWith(slot + '|')) ? '0x' + word(1) : '0x0';
    },
    keccak256,
    gasGwei: async () => gwei,
    setText: async (v) => { sent.push(v); return '0xabc'; },
  };
  return { deps, sent, cid };
}

test('an empty record is pointed at a manifest that checks out', async () => {
  const w = world();
  const r = await pointSnapshot(w.deps);
  assert.equal(r.status, 'set');
  assert.deepEqual(parseRecord(w.sent[0]), { v: 1, cid: w.cid, to: 30_000 });
  assert.ok(cidSha(w.cid));
});

test('a record already naming it, or less than a day behind, is left alone', async () => {
  const w = world();
  assert.equal((await pointSnapshot({ ...w.deps, readText: async () => JSON.stringify({ v: 1, cid: w.cid, to: 30_000 }) })).status, 'current');
  const older = rawCid(Buffer.from('older'));
  assert.equal((await pointSnapshot({ ...w.deps, readText: async () => JSON.stringify({ v: 1, cid: older, to: 30_000 - 100 }) })).status, 'current');
  assert.equal((await pointSnapshot({ ...w.deps, readText: async () => JSON.stringify({ v: 1, cid: older, to: 30_000 - POINTER.everyBlocks }) })).status, 'set');
  assert.equal(w.sent.length, 1);
});

test('dear gas waits', async () => {
  const w = world({ gwei: 9 });
  assert.equal((await pointSnapshot(w.deps)).status, 'dear');
  assert.equal(w.sent.length, 0);
});

test('a gateway\'s other bytes, a root the pool never had, or a count past the pool\'s, are refused', async () => {
  for (const [w, why] of [
    [world({ lie: true }), /not the manifest/],
    [world({ known: [root(1)] }), /not the pool's/],
    [world({ counts: { 3: 50, 84: 3, 128: 0 } }), /not the pool's/],
  ]) {
    const r = await pointSnapshot(w.deps);
    assert.equal(r.status, 'refused');
    assert.match(r.why, why);
    assert.equal(w.sent.length, 0);
  }
});

const NOW = Date.parse('2026-12-04T00:00:00Z');
const id = (n) => n.toString(16).padStart(64, '0');
function checkpoint(over = {}) {
  const c = {
    schema: 'tacit-checkpoint/v2', generated_at: '2026-12-03T17:02:01Z',
    bitcoin: { height: 1000, block_hash: id(1000), utxo_hash_serialized_3: id(7) },
    bitcoin_block_record: { height: 900, block_hash: id(900), bytes: 32 * 901, sha3_256: id(5) },
    ethereum: { finalized_number: 2000, block_hash: root(2000), state_root: root(2001) },
    ...over,
  };
  const bytes = Buffer.from(JSON.stringify(c, null, 2) + '\n');
  const deps = {
    url: 'https://node.test/latest.json', fetchImpl: async () => new Response(bytes), now: () => NOW,
    btcHashAt: async (h) => id(h), ethBlock: async (n) => ({ hash: root(n), stateRoot: root(n + 1) }),
  };
  return { deps, bytes };
}

test('a checkpoint that matches the chains is stamped with its own digests', async () => {
  const w = checkpoint();
  assert.deepEqual(await readStamp(w.deps), { at: '2026-12-03T17:02:01Z', btc: 1000, eth: 2000, rec: 900, recSha3: id(5), fileSha3: createHash('sha3-256').update(w.bytes).digest('hex') });
});

test('a checkpoint that disagrees with a chain or is malformed is refused', async () => {
  const good = checkpoint().deps;
  const rec = { height: 900, block_hash: id(900), bytes: 32 * 901, sha3_256: id(5) };
  for (const [deps, why] of [
    [{ ...good, btcHashAt: async (h) => id(h === 1000 ? 1 : h) }, /Bitcoin block 1000/],
    [{ ...good, btcHashAt: async (h) => id(h === 900 ? 1 : h) }, /Bitcoin block 900/],
    [{ ...good, ethBlock: async (n) => ({ hash: root(n), stateRoot: root(1) }) }, /Ethereum block 2000/],
    [{ ...good, ethBlock: async () => ({ hash: root(1), stateRoot: root(2001) }) }, /Ethereum block 2000/],
    [checkpoint({ schema: 'tacit-checkpoint/v3' }).deps, /known shape/],
    [checkpoint({ bitcoin_block_record: { ...rec, sha3_256: 'abc' } }).deps, /malformed/],
    [checkpoint({ bitcoin_block_record: { ...rec, bytes: 64 } }).deps, /fit its heights/],
    [checkpoint({ generated_at: '2026-12-05T00:00:00Z' }).deps, /future/],
    [{ ...good, fetchImpl: async () => new Response('', { status: 502 }) }, /HTTP 502/],
  ]) await assert.rejects(readStamp(deps), why);
});

test('the record carries the checkpoint, keeps the last one when the new one fails or is older, and the page still reads it', async () => {
  const w = world();
  const ck = await readStamp(checkpoint().deps);
  const set = await pointSnapshot({ ...w.deps, stamp: async () => ck });
  assert.deepEqual(parseRecord(w.sent[0]), { v: 1, cid: w.cid, to: 30_000, ck });
  assert.equal(set.ckError, null);
  assert.ok(w.sent[0].length <= 1024);

  const text = Buffer.from(w.sent[0]);
  const abi = '0x' + word(32) + word(text.length) + text.toString('hex').padEnd(Math.ceil(text.length / 32) * 64, '0');
  assert.deepEqual(readPointer(abi), { cid: w.cid, to: 30_000 });

  const before = JSON.stringify({ v: 1, cid: rawCid(Buffer.from('older')), to: 30_000 - POINTER.everyBlocks, ck });
  const older = { ...ck, at: '2026-11-29T17:00:00Z', btc: 1 };
  for (const [stamp, error] of [[async () => { throw new Error('Bitcoin block 1000 is not the one it names'); }, /Bitcoin block/], [async () => older, null], [null, null]]) {
    const v = world();
    const r = await pointSnapshot({ ...v.deps, readText: async () => before, stamp });
    assert.equal(r.status, 'set');
    assert.deepEqual(parseRecord(v.sent[0]).ck, ck);
    if (error) assert.match(r.ckError, error);
  }

  const none = world();
  await pointSnapshot({ ...none.deps, stamp: async () => { throw new Error('down'); } });
  assert.equal('ck' in parseRecord(none.sent[0]), false);
});
