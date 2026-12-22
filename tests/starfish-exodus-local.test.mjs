// The leader-free rebuild of the chain's state (dapp/starfish/wallet/exodus-local.js): its hashes against Node's SHA-256 and the on-chain
// hasher's fixture, the exodus fixture's four blocks replayed to the bytes `freeze` took and to the exit calls the contract paid (through the
// real wallet wasm), the nullifier and note trees against plain rebuilds, and each way a record can be wrong.
//   node --test tests/starfish-exodus-local.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as X from '../dapp/starfish/wallet/exodus-local.js';
import { initSync, Wallet } from '../dapp/starfish/wallet/tacit_wallet_v2.js';

const read = (p) => JSON.parse(readFileSync(new URL(`../contracts/starfish/test/fixtures/${p}`, import.meta.url), 'utf8'));
const hashes = read('exodus-hashes.json'), fx = read('tacit-blocks-v2-exodus.json');
const unhex = (s) => Uint8Array.from(Buffer.from(String(s).replace(/^0x/, ''), 'hex'));
const hex = (u) => '0x' + Buffer.from(u).toString('hex');
const cat = (...xs) => { const o = new Uint8Array(xs.reduce((n, x) => n + x.length, 0)); let a = 0; for (const x of xs) { o.set(x, a); a += x.length; } return o; };
const block = (b, height) => ({ height, pv: unhex(b.publicValues), leaves: unhex(b.leaves), nullifiers: unhex(b.nullifiers) });
const replayed = (upTo = fx.blocks.length) => { const rp = new X.Replay({ chainId: fx.chainId, landing: fx.lander }); fx.blocks.slice(0, upTo).forEach((b, i) => rp.apply(block(b, i + 1))); return rp; };

// ──────────────────── the hashes ────────────────────

test('SHA-256 is Node\'s, and its compression function (the nullifier tree\'s hash) is the fixture\'s', () => {
  for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 2278]) {
    const m = new Uint8Array(n).map((_, i) => (i * 31 + n) & 255);
    assert.equal(hex(X.sha256(m)), '0x' + createHash('sha256').update(m).digest('hex'), `${n} bytes`);
  }
  assert.equal(hashes.h64A.length, 256);
  hashes.h64A.forEach((a, i) => assert.equal(hex(X.h64(unhex(a), unhex(hashes.h64B[i]))), hashes.h64Out[i], `h64 vector ${i}`));
});

test('Poseidon2: the constants, the permutation, the node and the empty roots are the on-chain hasher\'s', () => {
  const c = X.__test.constants;
  assert.deepEqual([...c.RC_INITIAL], hashes.rcInitial);
  assert.deepEqual([...c.RC_INTERNAL], hashes.rcInternal);
  assert.deepEqual([...c.RC_FINAL], hashes.rcFinal);
  assert.deepEqual([...c.DIAG], hashes.diag);
  const n = hashes.permIn.length / 16;
  assert.equal(n, 64);
  for (let k = 0; k < n; k++) {
    const s = new Float64Array(hashes.permIn.slice(16 * k, 16 * k + 16));
    X.permute(s);
    assert.deepEqual([...s], hashes.permOut.slice(16 * k, 16 * k + 16), `permutation vector ${k}`);
  }
  hashes.compressA.forEach((a, i) => assert.equal(hex(X.digestBytes(X.compress(X.elements(unhex(a)), X.elements(unhex(hashes.compressB[i]))))), hashes.compressOut[i], `compress vector ${i}`));
  assert.deepEqual(X.noteZeros().map(hex), hashes.noteZeros);
  assert.deepEqual(X.nfZeros().map(hex), hashes.nfZeros);
});

test('a digest that is not a field element is refused, not reduced', () => {
  const big = new Uint8Array(32).fill(0xff);
  assert.throws(() => X.elements(big), /canonical/);
  const edge = new Uint8Array(32); edge.set([0x7f, 0, 0, 0x01], 0);   // exactly P
  assert.throws(() => X.elements(edge), /canonical/);
  edge[3] = 0;
  assert.doesNotThrow(() => X.elements(edge));
});

// ──────────────────── the trees ────────────────────

// the nullifier tree, from every record: 32 levels, an empty slot where none is
function plainNfRoot(records) {
  const z = X.nfZeros();
  let level = records.map(([v, n]) => X.h64(v, n));
  for (let d = 0; d < 32; d++) {
    const up = [];
    for (let i = 0; i < level.length; i += 2) up.push(X.h64(level[i], i + 1 < level.length ? level[i + 1] : z[d]));
    level = up;
  }
  return hex(level[0]);
}
const rootFromPath = (value, next, index, path) => { let cur = X.h64(value, next); path.forEach((s, d) => { cur = (index >> d) & 1 ? X.h64(s, cur) : X.h64(cur, s); }); return hex(cur); };
const key = (n) => { const u = new Uint8Array(32); let x = BigInt(n) * 0x9e3779b97f4a7c15n & 0xffffffffffffffffn; for (let i = 0; i < 8; i++) { u[8 + i] = Number((x >> BigInt(8 * (7 - i))) & 0xffn); } u[0] = n % 5 === 0 ? 0x7f : n % 3; return u; };

test('the fixture\'s 40 absence witnesses hash up to the fixture\'s nullifier root (path order, index bits, the hash)', () => {
  assert.equal(hashes.nfLowIndex.length, 40);
  for (let i = 0; i < 40; i++) {
    const path = Array.from({ length: 32 }, (_, d) => unhex(hashes.nfLowPath[32 * i + d]));
    assert.equal(rootFromPath(unhex(hashes.nfLowValue[i]), unhex(hashes.nfLowNext[i]), hashes.nfLowIndex[i], path), hashes.nfRoot, `witness ${i}`);
  }
});

test('the nullifier tree, grown in blocks of ascending keys, has the root of a plain rebuild and the witnesses of a plain search (past a chunk split)', () => {
  const { NfTree } = X.__test;
  const t = new NfTree(), seen = [[new Uint8Array(32), new Uint8Array(32)]];
  assert.equal(hex(t.root()), plainNfRoot(seen), 'the genesis root');
  let n = 0;
  for (let blockNo = 0; blockNo < 14; blockNo++) {
    const keys = Array.from({ length: blockNo % 4 === 3 ? 0 : 40 + blockNo * 20 }, () => key(++n)).sort((a, b) => Buffer.compare(a, b));
    for (const k of keys) t.insert(k);
    // the plain list: every key with the next one up
    const all = [...seen.map(([v]) => v), ...keys];
    seen.length = 0;
    const sorted = all.slice().sort((a, b) => Buffer.compare(a, b));
    const list = new Map(); sorted.forEach((v, i) => list.set(hex(v), i + 1 < sorted.length ? sorted[i + 1] : new Uint8Array(32)));
    // records sit at the slot they entered: the tree's own order
    const recs = t.val.map((v) => [v, list.get(hex(v))]);
    for (const r of recs) seen.push(r);
    assert.equal(hex(t.root()), plainNfRoot(recs), `block ${blockNo}`);
  }
  assert.ok(t.size > 1100, 'enough keys that the sorted chunks split');
  assert.ok(t.sorted.chunks.length > 1);
  // witnesses: for keys never entered, the record just below, which points past; for entered ones, none
  const root = hex(t.root());
  for (let i = 0; i < 40; i++) {
    const probe = key(100000 + i), w = t.absent(probe);
    assert.ok(w, 'a key not entered has a witness');
    assert.ok(Buffer.compare(w.value, probe) < 0 && (hex(w.next) === '0x' + '00'.repeat(32) || Buffer.compare(probe, w.next) < 0));
    assert.equal(rootFromPath(w.value, w.next, w.index, w.path), root);
  }
  assert.equal(t.absent(key(7)), null, 'a key entered has none');
  assert.equal(t.absent(new Uint8Array(32)), null, 'zero has none');
  assert.throws(() => t.insert(key(7)), /twice/);
});

test('the note tree, appended in batches of every size, has the root of a plain rebuild', () => {
  const { Notes, NOTE_ZEROS } = X.__test;
  const leaf = (i) => { const u = new Uint8Array(32); u.set([0x10, i & 255, (i >> 8) & 255, 7], 0); u.set([i & 127], 28); return X.elements(u); };
  const plain = (leaves) => { let level = leaves; for (let d = 0; d < 32; d++) { const up = []; for (let i = 0; i < level.length; i += 2) up.push(X.compress(level[i], i + 1 < level.length ? level[i + 1] : NOTE_ZEROS[d])); level = up; } return hex(X.digestBytes(level[0])); };
  const n = new Notes(), all = [];
  assert.equal(hex(X.digestBytes(n.root)), hashes.noteZeros[32], 'the empty root');
  let i = 0;
  for (const k of [1, 2, 3, 5, 1, 8, 0, 4, 7, 1]) {
    const batch = Array.from({ length: k }, () => leaf(i++));
    n.append(batch); all.push(...batch);
    assert.equal(hex(X.digestBytes(n.root)), plain(all), `${all.length} leaves`);
    assert.equal(n.len, all.length);
  }
});

// ──────────────────── the fixture's chain ────────────────────

test('the exodus fixture\'s four blocks replay, each to the digest its public values name, and to the bytes `freeze` took', () => {
  const rp = new X.Replay({ chainId: fx.chainId, landing: fx.lander });
  assert.equal(hex(rp.last), fx.genesis, 'the genesis state\'s digest');
  fx.blocks.forEach((b, i) => { rp.apply(block(b, i + 1)); assert.equal(hex(rp.last), hex(unhex(b.publicValues).slice(32, 64)), `block ${i + 1}`); });
  const s = rp.stateBytes();
  assert.equal(s.length, 2264);
  assert.equal(hex(s), fx.stateBytes);
  assert.equal(hex(rp.digest()), fx.state);
  assert.equal(hex(s.slice(0, 32)), fx.noteRoot);
  assert.equal(hex(s.slice(1064, 1096)), fx.nfRoot);
  assert.equal(rp.height, 4);
  assert.ok(fx.spent.length === 10 && rp.nf.size === 1 + 6 + 4 + 4 + 3);
});

test('the witnesses it builds make the exit calls the contract paid, through the real wallet', () => {
  initSync({ module: readFileSync(new URL('../dapp/starfish/wallet/tacit_wallet_v2_bg.wasm', import.meta.url)) });
  const rp = replayed(), state = rp.stateBytes();
  let spent = 0, open = 0;
  for (const [o, owner] of fx.owners.entries()) {
    const w = new Wallet(new Uint8Array(32).fill(o + 1), BigInt(fx.chainId), unhex(fx.lander), new Uint8Array(20), new Uint8Array(20), new Uint8Array(20), new Uint8Array(20), new Uint8Array(20), new Uint8Array(32));
    for (const b of fx.blocks) w.scan(unhex(b.leaves), unhex(b.memos), unhex(b.nullifiers), unhex(b.deposits), unhex(b.publicValues).slice(96, 128));
    const nfs = w.exodusNullifiers(), parts = [];
    for (let i = 0; i < nfs.length; i += 32) {
      const nf = nfs.slice(i, i + 32), wit = rp.witness(nf);
      assert.equal(rp.spent(nf), wit === null);
      if (wit) { assert.equal(wit.length, X.WITNESS_LEN); assert.deepEqual(wit.slice(0, 32), nf); parts.push(wit); open++; } else spent++;
    }
    assert.deepEqual(JSON.parse(w.exodusExitCalls(state, cat(...parts), unhex(owner.to), unhex(owner.to))), owner.exitCalls, `owner ${o}`);
  }
  assert.equal(spent, fx.spent.length);
  assert.ok(open > spent);
});

// ──────────────────── a record that is wrong ────────────────────

const flip = (u, at, mask = 1) => { const c = u.slice(); c[at] ^= mask; return c; };
const mismatch = (what, height) => (e) => e.code === 'EXODUS_REPLAY_MISMATCH' && e.what === what && e.height === height && new RegExp(`Block ${height}'s record`).test(e.message);

test('a leaf that is changed, a nullifier that is changed or left out or out of order, and a public word that is changed are each refused with their block', () => {
  const b1 = block(fx.blocks[0], 1), fresh = () => new X.Replay({ chainId: fx.chainId, landing: fx.lander });
  assert.throws(() => fresh().apply({ ...b1, leaves: flip(b1.leaves, 40, 0x01) }), mismatch('note root', 1));
  assert.throws(() => fresh().apply({ ...b1, leaves: b1.leaves.slice(0, -32) }), mismatch('note root', 1));
  assert.throws(() => fresh().apply({ ...b1, nullifiers: flip(b1.nullifiers, 3, 0x10) }), mismatch('state', 1));
  assert.throws(() => fresh().apply({ ...b1, nullifiers: b1.nullifiers.slice(32) }), mismatch('state', 1));
  const reversed = cat(...Array.from({ length: b1.nullifiers.length / 32 }, (_, i) => b1.nullifiers.slice(b1.nullifiers.length - 32 * (i + 1), b1.nullifiers.length - 32 * i)));
  assert.throws(() => fresh().apply({ ...b1, nullifiers: reversed }), mismatch('state', 1));
  assert.throws(() => fresh().apply({ ...b1, pv: flip(b1.pv, 32 * 13 + 7) }), mismatch('state', 1), 'a pool word');
  assert.throws(() => fresh().apply({ ...b1, pv: flip(b1.pv, 32 * 11 + 1) }), mismatch('state', 1), 'the queue hash');
  assert.throws(() => fresh().apply({ ...b1, pv: flip(b1.pv, 32 * 10 + 3) }), mismatch('queue length', 1), 'a queue length with a high byte');
  assert.throws(() => fresh().apply({ ...b1, pv: flip(b1.pv, 32 * 1 + 9) }), mismatch('state', 1), 'the digest it names');
  assert.throws(() => fresh().apply({ ...b1, pv: b1.pv.slice(0, 32 * 17) }), mismatch('malformed record', 1));
});

test('another chain id or another landing contract is not this chain: the first block names a different state before it', () => {
  assert.throws(() => new X.Replay({ chainId: 1, landing: fx.lander }).apply(block(fx.blocks[0], 1)), mismatch('the state before it', 1));
  assert.throws(() => new X.Replay({ chainId: fx.chainId, landing: '0x' + '22'.repeat(20) }).apply(block(fx.blocks[0], 1)), mismatch('the state before it', 1));
});

test('blocks are taken only in order, and a replay that was refused a block is not used again', () => {
  const rp = new X.Replay({ chainId: fx.chainId, landing: fx.lander });
  assert.throws(() => rp.apply(block(fx.blocks[1], 2)), /expected block 1, not 2/);
  rp.apply(block(fx.blocks[0], 1));
  assert.throws(() => rp.apply(block(fx.blocks[0], 1)), /expected block 2, not 1/);
  assert.throws(() => rp.apply(block(fx.blocks[2], 3)), /expected block 2, not 3/);
  // a non-canonical leaf is an error, not a silent reduction
  const b = block(fx.blocks[1], 2);
  assert.throws(() => rp.apply({ ...b, leaves: cat(new Uint8Array(32).fill(0xff), b.leaves.slice(32)) }), /canonical/);
});

test('a nullifier already in the tree, or zero, is refused', () => {
  const rp = replayed(1), b = block(fx.blocks[1], 2);
  assert.throws(() => rp.apply({ ...b, nullifiers: cat(block(fx.blocks[0], 1).nullifiers.slice(0, 32)) }), /twice|zero/);
});

// ──────────────────── the logs ────────────────────

// `Published(uint256 indexed height, bytes publicValues, Lists lists)` as the contract emits it: abi.encode(bytes, Lists) with nine dynamic members
const pad = (u) => cat(u, new Uint8Array((32 - (u.length % 32)) % 32));
const w32 = (n) => { const u = new Uint8Array(32); let x = BigInt(n); for (let i = 31; i >= 0; i--) { u[i] = Number(x & 0xffn); x >>= 8n; } return u; };
const bytesEnc = (u) => cat(w32(u.length), pad(u));
const wordsEnc = (u) => cat(w32(u.length / 32), u);
function logOf(b, height) {
  const lists = [unhex(b.leaves), unhex(b.memos), unhex(b.nullifiers), unhex(b.anchors), unhex(b.deposits), unhex(b.exits), new Uint8Array(0), new Uint8Array(0), new Uint8Array(0)];
  const enc = [bytesEnc(lists[0]), bytesEnc(lists[1]), wordsEnc(lists[2]), wordsEnc(lists[3]), bytesEnc(lists[4]), bytesEnc(lists[5]), wordsEnc(lists[6]), bytesEnc(lists[7]), bytesEnc(lists[8])];
  let at = 32 * 9; const heads = enc.map((e) => { const h = w32(at); at += e.length; return h; });
  const tuple = cat(...heads, ...enc), pvEnc = bytesEnc(unhex(b.publicValues));
  return { address: fx.lander, topics: [X.PUBLISHED_TOPIC, hex(w32(height))], data: hex(cat(w32(64), w32(64 + pvEnc.length), pvEnc, tuple)), blockNumber: '0x1' };
}

test('a Published log\'s public values, leaves and nullifiers are read from the layout the contract emits', () => {
  for (const [i, b] of fx.blocks.entries()) {
    const d = X.decodePublished(logOf(b, i + 1));
    assert.equal(d.height, i + 1);
    assert.equal(hex(d.pv), b.publicValues);
    assert.equal(hex(d.leaves), b.leaves);
    assert.equal(hex(d.nullifiers), b.nullifiers);
  }
  assert.throws(() => X.decodePublished({ ...logOf(fx.blocks[0], 1), data: '0x' + '00'.repeat(63) + '40' }), /shorter|range/);
});

test('the rebuild asks for heights a chunk at a time, reports where it is, and stops on a record that is missing or two that differ', async () => {
  const logs = new Map(fx.blocks.map((b, i) => [i + 1, logOf(b, i + 1)]));
  const asked = [], progress = [];
  const getLogs = async (f) => { asked.push(f); assert.equal(f.address, fx.lander); assert.equal(f.topics[0], X.PUBLISHED_TOPIC); return f.topics[1].map((h) => logs.get(Number(BigInt(h)))).filter(Boolean); };
  const rp = await X.replayFromEthereum({ landing: fx.lander, chainId: fx.chainId, height: 4, getLogs, chunk: 3, fromBlock: '0x10', onProgress: (p) => progress.push(p) });
  assert.equal(hex(rp.stateBytes()), fx.stateBytes);
  assert.deepEqual(asked.map((f) => f.topics[1].length), [3, 1]);
  assert.ok(asked.every((f) => f.fromBlock === '0x10' && f.toBlock === 'latest'));
  assert.deepEqual(progress.at(-1), { done: 4, of: 4 });
  // a height that is not served
  logs.delete(3);
  await assert.rejects(X.replayFromEthereum({ landing: fx.lander, chainId: fx.chainId, height: 4, getLogs }), /no record of block 3/);
  // two endpoints' logs that differ for one height
  logs.set(3, logOf(fx.blocks[2], 3));
  const twice = async (f) => [...(await getLogs(f)), ...(f.topics[1].some((h) => Number(BigInt(h)) === 2) ? [{ ...logOf(fx.blocks[1], 2), data: logOf(fx.blocks[2], 3).data }] : [])];
  await assert.rejects(X.replayFromEthereum({ landing: fx.lander, chainId: fx.chainId, height: 4, getLogs: twice }), /two different records for block 2/);
  // a record that does not rebuild is the replay's error, with its block
  const wrong = async (f) => (await getLogs(f)).map((l) => (Number(BigInt(l.topics[1])) === 2 ? logOf({ ...fx.blocks[1], leaves: '0x' + '11'.repeat(32) + fx.blocks[1].leaves.slice(66) }, 2) : l));
  await assert.rejects(X.replayFromEthereum({ landing: fx.lander, chainId: fx.chainId, height: 4, getLogs: wrong }), (e) => e.code === 'EXODUS_REPLAY_MISMATCH' && e.height === 2);
  // cancelled
  const stop = new AbortController(); stop.abort();
  await assert.rejects(X.replayFromEthereum({ landing: fx.lander, chainId: fx.chainId, height: 4, getLogs, signal: stop.signal }), (e) => e.name === 'AbortError');
  await assert.rejects(X.replayFromEthereum({ landing: fx.lander, chainId: fx.chainId, height: 4 }), /cannot read Ethereum logs/);
});
