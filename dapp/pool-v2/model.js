// Pool v2's note model and tree, shared by the wallet (browser) and the tools and tests (node, through
// tools/pool-v2/model.mjs).
//
//   npk   = h2(NPK; nk, 0)          inner = h2(INNER; npk, rho)
//   leaf  = h3(LEAF; asset, v, inner)
//   nf    = h3(NF; nk, leaf, index)
//   node  = h2(NODE; left, right), depth 32, empty leaf 0; leaves go in by pairs at an even index
//
// extHash binds what the proof does not see (the contract recomputes it; ShieldedPoolV2.extHashOf):
//   uint256(keccak256(abi.encode(chainid, pool, asset, recipient, exit, relayer, fee, caller,
//                                keccak256(memo0), keccak256(memo1), keccak256(exitData)))) mod R
import { keccak_256, sha256, bytesToHex, hexToBytes } from '../vendor/tacit-deps.min.js';
import { R, h2, h3, TAG } from './poseidon2-bls.js';

export { R, TAG };
export const DEPTH = 32;
// ETH is v1's tETH id (contracts/deployments/1.json tethBitcoinId, the TETH_BITCOIN_LINK immutable of the live ConfidentialPool; below R), txBTC is 5.
// Starfish V2 keeps its own ids (ETH 1, TAC 2, DAI 3, wstETH 4): V2DepositRouter maps a pool asset to V2's.
export const ASSET = Object.freeze({ ETH: 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34n, TXBTC: 5n });
export const ETH_UNIT = 10n ** 10n; // wei per unit (V2's UNIT)
// txBTC is generation one's class token (the Taxis vault's wrapper for its gate's class, 8 decimals): 1 unit = 1 sat = 1 base unit
export const TXBTC_UNIT = 1n;
export const MEMO_BYTES = 1152; // V2's hybrid memo
export const MAX_UNITS = (1n << 64n) - 1n;

// An ERC-20's asset id. v1's ConfidentialPool derives it as the whole sha256("tacit-evm-token-v1" || uint64(chainId) || token); pool v2's
// ShieldedPoolV2.register reduces that hash mod R so it fits the field. The two numbers are equal only when the hash is below R (about 45% of
// tokens), so anything that joins a v1 / Bitcoin-side id to a pool v2 id must key by (chainId, token), never compare the ids.
export const v1TokenId = (chainId, token) => {
  const tag = new TextEncoder().encode('tacit-evm-token-v1'); // 18 bytes
  const chain = new Uint8Array(8);
  new DataView(chain.buffer).setBigUint64(0, BigInt(chainId));
  const hex = String(token).replace(/^0x/i, '').toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(hex)) throw new Error('token must be a 20-byte address');
  const addr = hexToBytes(hex);
  const msg = new Uint8Array(46);
  msg.set(tag, 0); msg.set(chain, 18); msg.set(addr, 26);
  return BigInt('0x' + bytesToHex(sha256(msg)));
};
export const tokenAssetId = (chainId, token) => v1TokenId(chainId, token) % R;

export const npkOf = (nk) => h2(TAG.NPK, nk, 0n);
export const innerOf = (npk, rho) => h2(TAG.INNER, npk, rho);
export const leafOf = (asset, v, inner) => h3(TAG.LEAF, BigInt(asset), BigInt(v), inner);
export const nullifierOf = (nk, leaf, index) => h3(TAG.NF, nk, leaf, BigInt(index));

export const ZEROS = [0n];
for (let i = 0; i < DEPTH; i++) ZEROS.push(h2(TAG.NODE, ZEROS[i], ZEROS[i]));

/** A sparse depth-32 tree with pair insertion, as the pool keeps it (the pool stores only the frontier). */
export class Tree {
  constructor() {
    this.levels = Array.from({ length: DEPTH + 1 }, () => new Map());
    this.next = 0n;
    this.dirty = null; // the first index placed since the levels above were last hashed
  }
  node(level, i) { return this.levels[level].get(i) ?? ZEROS[level]; }
  root() { this.settle(); return this.node(DEPTH, 0n); }
  /**
   * Places (left, right) at the next even index without hashing above it; `settle` (or any read of a root or path) hashes every level
   * over all the pairs placed since, each node once: about L + 32 hashes for L leaves, where inserting one pair at a time takes 32 a pair.
   */
  placePair(left, right) {
    const index = this.next;
    if (index + 2n > 1n << BigInt(DEPTH)) throw new Error('tree full');
    this.levels[0].set(index, left);
    this.levels[0].set(index + 1n, right);
    this.next += 2n;
    if (this.dirty === null) this.dirty = index;
    return index;
  }
  settle() {
    if (this.dirty === null) return;
    let lo = this.dirty >> 1n, hi = (this.next - 1n) >> 1n;
    for (let level = 1; level <= DEPTH; level++, lo >>= 1n, hi >>= 1n) {
      for (let i = lo; i <= hi; i++) this.levels[level].set(i, h2(TAG.NODE, this.node(level - 1, 2n * i), this.node(level - 1, 2n * i + 1n)));
    }
    this.dirty = null;
  }
  /** Inserts (left, right) at the next even index; returns that index. */
  insertPair(left, right) {
    const index = this.placePair(left, right);
    this.settle();
    return index;
  }
  /** Siblings from the leaf up. */
  path(index) {
    this.settle();
    index = BigInt(index);
    return Array.from({ length: DEPTH }, (_, level) => this.node(level, (index >> BigInt(level)) ^ 1n));
  }
}

const word = (x) => BigInt(x).toString(16).padStart(64, '0');
export const toBytes = (h) => (typeof h === 'string' ? hexToBytes(h.replace(/^0x/, '')) : h);

export function extHashOf({ chainId, pool, asset, recipient, exit, relayer, fee, caller, memo0, memo1, exitData }) {
  const enc = [chainId, BigInt(pool), asset, BigInt(recipient), exit, BigInt(relayer), fee, BigInt(caller)].map(word).join('')
    + bytesToHex(keccak_256(toBytes(memo0))) + bytesToHex(keccak_256(toBytes(memo1))) + bytesToHex(keccak_256(toBytes(exitData)));
  return BigInt('0x' + bytesToHex(keccak_256(hexToBytes(enc)))) % R;
}

/**
 * Circuit input for PoolV2Transact(32, 2, 2).
 *   ins[i]:  null (empty slot) | { v, nk, rho, index, path }   (a v = 0 input may leave path out: a dummy)
 *   outs[k]: null (empty slot) | { v, inner }
 * Returns { input, pub } with pub in the circuit's public order.
 */
export function transactInput({ root, asset, ins, outs, publicOut, extHash }) {
  const nf = [], inV = [], inNk = [], inRho = [], inIndex = [], inPath = [];
  for (const n of ins) {
    if (!n) {
      nf.push(0n); inV.push(0n); inNk.push(0n); inRho.push(0n); inIndex.push(0n); inPath.push(Array(DEPTH).fill(0n));
      continue;
    }
    const lf = leafOf(asset, n.v, innerOf(npkOf(n.nk), n.rho));
    nf.push(nullifierOf(n.nk, lf, n.index));
    inV.push(n.v); inNk.push(n.nk); inRho.push(n.rho); inIndex.push(BigInt(n.index));
    inPath.push(n.path ?? Array(DEPTH).fill(0n));
  }
  const out = [], outV = [], outInner = [];
  for (const o of outs) {
    if (!o) { out.push(0n); outV.push(0n); outInner.push(0n); continue; }
    out.push(leafOf(asset, o.v, o.inner)); outV.push(o.v); outInner.push(o.inner);
  }
  const s = (x) => (Array.isArray(x) ? x.map(s) : BigInt(x).toString());
  const input = {
    root: s(root), asset: s(asset), nf: s(nf), out: s(out), publicOut: s(publicOut), extHash: s(extHash),
    inV: s(inV), inNk: s(inNk), inRho: s(inRho), inIndex: s(inIndex), inPath: s(inPath),
    outV: s(outV), outInner: s(outInner),
  };
  return { input, pub: [root, asset, nf[0], nf[1], out[0], out[1], publicOut, extHash].map(BigInt) };
}
