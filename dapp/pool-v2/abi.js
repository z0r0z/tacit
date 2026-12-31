// The few ABI encodings the pool v2 wallet needs (contracts/poolv2/src): calls to the pool and its routers, the exitData kinds, and the two
// events a scan reads. Plain hex strings without dependencies beyond keccak.
import { keccak_256, bytesToHex, hexToBytes } from '../vendor/tacit-deps.min.js';

const te = new TextEncoder();
const strip = (h) => String(h).replace(/^0x/, '').toLowerCase();
const hexOf = (b) => (b instanceof Uint8Array ? bytesToHex(b) : strip(b));
export const selector = (sig) => bytesToHex(keccak_256(te.encode(sig)).subarray(0, 4));
export const topicOf = (sig) => '0x' + bytesToHex(keccak_256(te.encode(sig)));
export const word = (x) => {
  const v = BigInt(x);
  if (v < 0n || v >= 1n << 256n) throw new Error('abi: a word is 256 bits');
  return v.toString(16).padStart(64, '0');
};
const addr = (a) => {
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(a))) throw new Error(`abi: not an address: ${a}`);
  return strip(a).padStart(64, '0');
};
const ZERO_ADDR = '0x' + '0'.repeat(40);
const tail = (b) => { const h = hexOf(b); return word(h.length / 2) + h.padEnd(Math.ceil(h.length / 64) * 64, '0'); };

const TX = '(bytes,uint256,uint256,uint256[2],uint256[2],address,uint64,address,uint64,address,bytes,bytes,bytes)';
export const SEL = Object.freeze({
  transact: selector(`transact(${TX})`),
  run: selector(`run(${TX})`), // SwapShieldRouter, V2DepositRouter
  lock: selector(`lock(${TX})`), // SwapEscrow
  redeem: selector(`redeem(${TX})`), // TaxisAdapter
  redeemToBitcoin: selector(`redeemToBitcoin(${TX})`), // TaxisV2Adapter, the txBTC exit
  crossOut: selector(`crossOut(${TX})`), // BridgeGate
  shield: selector('shield(uint256,uint64,uint256,bytes)'),
  root: selector('root()'), nextIndex: selector('nextIndex()'), unitOf: selector('unitOf(uint256)'), tokenOf: selector('tokenOf(uint256)'),
  spent: selector('spent(uint256)'), knownRoot: selector('knownRoot(uint256)'),
  register: selector('register(address)'), assetOfToken: selector('assetOfToken(address)'), // the open ERC-20 registry
});
/** Reads of the contracts an exit goes through (wallet.js crossOut, redeemToBitcoin): the bridge gate, the txBTC adapter, its lock NFT and its gate. */
export const VIEW = Object.freeze({
  bridgeIdFor: selector('bridgeIdFor(address)'), // BridgeGate: its bridge id for a token (the zero address is ETH)
  headerRelay: selector('HEADER_RELAY()'), lastReflectionBlockHash: selector('lastReflectionBlockHash()'), // BridgeGate
  canonicalSince: selector('canonicalSince(bytes32)'), // BitcoinHeaderRelay: 0 once the block has left its chain
  gate: selector('gate()'), lockNft: selector('lock()'), commits: selector('commits()'), // TaxisV2Adapter
  asset: selector('asset()'), classId: selector('classId()'), vault: selector('vault()'),
  escrowed: selector('escrowed(uint256)'), // TaxisVault: whether it holds the lock's receipt
  redeemKeyOf: selector('redeemKeyOf(bytes32)'), // the gate: the key a lock was redeemed for, by seed
  record: selector('record(uint256)'), // TaxisLock: (txid, vout, sats, matureAt, seed, outputKey, commitment, classId)
  gateValues: selector('gateValues(bytes32)'), // the gate: the lock's statement S
  v2: selector('v2()'), // V2DepositRouter: the Starfish V2 it deposits into
  pending: selector('pending(bytes32)'), // TacitBlocksV2: (refund, madeAt, forced) of a pending deposit, by its key
  decimals: selector('decimals()'), // an ERC-20
});
export const TOPIC = Object.freeze({
  Shielded: topicOf('Shielded(uint256,address,uint256,uint256,uint64,uint256,bytes)'),
  Transacted: topicOf('Transacted(uint256,uint256,uint256,uint256,uint256,uint256,bytes,bytes)'),
  Exited: topicOf('Exited(uint256,address,uint64,address,uint64,address,bytes)'),
  AssetListed: topicOf('AssetListed(uint256,address,uint256)'),
});

/** The Transaction tuple (ShieldedPoolV2.Transaction) as ABI hex, without a selector or the leading offset. */
export function encodeTx(t) {
  const dyn = [t.proof, t.memo0, t.memo1, t.exitData].map(tail);
  const HEAD = 15 * 32;
  const off = [HEAD];
  for (let i = 1; i < dyn.length; i++) off.push(off[i - 1] + dyn[i - 1].length / 2);
  return word(off[0]) + word(t.root) + word(t.asset) + word(t.nf[0]) + word(t.nf[1]) + word(t.out[0]) + word(t.out[1])
    + addr(t.recipient) + word(t.exit) + addr(t.relayer) + word(t.fee) + addr(t.caller)
    + word(off[1]) + word(off[2]) + word(off[3]) + dyn.join('');
}
/** Calldata for a function taking one Transaction (`transact`, a router's `run`, the escrow's `lock`, the adapters' `redeem` and `redeemToBitcoin`, the gate's `crossOut`). */
export const txCall = (fn, t) => '0x' + SEL[fn] + word(32) + encodeTx(t);
export const shieldCall = (asset, units, inner, memo = new Uint8Array()) =>
  '0x' + SEL.shield + word(asset) + word(units) + word(inner) + word(128) + tail(memo);

/**
 * The function and Transaction of a call that takes one (`txCall`'s output): { fn, tx }, fn the SEL name, or null for any other call or a
 * malformed one (a relayer reads what it is asked to send with this; it accepts only the canonical layout `txCall` writes).
 */
export function decodeTxCall(data) {
  const h = strip(data);
  if (!/^[0-9a-f]*$/.test(h) || h.length % 64 !== 8 || h.length < 8 + 64 * 16) return null;
  const fn = ['transact', 'run', 'lock', 'redeem', 'redeemToBitcoin', 'crossOut'].find((k) => SEL[k] === h.slice(0, 8));
  if (!fn || BigInt('0x' + h.slice(8, 72)) !== 32n) return null;
  const b = h.slice(72), w = (i) => BigInt('0x' + b.slice(64 * i, 64 * i + 64));
  const a = (i) => { const v = w(i); if (v >> 160n) throw new Error('abi: not an address'); return '0x' + v.toString(16).padStart(40, '0'); };
  const u64 = (i) => { const v = w(i); if (v >> 64n) throw new Error('abi: not a uint64'); return v; };
  const bytes = (i, prev) => {
    const o = w(i);
    if (o !== prev || o % 32n) throw new Error('abi: not the canonical layout');
    const n = BigInt('0x' + b.slice(Number(o) * 2, Number(o) * 2 + 64));
    if (n > 131_072n) throw new Error('abi: bytes too long'); // a fast proof is up to 124,477 bytes; a transaction at most 128 KiB
    const end = Number(o) * 2 + 64 + Number(n) * 2;
    if (end > b.length) throw new Error('abi: bytes run past the end');
    return { v: hexToBytes(b.slice(Number(o) * 2 + 64, end)), next: o + 32n + ((n + 31n) / 32n) * 32n };
  };
  try {
    const p = bytes(0, 480n), m0 = bytes(12, p.next), m1 = bytes(13, m0.next), x = bytes(14, m1.next);
    if (BigInt(b.length / 2) !== x.next) return null;
    return {
      fn,
      tx: { proof: p.v, root: w(1), asset: w(2), nf: [w(3), w(4)], out: [w(5), w(6)], recipient: a(7), exit: u64(8), relayer: a(9), fee: u64(10), caller: a(11), memo0: m0.v, memo1: m1.v, exitData: x.v },
    };
  } catch { return null; }
}

// ── exitData kinds ──
export const exitData = Object.freeze({
  none: () => new Uint8Array(),
  /** V2_DEPOSIT (3): abi.encode(uint8(3), bytes32 v2Asset, uint256 shareCount, uint256 amount, bytes32 body, address refund). */
  v2Deposit: ({ v2Asset, shareCount, amount, body, refund }) => hexToBytes(word(3) + word(v2Asset) + word(shareCount) + word(amount) + word(body) + addr(refund)),
  /** ESCROW_LOCK (4): abi.encode(uint8(4), Terms); Terms is all static, so 12 words (adaptor point and hashlock: exactly one is set; the other is zero). */
  escrowLock: (x) => hexToBytes(word(4) + escrowTerms(x)),
  /** TaxisV2Adapter.redeemToBitcoin: abi.encode(uint256 nftId, bytes32 K, uint64 expiry, bytes32 rx, bytes32 s): the lock that is redeemed, the key the gate
   *  records for it (once, for good), and when the call expires. What K, rx and s are depends on the gate, and a wrong K on a kind 2 gate leaves the lock
   *  unopenable: K is there the hash of the redeemer's secret, never a Bitcoin key (exits.js taxisRedeemExit builds and checks it; this only encodes).
   *  A kind 2 gate reads no rx and s (the wallet writes zero for both). A kind 1 gate takes a BIP-340 key as K and its signature (rx, s) over
   *  TaxisGate.ownerMessage, which it checks. */
  taxisRedeem: ({ nftId, K, expiry, rx, s }) => hexToBytes(word(nftId) + word(K) + word(expiry) + word(rx) + word(s)),
  /** BridgeGate.crossOut: abi.encode(bytes32 destCommitment). The destination is not a Bitcoin key or address: it is the leaf of the note the mint makes
   *  (btc-envelopes.js crossoutDest builds it; wallet.js crossOut checks it against the gate). This only encodes it (non-zero). */
  crossOut: (dest) => {
    if (BigInt(dest) === 0n) throw new Error('abi: a cross-out destination commitment is non-zero');
    return hexToBytes(word(dest));
  },
});
// ── reading a router's exit data back, at the offsets its abi.decode reads ──
const wordAt = (h, byte) => (byte >= 0 && 2 * (byte + 32) <= h.length ? BigInt('0x' + h.slice(2 * byte, 2 * byte + 64)) : null);
/** SwapShieldRouter's exitData, abi.encode(uint8(1), Swap(venue, venueCall, assetOut, minOut, deadline, innerOut, memoOut)), or null when it is not that. */
export function decodeSwapShield(b) {
  const h = bytesToHex(b), s = wordAt(h, 32);
  if (wordAt(h, 0) !== 1n || s === null || s > BigInt(b.length)) return null;
  const [assetOut, minOut, deadline, innerOut, memoAt] = [2, 3, 4, 5, 6].map((i) => wordAt(h, Number(s) + 32 * i));
  if ([assetOut, minOut, deadline, innerOut, memoAt].includes(null) || memoAt > BigInt(b.length)) return null;
  const at = Number(s + memoAt), len = wordAt(h, at);
  if (len === null || len > BigInt(b.length) || at + 32 + Number(len) > b.length) return null;
  return { assetOut, minOut, deadline, innerOut, memoOut: b.slice(at + 32, at + 32 + Number(len)) };
}
/** V2DepositRouter's exitData, abi.encode(uint8(3), bytes32 v2Asset, uint256 shareCount, uint256 amount, bytes32 body, address refund), or null. */
export function decodeV2Deposit(b) {
  const h = bytesToHex(b);
  if (b.length !== 192 || wordAt(h, 0) !== 3n) return null;
  const [v2Asset, shareCount, amount, body, refund] = [1, 2, 3, 4, 5].map((i) => wordAt(h, 32 * i));
  return { v2Asset, shareCount, amount, body, refund };
}

/** adaptorX / adaptorOdd: the x coordinate and the y parity (0 or 1) of the adaptor point T; both zero for a hash lock. */
export const escrowTerms = ({ asset, units, adaptorX = 0n, adaptorOdd = 0, hashlock = 0n, deadline, claimInner, claimMemoHash, claimFallback, refundInner, refundMemoHash, refundFallback }) =>
  word(asset) + word(units) + word(adaptorX) + word(adaptorOdd) + word(hashlock) + word(deadline) + word(claimInner) + word(claimMemoHash) + addr(claimFallback)
  + word(refundInner) + word(refundMemoHash) + addr(refundFallback);

// ── events ──
const at = (h, i) => BigInt('0x' + h.slice(64 * i, 64 * i + 64));
const bytesAt = (h, i) => { const o = Number(at(h, i)) * 2; const n = Number(BigInt('0x' + h.slice(o, o + 64))) * 2; return hexToBytes(h.slice(o + 64, o + 64 + n)); };

/** A pool log as { kind, ... } with bigints and memo bytes, or null for any other log. */
export function decodeLog(log) {
  const t0 = String(log.topics?.[0] ?? '').toLowerCase(), h = strip(log.data);
  const pos = { block: BigInt(log.blockNumber), logIndex: BigInt(log.logIndex), tx: log.transactionHash };
  if (t0 === TOPIC.Shielded) {
    return { kind: 'Shielded', ...pos, asset: BigInt(log.topics[1]), from: '0x' + strip(log.topics[2]).slice(24), leaf: at(h, 0), index: at(h, 1), units: at(h, 2), inner: at(h, 3), memo: bytesAt(h, 4) };
  }
  if (t0 === TOPIC.Transacted) {
    return { kind: 'Transacted', ...pos, asset: BigInt(log.topics[1]), nf: [at(h, 0), at(h, 1)], out: [at(h, 2), at(h, 3)], index: at(h, 4), memos: [bytesAt(h, 5), bytesAt(h, 6)] };
  }
  return null;
}
