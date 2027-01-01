// A pool v2 wallet's keys, all from the sign-in's root by way of Starfish V2's seed, and the address a sender needs.
//
// One root serves every system: seed = prf(root, "tacit-v2-seed") is V2's own (contracts/starfish/wallet/src/keys.rs `seed_from_root`), and each
// system takes its keys from the seed under its own labels, so pool v2's keys and address say nothing of V2's and the other way round. The
// root is the sign-in's v2 root (a synced passkey's second PRF output, or `signature_root` of a wallet's signature): never the earlier Tacit
// key, whose public key every tacit1 address shows. With prf(key, label ‖ x) = HMAC-SHA256(key, label ‖ x) and prf64 = prf(·‖0) ‖ prf(·‖1):
//
//   nk         prf64(seed, "tacit-pool-v2-nk") mod r              the nullifier key; npk = h2(NPK; nk, 0) is what notes name
//   scan       prf64(seed, "tacit-pool-v2-scan") mod (n − 1) + 1  secp256k1 scalar, the memo's classical half
//   kem        ML-KEM-768 keygen(prf64(seed, "tacit-pool-v2-kem")) the memo's post-quantum half
//   spend      prf(seed, "tacit-pool-v2-spend-rand")             every spend's memo entropy derives from it, so one spend rebuilds byte for byte
//   deposit    prf(seed, "tacit-pool-v2-deposit")                one pool's deposit key: at = prf(deposit, "tacit-pool-v2-deposit-at" ‖ chain id
//                                                                (32 bytes) ‖ pool (20 bytes)); deposit k's rho = prf64(at, "tacit-pool-v2-deposit-rho"
//                                                                ‖ BE32(k)) mod r
//   cache      prf(seed, "tacit-pool-v2-cache" ‖ chain id ‖ pool) seals the scan this device keeps for one pool (wallet.js); never leaves it
//   (a note that comes with a memo takes its rho from the memo's shared secret and the pool, memo.js: no key of the wallet's is in it)
//   redeem     prf(prf(seed, "tacit-pool-v2-txbtc-redeem"), "tacit-pool-v2-txbtc-redeem-r" ‖ S)   the secret r a txBTC lock is opened with,
//                                                                one per lock: S is the lock's statement (exits.js), which names the chain,
//                                                                the gate and the lock, so the wallet finds r again from its key and the chain
//   btc note   prf64(prf(seed, "tacit-pool-v2-btc-note"), "tacit-pool-v2-btc-note-at" ‖ chain id (32 bytes) ‖ gate (20 bytes) ‖ BE32(k))
//              mod (n − 1) + 1                                    secp256k1 scalar: the wallet's own Bitcoin key k at one bridge gate (0 unless another
//                                                                is asked for), the key a cross-out to oneself is minted to (wallet.js crossOut). Its
//                                                                x-only public key is the P2TR output key and the note's key as it is, with no Taproot
//                                                                tweak: that is the key the Bitcoin side has sign (btc-envelopes.js). From the root, the
//                                                                chain id and the gate's address alone, so a wallet rebuilt from its key has it again
//
// Deposits (`shield`, a box, the adapter, an escrow side) are numbered: the wallet finds its own by matching each Shielded event's `inner`
// against deposits 0 .. (highest found + GAP), so it recovers them from keys alone and they need no memo. The numbers start at 0 in every
// pool, and an inner is public (the Shielded event shows it), so each pool (chain and address) has its own deposit key: deposit 0 in one pool
// and deposit 0 in another, a test network's and mainnet's, or an old pool's and its successor's, share nothing.
//
// An address is version (1) ‖ npk (32) ‖ scan key, compressed (33) ‖ ML-KEM-768 encapsulation key (1,184) ‖ checksum (4), the checksum being
// the first 4 bytes of SHA-256("tacit-pool-v2-address" ‖ the 1,250 bytes before it), as V2's layout; as text "tacitp2:" and the 1,254 bytes in
// hex. Its short form is "tacitp2:" and SHA-256("tacit-pool-v2-address-id" ‖ the 1,254 bytes) in hex: what a person reads out, against which
// a whole address fetched from anyone is checked.
import { secp, sha256, concatBytes, bytesToHex, hexToBytes } from '../vendor/tacit-deps.min.js';
import { ml_kem768 } from '../vendor/tacit-pq.min.js';
import { R } from './poseidon2-bls.js';
import { npkOf, innerOf } from './model.js';
import { prf, prf64, scalar, felt, rhoOf, SCAN_LEN, KEM_EK } from './memo.js';

export const ADDRESS_VERSION = 1;
export const ADDRESS_LEN = 1 + 32 + SCAN_LEN + KEM_EK + 4;
export const ADDRESS_PREFIX = 'tacitp2:';
export const SHORT_HEX = 64;
const te = new TextEncoder();
const G = secp.ProjectivePoint.BASE;
const be32 = (k) => Uint8Array.of(k >>> 24, (k >>> 16) & 255, (k >>> 8) & 255, k & 255);
const word = (x) => hexToBytes(BigInt(x).toString(16).padStart(64, '0'));

/** V2's seed from the sign-in's 32-byte root: prf(root, "tacit-v2-seed"). */
export function seedFromRoot(root) {
  if (!(root instanceof Uint8Array) || root.length !== 32) throw new Error('pool-v2: a root is 32 bytes');
  return prf(root, 'tacit-v2-seed');
}

export const deploymentBytes = ({ chainId, pool } = {}) => {
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(pool)) || !(BigInt(chainId ?? 0) > 0n)) throw new Error('pool-v2: a deployment is { chainId, pool }');
  return concatBytes(word(chainId), hexToBytes(String(pool).slice(2).toLowerCase()));
};

/**
 * Every key the wallet holds, from the root. `at` ({ chainId, pool }): the pool its notes are in; without it the keys have no deposits
 * and read no memo's note (depositRho, depositInner and memoRho throw). `unboundRho`: the first preview's rule for a memo's rho, which
 * names no pool (memo.js).
 */
export function poolKeys(root, at = null, { unboundRho = false } = {}) {
  const seed = seedFromRoot(root);
  const nk = felt(prf64(seed, 'tacit-pool-v2-nk'));
  if (nk === 0n) throw new Error('pool-v2: a zero nullifier key'); // 2^-255
  const scanPriv = scalar(prf64(seed, 'tacit-pool-v2-scan'));
  const scan = G.multiply(scanPriv).toRawBytes(true);
  const { publicKey: ek, secretKey: dk } = ml_kem768.keygen(prf64(seed, 'tacit-pool-v2-kem'));
  const deposit = prf(seed, 'tacit-pool-v2-deposit');
  const npk = npkOf(nk);
  const bytes = addressBytes({ npk, scan, ek });
  const here = at ? prf(deposit, 'tacit-pool-v2-deposit-at', deploymentBytes(at)) : null;
  const redeem = prf(seed, 'tacit-pool-v2-txbtc-redeem');
  const btcNote = prf(seed, 'tacit-pool-v2-btc-note');
  const depositRho = (k) => {
    if (!here) throw new Error('pool-v2: deposits are numbered in one pool: poolKeys(root, { chainId, pool })');
    return felt(prf64(here, 'tacit-pool-v2-deposit-rho', be32(k)));
  };
  return {
    nk, npk, scanPriv, scan, ek,
    /** The pool these keys read and make notes in, as deploymentBytes (null without `at`). */
    at: at ? deploymentBytes(at) : null,
    decaps: (ct) => ml_kem768.decapsulate(ct, dk),
    spend: prf(seed, 'tacit-pool-v2-spend-rand'),
    /** The key the scan this device keeps for the pool is sealed with (null without `at`). */
    cache: at ? prf(seed, 'tacit-pool-v2-cache', deploymentBytes(at)) : null,
    /** The redeemer's secret r for the txBTC lock whose statement is `statement` (exits.js taxisRedeemKey); shown to nobody before the lock is opened. */
    redeemSecret: (statement) => {
      if (!(statement instanceof Uint8Array) || !statement.length) throw new Error("pool-v2: a redeem secret is for one lock's statement");
      return prf(redeem, 'tacit-pool-v2-txbtc-redeem-r', statement);
    },
    /** The secret (32 bytes) of this wallet's own Bitcoin key `k` at the bridge gate `gate` on chain `chainId`: what a cross-out to oneself is
     * minted to and what later signs for that note on Bitcoin, the x-only public key being used as it is (no Taproot tweak). */
    bitcoinNotePriv: ({ chainId, gate } = {}, k = 0) => {
      if (!/^0x[0-9a-fA-F]{40}$/.test(String(gate)) || !(BigInt(chainId ?? 0) > 0n)) throw new Error('pool-v2: a Bitcoin note key is for one gate: { chainId, gate }');
      if (!Number.isInteger(k) || k < 0 || k > 0x7fffffff) throw new Error('pool-v2: Bitcoin note keys are numbered from 0');
      return word(scalar(prf64(btcNote, 'tacit-pool-v2-btc-note-at', word(chainId), hexToBytes(String(gate).slice(2).toLowerCase()), be32(k))));
    },
    /** The rho of the note a memo with shared secret `s` comes with, in this pool: the recipient's and the sender's are the same (memo.js rhoOf). */
    memoRho: (s) => {
      if (!at) throw new Error('pool-v2: a note is in one pool: poolKeys(root, { chainId, pool })');
      return rhoOf(s, unboundRho ? null : deploymentBytes(at));
    },
    /** Deposit k's rho and the inner its note names. */
    depositRho,
    depositInner: (k) => innerOf(npk, depositRho(k)),
    address: ADDRESS_PREFIX + bytesToHex(bytes),
    short: ADDRESS_PREFIX + bytesToHex(fingerprint(bytes)),
  };
}

function addressBytes({ npk, scan, ek }) {
  const body = concatBytes(Uint8Array.of(ADDRESS_VERSION), word(npk), scan, ek);
  return concatBytes(body, sha256(concatBytes(te.encode('tacit-pool-v2-address'), body)).subarray(0, 4));
}
const fingerprint = (bytes) => sha256(concatBytes(te.encode('tacit-pool-v2-address-id'), bytes));

function afterPrefix(s) {
  const t = String(s ?? '').trim();
  if (t.slice(0, ADDRESS_PREFIX.length).toLowerCase() !== ADDRESS_PREFIX) throw new Error('A pool v2 address starts with tacitp2:');
  const h = t.slice(ADDRESS_PREFIX.length);
  if (!/^[0-9a-fA-F]*$/.test(h) || h.length % 2) throw new Error('A pool v2 address is hex after its prefix');
  return h.toLowerCase();
}

/**
 * The recipient an address names: { npk, scan, ek, short }. Checks the length, version and checksum, that npk is a non-zero field element,
 * that the scan key is a point of the curve, and that the encapsulation key passes FIPS 203's modulus check. A short address is refused:
 * the sender fetches the whole one and checks it with `matchesShort`.
 */
export function decodeAddress(s) {
  const h = afterPrefix(s);
  if (h.length === SHORT_HEX) throw new Error('This is a short address: paste the whole address');
  const b = hexToBytes(h);
  if (b.length !== ADDRESS_LEN) throw new Error('A pool v2 address is 1,254 bytes');
  if (b[0] !== ADDRESS_VERSION) throw new Error('An address version this wallet does not read');
  const body = b.subarray(0, ADDRESS_LEN - 4);
  const sum = sha256(concatBytes(te.encode('tacit-pool-v2-address'), body)).subarray(0, 4);
  if (sum.some((x, i) => x !== b[ADDRESS_LEN - 4 + i])) throw new Error("The address's checksum does not match");
  const npk = BigInt('0x' + bytesToHex(b.subarray(1, 33)));
  if (npk === 0n || npk >= R) throw new Error('An address whose note key is not a field element');
  const scan = b.slice(33, 33 + SCAN_LEN), ek = b.slice(33 + SCAN_LEN, 33 + SCAN_LEN + KEM_EK);
  try { secp.ProjectivePoint.fromHex(scan).assertValidity(); } catch { throw new Error('An address whose scan key is not a point'); }
  try { ml_kem768.encapsulate(ek, new Uint8Array(32)); } catch { throw new Error('An address whose encapsulation key fails the modulus check'); }
  return { npk, scan, ek, short: ADDRESS_PREFIX + bytesToHex(fingerprint(b)) };
}

/** Whether a whole address matches a short one. */
export const matchesShort = (whole, short) => decodeAddress(whole).short === ADDRESS_PREFIX + afterPrefix(short);
