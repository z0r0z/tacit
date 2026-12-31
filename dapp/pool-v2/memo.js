// The memo beside every pool v2 output: Starfish V2's 1,152-byte hybrid memo, byte for byte (contracts/starfish/wallet/src/memo.rs
// on origin/starfish-spec; its fixed vectors are checked in tests/pool-v2-wallet.test.mjs). With prf(key, label ‖ x) = HMAC-SHA256(key, label ‖ x):
//
//   memo  = ML-KEM-768 ciphertext (1,088) ‖ ephemeral secp256k1 key, compressed (33) ‖ value ciphertext (8) ‖ tag (16) ‖ pad (7)
//   s     = SHA-256("tacit-v2-shared-secret" ‖ ML-KEM shared secret ‖ ECDH point, compressed ‖ ephemeral key ‖ recipient's scan key ‖ ciphertext)
//   value = BE64(value) ⊕ prf(s, "tacit-v2-memo-value")[0..8]
//   tag   = prf(s, "tacit-v2-memo-tag" ‖ every memo byte but the tag)[0..16]
//
// Randomness is one 32-byte entropy: the ephemeral key is prf64(entropy, "tacit-v2-memo-eph") mod (n − 1) + 1, the encapsulation's m is
// prf(entropy, "tacit-v2-memo-kem"), the pad prf(entropy, "tacit-v2-memo-pad")[0..7].
//
// Only the note's rho differs from V2, by its own label and field: rho = prf64(s, "tacit-pool-v2-rho-at" ‖ chain id (32 bytes) ‖ pool (20
// bytes)) as a 512-bit big-endian number mod r (BLS12-381's scalar field), where V2 takes six KoalaBear elements from "tacit-v2-rho". The
// asset is not in the memo: a Transacted event names it, and the recipient recomputes the leaf with it.
//
// The rho names the pool because nothing else of a note does: the memo opens for its recipient wherever it is posted, and the nullifier is
// h3(NF; nk, leaf, index) with one nk for every pool. With a rho made from s alone, the leaf beside a memo would be the recipient's note in
// any pool it was copied to, at the same index with the same nullifier, and spending the copy would show which spend spent the first. The
// first Sepolia preview's notes were made that way (rho = prf64(s, "tacit-pool-v2-rho")); its entry says so (deployments.js `memoRho`), and
// no other pool reads a note by that rule.
//
// A memo for a note made by `shield` (direct, a box, the adapter, the escrow) does not carry the value: the event shows the units, and one box
// intent may complete several times with the same memo. Its value field is sealed as 0 and ignored when read.
import { secp, sha256, hmac, concatBytes } from '../vendor/tacit-deps.min.js';
import { ml_kem768 } from '../vendor/tacit-pq.min.js';
import { R } from './poseidon2-bls.js';

export const MEMO_LEN = 1152, KEM_CT = 1088, SCAN_LEN = 33, KEM_EK = 1184;
const AT_EPK = KEM_CT, AT_VALUE = AT_EPK + SCAN_LEN, AT_TAG = AT_VALUE + 8, AT_PAD = AT_TAG + 16, PAD = MEMO_LEN - AT_PAD;
const te = new TextEncoder();
const N = secp.CURVE.n;
const G = secp.ProjectivePoint.BASE;

export const prf = (key, label, ...parts) => hmac(sha256, key, concatBytes(te.encode(label), ...parts));
/** prf(key, label ‖ parts ‖ 0) ‖ prf(key, label ‖ parts ‖ 1); with no parts, V2's prf64. */
export const prf64 = (key, label, ...parts) => concatBytes(prf(key, label, ...parts, Uint8Array.of(0)), prf(key, label, ...parts, Uint8Array.of(1)));
export const big = (b) => b.reduce((a, x) => (a << 8n) | BigInt(x), 0n);
/** A secp256k1 scalar from 64 bytes: their value mod (n − 1), plus one (never zero), as V2's `scalar`. */
export const scalar = (wide) => (big(wide) % (N - 1n)) + 1n;
/** A field element of BLS12-381's Fr from 64 bytes (within 2^-257 of uniform). */
export const felt = (wide) => big(wide) % R;

const sharedSecret = (kem, ecdh, epk, scan, ct) => sha256(concatBytes(te.encode('tacit-v2-shared-secret'), kem, ecdh, epk, scan, ct));
const tagOf = (s, memo) => prf(s, 'tacit-v2-memo-tag', memo.subarray(0, AT_TAG), memo.subarray(AT_PAD)).subarray(0, 16);

/**
 * The note's rho from its memo's shared secret, in the pool `at` (keys.js deploymentBytes: chain id ‖ pool, 52 bytes). `at` null is the
 * first preview's rule, which names no pool; a caller says which it means.
 */
export const rhoOf = (s, at) => {
  if (at === null) return felt(prf64(s, 'tacit-pool-v2-rho'));
  if (!(at instanceof Uint8Array) || at.length !== 52) throw new Error("pool-v2: a note's rho is for one pool: its chain id and address");
  return felt(prf64(s, 'tacit-pool-v2-rho-at', at));
};

/**
 * Seals a note of `value` units to `to` ({ scan: 33 bytes, ek: 1,184 bytes }) with the 32-byte `entropy`: { memo, s }.
 * One entropy for two memos would show they came from one sender; a wallet derives a fresh one for every memo it makes.
 */
export function seal(to, value, entropy) {
  if (!(entropy instanceof Uint8Array) || entropy.length !== 32) throw new Error('pool-v2 memo: entropy is 32 bytes');
  const v = BigInt(value);
  if (v < 0n || v >= 1n << 64n) throw new Error('pool-v2 memo: a value is a u64');
  const e = scalar(prf64(entropy, 'tacit-v2-memo-eph'));
  const epk = G.multiply(e).toRawBytes(true);
  const ecdh = secp.ProjectivePoint.fromHex(to.scan).multiply(e).toRawBytes(true);
  const { cipherText: ct, sharedSecret: kss } = ml_kem768.encapsulate(to.ek, prf(entropy, 'tacit-v2-memo-kem'));
  const s = sharedSecret(kss, ecdh, epk, to.scan, ct);
  const pad = prf(s, 'tacit-v2-memo-value');
  const memo = new Uint8Array(MEMO_LEN);
  memo.set(ct, 0);
  memo.set(epk, AT_EPK);
  for (let i = 0; i < 8; i++) memo[AT_VALUE + i] = Number((v >> BigInt(8 * (7 - i))) & 0xffn) ^ pad[i];
  memo.set(prf(entropy, 'tacit-v2-memo-pad').subarray(0, PAD), AT_PAD);
  memo.set(tagOf(s, memo), AT_TAG);
  return { memo, s };
}

/**
 * Opens a memo with a wallet's keys ({ scanPriv: bigint, scan: 33 bytes, decaps(ct) }): { value, s } when it is for them and unchanged,
 * else null. ML-KEM's implicit rejection gives a wrong key a pseudorandom secret, so a memo for someone else and a changed memo fail the tag alike.
 */
export function open(keys, memo) {
  if (!(memo instanceof Uint8Array) || memo.length !== MEMO_LEN) return null;
  const ct = memo.subarray(0, KEM_CT), epk = memo.subarray(AT_EPK, AT_VALUE);
  let ecdh;
  try { ecdh = secp.ProjectivePoint.fromHex(epk).multiply(keys.scanPriv).toRawBytes(true); } catch { return null; }
  const s = sharedSecret(keys.decaps(ct), ecdh, epk, keys.scan, ct);
  const want = tagOf(s, memo);
  let diff = 0;
  for (let i = 0; i < 16; i++) diff |= want[i] ^ memo[AT_TAG + i];
  if (diff !== 0) return null;
  const pad = prf(s, 'tacit-v2-memo-value');
  let value = 0n;
  for (let i = 0; i < 8; i++) value = (value << 8n) | BigInt(memo[AT_VALUE + i] ^ pad[i]);
  return { value, s };
}
