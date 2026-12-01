// A walk of a history (worker/src/tac-ancestry.js) that stops at its deadline has to leave the next ask further on, whatever the
// history's shape, or a Bitcoin vote citing a note with a long history never gets its answer.
//
// Hops are proved on the way back up, so a walk cut off on its way down has proved nothing. With only a deadline, every ask of a
// lineage too deep to read in one budget read the same transactions from the top and stopped at the same place, for good (300
// hops, 100 ms a read, 20 s a walk: 201 reads and nothing kept, every time). The walk now keeps the path to where it stopped and
// the next ask starts at its bottom. These are synthetic histories through the real walk with the cryptography stubbed and a
// clock the test moves: what is measured is the walk's order and what it keeps, not the proofs (tests/tac-ancestry-pool-exit and
// tests/tac-ancestry-deadline run real ones).
//   node --test tests/tac-ancestry-resume.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import * as secp from '@noble/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { hexToBytes, bytesToHex, concatBytes } from '@noble/hashes/utils';
import { makeTacAncestry } from '../worker/src/tac-ancestry.js';

let clock, readCost, proofCost, reads, proofs, txs, seq;
const realNow = Date.now;
test.before(() => { Date.now = () => clock; });
test.after(() => { Date.now = realNow; });
const reset = ({ read = 0, proof = 0 } = {}) => { clock = 1_800_000_000_000; readCost = read; proofCost = proof; reads = 0; proofs = 0; txs = {}; seq = 1; };

const newTxid = () => (seq++).toString(16).padStart(64, '0');
const point = (k) => secp.ProjectivePoint.BASE.multiply(BigInt(k)).toRawBytes(true);
const u32le = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };
const assetIdFor = (etchTxid) => sha256(concatBytes(hexToBytes(etchTxid).reverse(), u32le(0)));
function etch() {
  const txid = newTxid();
  const payload = concatBytes(Uint8Array.of(0x21, 1, 0x41, 0), point(seq + 1000), new Uint8Array(8), Uint8Array.of(0, 0), new Uint8Array(32), Uint8Array.of(0, 0));
  txs[txid] = { vin: [{ witness: ['00', bytesToHex(payload), '00'] }], vout: [{}] };
  return txid;
}
function xfer(assetId, inputs, nOut = 1) {
  const txid = newTxid();
  const outs = []; for (let j = 0; j < nOut; j++) outs.push(point(seq * 16 + j + 5000), new Uint8Array(8));
  const payload = concatBytes(Uint8Array.of(0x23), assetId, new Uint8Array(64), Uint8Array.of(nOut), ...outs, Uint8Array.of(0, 0));
  txs[txid] = { vin: [{ witness: ['00', bytesToHex(payload), '00'] }, ...inputs.map(([t, v]) => ({ txid: t, vout: v }))], vout: Array(nOut).fill({}) };
  return txid;
}
const { verifyTacAncestry, ancestryOutOfTime } = makeTacAncestry({
  apiJson: async (_e, path) => { reads++; clock += readCost; const t = txs[path.slice(4)]; if (!t) throw new Error('HTTP 404'); return t; },
  secp, sha256, hexToBytes, bytesToHex, concatBytes,
  decodeEnvelopeScript: (b) => ({ opcode: b[0], payload: b }),
  bpRangeAggVerify: () => { proofs++; clock += proofCost; return true; }, bppRangeVerify: () => true,
  verifySchnorr: () => true, kernelMsg: () => new Uint8Array(32), H: secp.ProjectivePoint.BASE,
});
function kv() {
  const m = new Map();
  return { m, async get(k, type) { const v = m.get(k); return v === undefined ? null : type === 'json' ? JSON.parse(v) : v; }, async put(k, v) { m.set(k, v); }, async delete(k) { m.delete(k); } };
}
const verdicts = (k) => [...k.m.keys()].filter((x) => x.startsWith('tacanc:')).length;
const resume = (k, tip, vout = 0) => { const v = k.m.get(`tacres:mainnet:${tip}:${vout}`); return v ? JSON.parse(v) : null; };
const BUDGET = 20_000;
// one lineage: an etch and `depth` transfers above it
function chain(depth) { const e = etch(), a = assetIdFor(e); let tip = e; for (let i = 0; i < depth; i++) tip = xfer(a, [[tip, 0]]); return { tip, a, e }; }
// ask as a holder's wallet does: the same outpoint again, each with a fresh budget, until it is not "out of time"
async function askUntilDone(k, tip, vout = 0, max = 200) {
  const log = [];
  for (let n = 1; n <= max; n++) {
    const t0 = clock, r0 = reads, p0 = proofs, v0 = verdicts(k), deep0 = resume(k, tip, vout)?.length || 0;
    const r = await verifyTacAncestry({ REGISTRY_KV: k }, tip, vout, 'mainnet', { memo: new Map(), deadline: clock + BUDGET });
    log.push({ took: clock - t0, reads: reads - r0, proofs: proofs - p0, kept: verdicts(k) - v0, deeper: (resume(k, tip, vout)?.length || 0) - deep0, ok: r.ok, out: ancestryOutOfTime(r) });
    if (r.ok || !ancestryOutOfTime(r)) return { r, log };
    clock += 2000;
  }
  return { r: null, log };
}

test('a lineage too deep to read in one budget finishes: each ask goes on from where the last stopped', async () => {
  reset({ read: 100 });                                    // 300 hops at 100 ms a read: 30 s of reads against a 20 s walk
  const { tip } = chain(300), k = kv();
  const { r, log } = await askUntilDone(k, tip);
  assert.ok(r && r.ok, `finished (${log.length} asks)`);
  assert.ok(log.length <= 4, `in a few asks, not one per hop (${log.length})`);
  assert.equal(log[0].kept, 0, 'the first ask was cut off on its way down and proved nothing');
  assert.ok(log[0].deeper > 150, `but it kept how far down it got (${log[0].deeper} hops)`);
  assert.ok(log.slice(0, -1).every((a) => a.kept > 0 || a.deeper > 0), 'every ask that did not finish got further down or kept more proved hops');
  // (a hop read on a way down that was cut off is read once more when the walk comes back up to prove it: twice at most, never per ask)
  const total = log.reduce((s, a) => s + a.reads, 0);
  assert.ok(total <= 2 * 301, `no transaction was read over and over (${total} reads for 301 transactions)`);
  assert.equal(log.reduce((s, a) => s + a.proofs, 0), 301, 'and each hop was proved once');
  assert.equal(resume(k, tip), null, 'the path is dropped once the walk is done');
  // and from then on it is a lookup
  reads = 0;
  assert.equal((await verifyTacAncestry({ REGISTRY_KV: k }, tip, 0, 'mainnet', { deadline: clock + BUDGET })).ok, true);
  assert.equal(reads, 0);
});

test('the way back up keeps to the budget too: an ask does not run on until every hop is proved', async () => {
  reset({ read: 50, proof: 300 });                         // the reads fit (15 s); 300 proofs at 300 ms do not
  const { tip } = chain(300), k = kv();
  const { r, log } = await askUntilDone(k, tip);
  assert.ok(r && r.ok, `finished (${log.length} asks)`);
  const longest = Math.max(...log.map((a) => a.took));
  assert.ok(longest <= BUDGET + 50 + 300 + 50, `no ask ran past its budget by more than the hop it was on (${longest} ms)`);
  assert.ok(log.slice(0, -1).every((a) => a.kept > 0 || a.deeper > 0), 'and each got further');
  assert.equal(log.reduce((s, a) => s + a.proofs, 0), 301, 'each hop was proved once');
});

test('a wide history finishes: one transfer merging 35 lineages', async () => {
  reset({ read: 100, proof: 300 });
  const e = etch(), a = assetIdFor(e), base = xfer(a, [[e, 0]], 8);
  const splits = []; for (let j = 0; j < 8; j++) splits.push(xfer(a, [[base, j]], 8));
  const tips = [];
  for (let i = 0; i < 35; i++) { let t = [splits[i % 8], Math.floor(i / 8)]; for (let d = 0; d < 12; d++) t = [xfer(a, [t]), 0]; tips.push(t); }
  let top = xfer(a, tips); for (let i = 0; i < 3; i++) top = xfer(a, [[top, 0]]);
  const k = kv(), n = Object.keys(txs).length;
  const { r, log } = await askUntilDone(k, top);
  assert.ok(r && r.ok, `finished (${log.length} asks)`);
  assert.ok(log.slice(0, -1).every((x) => x.kept > 0 || x.deeper > 0), 'each ask got further');
  const proved = log.reduce((s, x) => s + x.proofs, 0), read = log.reduce((s, x) => s + x.reads, 0);
  assert.ok(proved <= n && read <= 2 * n, `nothing was proved twice, or read more than twice (${proved} proofs, ${read} reads, ${n} transactions)`);
});

test('however slow the explorer, an ask still gets one hop further', async () => {
  reset({ read: 30_000 });                                 // one read outlasts the whole budget
  const { tip } = chain(4), k = kv();
  const { r, log } = await askUntilDone(k, tip, 0, 20);
  assert.ok(r && r.ok, `finished (${log.length} asks)`);
  assert.ok(log.length <= 2 * 5, `in at most two asks a hop, one to read down to it and one to prove it (${log.length} asks for 5 transactions)`);
  assert.ok(log.slice(0, -1).every((a) => a.kept > 0 || a.deeper > 0), 'and none of them stood still');
});

test('a transfer proved for one output is kept for all of them', async () => {
  reset();
  const e = etch(), a = assetIdFor(e), split = xfer(a, [[e, 0]], 8), k = kv();
  assert.equal((await verifyTacAncestry({ REGISTRY_KV: k }, split, 3, 'mainnet')).ok, true);
  for (let j = 0; j < 8; j++) assert.ok(k.m.has(`tacanc:mainnet:${split}:${j}`), `output ${j} is kept`);
  reads = 0; proofs = 0;
  const other = await verifyTacAncestry({ REGISTRY_KV: k }, split, 6, 'mainnet');
  assert.equal(other.ok, true);
  assert.deepEqual([reads, proofs], [0, 0], 'a sibling asked for later is a lookup');
  const mine = JSON.parse(k.m.get(`tacanc:mainnet:${split}:6`)), asked = JSON.parse(k.m.get(`tacanc:mainnet:${split}:3`));
  assert.notEqual(mine.commitment, asked.commitment, 'each with its own commitment, never the asked one\'s');
  assert.equal(bytesToHex(other.commitment), mine.commitment);
});

test('the kept path only says where to start: a wrong one costs time and grants nothing', async () => {
  reset();
  const good = chain(6), stranger = chain(3), k = kv();
  const bad = xfer(assetIdFor(etch()), [[good.tip, 0]]);      // a transfer that claims another asset over the good lineage: refused
  for (const path of [
    'not json', JSON.stringify({}), JSON.stringify([`${bad}:0`]), JSON.stringify([`${stranger.tip}:0`, `${good.tip}:0`]),          // not this outpoint's
    JSON.stringify([`${bad}:0`, 'zz:0']), JSON.stringify([`${bad}:0`, `${'f'.repeat(64)}:0`]),                                      // not outpoints, or one that does not exist
    JSON.stringify([`${bad}:0`, `${stranger.tip}:0`]),                                                                            // a real, valid note that is no ancestor
  ]) {
    k.m.set(`tacres:mainnet:${bad}:0`, path);
    const r = await verifyTacAncestry({ REGISTRY_KV: k }, bad, 0, 'mainnet', { memo: new Map(), deadline: clock + BUDGET });
    assert.equal(r.ok, false, `still refused with the path ${path.slice(0, 40)}`);
    assert.match(r.reason, /is a different asset/);
    k.m.delete(`tacanc:mainnet:${bad}:0`);
  }
  // and a true note is still found true whatever the path says
  k.m.set(`tacres:mainnet:${good.tip}:0`, JSON.stringify([`${good.tip}:0`, `${'e'.repeat(64)}:0`]));
  for (const key of [...k.m.keys()]) if (key.startsWith('tacanc:')) k.m.delete(key);
  assert.equal((await verifyTacAncestry({ REGISTRY_KV: k }, good.tip, 0, 'mainnet', { memo: new Map(), deadline: clock + BUDGET })).ok, true);
});

test('no limit means no path is read or kept, and a walk without a store still works', async () => {
  reset({ read: 100 });
  const { tip } = chain(50), k = kv();
  assert.equal((await verifyTacAncestry({ REGISTRY_KV: k }, tip, 0, 'mainnet', { deadline: null })).ok, true);
  assert.equal([...k.m.keys()].filter((x) => x.startsWith('tacres:')).length, 0);
  reset({ read: 100 });
  const c = chain(300);
  const r = await verifyTacAncestry({}, c.tip, 0, 'mainnet', { deadline: clock + BUDGET });
  assert.equal(ancestryOutOfTime(r), true, 'with no store it cannot go on from where it stopped, and says so the same way');
});
