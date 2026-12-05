// The Bitcoin leg of the key-share swap: the five transactions of DESIGN-btc-pool-native-peg.md §1.2,
// built but never sent. Every one is a key-path spend of the MuSig2 aggregate K = KeyAgg(K_N, K_B),
// so nothing on chain says "Tacit": the lock and the redeem are ordinary single-key P2TR spends.
//
//   lock    B's coins            -> P2TR(K), the price            (B broadcasts)
//   redeem  lock                 -> N                             pre-signed under X_N, so completing it publishes x_N
//   cancel  lock                 -> P2TR(K)      nSequence = t1    (either party, after t1)
//   refund  cancel               -> B                             pre-signed under X_B, so completing it publishes x_B
//   punish  cancel               -> N            nSequence = t2    (N, if B cancels and never refunds)
//
// redeem and cancel spend the SAME output, so exactly one of x_N or x_B is ever published, which is what
// makes the trade atomic: N takes the BTC and B learns x_N, or B refunds and N learns x_B.
//
// KEY-PATH ONLY, AND STILL TWEAKED. There is no script tree here, but the output key is still the BIP-341
// tweak of K with an EMPTY merkle root. An untweaked aggregate key as a P2TR output is the one shape BIP-341
// warns against: with a tweak, no party can later claim a hidden script path, because the tweak is a
// commitment to "no tree". musig2's keyAgg takes that tweak, so partial signatures already carry it.
//
// RELATIVE TIMELOCKS ARE BIP-68, SO THE VERSION MUST BE 2. nSequence carries t1 and t2 as block counts
// (bit 22 clear = blocks, bit 31 clear = enabled). A version-1 transaction ignores nSequence entirely, which
// would make `cancel` spendable the moment `lock` confirms and hand B a free cancel: VERSION is fixed at 2
// here and the encoder refuses a count that does not fit the 16-bit field.
//
// FEES: EVERY PRE-SIGNED TRANSACTION CARRIES AN ANCHOR. A pre-signature cannot be re-made at a higher fee
// without the other party, and §1.2's liveness duties require redeem to confirm before t1 and refund before
// t2. Each pre-signed transaction therefore carries a P2A anchor output (OP_1 <0x4e73>) that anyone can
// spend, so either party raises the fee by child-pays-for-parent without touching the signature.
//
// Pure: no network, no storage, no key material. The wallet's primitives come in as `prims`
// (dapp/bitcoin-taproot-wallet.js) and the shares as x-only/compressed bytes.

import * as musig from './musig2.js';
import { sharePoint } from './kss.js';

export const VERSION = 2;
export const SEQ_FINAL = 0xffffffff;
/** BIP-125 replaceability is off on the pre-signed spends: they are fee-bumped by their anchor, not replaced. */
export const SEQ_NO_LOCK = 0xfffffffe;
/** P2A: OP_1 <0x4e73>. Anyone may spend it, so either party can child-pay-for-parent. */
export const ANCHOR_SCRIPT = Uint8Array.of(0x51, 0x02, 0x4e, 0x73);
export const ANCHOR_VALUE = 240;

const asBytes = (b) => (b instanceof Uint8Array ? b : Uint8Array.from(b));

/**
 * BIP-68 relative lock in blocks. Bit 31 clear enables it, bit 22 clear selects blocks, the low 16 bits
 * hold the count. 0 is refused: it would make the spend valid in the same block as its parent.
 */
export function seqBlocks(n) {
  if (!Number.isInteger(n) || n < 1 || n > 0xffff) throw new Error('kss-tx: a relative lock is 1..65535 blocks');
  return n;
}

/**
 * The swap's Bitcoin key: K = KeyAgg(K_N, K_B) tweaked for a bare key-path output.
 * `keys` goes straight into musig2.session, so every partial signature commits to the tweak.
 */
export function swapKey({ KN, KB }) {
  const pks = [asBytes(KN), asBytes(KB)];
  for (const p of pks) { if (p.length !== 33) throw new Error('kss-tx: a Bitcoin key is 33 compressed bytes'); }
  const plain = musig.keyAgg(pks);
  const tweak = musig.tapTweak(plain.xonly, new Uint8Array(0));   // empty merkle root: no script path exists
  const keys = musig.keyAgg(pks, [tweak]);
  return { keys, internalXonly: plain.xonly, xonly: keys.xonly, script: p2tr(keys.xonly) };
}

export const p2tr = (xonly) => {
  const b = asBytes(xonly);
  if (b.length !== 32) throw new Error('kss-tx: a taproot output key is 32 bytes');
  return Uint8Array.of(0x51, 0x20, ...b);
};

const out = (value, script) => {
  if (!Number.isInteger(value) || value < 0) throw new Error('kss-tx: an output value is a whole number of sats');
  return { value, script: asBytes(script) };
};
const anchor = () => out(ANCHOR_VALUE, ANCHOR_SCRIPT);

/**
 * `lock`: B pays the price to P2TR(K). Its inputs are B's own, signed by B alone in its own wallet, so
 * this builder only shapes the output side. `change` is left out when it is below the wallet's dust floor.
 */
export function lockTx({ inputs, price, swap, changeScript = null, change = 0, locktime = 0 }) {
  if (!Array.isArray(inputs) || !inputs.length) throw new Error('kss-tx: the lock needs inputs');
  if (!Number.isInteger(price) || price <= 0) throw new Error('kss-tx: the price is a positive number of sats');
  const outputs = [out(price, swap.script)];
  if (changeScript && change > 0) outputs.push(out(change, changeScript));
  return {
    version: VERSION, locktime,
    inputs: inputs.map((i) => ({ txid: i.txid, vout: i.vout, sequence: i.sequence ?? SEQ_NO_LOCK, witness: [] })),
    outputs,
  };
}

/** The lock's prevout, as every later sighash needs it. */
export const lockPrevout = (swap, price) => ({ value: price, script: swap.script });

/**
 * `redeem`: N takes the BTC. Pre-signed by B under the adaptor point X_N, so when N completes and
 * broadcasts it, x_N becomes public and B can sweep the joint note.
 */
export function redeemTx({ lockTxid, price, payToScript, fee, locktime = 0 }) {
  const value = price - fee - ANCHOR_VALUE;
  if (value <= 0) throw new Error('kss-tx: the fee and anchor leave nothing to redeem');
  return {
    version: VERSION, locktime,
    inputs: [{ txid: lockTxid, vout: 0, sequence: SEQ_NO_LOCK, witness: [] }],
    outputs: [out(value, payToScript), anchor()],
  };
}

/**
 * `cancel`: spends the lock back to the same joint key after t1 blocks. It exists so that neither party
 * can be left waiting for ever, and it is what makes `redeem` a race N must win before t1 (see §1.2's
 * deadline t_r = t1 − Δ).
 */
export function cancelTx({ lockTxid, price, swap, t1, fee, locktime = 0 }) {
  const value = price - fee - ANCHOR_VALUE;
  if (value <= 0) throw new Error('kss-tx: the fee and anchor leave nothing to cancel');
  return {
    version: VERSION, locktime,
    inputs: [{ txid: lockTxid, vout: 0, sequence: seqBlocks(t1), witness: [] }],
    outputs: [out(value, swap.script), anchor()],
  };
}

/** `refund`: B takes its money back from `cancel`. Pre-signed under X_B, so it publishes x_B. */
export function refundTx({ cancelTxid, value, payToScript, fee, locktime = 0 }) {
  const v = value - fee - ANCHOR_VALUE;
  if (v <= 0) throw new Error('kss-tx: the fee and anchor leave nothing to refund');
  return {
    version: VERSION, locktime,
    inputs: [{ txid: cancelTxid, vout: 0, sequence: SEQ_NO_LOCK, witness: [] }],
    outputs: [out(v, payToScript), anchor()],
  };
}

/**
 * `punish`: if B cancels and then never refunds, N takes the BTC after t2 and keeps the joint note too —
 * in effect N has sold it. t2 must be longer than B's window to refund, which the caller checks.
 */
export function punishTx({ cancelTxid, value, payToScript, t2, fee, locktime = 0 }) {
  const v = value - fee;
  if (v <= 0) throw new Error('kss-tx: the fee leaves nothing to take');
  return {
    version: VERSION, locktime,
    inputs: [{ txid: cancelTxid, vout: 0, sequence: seqBlocks(t2), witness: [] }],
    outputs: [out(v, payToScript)],
  };
}

/**
 * The whole graph from one description, with the txids wired through. `prims` supplies `txid`.
 * `t2 > t1` is required: punish must not become spendable before B has had its window to refund.
 */
export function buildGraph({ prims, swap, lockInputs, price, t1, t2, fees, payN, payB, changeScript = null, change = 0 }) {
  if (!(t2 > t1)) throw new Error('kss-tx: t2 must be longer than t1, or B has no window to refund');
  const lock = lockTx({ inputs: lockInputs, price, swap, changeScript, change });
  const lockId = prims.txid(lock);
  const redeem = redeemTx({ lockTxid: lockId, price, payToScript: payN, fee: fees.redeem });
  const cancel = cancelTx({ lockTxid: lockId, price, swap, t1, fee: fees.cancel });
  const cancelId = prims.txid(cancel);
  const cancelValue = cancel.outputs[0].value;
  const refund = refundTx({ cancelTxid: cancelId, value: cancelValue, payToScript: payB, fee: fees.refund });
  const punish = punishTx({ cancelTxid: cancelId, value: cancelValue, payToScript: payN, t2, fee: fees.punish });
  return {
    lock, redeem, cancel, refund, punish, lockId, cancelId,
    prevouts: {
      redeem: [lockPrevout(swap, price)],
      cancel: [lockPrevout(swap, price)],
      refund: [{ value: cancelValue, script: swap.script }],
      punish: [{ value: cancelValue, script: swap.script }],
    },
  };
}

/** The BIP-341 key-path sighash of one transaction of the graph. SIGHASH_DEFAULT throughout. */
export function sighash({ prims, graph, which }) {
  const tx = graph[which], prevouts = graph.prevouts[which];
  if (!tx || !prevouts) throw new Error(`kss-tx: ${which} is not a pre-signed transaction of the graph`);
  return prims.tapSighashKeyPath(tx, 0, prevouts, 0x00);
}

/** The finished transaction, witness filled in with a 64-byte BIP-340 signature. */
export function withSignature(tx, sig64) {
  const s = asBytes(sig64);
  if (s.length !== 64) throw new Error('kss-tx: a SIGHASH_DEFAULT witness is one 64-byte signature');
  return { ...tx, inputs: tx.inputs.map((i, n) => (n === 0 ? { ...i, witness: [s] } : i)) };
}

/**
 * The adaptor point each pre-signature is encrypted under: `redeem` under N's pool share, `refund` under
 * B's, so whichever side completes publishes its own share and the other side can sweep the joint note.
 */
export function adaptorFor({ which, XN, XB }) {
  if (which === 'redeem') return sharePoint(XN);
  if (which === 'refund') return sharePoint(XB);
  throw new Error('kss-tx: only redeem and refund carry adaptor pre-signatures');
}
