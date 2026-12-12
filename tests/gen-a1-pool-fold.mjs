#!/usr/bin/env node
// Track A1 fixture for contracts/sp1/confidential/btc-pool-fold: a real pool history on top of the authentic VOA long
// history (fixtures/voa_long_history.txt), every proof real and made by the dapp's own provers.
//
//   node tests/gen-a1-pool-fold.mjs > contracts/sp1/confidential/fixtures/a1_pool_fold.json
//
// The history, one carrier per block after the 258 transfers of the long history:
//   S1  shield of the long history's last note (1000) → alice 700, bob 300
//   X1  alice spends 700 → carol 200 and an exit of 500 (E1)
//   S2  reshield of E1 → dave 500
//   X2  bob spends 300 → an exit of 300 (E2), no pool output
//   T   a real transparent transfer of E2 (0x22, kernel, Bulletproofs+) → N3
//   S3  shield of N3 → erin 300
// Halo2-KZG proofs from the pinned artifacts (dapp/btc-pool/pin.json), boundaries from proveBoundary, kernels and
// the transfer's range proof from the dapp's provers. Every envelope is then replayed through the canonical JS state
// (worker/src/btc-shielded-pool.js BtcPoolState) with the real verifier, which must accept it.
//
// Written: raw carrier transactions and what the fold must reach (roots, leaves, nullifiers, exit notes, publics).
// Not written: any opening, blinding, value or wallet secret. The long history's own openings are its generator's
// deterministic ones (value 1000, blinding 0x6262 + k), which is how S1 can spend its last note.

import { readFileSync } from 'node:fs';
import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import { sha256 as nobleSha256 } from '../node_modules/@noble/hashes/sha2.js';
import { ripemd160 } from '../node_modules/@noble/hashes/ripemd160.js';
import { hmac } from '../node_modules/@noble/hashes/hmac.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { createHash } from 'node:crypto';
import { makeConfidentialProver } from '../dapp/evm-confidential.js';
import { bppRangeProve } from '../dapp/bulletproofs-plus.js';
import { makeBtcShieldedPool } from '../dapp/btc-shielded-pool.js';
import { makeHalo2System } from '../dapp/btc-pool-halo2-prover.js';
import * as W from '../worker/src/btc-shielded-pool.js';
import { computeTxid, cat, varint } from './btc-mini.mjs';

const _cat = (a) => { const t = a.reduce((s, x) => s + x.length, 0); const o = new Uint8Array(t); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
secp.etc.hmacSha256Sync = (key, ...m) => hmac(nobleSha256, key, _cat(m));
const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const prover = makeConfidentialProver({ secp, keccak256: keccak_256, sha256 });
const pool = makeBtcShieldedPool({ secp, keccak256: keccak_256, sha256, ripemd160, randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)) });
const G = secp.ProjectivePoint.BASE, N = secp.CURVE.n;
const hex = (b) => Buffer.from(b).toString('hex');
const unhex = (h) => Uint8Array.from(Buffer.from(String(h).replace(/^0x/, ''), 'hex'));
const bytesToBig = (b) => BigInt('0x' + hex(b));
const be = (n, len = 32) => unhex(BigInt(n).toString(16).padStart(len * 2, '0'));
const u32le = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u16le = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n & 0xffff); return b; };
const u64le = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const compress = (P) => P.toRawBytes(true);
const display = (internal) => hex(Buffer.from(internal).reverse());
const seed = (s) => sha256(new TextEncoder().encode('a1-pool-fold ' + s));
function taggedHash(tag, msg) { const th = sha256(new TextEncoder().encode(tag)); return sha256(_cat([th, th, msg])); }
function bip340Sign(msg, dIn) {
  let d = dIn % N; if (d === 0n) throw new Error('zero key');
  if (G.multiply(d).toAffine().y & 1n) d = N - d;
  const Px = be(G.multiply(d).toAffine().x);
  let k = bytesToBig(sha256(_cat([be(d), msg]))) % N; if (k === 0n) k = 1n;
  if (G.multiply(k).toAffine().y & 1n) k = N - k;
  const Rx = be(G.multiply(k).toAffine().x);
  const e = bytesToBig(taggedHash('BIP0340/challenge', _cat([Rx, Px, msg]))) % N;
  return { sig: _cat([Rx, be((k + e * d) % N)]), px: Px };
}

// ── transactions ──
// Byte-identical to the Rust tests' build_reveal_tx (the long history's transfers and T).
function revealTx(payload, prevTxid, prevVout) {
  const tapscript = cat([[0x20], Buffer.alloc(32), [0xac], [0x00, 0x63], [0x05], Buffer.from('TACIT'), [0x01, 0x01],
    [0x4d], Buffer.from([payload.length & 0xff, (payload.length >> 8) & 0xff]), payload, [0x68]]);
  const wit0 = cat([[0x03], [0x40], Buffer.alloc(0x40), varint(tapscript.length), tapscript, [0x21], Buffer.alloc(0x21, 0xc0)]);
  return cat([[0x02, 0x00, 0x00, 0x00], [0x00, 0x01], [0x01], Buffer.from(prevTxid), u32le(prevVout), [0x00], [0xfd, 0xff, 0xff, 0xff],
    [0x01], Buffer.alloc(8), [0x00], wit0, Buffer.alloc(4)]);
}
// A pool carrier: vin[0] reveals the envelope (pushed in 520-byte chunks, as wallets do), vin[1..] spend `inputs`
// (internal-order txids) with a key-path signature each; `outputs` [{ value, spk }].
function carrierTx(payload, tag, inputs, outputs) {
  const pushes = [];
  for (let p = 0; p < payload.length; p += 520) { const c = payload.subarray(p, p + 520); pushes.push([0x4d], u16le(c.length), c); }
  const tapscript = cat([[0x20], Buffer.alloc(32, 1), [0xac], [0x00, 0x63], [0x05], Buffer.from('TACIT'), [0x01, 0x01], ...pushes, [0x68]]);
  const ins = [{ txid: sha256(new TextEncoder().encode('commit ' + tag)), vout: 0 }, ...inputs];
  const wits = [cat([[0x03], [0x40], Buffer.alloc(0x40, 2), varint(tapscript.length), tapscript, [0x21], Buffer.alloc(0x21, 0xc0)]),
    ...inputs.map(() => cat([[0x01], [0x40], Buffer.alloc(0x40, 3)]))];
  return cat([[0x02, 0x00, 0x00, 0x00], [0x00, 0x01], varint(ins.length),
    ...ins.map((i) => cat([Buffer.from(i.txid), u32le(i.vout), [0x00], [0xfd, 0xff, 0xff, 0xff]])),
    varint(outputs.length), ...outputs.map((o) => cat([u64le(o.value), varint(o.spk.length), o.spk])),
    ...wits, Buffer.alloc(4)]);
}

// ── the long history, rebuilt ──
const lh = readFileSync(new URL('../contracts/sp1/confidential/fixtures/voa_long_history.txt', import.meta.url), 'utf8').trim().split('\n');
const HOPS = Number(lh[0].split('=').pop());
const etchTx = revealTx(unhex(lh[1]), Buffer.alloc(32), 0);
const asset = sha256(cat([computeTxid(etchTx), u32le(0)]));
let prevTxid = computeTxid(etchTx), lastC = null;
for (const l of lh.slice(2)) {
  const [sig, outC, range] = l.split(' ').map(unhex);
  const env = cat([[0x22], asset, sig, [0x01], outC, Buffer.alloc(8), u16le(range.length), range]);
  prevTxid = computeTxid(revealTx(env, prevTxid, 0));
  lastC = outC;
}
const lastR = 0x6262n + BigInt(HOPS);
if (hex(compress(prover.commit(1000n, lastR))) !== hex(lastC)) throw new Error('long history: last opening does not match');
const affine = (c) => { const P = secp.ProjectivePoint.fromHex(hex(c)).toAffine(); return { Cx: hex(be(P.x)), Cy: hex(be(P.y)) }; };

// ── the pool history ──
const D = new URL('../dapp/btc-pool/', import.meta.url).pathname;
const pin = JSON.parse(readFileSync(D + 'pin.json', 'utf8'));
const sys = makeHalo2System({ wasm: readFileSync(D + pin.wasm), params: readFileSync(D + pin.params), vk: readFileSync(D + pin.vk), pinnedVkHash: pin.vk_hash, worker: null });
const net = 'mainnet';
const [alice, bob, carol, dave, erin] = ['alice', 'bob', 'carol', 'dave', 'erin'].map((n) => pool.walletFromSeed(seed(n), net));
const tree = new W.PoseidonTree();
const BASE_HEIGHT = 900_000; // the etch's block; transfer k at BASE_HEIGHT + k; the pool from BASE_HEIGHT + HOPS + 1
let height = BASE_HEIGHT + HOPS;
const blocks = [], rootAt = new Map(), st = new W.BtcPoolState();
const t0 = performance.now();
const say = (...a) => console.error(`  ${((performance.now() - t0) / 1000).toFixed(1)}s`, ...a);
st.beginBlock(height); st.endBlock(); // the replay's state as of the block before the pool history
const verifyProof = async ({ proof, publics }) => sys.verify(publics, proof instanceof Uint8Array ? proof : unhex(proof));

async function replay(kind, tx, txid, payload, resolve) {
  st.beginBlock(height);
  const parsed = kind === 'shield' ? W.parseShield(payload) : W.parseSpend(payload);
  const inputs = readInputs(tx);
  const outputs = readOutputs(tx);
  const r = kind === 'shield'
    ? await st.acceptShield(parsed, { txid: display(txid), inputs, resolveInput: resolve, verifyProof })
    : await st.acceptSpend(parsed, { txid: display(txid), inputs, outputs, vin0TacitOp: false, verifyProof });
  if (!r.accepted) throw new Error(`canonical replay refused ${kind}: ${r.reason}`);
  const end = st.endBlock();
  return end;
}
function readInputs(tx) {
  const b = Buffer.from(tx); let p = 6; const [n, l] = rv(b, p); p += l; const out = [];
  for (let i = 0; i < n; i++) { out.push({ txid: display(b.subarray(p, p + 32)), vout: b.readUInt32LE(p + 32) }); p += 36; const [s, sl] = rv(b, p); p += sl + s + 4; }
  return out;
}
function readOutputs(tx) {
  const b = Buffer.from(tx); let p = 6; const [n, l] = rv(b, p); p += l;
  for (let i = 0; i < n; i++) { p += 36; const [s, sl] = rv(b, p); p += sl + s + 4; }
  const [m, ml] = rv(b, p); p += ml; const out = [];
  for (let i = 0; i < m; i++) { const value = b.readBigUInt64LE(p); p += 8; const [s, sl] = rv(b, p); p += sl; out.push({ value, scriptPubKey: Uint8Array.from(b.subarray(p, p + s)) }); p += s; }
  return out;
}
function rv(b, p) { const f = b[p]; return f < 0xfd ? [f, 1] : f === 0xfd ? [b.readUInt16LE(p + 1), 3] : [b.readUInt32LE(p + 1), 5]; }

function record(name, kind, tx, txid, payload, extra) {
  const leaves = [];
  for (let i = tree.size; i < st.tree.size; i++) leaves.push(hex(st.tree.leaf(i)));
  for (const l of leaves) tree.append(unhex(l));
  if (hex(tree.root()) !== hex(st.tree.root())) throw new Error('tree mirror diverged');
  rootAt.set(height, hex(tree.root()));
  blocks.push({ name, kind, height, tx: hex(tx), txid: hex(txid), payloadLen: payload.length, leaves, rootAfter: hex(tree.root()), ...extra });
}
const ownedAt = (wallet, outs, start) => pool.scan(wallet, outs.map((o, j) => ({ ...o, leafIndex: start + j })));
const pathed = (notes) => notes.map((x) => ({ ...x, path: tree.rootAndPath(x.leafIndex).path.map((p) => '0x' + hex(p)) }));
const spk = (tag) => cat([[0x51, 0x20], sha256(new TextEncoder().encode('exit ' + tag))]);

// S1
height++;
const s1In = { txid: display(prevTxid), vout: 0, value: 1000n, blinding: lastR, ...affine(lastC) };
const s1 = pool.buildShieldEnvelope({ asset: hex(asset), inputs: [s1In], network: net, outputs: [{ address: alice.addressString, value: 700n }, { address: bob.addressString, value: 300n }], seedKey: seed('s1 boundary') });
const s1p = (await pool.prove(s1, sys)).payload;
const s1Tx = carrierTx(s1p, 's1', [{ txid: prevTxid, vout: 0 }], [{ value: 546n, spk: spk('s1 change') }]);
const s1Txid = computeTxid(s1Tx);
await replay('shield', s1Tx, s1Txid, s1p, async (op) => (op.txid === s1In.txid && op.vout === 0 ? { cx: unhex(s1In.Cx), cy: unhex(s1In.Cy) } : null));
const s1Start = tree.size;
record('S1', 'shield', s1Tx, s1Txid, s1p, { inputs: [{ txid: hex(prevTxid), vout: 0, commitment: hex(lastC) }], publics: pool.payloadPublics(s1p).publics });
say('S1 shielded');

// X1
height++;
const x1Anchor = height - 1;
const aliceNotes = pathed(ownedAt(alice, s1.notes, s1Start));
const x1 = pool.buildSpendBody({ asset: hex(asset), hAnchor: x1Anchor, root: '0x' + rootAt.get(x1Anchor), inputs: aliceNotes, outputs: [{ address: carol.addressString, value: 200n }], exit: { exitVout: 1, scriptPubKey: hex(spk('x1')) }, network: net });
const x1p = (await pool.prove(x1, sys)).payload;
const x1Tx = carrierTx(x1p, 'x1', [], [{ value: 546n, spk: spk('x1 change') }, { value: 546n, spk: spk('x1') }]);
const x1Txid = computeTxid(x1Tx);
await replay('spend', x1Tx, x1Txid, x1p);
const e1 = { txid: display(x1Txid), vout: 1, value: x1.exit.value, blinding: BigInt(x1.exit.blinding), Cx: x1.exit.cx.replace(/^0x/, ''), Cy: x1.exit.cy.replace(/^0x/, '') };
record('X1', 'spend', x1Tx, x1Txid, x1p, { hAnchor: x1Anchor, nullifiers: x1.nullifiers.map((x) => x.replace(/^0x/, '')), exit: { vout: 1, commitment: x1.exit.cSecp.replace(/^0x/, '') }, publics: pool.payloadPublics(x1p, { root: '0x' + rootAt.get(x1Anchor) }).publics });
say('X1 spent with an exit');

// S2: reshield of E1
height++;
const s2 = pool.buildShieldEnvelope({ asset: hex(asset), inputs: [e1], network: net, outputs: [{ address: dave.addressString, value: 500n }], seedKey: seed('s2 boundary') });
const s2p = (await pool.prove(s2, sys)).payload;
const s2Tx = carrierTx(s2p, 's2', [{ txid: x1Txid, vout: 1 }], [{ value: 546n, spk: spk('s2 change') }]);
const s2Txid = computeTxid(s2Tx);
// the indexer's resolver answers an exit from the replay's own exit set (worker-relay btc-pool-transparent.js)
await replay('shield', s2Tx, s2Txid, s2p, async (op) => { const x = st.exits.get(`${op.txid}:${op.vout}`); return x ? { cx: x.cx, cy: x.cy } : null; });
record('S2', 'shield', s2Tx, s2Txid, s2p, { inputs: [{ txid: hex(x1Txid), vout: 1, commitment: x1.exit.cSecp.replace(/^0x/, '') }], publics: pool.payloadPublics(s2p).publics });
say('S2 reshielded the exit');

// X2: bob's note, anchored after S2
height++;
const x2Anchor = height - 1;
const bobNotes = pathed(ownedAt(bob, s1.notes, s1Start));
const x2 = pool.buildSpendBody({ asset: hex(asset), hAnchor: x2Anchor, root: '0x' + rootAt.get(x2Anchor), inputs: bobNotes, outputs: [], exit: { exitVout: 0, scriptPubKey: hex(spk('x2')) }, network: net });
const x2p = (await pool.prove(x2, sys)).payload;
const x2Tx = carrierTx(x2p, 'x2', [], [{ value: 546n, spk: spk('x2') }]);
const x2Txid = computeTxid(x2Tx);
await replay('spend', x2Tx, x2Txid, x2p);
record('X2', 'spend', x2Tx, x2Txid, x2p, { hAnchor: x2Anchor, nullifiers: x2.nullifiers.map((x) => x.replace(/^0x/, '')), exit: { vout: 0, commitment: x2.exit.cSecp.replace(/^0x/, '') }, publics: pool.payloadPublics(x2p, { root: '0x' + rootAt.get(x2Anchor) }).publics });
say('X2 spent with an exit');

// T: a transparent transfer of E2
height++;
const e2r = BigInt(x2.exit.blinding), e2C = secp.ProjectivePoint.fromHex(x2.exit.cSecp.replace(/^0x/, ''));
if (!prover.commit(300n, e2r).equals(e2C)) throw new Error('E2 opening');
const tR = 0x7a7an;
const tOut = prover.commit(300n, tR), tOutC = compress(tOut);
const { proof: tRange } = bppRangeProve([300n], [tR]);
const tMsg = sha256(_cat([new TextEncoder().encode('tacit-kernel-v1'), asset, Uint8Array.of(1), x2Txid, u32le(0), Uint8Array.of(1), tOutC, u64le(0n)].map((x) => Uint8Array.from(x))));
const { sig: tSig, px: tPx } = bip340Sign(tMsg, ((e2r - tR) % N + N) % N);
if (hex(compress(e2C.add(tOut.negate())).slice(1)) !== hex(tPx)) throw new Error('T not conserving');
const tEnv = cat([[0x22], asset, tSig, [0x01], tOutC, Buffer.alloc(8), u16le(tRange.length), tRange]);
const tTx = revealTx(tEnv, x2Txid, 0);
const tTxid = computeTxid(tTx);
blocks.push({ name: 'T', kind: 'transfer', height, tx: hex(tTx), txid: hex(tTxid), inputCommitment: x2.exit.cSecp.replace(/^0x/, ''), outCommitment: hex(tOutC), rootAfter: hex(tree.root()), leaves: [] });
rootAt.set(height, hex(tree.root()));
st.beginBlock(height); st.endBlock();
say('T transferred E2');

// S3: shield of T's output
height++;
const s3In = { txid: display(tTxid), vout: 0, value: 300n, blinding: tR, Cx: hex(be(tOut.toAffine().x)), Cy: hex(be(tOut.toAffine().y)) };
const s3 = pool.buildShieldEnvelope({ asset: hex(asset), inputs: [s3In], network: net, outputs: [{ address: erin.addressString, value: 300n }], seedKey: seed('s3 boundary') });
const s3p = (await pool.prove(s3, sys)).payload;
const s3Tx = carrierTx(s3p, 's3', [{ txid: tTxid, vout: 0 }], [{ value: 546n, spk: spk('s3 change') }]);
const s3Txid = computeTxid(s3Tx);
await replay('shield', s3Tx, s3Txid, s3p, async (op) => (op.txid === s3In.txid && op.vout === 0 ? { cx: unhex(s3In.Cx), cy: unhex(s3In.Cy) } : null));
record('S3', 'shield', s3Tx, s3Txid, s3p, { inputs: [{ txid: hex(tTxid), vout: 0, commitment: hex(tOutC) }], publics: pool.payloadPublics(s3p).publics });
say('S3 shielded the transferred exit');

// X1alt: a second, real spend of alice's note (the same nullifier), exiting all 700 elsewhere. The canonical replay
// must refuse it; it exists to show that the fold needs every envelope (a prover who leaves X1 out could fold this).
height++;
const x1alt = pool.buildSpendBody({ asset: hex(asset), hAnchor: x1Anchor, root: '0x' + rootAt.get(x1Anchor), inputs: aliceNotes, outputs: [], exit: { exitVout: 0, scriptPubKey: hex(spk('x1 alt')) }, network: net });
const x1altP = (await pool.prove(x1alt, sys)).payload;
const x1altTx = carrierTx(x1altP, 'x1alt', [], [{ value: 546n, spk: spk('x1 alt') }]);
const x1altTxid = computeTxid(x1altTx);
{
  st.beginBlock(height);
  const r = await st.acceptSpend(W.parseSpend(x1altP), { txid: display(x1altTxid), inputs: readInputs(x1altTx), outputs: readOutputs(x1altTx), vin0TacitOp: false, verifyProof });
  if (r.accepted || !/nullifier already spent/.test(r.reason)) throw new Error('X1alt must be refused for its nullifier: ' + JSON.stringify(r));
  st.endBlock();
  blocks.push({ name: 'X1alt', kind: 'refused-spend', refusedBy: r.reason, height, tx: hex(x1altTx), txid: hex(x1altTxid), hAnchor: x1Anchor, nullifiers: x1alt.nullifiers.map((x) => x.replace(/^0x/, '')), exit: { vout: 0, commitment: x1alt.exit.cSecp.replace(/^0x/, '') }, leaves: [], rootAfter: hex(tree.root()) });
}
say('X1alt refused by the replay (nullifier already spent)');

process.stdout.write(JSON.stringify({
  note: 'Track A1 pool-fold fixture: tests/gen-a1-pool-fold.mjs. Real Halo2-KZG proofs (pinned vk), boundaries, kernels and range proofs; every envelope accepted by the canonical JS replay. Public data only.',
  vkSha256: pin.vk_sha256, paramsSha256: pin.params_sha256,
  asset: hex(asset), longHistoryHops: HOPS, baseHeight: BASE_HEIGHT, poolStartHeight: BASE_HEIGHT + HOPS + 1,
  emptyRoot: hex(new W.PoseidonTree().root()),
  blocks,
}, null, 1) + '\n');
