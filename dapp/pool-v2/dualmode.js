// The proof bytes a pool v2 spend carries when the pool's verifier is DualMode (contracts/poolv2/src/DualMode.sol), and what such a
// spend costs to carry. DualMode reads the first byte as the mode:
//
//   fast  0x00 || 512-byte BLS12-381 Groth16 proof || garnish v2 packet      1 + 512 + 1..MAX_PACKET bytes (after the 0x00 at most FAST_MAX_PROOF)
//   slow  0x01 || uint16 count || uint16 index || bottom-up Merkle siblings || tail   5 + 32 x levels(count) bytes, plus the tail
//   alone 0x02 || garnish v2 packet                                           1 + 1..MAX_PACKET bytes, taken only once fast mode is off
//
// Fast mode is switched off (DualMode.fastOff, for good) only once the BLS verifier has stopped working (tripDead): no BLS proof can be
// checked from then on, and the packet the spender's device makes is taken by itself, so such a spend needs no BLS proof and no batch.
// Before the switch the packet alone is refused.
//
// A slow spend's tail is its 512-byte BLS proof (the bytes a fast proof carries after its mode byte) while fast mode is on, and the
// contract checks it; once fast mode is off it is nothing (512 bytes nobody reads are taken too). The batch's program is given, for each
// spend, the eight public words and the garnish packet (batcherSpend), never a witness.
//
// Slow mode's batch, as DualMode folds it (`publish` and `_slow`): leaf = keccak256(0x00 || the eight public words), node = keccak256(0x01 ||
// left || right), the odd last node of a level paired with itself, and the batch's id = idFor(pool, count, root) = keccak256(abi.encode(
// PROFILE, chain id, DualMode's address, pool, count, root)). A slow spend verifies only from the pool the batch was published for.
//
// A pool whose verifier is the Groth16 verifier itself (the DEV previews, the local test stacks) takes the bare 512-byte proof: layout 'bls'.
import { keccak_256, bytesToHex, hexToBytes, concatBytes } from '../vendor/tacit-deps.min.js';
import { R } from './poseidon2-bls.js';

export const FAST = 0, SLOW = 1, ALONE = 2;
export const BLS_BYTES = 512;
/** The largest garnish v2 packet the runtime can accept (contracts/poolv2/garnish/opening.mjs MAX_PACKET, pins.json max_packet_bytes). */
export const MAX_PACKET = 123_964;
/** DualMode.FAST_MAX_PROOF: the BLS proof and the packet, after the mode byte. */
export const FAST_MAX_PROOF = BLS_BYTES + MAX_PACKET;
/** DualMode: a batch holds 1 to 256 statements; `_slow` takes at most 772 bytes after the mode byte (4, 8 siblings, the BLS proof). */
export const SLOW_MAX_COUNT = 256, SLOW_MAX_PROOF = 772;
/** DualMode.PROFILE. */
export const PROFILE = keccak_256(new TextEncoder().encode('Tacit/PoolV2/FRI72/v2'));
/** Selectors read here: DualMode.fastOff(), DualMode.accepted(bytes32), ShieldedPoolV2.verifier(). */
export const SEL = Object.freeze({ fastOff: 'fc0790c2', accepted: '8642afd1', verifier: '2b7ac3f3' });

const bytesOf = (x) => {
  if (x instanceof Uint8Array) return x;
  const h = String(x).replace(/^0x/, '');
  if (!/^([0-9a-fA-F]{2})*$/.test(h)) throw new Error('dualmode: not hex');
  return hexToBytes(h);
};
const word = (x) => {
  const v = BigInt(x);
  if (v < 0n || v >> 256n) throw new Error('dualmode: a word is 256 bits');
  return hexToBytes(v.toString(16).padStart(64, '0'));
};
const u16 = (n) => Uint8Array.of(n >> 8, n & 0xff);
const addrWord = (a) => {
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(a))) throw new Error(`dualmode: not an address: ${a}`);
  return word(BigInt(a));
};
export const hexOf = (b) => '0x' + bytesToHex(b);

/** The fast proof: 0x00 || the 512-byte BLS proof (bytes or 0x-hex, as encodeProof writes it) || the garnish packet. */
export function fastProof(bls, packet) {
  const b = bytesOf(bls), p = bytesOf(packet);
  if (b.length !== BLS_BYTES) throw new Error(`dualmode: the BLS proof is ${b.length} bytes, not ${BLS_BYTES}`);
  if (p.length === 0 || p.length > MAX_PACKET) throw new Error(`dualmode: a garnish packet is 1 to ${MAX_PACKET} bytes, not ${p.length}`);
  const out = concatBytes(Uint8Array.of(FAST), b, p);
  if (out.length - 1 > FAST_MAX_PROOF) throw new Error('dualmode: over FAST_MAX_PROOF');
  return out;
}

/** A garnish packet sent alone: 0x02 || the packet. DualMode takes it only once fast mode is off. */
export function aloneProof(packet) {
  const p = bytesOf(packet);
  if (p.length === 0 || p.length > MAX_PACKET) throw new Error(`dualmode: a garnish packet is 1 to ${MAX_PACKET} bytes, not ${p.length}`);
  return concatBytes(Uint8Array.of(ALONE), p);
}

/**
 * What the slow batcher is given for one spend (contracts/poolv2/ziren-fri72/core/src/codec.rs): the eight public words, each 32 bytes
 * big-endian, then the garnish packet's length in 4 bytes and the packet. Nothing of the witness: the packet is what a fast spend publishes.
 */
export function batcherSpend(pub, packet) {
  if (!Array.isArray(pub) || pub.length !== 8) throw new Error('dualmode: a statement is eight public words');
  if (pub.some((x) => BigInt(x) >= R)) throw new Error('dualmode: a public word is not a field element'); // the batch's program refuses it
  const p = bytesOf(packet);
  if (p.length === 0 || p.length > MAX_PACKET) throw new Error(`dualmode: a garnish packet is 1 to ${MAX_PACKET} bytes, not ${p.length}`);
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, p.length);
  return concatBytes(...pub.map(word), len, p);
}

/** How many sibling levels a batch of `count` has: DualMode's loop, w = count, then (w + 1) / 2 while w > 1. */
export function levelsOf(count) {
  let k = 0;
  for (let w = count; w > 1; w = (w + 1) >> 1) k++;
  return k;
}

/**
 * What a proof is, by its bytes alone: { mode: 'fast', bls, packet } | { mode: 'slow', count, index, siblings, bls } (`bls` null without
 * a tail) | { mode: 'alone', packet } | { mode: 'bls' } (the bare 512 bytes of a BLS-only pool), or null for bytes neither verifier could
 * take (empty, another first byte, a length out of bounds, a slow branch whose length does not match its count, another tail). A 512-byte
 * proof is never a fast one: a fast proof carries a packet. Nor is one that starts 0x02 a bare one: a bare proof starts with a
 * coordinate's zero padding.
 */
export function proofShape(proof) {
  const b = bytesOf(proof);
  if (b.length === 0) return null;
  if (b[0] === ALONE) return b.length >= 2 && b.length <= 1 + MAX_PACKET ? { mode: 'alone', packet: b.subarray(1) } : null;
  if (b.length === BLS_BYTES) return { mode: 'bls' };
  if (b[0] === FAST) {
    if (b.length < 2 + BLS_BYTES || b.length > 1 + FAST_MAX_PROOF) return null;
    return { mode: 'fast', bls: b.subarray(1, 1 + BLS_BYTES), packet: b.subarray(1 + BLS_BYTES) };
  }
  if (b[0] === SLOW) {
    if (b.length < 5 || b.length > 1 + SLOW_MAX_PROOF) return null;
    const count = (b[1] << 8) | b[2], index = (b[3] << 8) | b[4];
    if (index >= count || count > SLOW_MAX_COUNT) return null;
    const end = 5 + 32 * levelsOf(count), tail = b.length - end;
    if (tail !== 0 && tail !== BLS_BYTES) return null;
    return { mode: 'slow', count, index, siblings: Array.from({ length: levelsOf(count) }, (_, k) => b.subarray(5 + 32 * k, 37 + 32 * k)), bls: tail ? b.subarray(end) : null };
  }
  return null;
}

/** A statement's leaf: keccak256(0x00 || the eight public words [root, asset, nf0, nf1, out0, out1, publicOut, extHash]). */
export function leafOf(pub) {
  if (!Array.isArray(pub) || pub.length !== 8) throw new Error('dualmode: a statement is eight public words');
  return keccak_256(concatBytes(Uint8Array.of(0), ...pub.map(word)));
}
export const nodeOf = (left, right) => keccak_256(concatBytes(Uint8Array.of(1), bytesOf(left), bytesOf(right)));

const checkLeaves = (leaves) => {
  if (!Array.isArray(leaves) || leaves.length < 1 || leaves.length > SLOW_MAX_COUNT) throw new Error(`dualmode: a batch holds 1 to ${SLOW_MAX_COUNT} leaves`);
  return leaves.map((l) => {
    const b = bytesOf(l);
    if (b.length !== 32) throw new Error('dualmode: a leaf is 32 bytes');
    return b;
  });
};
const up = (level) => Array.from({ length: (level.length + 1) >> 1 }, (_, j) => nodeOf(level[2 * j], level[2 * j + 1] ?? level[2 * j]));

/** The root DualMode.publish folds `leaves` (their hashes, in order) to. */
export function batchRoot(leaves) {
  let level = checkLeaves(leaves);
  while (level.length > 1) level = up(level);
  return level[0];
}

/** DualMode.idFor(pool, count, root) on chain `chainId` for the DualMode at `dualMode`. */
export const batchId = ({ chainId, dualMode, pool, count, root }) =>
  keccak_256(concatBytes(PROFILE, word(chainId), addrWord(dualMode), addrWord(pool), word(count), bytesOf(root)));

/**
 * The slow proof for leaf `index` of `leaves`: 0x01 || uint16 count || uint16 index || its siblings from the leaf up || `bls`, the
 * spend's 512-byte BLS proof (null once fast mode is off: the contract reads no tail then).
 */
export function slowProof(leaves, index, bls = null) {
  let level = checkLeaves(leaves);
  const count = level.length;
  if (!Number.isInteger(index) || index < 0 || index >= count) throw new Error('dualmode: the index is not in the batch');
  const parts = [Uint8Array.of(SLOW), u16(count), u16(index)];
  for (let i = index; level.length > 1; i >>= 1) {
    parts.push(level[i ^ 1] ?? level[i]); // the odd last node's sibling is itself
    level = up(level);
  }
  if (bls != null) {
    const b = bytesOf(bls);
    if (b.length !== BLS_BYTES) throw new Error(`dualmode: the BLS proof is ${b.length} bytes, not ${BLS_BYTES}`);
    parts.push(b);
  }
  return concatBytes(...parts);
}

/**
 * A slow spend's proof for statement `pub` in a published batch (`leaves`, in the order published), after checking that the batch is
 * the one `id` names when it is given (the Published event's or the batcher's id, as DualMode.idFor computes it for this chain, DualMode
 * and pool). -> { proof, index, root, id }. Throws when the statement is not in the batch or the id is another batch's. `bls` as
 * slowProof's.
 */
export function slowSpendProof({ leaves, pub, chainId, dualMode, pool, id = null, bls = null }) {
  const want = bytesToHex(leafOf(pub)), ls = checkLeaves(leaves);
  const index = ls.findIndex((l) => bytesToHex(l) === want);
  if (index < 0) throw new Error('dualmode: this statement is not in the batch');
  const root = batchRoot(ls), mine = batchId({ chainId, dualMode, pool, count: ls.length, root });
  if (id != null && bytesToHex(bytesOf(id)) !== bytesToHex(mine)) throw new Error('dualmode: the batch id is not this batch for this chain, DualMode and pool');
  return { proof: slowProof(ls, index, bls), index, root, id: mine };
}

// ── chain reads ──
const bool = (r, what) => {
  if (typeof r !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(r) || BigInt(r) > 1n) throw new Error(`dualmode: ${what} did not answer a bool`);
  return BigInt(r) === 1n;
};
/** The pool's verifier (ShieldedPoolV2.verifier, immutable), lowercase. */
export async function readVerifier(rpc, pool) {
  const r = await rpc('eth_call', [{ to: pool, data: '0x' + SEL.verifier }, 'latest']);
  if (typeof r !== 'string' || !/^0x0{24}[0-9a-fA-F]{40}$/.test(r)) throw new Error('dualmode: the pool did not name its verifier');
  return '0x' + r.slice(26).toLowerCase();
}
/** DualMode.fastOff(): true once fast mode is switched off, for good. */
export const readFastOff = async (rpc, dualMode) => bool(await rpc('eth_call', [{ to: dualMode, data: '0x' + SEL.fastOff }, 'latest']), 'fastOff()');
/** DualMode.accepted(id): whether a batch is published. */
export const readAccepted = async (rpc, dualMode, id) =>
  bool(await rpc('eth_call', [{ to: dualMode, data: '0x' + SEL.accepted + bytesToHex(bytesOf(id)) }, 'latest']), 'accepted()');

// ── what a spend costs to carry ──
// Before Glamsterdam (EIP-7623) a transaction pays 21,000 + max(4 x tokens + execution, 10 x tokens), tokens = its calldata's zero bytes + 4 x
// its other bytes. After it, the floor is 15,000 + 64 for every calldata byte, zero or not (EIP-2780, EIP-7976), and new storage costs more
// (EIP-8037). The gas limit must reach the floor. A fast spend's packet is large hash output, so the floor binds it under both rules.
// Which rules apply is read off the chain's head block (forkOf), never off a date.
export const TX_GAS = 21_000, STANDARD_TOKEN_GAS = 4, FLOOR_TOKEN_GAS = 10;
export const AMSTERDAM_FLOOR_BASE_GAS = 15_000, AMSTERDAM_FLOOR_BYTE_GAS = 64;
/** What a spend's new storage may cost more after Glamsterdam (a batched slow spend measured 603,660 more). */
export const AMSTERDAM_STATE_GAS = 700_000;
/** 'amsterdam' once the block (eth_getBlockByNumber's) carries a field Glamsterdam adds to the header, else 'prague'. */
export const forkOf = (block) => (block?.blockAccessListHash != null || block?.slotNumber != null ? 'amsterdam' : 'prague');
/** The least gas limit a transaction's calldata allows. `bytes` (read only after Glamsterdam): left out, every byte is taken as non-zero. */
export const floorGas = (tokens, { fork = 'prague', bytes = null } = {}) => (fork === 'amsterdam'
  ? BigInt(AMSTERDAM_FLOOR_BASE_GAS) + BigInt(AMSTERDAM_FLOOR_BYTE_GAS) * BigInt(bytes ?? Math.ceil(Number(tokens) / 4))
  : BigInt(TX_GAS) + BigInt(FLOOR_TOKEN_GAS) * BigInt(tokens));
/** geth's txpool limit on a whole transaction (txMaxSize, 4 x 32 KiB), and the room kept for the rest of a type-2 envelope. */
export const TXPOOL_MAX_BYTES = 131_072, ENVELOPE_BYTES = 256;
/** The most calldata a relayed spend may carry: the txpool limit less the envelope. */
export const MAX_CALLDATA = TXPOOL_MAX_BYTES - ENVELOPE_BYTES;
/** Calldata tokens: zero bytes count 1, the others 4. */
export function calldataTokens(data) {
  const b = bytesOf(data);
  let zeros = 0;
  for (const x of b) if (x === 0) zeros++;
  return zeros + 4 * (b.length - zeros);
}
const tail = (n) => 32 + Math.ceil(n / 32) * 32;
/**
 * Bytes of a call taking one Transaction (transact, run, lock, redeem, crossOut: dapp/pool-v2/abi.js txCall) with a proof of `proofBytes`,
 * `memos` memos of MEMO_BYTES and `exitBytes` of exitData.
 */
export const txCallBytes = ({ proofBytes, memos = 2, exitBytes = 0 }) =>
  4 + 32 + 15 * 32 + tail(proofBytes) + memos * tail(1152) + (2 - memos) * 32 + tail(exitBytes);
/** Proof bytes, mode byte included, at most, by mode. */
export const PROOF_MAX_BYTES = Object.freeze({ fast: 1 + FAST_MAX_PROOF, alone: 1 + MAX_PACKET, slow: 1 + SLOW_MAX_PROOF, bls: BLS_BYTES });
/** The most tokens a spend in `mode` with `exitBytes` of exitData can carry (every byte non-zero, two memos). */
export const maxTokens = (mode, exitBytes = 0) => 4 * txCallBytes({ proofBytes: PROOF_MAX_BYTES[mode], exitBytes });
/**
 * The gas limit for a spend carrying `tokens` whose execution is at most `exec`: the more of 21,000 + 4 x tokens + exec x marginBps / 10,000
 * and the calldata floor (floorGas: `carry` is its { fork, bytes }). The margin is on execution only: the calldata's cost is known exactly,
 * and when the floor binds the gas used is the floor.
 */
export function txGasLimit(tokens, exec, marginBps = 12_000, carry = {}) {
  const e = (BigInt(exec) * BigInt(marginBps) + 9_999n) / 10_000n;
  const standard = BigInt(TX_GAS) + BigInt(STANDARD_TOKEN_GAS) * BigInt(tokens) + e, floor = floorGas(tokens, carry);
  return standard > floor ? standard : floor;
}
/** The gas a transaction uses with `tokens` of calldata and `exec` gas of execution. */
export const txGasUsed = (tokens, exec, carry = {}) => txGasLimit(tokens, exec, 10_000, carry);
