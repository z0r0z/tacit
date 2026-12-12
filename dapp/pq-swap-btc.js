// The Bitcoin leg of the hash-lock swap on the hash-only pool generation (contracts/sp1/confidential/
// DESIGN-btc-pool-pq.md §6). Built, never sent. One taproot output, two script leaves, no key path:
//
//   lock    B's coins -> P2TR(NUMS, {redeem, refund})                       (B broadcasts)
//   redeem  lock -> N        leaf: SIZE 32 EQUALVERIFY SHA256 <h_N> EQUALVERIFY <K_B> CHECKSIGVERIFY <K_N> CHECKSIG
//                            N takes the BTC; its witness carries x_N, so taking it PUBLISHES x_N.
//                            B's signature is in the leaf so B signs only AFTER it has checked the joint note:
//                            N funds the note once the lock is deep, so without it B could not gate the redeem.
//   refund  lock -> B        leaf: <t1> CSV DROP SIZE 32 EQUALVERIFY SHA256 <h_B> EQUALVERIFY <K_B> CHECKSIG
//                            B takes it back after t1 blocks; its witness carries x_B
//
// The pool's joint note (btc-pool-pq authority kind 2) opens by B's key with x_N, or by N's key with x_B, so
// exactly one of x_N / x_B reaching the chain decides who can spend it: N redeems and B sweeps the note, or B
// refunds and N recovers it. The same output feeds both leaves, so only one of them can ever confirm.
//
// NO NONCES, NO ADAPTORS, NO CANCEL/PUNISH. A hash-lock needs none of the machinery the MuSig2 swap has
// (dapp/kss-tx.js). B's one signature on the finished redeem transaction is an ordinary BIP-340 signature, given
// when B has accepted the joint note; the refund leaf needs only B's key and x_B. What remains of the old design is the redeem deadline: N's redeem must confirm
// before t1, and N stops broadcasting at t_r = t1 - delta (dapp/pq-swap-session.js), because a redeem that
// loses the race to the refund has published x_N for nothing.
//
// NUMS INTERNAL KEY. The output has no key path: the internal key is BIP-341's provably unspendable point, so
// the two leaves are the only way in.
//
// VERSION 2 AND THE BIP-68 SEQUENCE. `refund` carries nSequence = t1 and the leaf's CSV, which together need a
// version-2 transaction. The encoder refuses a count outside 1..65535 blocks.
//
// FEES. Both spends carry a P2A anchor, so either party raises the fee by child-pays-for-parent.
//
// Pure: no network, no storage, no key material. The wallet's primitives come in as `prims`.

import { sha256, concatBytes } from './vendor/tacit-deps.min.js';

export const VERSION = 2;
export const SEQ_NO_LOCK = 0xfffffffe;
export const ANCHOR_SCRIPT = Uint8Array.of(0x51, 0x02, 0x4e, 0x73);
export const ANCHOR_VALUE = 240;

const OP = Object.freeze({
  SIZE: 0x82, EQUALVERIFY: 0x88, SHA256: 0xa8, CHECKSIG: 0xac, CHECKSIGVERIFY: 0xad, CSV: 0xb2, DROP: 0x75,
});
const asBytes = (b) => (b instanceof Uint8Array ? b : Uint8Array.from(b));
const fault = (m) => { throw new Error(`pq-swap-btc: ${m}`); };
const push = (b) => { if (b.length > 75) fault('a push over 75 bytes'); return concatBytes(Uint8Array.of(b.length), b); };

/** BIP-68 relative lock in blocks: 1..65535. */
export function seqBlocks(n) {
  if (!Number.isInteger(n) || n < 1 || n > 0xffff) fault('a relative lock is 1..65535 blocks');
  return n;
}

/** The minimal script-number push of a positive integer (CScriptNum), as Bitcoin Script reads t1. */
export function scriptNum(n) {
  if (!Number.isInteger(n) || n < 1) fault('a script number here is a positive integer');
  if (n <= 16) return Uint8Array.of(0x50 + n);
  const bytes = [];
  let v = n;
  while (v > 0) { bytes.push(v & 0xff); v = Math.floor(v / 256); }
  if (bytes[bytes.length - 1] & 0x80) bytes.push(0);
  return push(Uint8Array.from(bytes));
}

const x32 = (b, what) => { const v = asBytes(b); if (v.length !== 32) fault(`${what} must be 32 bytes`); return v; };

/** SIZE 32 EQUALVERIFY SHA256 <lock> EQUALVERIFY: the preimage is exactly 32 bytes and hashes to `lock`. */
const lockCheck = (lock) => concatBytes(
  Uint8Array.of(OP.SIZE), push(Uint8Array.of(0x20)), Uint8Array.of(OP.EQUALVERIFY),
  Uint8Array.of(OP.SHA256), push(x32(lock, 'a hash-lock')), Uint8Array.of(OP.EQUALVERIFY),
);

/** N's leaf: the preimage of h_N, B's signature (its acceptance) and N's signature. */
export const redeemScript = ({ KN, KB, hN }) => concatBytes(
  lockCheck(hN), push(x32(KB, 'K_B')), Uint8Array.of(OP.CHECKSIGVERIFY), push(x32(KN, 'K_N')), Uint8Array.of(OP.CHECKSIG));

/** B's leaf: after t1 blocks, the preimage of h_B and B's signature. */
export const refundScript = ({ KB, hB, t1 }) => concatBytes(
  scriptNum(seqBlocks(t1)), Uint8Array.of(OP.CSV, OP.DROP), lockCheck(hB), push(x32(KB, 'K_B')), Uint8Array.of(OP.CHECKSIG));

/**
 * The swap output: both leaves under the NUMS key. BIP-341: the root is TapBranch of the two leaf hashes in
 * sorted order; each leaf's control block carries the OTHER leaf's hash.
 */
export function swapOutput({ prims, KN, KB, hN, hB, t1 }) {
  const redeem = redeemScript({ KN, KB, hN }), refund = refundScript({ KB, hB, t1 });
  const lr = prims.tapLeafHash(redeem), lf = prims.tapLeafHash(refund);
  const [a, b] = cmp(lr, lf) <= 0 ? [lr, lf] : [lf, lr];
  const root = taggedHash('TapBranch', a, b);
  const { Q_xonly, parity } = prims.tweakedOutputKey(prims.TAP_NUMS, root);
  const control = (sibling) => concatBytes(prims.controlBlock(prims.TAP_NUMS, parity), sibling);
  return {
    script: prims.p2trScript(Q_xonly), xonly: Q_xonly, parity, root,
    leaves: {
      redeem: { script: redeem, hash: lr, control: control(lf) },
      refund: { script: refund, hash: lf, control: control(lr) },
    },
  };
}

const cmp = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };

function taggedHash(tag, ...msgs) {
  const t = sha256(new TextEncoder().encode(tag));
  return sha256(concatBytes(t, t, ...msgs));
}

const out = (value, script) => {
  if (!Number.isInteger(value) || value < 0) fault('an output value is a whole number of sats');
  return { value, script: asBytes(script) };
};
const anchor = () => out(ANCHOR_VALUE, ANCHOR_SCRIPT);

/** `lock`: B pays the price to the swap output. Its inputs are B's own, signed in B's own wallet. */
export function lockTx({ inputs, price, swap, changeScript = null, change = 0, locktime = 0 }) {
  if (!Array.isArray(inputs) || !inputs.length) fault('the lock needs inputs');
  if (!Number.isInteger(price) || price <= 0) fault('the price is a positive number of sats');
  const outputs = [out(price, swap.script)];
  if (changeScript && change > 0) outputs.push(out(change, changeScript));
  return {
    version: VERSION, locktime,
    inputs: inputs.map((i) => ({ txid: i.txid, vout: i.vout, sequence: i.sequence ?? SEQ_NO_LOCK, witness: [] })),
    outputs,
  };
}

export const lockPrevout = (swap, price) => ({ value: price, script: swap.script });

/** `redeem`: N takes the price. No relative lock: N may broadcast the moment the lock is deep enough. */
export function redeemTx({ lockTxid, price, payToScript, fee, locktime = 0 }) {
  const value = price - fee - ANCHOR_VALUE;
  if (value <= 0) fault('the fee and anchor leave nothing to redeem');
  return {
    version: VERSION, locktime,
    inputs: [{ txid: lockTxid, vout: 0, sequence: SEQ_NO_LOCK, witness: [] }],
    outputs: [out(value, payToScript), anchor()],
  };
}

/** `refund`: B takes the price back. nSequence = t1 makes it invalid until the lock is t1 blocks deep. */
export function refundTx({ lockTxid, price, payToScript, t1, fee, locktime = 0 }) {
  const value = price - fee - ANCHOR_VALUE;
  if (value <= 0) fault('the fee and anchor leave nothing to refund');
  return {
    version: VERSION, locktime,
    inputs: [{ txid: lockTxid, vout: 0, sequence: seqBlocks(t1), witness: [] }],
    outputs: [out(value, payToScript), anchor()],
  };
}

/** The whole graph from one description, txids wired through. N's deadline must leave room before t1. */
export function buildGraph({ prims, KN, KB, hN, hB, lockInputs, price, t1, fees, payN, payB, changeScript = null, change = 0 }) {
  const swap = swapOutput({ prims, KN, KB, hN, hB, t1 });
  const lock = lockTx({ inputs: lockInputs, price, swap, changeScript, change });
  const lockId = prims.txid(lock);
  const redeem = redeemTx({ lockTxid: lockId, price, payToScript: payN, fee: fees.redeem });
  const refund = refundTx({ lockTxid: lockId, price, payToScript: payB, t1, fee: fees.refund });
  return { swap, lock, redeem, refund, lockId, prevouts: { redeem: [lockPrevout(swap, price)], refund: [lockPrevout(swap, price)] } };
}

/** The BIP-341 script-path sighash of `which` ('redeem' | 'refund'), SIGHASH_DEFAULT. */
export function sighash({ prims, graph, which }) {
  const leaf = graph.swap.leaves[which];
  if (!leaf || !graph[which]) fault(`${which} is not a spend of the swap output`);
  return prims.tapSighash(graph[which], 0, graph.prevouts[which], leaf.hash, 0x00);
}

/**
 * The finished spend. Witness, bottom to top, then the script and control block: refund is [sigB, x_B];
 * redeem is [sigN, sigB, x_N]. The script reads the preimage first, so it is on top.
 */
export function withWitness({ graph, which, sigs, preimage }) {
  const sig = (k) => { const s = asBytes(sigs?.[k] ?? fault(`the ${k} signature`)); if (s.length !== 64) fault('a SIGHASH_DEFAULT witness carries 64-byte signatures'); return s; };
  const leaf = graph.swap.leaves[which];
  if (!leaf) fault(`${which} is not a spend of the swap output`);
  const items = which === 'redeem' ? [sig('N'), sig('B')] : [sig('B')];
  const tx = graph[which];
  return { ...tx, inputs: tx.inputs.map((i, n) => (n === 0 ? { ...i, witness: [...items, x32(preimage, 'the preimage'), leaf.script, leaf.control] } : i)) };
}

/**
 * What a spend of the swap output published: the preimage in its witness, checked against `lock`, or null.
 * This is how B learns x_N from N's redeem and N learns x_B from B's refund.
 */
export function preimageFrom(tx, lock) {
  const w = tx?.inputs?.[0]?.witness;
  if (!Array.isArray(w) || (w.length !== 4 && w.length !== 5)) return null;
  const x = asBytes(w[w.length - 3]);
  if (x.length !== 32) return null;
  const h = sha256(x), l = asBytes(lock);
  return h.length === l.length && h.every((v, i) => v === l[i]) ? x : null;
}
