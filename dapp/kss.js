// Key-share swap: the POOL side of a trustless pool-note ↔ BTC trade, with nobody holding the other
// side's value at any point (DESIGN-btc-pool-native-peg.md §1.2). No new opcode and no change to the
// pool relation: a note is simply paid to the SUM of two parties' key shares, and Bitcoin carries every
// timelock. The Bitcoin leg is BIP-327 MuSig2 with an adaptor point (dapp/musig2.js), where the adaptor
// point IS a pool key share, so completing a Bitcoin signature publishes that share. Both legs live on
// secp256k1, so no cross-group proof is needed.
//
// What lives here is only the part the pool needs and that musig2.js does not already give:
//   - a party's key share and the proof that it knows it,
//   - the joint spend key a note is paid to,
//   - the joint secret, which is where BIP-340's even-y rule bites.
//
// THE PARITY RULE. A note's `spend_key` is x-only, so the relation checks a BIP-340 signature under
// lift_x(x(X_N + X_B)). When X_N + X_B has odd y, the canonical secret for it is n − (x_N + x_B). The
// adaptor publishes a party's RAW share (musig2's `extract` returns t with t·G = T, and here T = X_N),
// so a sweep must add the raw shares FIRST and negate the sum once. Negating either share on its own
// gives a key that signs for nothing.
//   Scope, measured rather than assumed: `signSchnorr` (dapp/bulletproofs.js) and musig2's
//   `partialSign` both normalise the parity of whatever scalar they are handed, so through THOSE the
//   raw sum works too and the negation changes nothing. jointSecret still returns the canonical form,
//   because code that uses the scalar directly — adaptor arithmetic, any d·G compared against the
//   agreed key — is wrong without it, and `sum` is returned beside it for the additive uses.
//
// THE ROGUE-SHARE RULE. Each party proves knowledge of its share against a message naming BOTH pool
// shares and BOTH Bitcoin keys. Without that proof N could publish X_N = X' − X_B and hold the joint
// key alone, and a proof bound to fewer keys could be replayed from another pairing.

import { G, ZERO, SECP_N, modN, bigintToBytes32, bytes32ToBigint, signSchnorr, verifySchnorr } from './bulletproofs.js';
import { secp, sha256, concatBytes } from './vendor/tacit-deps.min.js';

const Pt = secp.ProjectivePoint;
const te = new TextEncoder();
const xbytes = (P) => P.toRawBytes(true).slice(1);
const isEvenY = (P) => P.toRawBytes(true)[0] === 0x02;
const cbytes = (P) => P.toRawBytes(true);
const asBytes = (b) => (b instanceof Uint8Array ? b : Uint8Array.from(b));

export const POK_TAG = 'tacit-kss-pok-v1';

/** A party's pool key share. `rand` is 32 bytes; a share of 0 or ≥ n is refused rather than reduced. */
export function shareKeypair(rand) {
  const b = asBytes(rand);
  if (b.length !== 32) throw new Error('kss: a share seed is 32 bytes');
  const x = bytes32ToBigint(b);
  if (x === 0n || x >= SECP_N) throw new Error('kss: that seed is not a scalar, draw another');
  const X = G.multiply(x);
  return { x, X, pub: cbytes(X), xonly: xbytes(X) };
}

/** The point behind a 33-byte compressed share, refusing infinity and anything off the curve. */
export function sharePoint(pub) {
  const b = asBytes(pub);
  if (b.length !== 33) throw new Error('kss: a share is 33 compressed bytes');
  const P = Pt.fromHex(b);           // throws if it is not on the curve
  P.assertValidity();
  if (P.equals(ZERO)) throw new Error('kss: a share cannot be the point at infinity');
  return P;
}

/**
 * The message each party signs to prove it knows its share: SHA-256(tag ‖ X_N ‖ X_B ‖ K_N ‖ K_B).
 * Naming all four keys stops a rogue share and stops a proof being carried over from another pairing.
 * Order is fixed by role, never by who spoke first, so both sides compute the same bytes.
 */
export function pokMessage({ XN, XB, KN, KB }) {
  const parts = [XN, XB, KN, KB].map((p) => {
    const b = asBytes(p);
    if (b.length !== 33) throw new Error('kss: every key in the proof message is 33 compressed bytes');
    return b;
  });
  return sha256(concatBytes(te.encode(POK_TAG), ...parts));
}

/** BIP-340 proof that this party knows the share behind X. Signed with the share itself. */
export function provePok(x, msg32) {
  const d = typeof x === 'bigint' ? x : bytes32ToBigint(asBytes(x));
  if (d === 0n || d >= SECP_N) throw new Error('kss: that share is not a scalar');
  return signSchnorr(asBytes(msg32), bigintToBytes32(d));
}

/** Checks a party's proof against its 33-byte share. */
export function verifyPok(pub, msg32, sig64) {
  try { return verifySchnorr(asBytes(sig64), asBytes(msg32), xbytes(sharePoint(pub))); } catch { return false; }
}

/**
 * The joint key a note is paid to: `spend_key = x(X_N + X_B)`. `odd` says the sum has odd y, which is
 * what jointSecret has to undo. The sum is refused when it is the point at infinity (X_B = −X_N).
 */
export function jointKey(XN, XB) {
  const A = sharePoint(XN), B = sharePoint(XB);
  if (A.equals(B)) throw new Error('kss: the two shares are the same key');
  const Q = A.add(B);
  if (Q.equals(ZERO)) throw new Error('kss: the shares cancel, there would be no joint key');
  return { Q, xonly: xbytes(Q), odd: !isEvenY(Q) };
}

/**
 * The secret that signs for `jointKey(X_N, X_B).xonly`, from both RAW shares — the form musig2's
 * `extract` hands back. Add first, negate once: see THE PARITY RULE above.
 */
export function jointSecret({ xN, xB, XN, XB }) {
  const a = typeof xN === 'bigint' ? xN : bytes32ToBigint(asBytes(xN));
  const b = typeof xB === 'bigint' ? xB : bytes32ToBigint(asBytes(xB));
  if (a === 0n || a >= SECP_N || b === 0n || b >= SECP_N) throw new Error('kss: a share is not a scalar');
  const A = G.multiply(a), B = G.multiply(b);
  if (XN && !cbytes(A).every((v, i) => v === asBytes(XN)[i])) throw new Error('kss: xN does not open XN');
  if (XB && !cbytes(B).every((v, i) => v === asBytes(XB)[i])) throw new Error('kss: xB does not open XB');
  const { Q, xonly, odd } = jointKey(cbytes(A), cbytes(B));
  const sum = modN(a + b);
  if (sum === 0n) throw new Error('kss: the shares cancel');
  return { d: odd ? modN(SECP_N - sum) : sum, sum, odd, Q, xonly };
}

/**
 * Everything a party checks before it puts value in: both proofs hold, the shares are distinct and do
 * not cancel, and the joint key is the one agreed. Returns the joint key so a caller cannot forget to
 * compare it. `expectXonly`, when given, is the `spend_key` the two sides agreed on.
 */
export function checkShares({ XN, XB, KN, KB, pokN, pokB, expectXonly = null }) {
  const msg = pokMessage({ XN, XB, KN, KB });
  if (!verifyPok(XN, msg, pokN)) throw new Error('kss: N has not proved its share');
  if (!verifyPok(XB, msg, pokB)) throw new Error('kss: B has not proved its share');
  const joint = jointKey(XN, XB);
  if (expectXonly) {
    const want = asBytes(expectXonly);
    if (want.length !== 32 || !joint.xonly.every((v, i) => v === want[i])) throw new Error('kss: the joint key is not the one agreed');
  }
  return { ...joint, pokMsg: msg };
}
