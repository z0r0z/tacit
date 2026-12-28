#!/usr/bin/env node
// Authentic long-history fixture for contracts/sp1/confidential/provenance-voa (docs/STUCK-TAC-VOA.md §8): a TAC-shaped
// etch and HOPS conserving confidential transfers in a row, each with a real Pedersen commitment, a real Bulletproofs+
// range proof and a real BIP340 kernel signature. Same construction as tests/gen-reflection-burn-deposit-chain.mjs.
//
//   HOPS=258 node tests/gen-voa-long-history.mjs > contracts/sp1/confidential/fixtures/voa_long_history.txt
//
// Only what cannot be recomputed is written: the etch payload, then per hop `kernelSig outCommitment rangeProof` (hex).
// The Rust test rebuilds every transaction, block, coinbase witness commitment and proof-of-work header from these.
// The range prover draws fresh randomness, so each run writes different bytes; every run's output verifies.

import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import { sha256 as nobleSha256 } from '../node_modules/@noble/hashes/sha2.js';
import { hmac } from '../node_modules/@noble/hashes/hmac.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { createHash } from 'node:crypto';
import { makeConfidentialProver } from '../dapp/evm-confidential.js';
import { bppRangeProve } from '../dapp/bulletproofs-plus.js';
import { computeTxid, cat, varint } from './btc-mini.mjs';

const HOPS = Number(process.env.HOPS || 258);
if (!(Number.isInteger(HOPS) && HOPS >= 1)) throw new Error('HOPS must be a positive integer');

const _cat = (a) => { const t = a.reduce((s, x) => s + x.length, 0); const o = new Uint8Array(t); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
secp.etc.hmacSha256Sync = (key, ...m) => hmac(nobleSha256, key, _cat(m));
const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const prover = makeConfidentialProver({ secp, keccak256: keccak_256, sha256 });
const G = secp.ProjectivePoint.BASE;
const N = secp.CURVE.n;
const bytesToBig = (b) => BigInt('0x' + Buffer.from(b).toString('hex'));
const be = (n, len = 32) => Uint8Array.from(Buffer.from(BigInt(n).toString(16).padStart(len * 2, '0'), 'hex'));
const u32le = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u16le = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n & 0xffff); return b; };
const u64le = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const compress = (P) => P.toRawBytes(true);
const hex = (b) => Buffer.from(b).toString('hex');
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
// Byte-identical to the Rust test's build_reveal_tx (and to gen-reflection-burn-deposit-chain.mjs revealTx).
function revealTx(payload, prevTxid, prevVout) {
  const tapscript = cat([
    [0x20], Buffer.alloc(32), [0xac], [0x00, 0x63],
    [0x05], Buffer.from('TACIT'), [0x01, 0x01],
    [0x4d], Buffer.from([payload.length & 0xff, (payload.length >> 8) & 0xff]), payload,
    [0x68],
  ]);
  const wit0 = cat([[0x03], [0x40], Buffer.alloc(0x40), varint(tapscript.length), tapscript, [0x21], Buffer.alloc(0x21, 0xc0)]);
  return cat([
    [0x02, 0x00, 0x00, 0x00], [0x00, 0x01],
    [0x01], Buffer.from(prevTxid), u32le(prevVout), [0x00], [0xfd, 0xff, 0xff, 0xff],
    [0x01], Buffer.alloc(8), [0x00],
    wit0,
    Buffer.alloc(4),
  ]);
}

const S = 1000n, r0 = 0x5151n;
const C0 = prover.commit(S, r0), C0c = compress(C0);
const { proof: c0Range } = bppRangeProve([S], [r0]);
const cetch = cat([[0x21], [0x03], Buffer.from('TAC'), [0x08], C0c, Buffer.alloc(8), u16le(c0Range.length), c0Range, Buffer.alloc(32), [0x00, 0x00]]);
const etchTx = revealTx(cetch, Buffer.alloc(32), 0);
const etchTxid = computeTxid(etchTx);
const assetId = sha256(cat([etchTxid, u32le(0)]));

const lines = [`voa-long-history v1 hops=${HOPS}`, hex(cetch)];
let prev = { txid: etchTxid, C: C0, r: r0 };
for (let k = 1; k <= HOPS; k++) {
  const r = 0x6262n + BigInt(k);
  const out = prover.commit(S, r), outC = compress(out);
  const { proof: range } = bppRangeProve([S], [r]);
  const excess = ((prev.r - r) % N + N) % N;
  const kmsg = sha256(_cat([
    new TextEncoder().encode('tacit-kernel-v1'), assetId, new Uint8Array([1]), prev.txid, u32le(0), new Uint8Array([1]), outC, u64le(0n),
  ].map((x) => Uint8Array.from(x))));
  const { sig, px } = bip340Sign(kmsg, excess);
  if (Buffer.compare(Buffer.from(compress(prev.C.add(out.negate())).slice(1)), Buffer.from(px)) !== 0) throw new Error(`hop ${k} not conserving`);
  const env = cat([[0x22], assetId, sig, [0x01], outC, Buffer.alloc(8), u16le(range.length), range]);
  const tx = revealTx(env, prev.txid, 0);
  lines.push(`${hex(sig)} ${hex(outC)} ${hex(range)}`);
  prev = { txid: computeTxid(tx), C: out, r };
}
process.stdout.write(lines.join('\n') + '\n');
console.error(`hops=${HOPS} asset=${hex(assetId)} last txid=${hex(prev.txid)}`);
