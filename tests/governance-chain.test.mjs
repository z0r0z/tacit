// TAC held on the Tacit chain as a governance weight (worker/src/gov-chain.js, wired in governance.js).
//   1. the pure helpers (shares for a tier, the vote body),
//   2. the snapshot index, against a simulated chain: what a block adds, where a snapshot falls, what stops it,
//   3. a ballot of REAL Halo2 vote proofs (tests/fixtures/gov-chain-vote-2026-11-30.json, made by tests/gen-gov-chain-fixture.mjs) checked by
//      the REAL verifier, and every rule around it,
//   4. the vote through governance.js: the record, the tally, a changed vote, a replayed one.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import * as secp from '@noble/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { keccak_256 } from '@noble/hashes/sha3';
import { hexToBytes, bytesToHex, concatBytes } from '@noble/hashes/utils';

import { H as PEDERSEN_H, ZERO as PEDERSEN_ZERO, bpRangeAggVerify } from './bulletproofs.mjs';
import { verifySchnorr } from './composition.mjs';
import { decodeCeremonyEligibilityEnvelope, CANONICAL_TAC_ASSET_ID_HEX } from '../worker/src/index.js';
import { buildGovernance, GOV_TIERS } from '../worker/src/governance.js';
import { buildGovChain, govChainBodyBytes, govChainNeedShares, GOV_CHAIN_BODY_DOMAIN } from '../worker/src/gov-chain.js';
import { makeBtcPoolVerifier } from '../worker-relay/src/lib/btc-pool-verify.js';
import { sharesWorth } from '../dapp/tacit-chain-client.js';
import { landCalldata, listHash, hexOf } from '../tacit-leader/abi.mjs';

const fx = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/gov-chain-vote-2026-11-30.json', import.meta.url)), 'utf8'));
const UNIT = 100_000_000n;
const enc = (s) => new TextEncoder().encode(s);
const NET = 'mainnet';
const BLOCKS = '0x00000000000a9147ffd8d41d152d730ca5f84e6c';
const word = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');

function kv() {
  const m = new Map();
  return {
    _m: m,
    async get(k, t) { const v = m.get(k); if (v === undefined) return null; return t === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, typeof v === 'string' ? v : String(v)); },
    async delete(k) { m.delete(k); },
    async list({ prefix, limit } = {}) { return { keys: [...m.keys()].filter((k) => !prefix || k.startsWith(prefix)).slice(0, limit || 1000).map((name) => ({ name })), list_complete: true }; },
  };
}

// ── 1. pure ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('shares for a tier: the fewest worth it, the same as the wallet counts them', () => {
  for (const [pool, shares] of [[0n, 0n], [52458411551843n, 51572950353496n], [10n ** 12n, 7n * 10n ** 11n], [5n * 10n ** 8n, 10n ** 8n]]) {
    for (const t of GOV_TIERS) {
      const n = govChainNeedShares(t, pool, shares);
      const worth = (x) => x * (pool + UNIT) / (shares + UNIT);
      assert.ok(worth(n) >= t, `${n} shares worth ${worth(n)} < ${t}`);
      assert.ok(n === 0n || worth(n - 1n) < t, `${n - 1n} shares already reach ${t}`);
      assert.equal(n, sharesWorth(t, { pool, shares }), 'the wallet counts the same shares');
    }
  }
});

test('the vote body: fixed vector, its own domain, 32-byte chain and id', () => {
  const body = govChainBodyBytes({ chain: '0x' + '11'.repeat(32), id: '22'.repeat(32), choice: 1, issued: 1795973661, exitShares: 9876543210n });
  assert.equal(body.length, GOV_CHAIN_BODY_DOMAIN.length + 32 + 32 + 1 + 8 + 8);
  assert.equal(new TextDecoder().decode(body.slice(0, GOV_CHAIN_BODY_DOMAIN.length)), 'tacit-gov-chain-vote-v1');
  assert.equal(bytesToHex(sha256(body)), 'a2a3bad48cab5ce5cbc8800020fda4a5541dddd1da40cf63be9e1378d2322be2', 'the vote body is a fixed byte string: the dapp writes the same one (tests/gov-chain-parity.test.mjs)');
  // a landing spend's bodies start with their own domains, so the two can never be the same bytes
  for (const d of ['tacit-block-body-v1', 'tacit-block-op-body-v1']) assert.notEqual(new TextDecoder().decode(body.slice(0, d.length)), d);
  assert.throws(() => govChainBodyBytes({ chain: '0x1234', id: '22'.repeat(32), choice: 0, issued: 1, exitShares: 1n }));
  assert.throws(() => govChainBodyBytes({ chain: '0x' + '11'.repeat(32), id: '22', choice: 0, issued: 1, exitShares: 1n }));
});

// ── 2. the index, on a simulated chain ──────────────────────────────────────────────────────────────────────────────────────────
const TOPIC = '0x' + 'ab'.repeat(32);
const POOL = 52458411551843n, SHARES = 51572950353496n;
function simulated(blocksSpec, { head = 30_000 } = {}) {
  // [{ h, eb, leaves, nfs, blob?, bad? }]
  const at = new Map(blocksSpec.map((b) => [b.h, b]));
  const stateOf = (h) => word(0x5000 + h), rootOf = (h) => word(0xaa00 + h);
  const calls = { logs: 0, tx: 0 };
  const rpc = async (_env, method, params) => {
    if (method === 'eth_blockNumber') return '0x' + (head + 2).toString(16);
    if (method === 'eth_getLogs') {
      calls.logs++;
      const f = parseInt(params[0].fromBlock, 16), t = parseInt(params[0].toBlock, 16);
      return blocksSpec.filter((b) => b.eb >= f && b.eb <= t).map((b) => ({
        topics: [TOPIC, word(b.h), word(1)], blockNumber: '0x' + b.eb.toString(16), logIndex: '0x' + (b.li || 0).toString(16),
        transactionHash: word(0x7000 + b.h), data: '0x' + stateOf(b.h).slice(2) + rootOf(b.h).slice(2),
      }));
    }
    if (method === 'eth_getTransactionByHash') { calls.tx++; return { input: 'tx' + (parseInt(params[0], 16) - 0x7000) }; }
    throw new Error('unexpected ' + method);
  };
  const decodeLand = (input) => {
    const b = at.get(Number(String(input).slice(2)));
    if (!b || b.bad) return null;
    const pv = new Uint8Array(19 * 32);
    const put = (i, hex) => pv.set(hexToBytes(hex.slice(2)), 32 * i);
    put(0, b.h === 1 ? word(0) : (b.prevState || stateOf(b.h - 1))); put(1, stateOf(b.h)); put(3, rootOf(b.h));
    if (b.blob) put(15, word(1));
    put(18, word((POOL << 64n) | SHARES));
    return { publicValues: pv, lists: { leaves: new Uint8Array(32 * b.leaves), nullifiers: b.nfs } };
  };
  return { rpc, decodeLand, calls, stateOf, rootOf };
}
const nf = (n) => word(0x9000 + n);
const SPEC = [
  { h: 1, eb: 100, leaves: 3, nfs: [] },
  { h: 2, eb: 130, leaves: 2, nfs: [nf(1), nf(2)] },
  { h: 3, eb: 130, li: 1, leaves: 4, nfs: [nf(3)] },
  { h: 4, eb: 20_000, leaves: 1, nfs: [nf(4), nf(5), nf(6)] },
  { h: 5, eb: 20_010, leaves: 5, nfs: [] },
  { h: 6, eb: 20_020, leaves: 2, nfs: [nf(7), nf(8)] },
];
function indexed(spec = SPEC, o = {}) {
  const sim = simulated(spec, o.sim);
  const env = { REGISTRY_KV: kv() };
  const archive = o.archive || (async (_e, _n, _to, data, tag) => {
    const B = parseInt(tag, 16), row = [...spec].reverse().find((b) => b.eb <= B);
    if (!row) return null;
    const sel = data.slice(0, 10);
    const sig = (s) => '0x' + bytesToHex(keccak_256(enc(s))).slice(0, 8);
    if (sel === sig('noteRoot()')) return sim.rootOf(row.h);
    if (sel === sig('height()')) return word(row.h);
    if (sel === sig('pool()')) return word(POOL);
    if (sel === sig('shares()')) return word(SHARES);
    return null;
  });
  const sig = (s) => '0x' + bytesToHex(keccak_256(enc(s))).slice(0, 8);
  const ethCall = async (_n, _to, data) => (data.slice(0, 10) === sig('CHAIN()') ? fx.chain : data.slice(0, 10) === sig('TAC_ASSET()') ? word(BigInt(fx.asset)) : null);
  const chain = buildGovChain({
    tiers: GOV_TIERS, blocks: BLOCKS, from: 90, landedTopic: TOPIC, keccak256: keccak_256,
    rpc: sim.rpc, decodeLand: sim.decodeLand, ethCallAt: archive, ethCall,
    verify: async () => true, now: () => fx.issued,
  });
  return { chain, env, sim };
}

test('the index reads each block once: cumulative notes and nullifiers, one key per nullifier', async () => {
  const { chain, env } = indexed();
  const ix = await chain.advance(env, NET, { budgetMs: 10_000 });
  assert.equal(ix.stop, null);
  assert.deepEqual(ix.rows.map((r) => [r[0], r[1], r[3], r[4]]), [[1, 100, 3, 0], [2, 130, 5, 2], [3, 130, 9, 3], [4, 20_000, 10, 6], [5, 20_010, 15, 6], [6, 20_020, 17, 8]]);
  assert.equal(ix.rows[5][5], POOL.toString()); assert.equal(ix.rows[5][6], SHARES.toString());
  assert.equal(await env.REGISTRY_KV.get(`gov:cn:${NET}:${nf(5)}`), '4');
  assert.equal(await env.REGISTRY_KV.get(`gov:cn:${NET}:${nf(8)}`), '6');
  assert.equal(await env.REGISTRY_KV.get(`gov:cn:${NET}:${nf(9)}`), null);
});

test('a nullifier keeps its earliest height', async () => {
  const spec = SPEC.map((b) => (b.h === 4 ? { ...b, nfs: [...b.nfs, nf(1)] } : b));
  const { chain, env } = indexed(spec);
  await chain.advance(env, NET, {});
  assert.equal(await env.REGISTRY_KV.get(`gov:cn:${NET}:${nf(1)}`), '2');
});

test('a block landed through another contract is read from its trace', async () => {
  const BLK = BLOCKS.toLowerCase(), OTHER = '0x' + '11'.repeat(20), te = (x) => hexToBytes(x.slice(2));
  const w32 = (v) => te(word(v));
  const land = (nfs) => {
    const pv = new Uint8Array(19 * 32), none = new Uint8Array(0);
    const set = (i, x) => pv.set(x, 32 * i);
    set(0, w32(0)); set(1, w32(0x5001)); set(3, w32(0xaa01));
    set(4, te(listHash(1, 0, none))); set(5, te(listHash(2, nfs.length, concatBytes(...nfs.map(te))))); set(12, te(listHash(6, 0, none)));
    set(18, w32((POOL << 64n) | SHARES));
    return hexOf(landCalldata(pv, none, { leaves: none, memos: none, nullifiers: nfs, anchors: [], deposits: none, exits: none, hops: none, claims: none, blobs: none }));
  };
  const build = (trace) => {
    const env = { REGISTRY_KV: kv() };
    const chain = buildGovChain({
      tiers: GOV_TIERS, blocks: BLK, from: 90, landedTopic: TOPIC, keccak256: keccak_256, ethCallAt: async () => null, ethCall: async () => null,
      verify: async () => true, now: () => fx.issued, trace,
      rpc: async (_e, method) => {
        if (method === 'eth_blockNumber') return '0x200';
        if (method === 'eth_getLogs') return [{ topics: [TOPIC, word(1)], blockNumber: '0x64', logIndex: '0x0', transactionHash: word(7), data: word(0x5001) + word(0xaa01).slice(2) }];
        return { to: OTHER, input: land([nf(2)]) };
      },
    });
    return { chain, env };
  };
  const traced = build(async () => ({ type: 'CALL', to: OTHER, input: '0x', calls: [{ type: 'CALL', to: BLK, input: land([nf(1)]) }] }));
  const ix = await traced.chain.advance(traced.env, NET, { upTo: 100 });
  assert.equal(ix.stop, null); assert.equal(ix.rows.length, 1);
  assert.equal(await traced.env.REGISTRY_KV.get(`gov:cn:${NET}:${nf(1)}`), '1', 'from the trace');
  assert.equal(await traced.env.REGISTRY_KV.get(`gov:cn:${NET}:${nf(2)}`), null);
  for (const trace of [undefined, async () => { throw new Error('no node'); }]) {
    const down = build(trace);
    await assert.rejects(down.chain.advance(down.env, NET, { upTo: 100 }), 'with no trace the index waits');
    const kept = await down.chain.loadIndex(down.env, NET);
    assert.deepEqual([kept.rows.length, kept.stop], [0, null], 'nothing taken, nothing given up');
    assert.equal(await down.env.REGISTRY_KV.get(`gov:cn:${NET}:${nf(2)}`), null);
  }
});

test('the index resumes where a bounded pass stopped, and reads nothing twice', async () => {
  const { chain, env, sim } = indexed();
  await chain.advance(env, NET, { maxTxs: 2 });
  let ix = await chain.loadIndex(env, NET);
  assert.equal(ix.rows.length, 2);
  await chain.advance(env, NET, { maxTxs: 2 });
  ix = await chain.loadIndex(env, NET);
  assert.equal(ix.rows.length, 4);
  await chain.advance(env, NET, {});
  ix = await chain.loadIndex(env, NET);
  assert.deepEqual(ix.rows.map((r) => r[0]), [1, 2, 3, 4, 5, 6]);
  assert.equal(sim.calls.tx, 6, 'each block\'s transaction was fetched once');
  const again = await chain.advance(env, NET, {});
  assert.equal(again.rows.length, 6);
  assert.equal(sim.calls.tx, 6);
});

test('a snapshot is the chain at its Ethereum block: the last block at or below it', async () => {
  const { chain, env } = indexed();
  const snap = async (B) => chain.snapshotFor(env, NET, { eth_snapshot_block: B });
  let r = await snap(129);
  assert.equal(r.ok, true); assert.deepEqual([r.snapshot.height, r.snapshot.leaves, r.snapshot.nullifiers], [1, 3, 0]);
  r = await snap(130);                       // two blocks landed in Ethereum block 130
  assert.deepEqual([r.snapshot.height, r.snapshot.leaves, r.snapshot.nullifiers], [3, 9, 3]);
  r = await snap(19_999);
  assert.deepEqual([r.snapshot.height, r.snapshot.leaves, r.snapshot.nullifiers], [3, 9, 3]);
  r = await snap(20_015);
  assert.deepEqual([r.snapshot.height, r.snapshot.leaves, r.snapshot.nullifiers], [5, 15, 6]);
  assert.equal(r.snapshot.note_root, simulated(SPEC).rootOf(5));
  assert.equal(r.snapshot.chain, fx.chain); assert.equal(r.snapshot.asset, fx.asset);
  assert.equal(r.snapshot.pool, POOL.toString());
  r = await snap(95);                        // before the first block: the chain held nothing
  assert.equal(r.ok, true); assert.deepEqual([r.snapshot.height, r.snapshot.leaves, r.snapshot.note_root], [0, 0, null]);
  assert.equal((await chain.snapshotFor(env, NET, {})).status, 409, 'no Ethereum snapshot, no chain snapshot');
});

test('a snapshot the index cannot reach yet asks to be asked again', async () => {
  const down = indexed(SPEC, {});
  const sig = (x) => '0x' + bytesToHex(keccak_256(enc(x))).slice(0, 8);
  down.chain = buildGovChain({
    tiers: GOV_TIERS, blocks: BLOCKS, from: 90, landedTopic: TOPIC, keccak256: keccak_256, now: () => fx.issued, verify: async () => true,
    rpc: async () => { throw new Error('no node'); }, decodeLand: down.sim.decodeLand, ethCallAt: async () => null,
    ethCall: async (_n, _to, data) => (data.slice(0, 10) === sig('CHAIN()') ? fx.chain : word(BigInt(fx.asset))),
  });
  const d = await down.chain.snapshotFor(down.env, NET, { eth_snapshot_block: 20_015 });
  assert.equal(d.status, 503); assert.equal(d.preparing, true); assert.ok(d.retry_after > 0);
  // and once the nodes answer, the same call builds it
  const up = indexed(SPEC, {});
  assert.equal((await up.chain.snapshotFor(up.env, NET, { eth_snapshot_block: 20_015 })).ok, true);
});

test('a block that cannot be read stops the index: snapshots before it stand, after it fail closed', async () => {
  for (const [why, mod, match] of [
    ['blob mode', { blob: true }, /blob mode/],
    ['an unreadable land call', { bad: true }, /land call/],
    ['a break in the state', { prevState: word(0xdead) }, /state the block before it ended in/],
  ]) {
    const spec = SPEC.map((b) => (b.h === 4 ? { ...b, ...mod } : b));
    const { chain, env } = indexed(spec);
    const before = await chain.snapshotFor(env, NET, { eth_snapshot_block: 19_999 });
    assert.equal(before.ok, true, `${why}: a snapshot before the block is fine`);
    assert.equal(before.snapshot.height, 3);
    const after = await chain.snapshotFor(env, NET, { eth_snapshot_block: 20_015 });
    assert.equal(after.ok, false, why); assert.equal(after.status, 409);
    assert.match(after.reason, match);
    assert.match(after.reason, /block 4/);
  }
});

test('the archive has the last word: a note root or height that differs from the logs fails closed', async () => {
  const sim = simulated(SPEC);
  for (const [what, tweak] of [['noteRoot', (d, row) => (d === 'noteRoot()' ? word(0xbad) : null)], ['height', (d) => (d === 'height()' ? word(99) : null)], ['pool', (d) => (d === 'pool()' ? word(1) : null)], ['shares', (d) => (d === 'shares()' ? word(1) : null)]]) {
    const sig = (s) => '0x' + bytesToHex(keccak_256(enc(s))).slice(0, 8);
    const names = { noteRoot: sig('noteRoot()'), height: sig('height()'), pool: sig('pool()'), shares: sig('shares()') };
    const archive = async (_e, _n, _to, data, tag) => {
      const B = parseInt(tag, 16), row = [...SPEC].reverse().find((b) => b.eb <= B);
      const name = Object.keys(names).find((k) => names[k] === data.slice(0, 10));
      const lie = tweak(name + '()', row);
      if (lie) return lie;
      return name === 'noteRoot' ? sim.rootOf(row.h) : name === 'height' ? word(row.h) : name === 'pool' ? word(POOL) : word(SHARES);
    };
    const { chain, env } = indexed(SPEC, { archive });
    const r = await chain.snapshotFor(env, NET, { eth_snapshot_block: 20_015 });
    assert.equal(r.ok, false, what); assert.equal(r.status, 502); assert.match(r.reason, new RegExp(what === 'noteRoot' ? 'note root' : what));
  }
  // an archive that cannot answer leaves the logs and calldata to stand
  const { chain, env } = indexed(SPEC, { archive: async () => null });
  assert.equal((await chain.snapshotFor(env, NET, { eth_snapshot_block: 20_015 })).ok, true);
});

// ── 3. a ballot of real proofs, the real verifier ───────────────────────────────────────────────────────────────────────────────
const real = makeBtcPoolVerifier({ network: 'mainnet', log: () => {} });
const SNAP_BLOCK = 7000, SNAP_HEIGHT = 40;
const SNAPSHOT = { eth_block: SNAP_BLOCK, height: SNAP_HEIGHT, note_root: fx.root, leaves: fx.leaves, nullifiers: 12, pool: fx.pool, shares: fx.shares, chain: fx.chain, asset: fx.asset };
const proposal = { id: fx.id, network: NET, eth_snapshot_block: SNAP_BLOCK };
let verifyCalls = 0;
const spy = async (_env, a) => { verifyCalls++; return real.verify(a); };
function rig({ verify = spy, snapshot = SNAPSHOT, now = fx.issued } = {}) {
  const env = { REGISTRY_KV: kv() };
  env.REGISTRY_KV._m.set(`gov:cs:${NET}:${SNAP_BLOCK}`, JSON.stringify(snapshot));
  const chain = buildGovChain({
    tiers: GOV_TIERS, blocks: BLOCKS, from: 90, landedTopic: TOPIC, keccak256: keccak_256, rpc: async () => { throw new Error('index not used'); },
    ethCallAt: async () => null, ethCall: async () => null, verify, now: () => now,
  });
  return { chain, env };
}
const clone = (x) => JSON.parse(JSON.stringify(x));
const show = (x) => JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
const proofOf = (k) => { const { notes, ...p } = fx.proofs[k]; return clone(p); };
const ballot = (over = {}, proofs = ['A', 'B']) => ({ choice: fx.choice, issued: fx.issued, proofs: proofs.map(proofOf), ...over });
const ask = async (r, b, p = proposal, id = fx.id) => r.chain.verifyBallot(r.env, NET, p, id, b);
const flip = (hex) => { const b = hexToBytes(hex.replace(/^0x/, '')); b[100] ^= 1; return '0x' + bytesToHex(b); };

test('real proofs: two proofs, three notes, counted by their tiers', async () => {
  await real.ready();
  assert.equal(real.enabled, true);
  const r = rig();
  verifyCalls = 0;
  const v = await ask(r, ballot());
  assert.equal(v.ok, true, show(v));
  assert.equal(v.weight, 110n * UNIT);                       // 100 + 10: tiers, not the notes' sum
  assert.equal(v.tier, 100n * UNIT);
  assert.equal(v.nfs.length, 3);
  assert.deepEqual(v.nfs, [fx.nullifiers[1], fx.nullifiers[3], fx.nullifiers[5]].sort());
  assert.equal(verifyCalls, 2);
  const one = await ask(rig(), ballot({}, ['B']));
  assert.equal(one.ok, true); assert.equal(one.weight, 10n * UNIT);
  assert.match(chainLabel(v), /^note-[0-9a-f]{16}$/);
});
const chainLabel = (v) => buildGovChain({ tiers: GOV_TIERS, blocks: BLOCKS, from: 1, landedTopic: TOPIC, keccak256: keccak_256, rpc: null, ethCallAt: null, ethCall: null, verify: null }).voterLabel(v.nfs);

test('real proofs: a flipped bit in a proof does not verify', async () => {
  const b = ballot({}, ['A']); b.proofs[0].proof = flip(b.proofs[0].proof);
  const v = await ask(rig(), b);
  assert.equal(v.ok, false); assert.equal(v.status, 403); assert.match(v.reason, /does not verify/);
});

test('every rule around the proof, each refused before the proof is checked', async () => {
  const cheap = async (what, b, status, match, o = {}) => {
    verifyCalls = 0;
    const v = await ask(rig(o), b, proposal, o.id);
    assert.equal(v.ok, false, `${what}: ${show(v)}`);
    assert.equal(v.status, status, `${what}: ${v.reason}`);
    assert.match(v.reason, match, what);
    assert.equal(verifyCalls, 0, `${what}: the proof was not even checked`);
  };
  await cheap('another choice', ballot({ choice: 0 }), 403, /not made for this proposal, choice and time/);
  await cheap('another proposal', ballot(), 403, /not made for this proposal/, { id: '99'.repeat(32) });
  await cheap('a time far from now', ballot(), 400, /too far from now/, { now: fx.issued + 601 });
  await cheap('a time in the future', ballot({ issued: fx.issued + 700 }), 400, /too far from now/);
  await cheap('a root that is not the snapshot\'s', ballot(), 403, /root other than the snapshot/, { snapshot: { ...SNAPSHOT, note_root: word(1234) } });
  await cheap('an asset that is not TAC', ballot(), 403, /not TAC/, { snapshot: { ...SNAPSHOT, asset: '12345' } });
  await cheap('a tier off the ladder', ballot({ proofs: [{ ...proofOf('A'), tier: String(77n * UNIT) }] }), 403, /not a recognised tier/);
  await cheap('a tier the shares do not reach', ballot({ proofs: [{ ...proofOf('A'), tier: String(1000n * UNIT) }] }), 403, /worth less than/);
  const moreShares = proofOf('A'); moreShares.exit.v = String(BigInt(moreShares.exit.v) + 1n);
  await cheap('an exit that is not the one signed', ballot({ proofs: [moreShares] }), 403, /not made for this proposal, choice and time/);
  const otherR = proofOf('A'); otherR.exit.r = String(BigInt(otherR.exit.r) + 1n);
  await cheap('a blinding that does not open the exit', ballot({ proofs: [otherR] }), 403, /does not open/);
  await cheap('a note twice in one ballot', ballot({}, ['A', 'A']), 403, /twice/);
  const sameNf = proofOf('A'); sameNf.publics[4] = sameNf.publics[3];
  await cheap('the same note in both slots', ballot({ proofs: [sameNf] }), 403, /repeated|nullifiers/);
  const noNf = proofOf('A'); noNf.publics[3] = '0'; noNf.publics[4] = '0';
  await cheap('no note at all', ballot({ proofs: [noNf] }), 403, /empty|nullifiers/);
  const dep = proofOf('A'); dep.publics[10] = '5'; dep.publics[11] = '6';
  await cheap('a deposit', ballot({ proofs: [dep] }), 403, /deposit/);
  const big = proofOf('A'); big.publics[5] = String(2n ** 255n);
  await cheap('a public outside the field', ballot({ proofs: [big] }), 400, /field element/);
  const short = proofOf('A'); short.publics.pop();
  await cheap('11 publics', ballot({ proofs: [short] }), 400, /12 whole numbers/);
  const shortProof = proofOf('A'); shortProof.proof = shortProof.proof.slice(0, 100);
  await cheap('a short proof', ballot({ proofs: [shortProof] }), 400, /2080 bytes/);
  await cheap('five proofs', ballot({ proofs: [0, 1, 2, 3, 4].map(() => proofOf('B')) }), 400, /1 to 4 proofs/);
  await cheap('no proofs', ballot({ proofs: [] }), 400, /1 to 4 proofs/);
  await cheap('a choice out of range', ballot({ choice: 300 }), 400, /choice/);
  await cheap('a chain with no notes at the snapshot', ballot(), 403, /held no notes/, { snapshot: { ...SNAPSHOT, leaves: 0, note_root: null, height: 0 } });
});

test('unspent at the snapshot: a note spent by it is refused, one spent after it still votes', async () => {
  const spent = rig(); await spent.env.REGISTRY_KV.put(`gov:cn:${NET}:${fx.nullifiers[3]}`, String(SNAP_HEIGHT));
  verifyCalls = 0;
  let v = await ask(spent, ballot({}, ['A']));
  assert.equal(v.ok, false); assert.equal(v.status, 403); assert.match(v.reason, /a note was spent by the snapshot/);
  assert.equal(verifyCalls, 0);
  const early = rig(); await early.env.REGISTRY_KV.put(`gov:cn:${NET}:${fx.nullifiers[1]}`, String(SNAP_HEIGHT - 10));
  assert.match((await ask(early, ballot({}, ['A']))).reason, /spent by the snapshot/);
  const later = rig(); await later.env.REGISTRY_KV.put(`gov:cn:${NET}:${fx.nullifiers[1]}`, String(SNAP_HEIGHT + 1));
  v = await ask(later, ballot({}, ['A']));
  assert.equal(v.ok, true, 'spent one block after the snapshot, so it was the holder\'s then');
});

test('a host without the verifier, or one that fails, gives no vote', async () => {
  let v = await ask(rig({ verify: async () => null }), ballot({}, ['B']));
  assert.equal(v.status, 501);
  v = await ask(rig({ verify: async () => { throw new Error('wasm gone'); } }), ballot({}, ['B']));
  assert.equal(v.status, 502);
  v = await ask(rig({ verify: async () => false }), ballot({}, ['B']));
  assert.equal(v.status, 403);
});

// ── 4. through governance.js ────────────────────────────────────────────────────────────────────────────────────────────────────
function govRig({ now = fx.issued, verify = spy, enabled = true } = {}) {
  const env = { REGISTRY_KV: kv(), UPLOAD_KV: kv(), PINATA_JWT: 'x', DAILY_LIMIT: '100' };
  env.REGISTRY_KV._m.set(`gov:cs:${NET}:${SNAP_BLOCK}`, JSON.stringify(SNAPSHOT));
  const t = Math.floor(Date.now() / 1000);
  env.REGISTRY_KV._m.set(`gov:p:${NET}:${fx.id}`, JSON.stringify({
    schema: 'tacit-governance-proposal-v1', id: fx.id, network: NET, title: 'Chain probe', body: '', choices: ['Yes', 'No'], category: 'general',
    snapshot_height: 0, eth_snapshot_block: SNAP_BLOCK, voting_ends_at: t + 86400, quorum: '0', proposer_pubkey: '0x' + '11'.repeat(20), created_at: t,
    tally: { totals: ['0', '0'], voters: 0, total_weight: '0', public_voters: 0, private_voters: 0 }, finalized: false,
  }));
  const gov = buildGovernance({
    jsonResponse: (obj, status = 200) => ({ status, body: obj }),
    safeInt: (v, fb) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : fb; },
    sha256, concatBytes, bytesToHex, hexToBytes, secp, PEDERSEN_H, PEDERSEN_ZERO,
    verifySchnorr, decodeCeremonyEligibilityEnvelope, bpRangeAggVerify,
    commitmentForUtxo: async () => { throw new Error('unused'); }, apiJson: async () => ({}), chainOutspendProbe: async () => ({ spent: false }),
    fetchTipHeight: async () => 1000, hash160: (b) => b, ethCall: async () => null, ethGetStorageAt: async () => null, keccak256: keccak_256,
    pinFileToIpfs: async () => ({ cid: 'bafyfake' }), filebaseConfigured: () => true, CANONICAL_TAC_ASSET_ID_HEX,
    chainLane: enabled ? {
      blocks: BLOCKS, from: 90, landedTopic: TOPIC, rpc: async () => { throw new Error('no node'); }, ethCallAt: async () => null,
      ethCall: async (_n, _to, data) => (data.slice(0, 10) === '0x' + bytesToHex(keccak_256(enc('CHAIN()'))).slice(0, 8) ? fx.chain : word(BigInt(fx.asset))),
      verify, verifyReady: () => true, now: () => now,
    } : undefined,
  });
  return { env, gov };
}
const mkReq = (body) => ({ method: 'POST', headers: { get: () => null }, json: async () => body });
const mkGet = () => ({ method: 'GET', headers: { get: () => null } });
const mkUrl = (p) => new URL('https://w' + p);
const vote = (r, body) => r.gov.handle(mkReq({ kind: 'private-chain', ...body }), r.env, mkUrl(`/governance/proposal/${fx.id}/vote`), NET, {});
const view = async (r, votes = true) => (await r.gov.handle(mkGet(), r.env, mkUrl(`/governance/proposal/${fx.id}${votes ? '?votes=1' : ''}`), NET, {})).body.proposal;

test('a chain vote is recorded, tallied as its own lane, and its proofs kept out of the live list', async () => {
  const r = govRig();
  const res = await vote(r, ballot());
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.weight, String(110n * UNIT)); assert.equal(res.body.tier, String(100n * UNIT)); assert.equal(res.body.revote, false);
  assert.deepEqual(res.body.chain, { proofs: 2, notes: 3 });
  assert.equal(res.body.tally.totals[fx.choice], String(110n * UNIT));
  assert.equal(res.body.tally.chain_voters, 1); assert.equal(res.body.tally.public_voters, 0); assert.equal(res.body.tally.private_voters, 0);
  const p = await view(r);
  assert.equal(p.chain_vote, true);
  assert.equal(p.votes.length, 1);
  const v = p.votes[0];
  assert.equal(v.kind, 'private-chain'); assert.match(v.voter, /^note-[0-9a-f]{16}$/); assert.equal(v.weight, String(110n * UNIT)); assert.equal(v.proofs_n, 2);
  assert.equal(v.proofs, undefined, 'a vote list does not carry the proofs');
  assert.deepEqual(v.nfs, [fx.nullifiers[1], fx.nullifiers[3], fx.nullifiers[5]].sort());
  // the stored record keeps them, for the pinned result
  const stored = [...r.env.REGISTRY_KV._m.entries()].find(([k]) => k.startsWith(`gov:v:${NET}:${fx.id}:chain-`));
  assert.equal(JSON.parse(stored[1]).proofs.length, 2);
  assert.equal((await view(r, false)).chain_vote, true);
});

test('chain voting is off where the host cannot verify', async () => {
  const r = govRig({ enabled: false });
  const res = await vote(r, ballot());
  assert.equal(res.status, 501);
  assert.equal((await view(r)).chain_vote, false);
  assert.equal((await r.gov.handle(mkGet(), r.env, mkUrl(`/governance/proposal/${fx.id}/chain`), NET, {})).status, 501);
});

test('the same ballot again changes nothing; an older one cannot undo a newer; a newer replaces it', async () => {
  const r = govRig();
  assert.equal((await vote(r, ballot())).status, 200);
  const again = await vote(r, ballot());
  assert.equal(again.status, 200); assert.equal(again.body.unchanged, true); assert.equal(again.body.revote, false);
  const keys = () => [...r.env.REGISTRY_KV._m.keys()].filter((k) => k.startsWith(`gov:v:${NET}:${fx.id}:chain-`));
  assert.equal(keys().length, 1);
  // a newer ballot from the same notes exists (as if the holder changed their vote after this one was signed): this one is stale
  const key = keys()[0], rec = JSON.parse(r.env.REGISTRY_KV._m.get(key));
  r.env.REGISTRY_KV._m.set(key, JSON.stringify({ ...rec, issued: fx.issued + 5, choice: 0 }));
  const stale = await vote(r, ballot());
  assert.equal(stale.status, 409); assert.match(stale.body.error, /newer vote/);
  assert.equal(JSON.parse(r.env.REGISTRY_KV._m.get(key)).choice, 0, 'the newer vote stands');
  // an older record that overlaps (one of its notes, under another key) is replaced by this newer ballot, and its key goes
  r.env.REGISTRY_KV._m.delete(key);
  const old = `gov:v:${NET}:${fx.id}:chain-${'0'.repeat(32)}`;
  r.env.REGISTRY_KV._m.set(old, JSON.stringify({ ...rec, issued: fx.issued - 50, choice: 0, nfs: [fx.nullifiers[5]], weight: String(10n * UNIT) }));
  const res = await vote(r, ballot());
  assert.equal(res.status, 200); assert.equal(res.body.revote, true);
  assert.equal(r.env.REGISTRY_KV._m.has(old), false, 'the replaced record is gone');
  assert.equal(keys().length, 1);
  assert.equal(res.body.tally.totals[fx.choice], String(110n * UNIT)); assert.equal(res.body.tally.totals[0], '0');
});

test('the tally counts a note once even when two records race to hold it', async () => {
  const r = govRig();
  assert.equal((await vote(r, ballot())).status, 200);
  const key = [...r.env.REGISTRY_KV._m.keys()].find((k) => k.startsWith(`gov:v:${NET}:${fx.id}:chain-`));
  const rec = JSON.parse(r.env.REGISTRY_KV._m.get(key));
  // a second record that shares a note and is older, written by a vote that raced this one
  r.env.REGISTRY_KV._m.set(`gov:v:${NET}:${fx.id}:chain-${'f'.repeat(32)}`, JSON.stringify({ ...rec, issued: rec.issued - 10, choice: 0, nfs: [fx.nullifiers[1]], weight: String(100n * UNIT) }));
  const p = await view(r);
  assert.equal(p.votes.length, 1, 'the older record is left out');
  assert.equal(p.votes[0].choice, fx.choice);
});

test('the chain snapshot route: the snapshot and the ladder; 404 for an unknown proposal; 503 while the chain is being read', async () => {
  const r = govRig();
  const res = await r.gov.handle(mkGet(), r.env, mkUrl(`/governance/proposal/${fx.id}/chain`), NET, {});
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.snapshot, SNAPSHOT);
  assert.deepEqual(res.body.tiers, GOV_TIERS.map(String));
  assert.equal((await r.gov.handle(mkGet(), r.env, mkUrl(`/governance/proposal/${'9'.repeat(64)}/chain`), NET, {})).status, 404);
  // a snapshot that is not built, and a chain that cannot be read
  const r3 = govRig();
  r3.env.REGISTRY_KV._m.delete(`gov:cs:${NET}:${SNAP_BLOCK}`);
  const wait = await r3.gov.handle(mkGet(), r3.env, mkUrl(`/governance/proposal/${fx.id}/chain`), NET, {});
  assert.equal(wait.status, 503); assert.equal(wait.body.preparing, true); assert.ok(wait.body.retry_after > 0);
});

test('a vote on a closed proposal, or after the window, is refused as for every lane', async () => {
  const r = govRig();
  const key = `gov:p:${NET}:${fx.id}`, p = JSON.parse(r.env.REGISTRY_KV._m.get(key));
  r.env.REGISTRY_KV._m.set(key, JSON.stringify({ ...p, finalized: true }));
  assert.equal((await vote(r, ballot())).status, 409);
  r.env.REGISTRY_KV._m.set(key, JSON.stringify({ ...p, voting_ends_at: Math.floor(Date.now() / 1000) - 5 }));
  assert.equal((await vote(r, ballot())).status, 409);
});
