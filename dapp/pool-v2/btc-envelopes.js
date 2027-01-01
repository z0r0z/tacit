// The Bitcoin side of the V2 bridge (BridgeGate): the three envelopes the pool S relay guest folds, their signature messages, the
// tapleaf that carries an envelope, its commit output, and the reveal transaction of each flow.
//
//   0x2B burn            225 bytes: a 161-byte body and the note owner's BIP-340 signature over `burnAuthMessage`.
//   0x39 bound transfer  the transfer body, then one BIP-340 signature per spent note over `boundAuthMessage`.
//   0x6F cross-out mint  169 bytes: re-mints on Bitcoin a note the gate's cross-out log holds.
//
// The relay's rules, which every builder here checks before it returns a transaction (cxfer-core gate_relay.rs, bitcoin.rs):
//   - every live-note input is a Taproot key-path spend whose one witness item is a 64-byte signature (SIGHASH_DEFAULT) or a
//     65-byte one ending 0x01 (SIGHASH_ALL), exactly what `note_inputs_sign_whole_tx` accepts;
//   - a key-path input carries no envelope, so each envelope rides a carrier input: a script-path spend of a commit output whose
//     single tapleaf is `<signer> OP_CHECKSIG OP_FALSE OP_IF "TACIT" 0x01 <payload> OP_ENDIF`;
//   - 0x39 and 0x6F are read from input 0 only; a 0x2B may ride any input, one envelope per carrier;
//   - at most MAX_BURN_NOTES (16) signature checks are made in one transaction; a try against an equal note the envelope was not
//     signed for is a check;
//   - at most MAX_BURN_NOTES 0x2B envelopes for this deployment are read in one transaction (`MAX_BURN_ENVELOPES`), one that
//     names no note of the transaction included: later ones are not read;
//   - any spend of a live note retires it, so a note input whose envelope or signature is missing or wrong is gone with nothing
//     recorded. The builders refuse to produce such a transaction rather than leave it to the relay;
//   - a 0x6F is folded only in a block whose cut-off has reached the cross-out's Ethereum time (gate_scan.rs advance_block_time,
//     fold_crossout): one mined earlier folds nothing. The mint reveal is not built before that (exits.js crossoutMintReasons, over
//     the header times the caller gives).
//
// Every input of a reveal is one the caller declares and holds the key for: carriers (the commit outputs this module makes),
// note inputs, and funding inputs. A funding input must not be a live note: the relay counts every live-note input of the
// transaction, and a 0x39 needs one signature per counted note.
//
// Txids passed in and returned are display hex (the byte order explorers show). The messages and the wire use the raw order,
// the byte order of the serialized outpoint. Pure: no network, no storage.

import { secp, sha256, keccak_256, concatBytes, bytesToHex, hexToBytes } from '../vendor/tacit-deps.min.js';
import { G, H, SECP_N, verifySchnorr, bigintToBytes32, bytes32ToBigint } from '../bulletproofs.js';
import { bppRangeVerify } from '../bulletproofs-plus.js';
import { makeBtcWallet } from '../bitcoin-taproot-wallet.js';
import { crossoutMintReasons } from './exits.js';

export const OP_BURN = 0x2b;
export const OP_BOUND = 0x39;
export const OP_CROSSOUT_MINT = 0x6f;
export const BURN_BODY_LEN = 161;
export const BURN_ENVELOPE_LEN = 225;
export const CROSSOUT_MINT_LEN = 169;
export const BURN_AUTH_TAG = 'tacit-pool-s/burn-auth/v1';
export const BOUND_AUTH_TAG = 'tacit-pool-s/bound-auth/v1';
export const BTC_NOTE_DOMAIN = 'tacit-btc-note-v1';
export const BTC_NOTE_DOMAIN_BOUND = 'tacit-btc-note-bound';
export const MAX_BURN_NOTES = 16;
export const MAX_ENVELOPE_SPENDS = 255;
export const BOUND_OUTPUT_COUNTS = Object.freeze([1, 2, 4, 8]);
/** The length of a Bulletproofs+ range proof over `m` 64-bit values, the only range proof the relay checks for a 0x39
 * (`is_bpp_range_proof_len`): 99 + 96 + 66·log2(64·m). */
export const bppProofLen = (m) => 99 + 96 + 66 * Math.log2(64 * m);
export const SIGHASH_DEFAULT = 0x00;
export const SIGHASH_ALL = 0x01;
export const P2TR_DUST = 330;
export const P2WPKH_DUST = 294;
export const RBF_SEQUENCE = 0xfffffffd;
// BIP-341's NUMS point: a commit output with this internal key can be spent by its script path only.
export const TAP_NUMS = hexToBytes('50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0');

// The vendored Taproot primitives (BIP-341 sighashes, tapleaf hash, tweak, control block, envelope script, serializer). They hold
// no key of their own here: the factory is given the scalar 1 and only its pure functions are used.
const P = makeBtcWallet({ priv: Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? 1 : 0)) }).prims;

const enc = new TextEncoder();
const fail = (m) => { throw new Error(`btc-envelopes: ${m}`); };
export const bytes = (x, n = null, what = 'value') => {
  const v = typeof x === 'string' ? hexToBytes(x.replace(/^0x/, '')) : x;
  if (!(v instanceof Uint8Array)) fail(`${what} must be bytes or hex`);
  if (n != null && v.length !== n) fail(`${what} must be ${n} bytes`);
  return Uint8Array.from(v);
};
const rev = (x) => Uint8Array.from(x).reverse();
const u32le = (n) => Uint8Array.of(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
const u64be = (v) => { const o = new Uint8Array(8); new DataView(o.buffer).setBigUint64(0, BigInt(v)); return o; };
const isZero = (x) => x.every((v) => v === 0);
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const hex = (x) => bytesToHex(x);
const ZERO32 = new Uint8Array(32);
// 32-byte big-endian, no reduction (affine coordinates are mod p, which is above the group order).
const be32 = (n) => hexToBytes(n.toString(16).padStart(64, '0'));
export const rawTxid = (display) => rev(bytes(display, 32, 'txid'));
export const displayTxid = (raw) => hex(rev(bytes(raw, 32, 'txid')));

export function taggedHash(tag, ...msgs) {
  const t = sha256(enc.encode(tag));
  return sha256(concatBytes(t, t, ...msgs));
}
const keccak = (...parts) => keccak_256(concatBytes(...parts));

// ── keys ──

/** True iff `x` is a 32-byte x coordinate of a secp256k1 point (non-zero, below p, x³+7 a square): a P2TR output key that can
 * be spent. An output to any other 32 bytes is valid Bitcoin and spendable by no one. */
export function isValidXonly(x) {
  if (!(x instanceof Uint8Array) || x.length !== 32 || isZero(x)) return false;
  try { secp.ProjectivePoint.fromHex('02' + hex(x)); return true; } catch { return false; }
}
const xonlyKey = (x, what) => { const k = bytes(x, 32, what); if (!isValidXonly(k)) fail(`${what} is not an x-only point on secp256k1`); return k; };
const scalarOf = (priv) => { const d = bytes32ToBigint(bytes(priv, 32, 'private key')); if (d <= 0n || d >= SECP_N) fail('private key out of range'); return d; };
export const xonlyOf = (priv) => G.multiply(scalarOf(priv)).toRawBytes(true).slice(1);
export const p2trScript = (xonly) => concatBytes(Uint8Array.of(0x51, 0x20), xonlyKey(xonly, 'P2TR key'));
export const p2wpkhScriptOf = (priv) => P.p2wpkhScript(secp.getPublicKey(bytes(priv, 32, 'private key'), true));
/** The x-only key of a P2TR scriptPubKey (`OP_1 PUSH32 <key>`), or null: `bitcoin::p2tr_xonly`. */
export function p2trKeyOf(spk) {
  return spk.length === 34 && spk[0] === 0x51 && spk[1] === 0x20 ? spk.slice(2, 34) : null;
}

/** BIP-340 signature by `priv` over the 32-byte `msg`. `aux` is the 32 bytes of auxiliary randomness (fresh random by
 * default; a fixed value gives a reproducible signature). The signature is verified before it is returned. */
export function bip340Sign(msg, priv, aux = crypto.getRandomValues(new Uint8Array(32))) {
  const m = bytes(msg, 32, 'message');
  const a = bytes(aux, 32, 'aux');
  const d0 = scalarOf(priv);
  const pb = G.multiply(d0).toRawBytes(true);
  const px = pb.slice(1);
  const d = pb[0] === 0x02 ? d0 : SECP_N - d0;
  const ah = taggedHash('BIP0340/aux', a);
  const t = bigintToBytes32(d).map((v, i) => v ^ ah[i]);
  const k0 = bytes32ToBigint(taggedHash('BIP0340/nonce', t, px, m)) % SECP_N;
  if (k0 === 0n) fail('nonce is zero');
  const rb = G.multiply(k0).toRawBytes(true);
  const k = rb[0] === 0x02 ? k0 : SECP_N - k0;
  const e = bytes32ToBigint(taggedHash('BIP0340/challenge', rb.slice(1), px, m)) % SECP_N;
  const sig = concatBytes(rb.slice(1), bigintToBytes32((k + e * d) % SECP_N));
  if (!verifySchnorr(sig, m, px)) fail('signature does not verify');
  return sig;
}
export const bip340Verify = (sig, msg, xonly) => verifySchnorr(sig, msg, xonly);

// ── note identity ──

/** The gate's CHAIN_BINDING: keccak(uint256 chainId ‖ address gate), `gate_scan::gate_chain_binding`. The chain id is a non-zero
 * 64-bit value, as in `gateBridgeId`: a larger one would be cut to its low 64 bits here and bind another chain. */
export function gateChainBinding(chainId, gateAddress) {
  const c = BigInt(chainId);
  if (c <= 0n || c >= 1n << 64n) fail('a chain id is a non-zero 64-bit value');
  const w = new Uint8Array(32);
  new DataView(w.buffer).setBigUint64(24, c);
  return keccak(w, bytes(gateAddress, 20, 'gate address'));
}
/** A note's commitment (33-byte compressed) as affine (Cx, Cy). */
export function commitmentXY(compressed) {
  const a = secp.ProjectivePoint.fromHex(hex(bytes(compressed, 33, 'commitment'))).toAffine();
  return { cx: be32(a.x), cy: be32(a.y) };
}
/** The commitment a 0x6F mint carries: units·H with a zero blinding, `pedersen_commit_xy(units, 0)`. */
export function crossoutCommitment(units) {
  const a = H.multiply(BigInt(units)).toAffine();
  return { cx: be32(a.x), cy: be32(a.y) };
}
/** keccak(asset ‖ Cx ‖ Cy ‖ auth_key ‖ "tacit-btc-note-v1"): `btc_note_leaf`. */
export const btcNoteLeaf = (asset, cx, cy, authKey) =>
  keccak(bytes(asset, 32, 'asset'), bytes(cx, 32, 'Cx'), bytes(cy, 32, 'Cy'), bytes(authKey, 32, 'auth key'), enc.encode(BTC_NOTE_DOMAIN));
/** keccak(asset ‖ Cx ‖ Cy ‖ auth_key ‖ chain_binding ‖ "tacit-btc-note-bound"): `btc_note_leaf_bound`. */
export const btcNoteLeafBound = (asset, cx, cy, authKey, chainBinding) =>
  keccak(bytes(asset, 32, 'asset'), bytes(cx, 32, 'Cx'), bytes(cy, 32, 'Cy'), bytes(authKey, 32, 'auth key'), bytes(chainBinding, 32, 'chain binding'), enc.encode(BTC_NOTE_DOMAIN_BOUND));
/** ν = keccak(leaf ‖ "spent"): `nullifier`. */
export const nullifierOf = (leaf) => keccak(bytes(leaf, 32, 'leaf'), enc.encode('spent'));
/** The nullifier the relay derives for a live note: over the bound leaf when the note was made by a 0x39 (bound = 1), over the
 * plain leaf otherwise (bound = 0, e.g. a 0x6F mint). */
export function noteNullifier({ asset, cx, cy, authKey, bound }, chainBinding) {
  if (bound !== 0 && bound !== 1) fail('a live note is bound (1) or not (0)');
  return nullifierOf(bound === 1 ? btcNoteLeafBound(asset, cx, cy, authKey, chainBinding) : btcNoteLeaf(asset, cx, cy, authKey));
}

// ── what a wallet commits the gate to ──
//
// Two 32-byte values are bound when they are sent and checked by nothing until the other chain's guest reads them: the destination of a
// cross-out (Ethereum to Bitcoin) and the destination of a burn (Bitcoin to Ethereum). A value the guest cannot open stays in escrow, or
// burned, for good. They are built here and nowhere else.

/** BridgeGate.bridgeIdFor(token): sha256("tacit-evm-token-v2" ‖ chain id (8 bytes, big-endian) ‖ gate ‖ token), ETH being the zero address. */
export function gateBridgeId(chainId, gateAddress, token = new Uint8Array(20)) {
  const c = BigInt(chainId);
  if (c <= 0n || c >= 1n << 64n) fail('a chain id is a non-zero 64-bit value');
  return sha256(concatBytes(enc.encode('tacit-evm-token-v2'), u64be(c), bytes(gateAddress, 20, 'gate address'), bytes(token, 20, 'token')));
}
/**
 * The destination commitment of a cross-out (BridgeGate.crossOut's exitData): the leaf of the Bitcoin note the mint makes,
 * btc_note_leaf(bridge id, units·H, destKey), which is the only value `GateScan::fold_crossout` mints from. `bridgeId` is the gate's id
 * for the asset (`gateBridgeId`, not the pool's asset id), `units` the spend's exit in the pool's units (not wei), and `destKey` the
 * x-only key the minted note is homed to: a point of the curve, whose secret the person holds. It is the P2TR output key of the mint's
 * output 0 and the note's key as it is: no Taproot tweak is applied to it, here or by the guest (`crossoutKeyHeld` below).
 */
export function crossoutDest({ bridgeId, units, destKey }) {
  const u = BigInt(units);
  if (u <= 0n || u >= 1n << 64n) fail('units are a non-zero 64-bit value');
  const key = xonlyKey(destKey, 'destination key');
  const { cx, cy } = crossoutCommitment(u);
  return btcNoteLeaf(bytes(bridgeId, 32, 'bridge id'), cx, cy, key);
}
// ── whose key a cross-out goes to ──
//
// A cross-out's note is homed to 32 bytes of which nothing checks more than that they are a point: the mint's output 0 is P2TR to them,
// taken as the output key as they are, and the same 32 bytes are the note's key (gate_relay.rs: `output_p2tr_xonly(tx, 0)` is the
// leaf's auth key; gate_scan.rs crossout_note_ok asks only `xonly_key_valid`). What is minted there moves again only by BIP-340
// signatures of exactly that key: a key-path spend of the output that signs the whole transaction (`note_inputs_sign_whole_tx`) and a
// signature over the burn's or the transfer's own message (`burn_auth_message`, `bound_auth_message`). A key whose holder cannot make
// those (a BIP-86 internal key named where the address's key was meant, a key held by a signer that signs transactions only, someone
// else's key, 32 wrong bytes that happen to be a point) keeps the note for good, and the escrow on Ethereum has no way back. So a key
// that is not the wallet's own (keys.js bitcoinNotePriv) comes with a signature of the same kind by that key, over a message that
// names the chain, the pool, the gate and the key: whoever made it signs 32-byte messages under exactly these 32 bytes. It shows
// that once; it does not show that the signer is the person's, or that it will sign again.
export const CROSSOUT_KEY_TAG = 'tacit-pool-v2/crossout-key/v1';
/** What the holder of a cross-out's destination key signs (BIP-340, by that key) to show it signs for it:
 * taggedHash("tacit-pool-v2/crossout-key/v1", chain id (8 bytes, big-endian) ‖ pool (20) ‖ gate (20) ‖ the key (32)). */
export function crossoutKeyMessage({ chainId, pool, gate, destKey }) {
  const c = BigInt(chainId);
  if (c <= 0n || c >= 1n << 64n) fail('a chain id is a non-zero 64-bit value');
  return taggedHash(CROSSOUT_KEY_TAG, u64be(c), bytes(pool, 20, 'pool address'), bytes(gate, 20, 'gate address'), xonlyKey(destKey, 'destination key'));
}
/** The holder's side: `priv`'s signature over `crossoutKeyMessage` for its own x-only key (`xonlyOf(priv)`, the key to name). */
export const crossoutKeyProof = ({ chainId, pool, gate, priv, aux }) => bip340Sign(crossoutKeyMessage({ chainId, pool, gate, destKey: xonlyOf(priv) }), priv, aux);
/** The BIP-86 address key of an internal key: Q = P + int(taggedHash("TapTweak", P))·G, x-only (null where there is none). */
export function bip86OutputKey(internalKey) {
  try { return P.tweakedOutputKey(xonlyKey(internalKey, 'internal key'), new Uint8Array(0)).Q_xonly; } catch { return null; }
}
/**
 * Whether `proof` (64 bytes) is `destKey`'s BIP-340 signature over `crossoutKeyMessage` for this chain, pool, gate and key.
 * { ok: true }, or { ok: false, why }: 'none' (no signature given), 'malformed' (not 64 bytes), 'bip86' (the signature is by the
 * BIP-86 address key of the key named, `outputKey`: an internal key was named and its wallet signed with the tweaked secret; the note
 * would be minted to the key named, which that wallet does not sign for) or 'other' (not by this key, or over another message).
 * No tweak is applied either way: a signature by the key named is what passes, whether that key is an address's key or not.
 */
export function crossoutKeyHeld({ chainId, pool, gate, destKey, proof }) {
  const key = xonlyKey(destKey, 'destination key');
  const msg = crossoutKeyMessage({ chainId, pool, gate, destKey: key });
  if (proof == null) return { ok: false, why: 'none' };
  let sig;
  try { sig = bytes(proof, 64, 'signature'); } catch { return { ok: false, why: 'malformed' }; }
  if (bip340Verify(sig, msg, key)) return { ok: true };
  const q = bip86OutputKey(key);
  if (q && bip340Verify(sig, msg, q)) return { ok: false, why: 'bip86', outputKey: q };
  return { ok: false, why: 'other' };
}

/** The order of BLS12-381's scalar field: a pool note's inner is below it. */
const POOL_R = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n;
/**
 * The destination a 0x2B burn names for a mint into the pool (`gate_mint::gate_dest_commitment`): keccak("tacit-gate-dest-v3" ‖ inner (32)
 * ‖ units out (8 bytes, big-endian) ‖ memo hash (32) ‖ fee recipient (20)). `inner` is the pool note's (a bigint or 32 bytes, non-zero and
 * below the pool's field order: the guest refuses any other), `unitsOut` what the note gets (the rest of the burned note is the relayer's fee),
 * `memo` the memo the note travels with (no bytes for none, or the pool's GATE_MEMO_BYTES) and `feeTo` who may take the fee (zero: anyone).
 *
 * The memo is given as bytes, not as a hash. The mint guest proves a burn whatever its memo hash is, and the pool then refuses a memo
 * that is neither empty nor GATE_MEMO_BYTES long (`BadMemo`), which reverts the whole mint batch: a burn whose destination names a hash
 * with no such memo behind it can never be paid out. `memoHash` is taken only beside the memo it is the hash of, or as the hash of no bytes.
 */
export const GATE_MEMO_BYTES = 1152;
const EMPTY_MEMO_HASH = keccak_256(new Uint8Array());
export function gateDestCommitment({ inner, unitsOut, memo = null, memoHash = null, feeTo = new Uint8Array(20) }) {
  const i = typeof inner === 'bigint' ? inner : bytes32ToBigint(bytes(inner, 32, 'inner'));
  if (i <= 0n || i >= POOL_R) fail("inner is not a pool note's (non-zero and below the field order)");
  const u = BigInt(unitsOut);
  if (u <= 0n || u >= 1n << 64n) fail('units out are a non-zero 64-bit value');
  let hash = EMPTY_MEMO_HASH;
  if (memo != null) {
    const m = bytes(memo);
    if (m.length !== 0 && m.length !== GATE_MEMO_BYTES) fail(`a memo is empty or ${GATE_MEMO_BYTES} bytes: the pool refuses any other, and the burn could never be paid out`);
    hash = keccak_256(m);
  }
  if (memoHash != null && !same(bytes(memoHash, 32, 'memo hash'), hash)) fail('a memo hash is given beside the memo it is the hash of (or is the hash of no bytes): a burn that names any other can never be paid out');
  return keccak(enc.encode('tacit-gate-dest-v3'), be32(i), u64be(u), hash, bytes(feeTo, 20, 'fee recipient'));
}

// ── messages ──

/** tagged(BURN_AUTH_TAG, chain_binding ‖ body(161) ‖ prev_txid(raw 32) ‖ u32le(prev_vout)): `burn_auth_message`. */
export function burnAuthMessage(chainBinding, body, prevTxidRaw, prevVout) {
  const b = bytes(body, BURN_BODY_LEN, 'burn body');
  return taggedHash(BURN_AUTH_TAG, bytes(chainBinding, 32, 'chain binding'), b, bytes(prevTxidRaw, 32, 'prev txid'), u32le(prevVout >>> 0));
}
/** tagged(BOUND_AUTH_TAG, chain_binding ‖ u32le(len body) ‖ body ‖ u8(n_in) ‖ (prev_txid(raw) ‖ u32le(prev_vout))* ‖ u8(n_out) ‖
 * output_key*): `bound_auth_message`. `inOutpoints` are every spent note in vin order, `outputKeys` the keys at the canonical
 * output vouts. */
export function boundAuthMessage(chainBinding, body, inOutpoints, outputKeys) {
  if (inOutpoints.length > 255 || outputKeys.length > 255) fail('a bound transfer names at most 255 inputs and 255 outputs');
  const parts = [bytes(chainBinding, 32, 'chain binding'), u32le(body.length), bytes(body), Uint8Array.of(inOutpoints.length)];
  for (const o of inOutpoints) parts.push(bytes(o.txidRaw, 32, 'prev txid'), u32le(o.vout >>> 0));
  parts.push(Uint8Array.of(outputKeys.length));
  for (const k of outputKeys) parts.push(bytes(k, 32, 'output key'));
  return taggedHash(BOUND_AUTH_TAG, concatBytes(...parts));
}

// ── envelopes ──

/** 0x2B ‖ asset(32) ‖ pool_root(32, not read by the relay) ‖ ν(32) ‖ dest_commitment(32) ‖ target_chain_binding(32). */
export function burnBody({ asset, poolRoot = ZERO32, nullifier, dest, target }) {
  return concatBytes(Uint8Array.of(OP_BURN), bytes(asset, 32, 'asset'), bytes(poolRoot, 32, 'pool root'), bytes(nullifier, 32, 'nullifier'), bytes(dest, 32, 'dest commitment'), bytes(target, 32, 'target'));
}
/** 0x6F ‖ asset(32) ‖ claim_id(32) ‖ Cx(32) ‖ Cy(32) ‖ owner(32, zero) ‖ units(8, big-endian). */
export function crossoutMintEnvelope({ asset, claimId, cx, cy, units }) {
  return concatBytes(Uint8Array.of(OP_CROSSOUT_MINT), bytes(asset, 32, 'asset'), bytes(claimId, 32, 'claim id'), bytes(cx, 32, 'Cx'), bytes(cy, 32, 'Cy'), ZERO32, u64be(units));
}

/** `bitcoin::parse_burn_envelope`: exactly 225 bytes and opcode 0x2B, or null. */
export function parseBurnEnvelope(env) {
  if (env.length !== BURN_ENVELOPE_LEN || env[0] !== OP_BURN) return null;
  return { asset: env.slice(1, 33), poolRoot: env.slice(33, 65), nullifier: env.slice(65, 97), dest: env.slice(97, 129), target: env.slice(129, 161), sig: env.slice(161, 225), body: env.slice(0, BURN_BODY_LEN) };
}
/** `bitcoin::parse_crossout_mint_envelope`: exactly 169 bytes and opcode 0x6F, or null. */
export function parseCrossoutMintEnvelope(env) {
  if (env.length !== CROSSOUT_MINT_LEN || env[0] !== OP_CROSSOUT_MINT) return null;
  return { asset: env.slice(1, 33), claimId: env.slice(33, 65), cx: env.slice(65, 97), cy: env.slice(97, 129), owner: env.slice(129, 161), units: new DataView(env.buffer, env.byteOffset + 161, 8).getBigUint64(0) };
}
/** `bitcoin::parse_cxfer_bound_envelope_signed`: 0x39 ‖ target(32) ‖ asset(32) ‖ kernel_sig(64) ‖ N(1, in {1,2,4,8}) ‖
 * N×(commitment(33) ‖ amount_ct(8)) ‖ rp_len(2, LE) ‖ range_proof ‖ k×sig(64), or null. */
export function parseBoundEnvelopeSigned(env) {
  if (env.length < 1 + 32 + 32 + 64 + 1 || env[0] !== OP_BOUND) return null;
  let p = 129;
  const n = env[p++];
  if (!BOUND_OUTPUT_COUNTS.includes(n) || p + n * 41 + 2 > env.length) return null;
  const commitments = [];
  for (let i = 0; i < n; i++) { commitments.push(env.slice(p, p + 33)); p += 41; }
  const rpLen = env[p] | (env[p + 1] << 8);
  p += 2;
  const bodyLen = p + rpLen;
  if (bodyLen > env.length || (env.length - bodyLen) % 64 !== 0 || (env.length - bodyLen) / 64 > 255) return null;
  const sigs = [];
  for (let q = bodyLen; q < env.length; q += 64) sigs.push(env.slice(q, q + 64));
  return { target: env.slice(1, 33), asset: env.slice(33, 65), kernelSig: env.slice(65, 129), commitments, rangeProof: env.slice(p, bodyLen), bodyLen, sigs };
}

// ── tapleaf and commit output ──

/** `parse_envelope_script`: the signer key and the payload after the "TACIT" 0x01 frame, or null. */
export function parseEnvelopeScript(script) {
  if (script.length < 36 || script[0] !== 32) return null;
  const signer = script.slice(1, 33);
  let sp = 33;
  if (sp >= script.length || script[sp] !== 0xac) return null;
  sp += 1;
  if (sp + 1 >= script.length || script[sp] !== 0x00 || script[sp + 1] !== 0x63) return null;
  sp += 2;
  const out = [];
  while (sp < script.length) {
    if (script[sp] === 0x68) break;
    const op = script[sp++];
    let ln;
    if (op >= 1 && op <= 75) ln = op;
    else if (op === 0x4c) { if (sp >= script.length) return null; ln = script[sp]; sp += 1; }
    else if (op === 0x4d) { if (sp + 1 >= script.length) return null; ln = script[sp] | (script[sp + 1] << 8); sp += 2; }
    else if (op === 0x4e) { if (sp + 3 >= script.length) return null; ln = (script[sp] | (script[sp + 1] << 8) | (script[sp + 2] << 16)) + script[sp + 3] * 0x1000000; sp += 4; }
    else return null;
    if (sp + ln > script.length) return null;
    out.push(script.subarray(sp, sp + ln));
    sp += ln;
  }
  const payload = concatBytes(...out);
  const frame = [0x54, 0x41, 0x43, 0x49, 0x54, 0x01];
  if (payload.length <= frame.length || !frame.every((v, i) => payload[i] === v)) return null;
  return { signer, payload: payload.slice(frame.length) };
}

/** The tapleaf `<signer> OP_CHECKSIG OP_FALSE OP_IF "TACIT" 0x01 <payload in pushes of at most 520> OP_ENDIF`. */
export function envelopeTapscript(signerXonly, payload) {
  const script = P.encodeEnvelopeScript(xonlyKey(signerXonly, 'carrier key'), bytes(payload));
  const back = parseEnvelopeScript(script);
  if (!back || !same(back.payload, payload)) fail('the tapleaf does not read back as its payload');
  return script;
}

/** The commit output that carries `payload`: P2TR to `internalKey` (the NUMS point by default) tweaked by the one tapleaf. The
 * reveal spends it by script path under `carrierPriv`'s key, with witness [sig, tapscript, controlBlock]. */
export function commitOutput({ payload, carrierPriv, internalKey = TAP_NUMS, value = 546 }) {
  const signerXonly = xonlyOf(carrierPriv);
  const internal = xonlyKey(internalKey, 'internal key');
  const tapscript = envelopeTapscript(signerXonly, payload);
  const leafHash = P.tapLeafHash(tapscript);
  const { Q_xonly, parity } = P.tweakedOutputKey(internal, leafHash);
  if (!Number.isSafeInteger(value) || value < P2TR_DUST) fail(`a commit output holds at least ${P2TR_DUST} sats`);
  return { payload: bytes(payload), signerXonly, internalKey: internal, tapscript, leafHash, outputKey: Q_xonly, controlBlock: P.controlBlock(internal, parity), spk: p2trScript(Q_xonly), value };
}

// ── transaction reading (the relay's walks) ──

function readVarint(d, pos) {
  if (pos >= d.length) return null;
  const f = d[pos];
  if (f < 0xfd) return [f, 1];
  if (f === 0xfd) return pos + 2 >= d.length ? null : [d[pos + 1] | (d[pos + 2] << 8), 3];
  if (f === 0xfe) return pos + 4 >= d.length ? null : [(d[pos + 1] | (d[pos + 2] << 8) | (d[pos + 3] << 16)) + d[pos + 4] * 0x1000000, 5];
  return null;
}
/** A segwit transaction's inputs (raw txid, vout), outputs (value, spk) and witness stacks, or null. */
export function readTx(txIn) {
  const t = bytes(txIn);
  if (t.length < 6 || t[4] !== 0x00 || t[5] !== 0x01) return null;
  let pos = 6;
  const take = () => { const r = readVarint(t, pos); if (!r) throw 0; pos += r[1]; return r[0]; };
  try {
    const nIn = take();
    if (nIn === 0) return null;
    const inputs = [];
    for (let i = 0; i < nIn; i++) {
      if (pos + 36 > t.length) return null;
      inputs.push({ txidRaw: t.slice(pos, pos + 32), vout: new DataView(t.buffer, t.byteOffset + pos + 32, 4).getUint32(0, true) });
      pos += 36;
      const sl = take(); pos += sl + 4;
    }
    const nOut = take();
    const outputs = [];
    for (let i = 0; i < nOut; i++) {
      if (pos + 8 > t.length) return null;
      const value = new DataView(t.buffer, t.byteOffset + pos, 8).getBigUint64(0, true);
      pos += 8;
      const sl = take();
      if (pos + sl > t.length) return null;
      outputs.push({ value, spk: t.slice(pos, pos + sl) });
      pos += sl;
    }
    const witnesses = [];
    for (let i = 0; i < nIn; i++) {
      const items = [];
      const k = take();
      for (let j = 0; j < k; j++) { const ln = take(); if (pos + ln > t.length) return null; items.push(t.slice(pos, pos + ln)); pos += ln; }
      witnesses.push(items);
    }
    return { inputs, outputs, witnesses };
  } catch { return null; }
}
/** `extract_taproot_envelope`: the payload in input 0's witness[1], or null. */
export function extractTaprootEnvelope(tx) {
  const r = readTx(tx);
  if (!r || r.witnesses[0].length < 2) return null;
  const e = parseEnvelopeScript(r.witnesses[0][1]);
  return e ? e.payload : null;
}
/** `for_each_taproot_envelope`: every input's witness[1] payload, in input order, with its input index. */
export function taprootEnvelopes(tx) {
  const r = readTx(tx);
  if (!r) return [];
  const out = [];
  r.witnesses.forEach((w, vin) => { const e = w.length >= 2 ? parseEnvelopeScript(w[1]) : null; if (e) out.push({ vin, payload: e.payload }); });
  return out;
}
/** `note_inputs_sign_whole_tx`: each of `vins` (strictly ascending) has a one-item witness, a 64-byte signature or a 65-byte one
 * ending 0x01. */
export function noteInputsSignWholeTx(tx, vins) {
  const r = readTx(tx);
  if (!r) return false;
  for (let i = 0; i < vins.length; i++) {
    if (i > 0 && vins[i] <= vins[i - 1]) return false;
    const w = r.witnesses[vins[i]];
    if (!w || w.length !== 1) return false;
    const s = w[0];
    if (!(s.length === 64 || (s.length === 65 && s[64] === 0x01))) return false;
  }
  return true;
}

// ── transaction building ──

const strip = (h) => String(h).replace(/^0x/, '').toLowerCase();
const outpointId = (o) => `${strip(o.txid)}:${o.vout >>> 0}`;
const ensureSighash = (ht) => {
  if (ht !== SIGHASH_DEFAULT && ht !== SIGHASH_ALL) fail('every input signs the whole transaction: SIGHASH_DEFAULT or SIGHASH_ALL only');
  return ht;
};
function checkOutputs(outputs) {
  if (!Array.isArray(outputs) || outputs.length === 0) fail('a transaction has outputs');
  return outputs.map((o, i) => {
    const script = bytes(o.script, null, `output ${i} script`);
    const value = BigInt(o.value);
    if (script[0] === 0x6a) { if (value !== 0n) fail(`output ${i}: an OP_RETURN output carries no value`); return { script, value }; }
    const k = p2trKeyOf(script);
    if (k && !isValidXonly(k)) fail(`output ${i}: P2TR key is not an x-only point on secp256k1`);
    const dust = k ? P2TR_DUST : P2WPKH_DUST;
    if (value < BigInt(dust)) fail(`output ${i}: below the ${dust}-sat dust floor`);
    return { script, value };
  });
}

/** One own input: `role` is 'carrier' (script path of `commit`), 'note' (key path) or 'funding' ('p2tr' key path or 'p2wpkh').
 * The prevout script is derived from the key, so an input the caller cannot sign for cannot be declared. */
function ownInput(inp, role) {
  const txid = strip(inp.txid);
  bytes(txid, 32, 'txid');
  const value = Number(inp.value);
  if (!Number.isSafeInteger(value) || value <= 0) fail('an input declares its value');
  let spk;
  if (role === 'carrier') {
    spk = inp.commit.spk;
    if (!same(xonlyOf(inp.priv), inp.commit.signerXonly)) fail('the carrier key is not the key its tapleaf names');
  } else if (role === 'note' || (inp.type ?? 'p2tr') === 'p2tr') {
    spk = p2trScript(xonlyOf(inp.priv));
  } else if (inp.type === 'p2wpkh') {
    spk = p2wpkhScriptOf(inp.priv);
  } else fail('a funding input is p2tr or p2wpkh');
  if (inp.spk != null && !same(bytes(inp.spk), spk)) fail(`input ${txid}:${inp.vout} is not held by the key given for it`);
  return { txid, vout: inp.vout >>> 0, value, spk, role, priv: bytes(inp.priv, 32, 'private key'), commit: inp.commit, type: role === 'funding' ? (inp.type ?? 'p2tr') : null, sighash: inp.sighash ?? SIGHASH_DEFAULT };
}

/** Serializes and signs a transaction over declared inputs, with no flow rules: carriers by script path, notes and P2TR funding
 * by key path (64-byte signature for SIGHASH_DEFAULT, else the hash type appended), P2WPKH funding by ECDSA SIGHASH_ALL. The flow
 * builders below call it and then check the result; it is exported for tests that need a transaction the flow builders refuse. */
export function assembleTx({ inputs, outputs, version = 2, locktime = 0, sequence = RBF_SEQUENCE, aux = undefined }) {
  const tx = {
    version, locktime,
    inputs: inputs.map((i) => ({ txid: i.txid, vout: i.vout, sequence, witness: [] })),
    outputs: outputs.map((o) => ({ value: o.value, script: o.script })),
  };
  const prevouts = inputs.map((i) => ({ value: i.value, script: i.spk }));
  const flag = (ht) => (ht === SIGHASH_DEFAULT ? new Uint8Array(0) : Uint8Array.of(ht));
  inputs.forEach((inp, idx) => {
    if (inp.role === 'carrier') {
      const sh = P.tapSighash(tx, idx, prevouts, inp.commit.leafHash, inp.sighash);
      tx.inputs[idx].witness = [concatBytes(bip340Sign(sh, inp.priv, aux), flag(inp.sighash)), inp.commit.tapscript, inp.commit.controlBlock];
    } else if (inp.type === 'p2wpkh') {
      tx.inputs[idx].witness = makeBtcWallet({ priv: inp.priv }).prims.signP2wpkhInput(tx, idx, inp.value);
    } else {
      const sh = P.tapSighashKeyPath(tx, idx, prevouts, inp.sighash);
      tx.inputs[idx].witness = [concatBytes(bip340Sign(sh, inp.priv, aux), flag(inp.sighash))];
    }
  });
  const raw = P.serializeTx(tx, true);
  const base = P.serializeTx(tx, false);
  const inSum = inputs.reduce((s, i) => s + BigInt(i.value), 0n);
  const outSum = outputs.reduce((s, o) => s + BigInt(o.value), 0n);
  return { tx, raw, hex: hex(raw), txid: P.txid(tx), vsize: Math.ceil((base.length * 3 + raw.length) / 4), fee: inSum - outSum };
}

/** Throws unless every input of `tx` is one of `own` (outpoints {txid display, vout}) and none repeats. */
export function assertOwnInputs(tx, own) {
  const r = readTx(tx);
  if (!r) fail('not a segwit transaction');
  const mine = new Set(own.map(outpointId));
  const seen = new Set();
  for (const i of r.inputs) {
    const id = `${displayTxid(i.txidRaw)}:${i.vout}`;
    if (!mine.has(id)) fail(`input ${id} is not one of the wallet's own`);
    if (seen.has(id)) fail(`input ${id} is spent twice`);
    seen.add(id);
  }
}

function finish(ins, outputs, opts) {
  const ids = ins.map(outpointId);
  if (new Set(ids).size !== ids.length) fail('an outpoint is declared twice');
  for (const i of ins) ensureSighash(i.sighash);
  const built = assembleTx({ inputs: ins, outputs: checkOutputs(outputs), version: opts.version, locktime: opts.locktime, aux: opts.aux });
  if (built.fee < 0n) fail('the outputs spend more than the inputs hold');
  assertOwnInputs(built.raw, ins);
  return built;
}
const roleOf = (list, role, sighash) => (list || []).map((i) => ownInput({ ...i, sighash: i.sighash ?? sighash }, role));
/** Own funding inputs. Every input that is a live note is retired by the relay, and anyone can home a live note on a P2TR key (an
 * output of a 0x39 or of a 0x6F), so a P2TR coin of the wallet's may be a note somebody planted, or one of the wallet's own. A
 * P2WPKH coin never is: only P2TR outputs are onboarded. So a funding input is P2WPKH, or a P2TR coin given with `clean: true`, by
 * which the caller says its creating transaction carries no 0x39 or 0x6F envelope on input 0 (the wallet's own commit
 * transaction's change is such a coin). Nothing here can check that. `after` says what a live note there would cost. */
function ownFunding(list, sighash, what, after) {
  for (const f of list || []) {
    if ((f.type ?? 'p2tr') !== 'p2wpkh' && f.clean !== true) fail(`${what} is funded from P2WPKH coins, or from a P2TR coin given with clean: true (its creating transaction carries no 0x39 or 0x6F envelope on input 0): a live note among the funding inputs ${after}`);
  }
  return roleOf(list, 'funding', sighash);
}

/** A commit transaction paying the given commit outputs (in order, from vout 0) and then `change`, from own funding inputs. */
export function buildCommitTx({ commits, funding, change = null, sighash = SIGHASH_DEFAULT, version, locktime, aux }) {
  if (!commits || commits.length === 0) fail('a commit transaction pays at least one commit output');
  const ins = ownFunding(funding, sighash, 'a commit transaction', 'is retired with nothing recorded');
  if (ins.length === 0) fail('a commit transaction is funded by at least one own input');
  const outputs = commits.map((c) => ({ value: c.value, script: c.spk }));
  if (change) outputs.push({ value: change.value, script: change.script });
  const built = finish(ins, outputs, { version, locktime, aux });
  return { ...built, vouts: commits.map((_, i) => i) };
}

// ── 0x2B burn ──

function noteOf(n, chainBinding) {
  const priv = bytes(n.priv, 32, 'note private key');
  const authKey = xonlyOf(priv);
  if (n.authKey != null && !same(bytes(n.authKey, 32, 'auth key'), authKey)) fail('the note key does not sign for the note');
  const asset = bytes(n.asset, 32, 'asset');
  const { cx, cy } = n.commitment != null ? commitmentXY(n.commitment) : { cx: bytes(n.cx, 32, 'Cx'), cy: bytes(n.cy, 32, 'Cy') };
  // a note says whether it is bound: a 0x39's output is (1), a 0x6F mint's is not (0), and the two have different nullifiers
  if (n.bound == null) fail('a live note says whether it is bound (1) or not (0)');
  const bound = n.bound;
  const nullifier = noteNullifier({ asset, cx, cy, authKey, bound }, chainBinding);
  // said wrongly (the pool's asset id in place of the gate's bridge id, or the wrong bound), the note is spent and nothing is recorded
  // for it, and every check made here from the same fields would pass. So a note comes with the leaf it was found under in the gate's
  // Bitcoin note tree, and the two are compared here
  if (n.leaf == null) fail("a live note comes with the leaf it was found under (the gate's Bitcoin note tree): without it a wrong asset or bound is not caught and the note is retired with nothing recorded");
  const leaf = bound === 1 ? btcNoteLeafBound(asset, cx, cy, authKey, chainBinding) : btcNoteLeaf(asset, cx, cy, authKey);
  if (!same(bytes(n.leaf, 32, 'leaf'), leaf)) fail('the note is not the leaf it was found under (its asset, commitment, key, or whether it is bound)');
  return { txid: strip(n.txid), vout: n.vout >>> 0, value: n.value, priv, authKey, asset, cx, cy, bound, nullifier };
}

/** Whether the commitment (Cx, Cy) opens to `units` with `blinding` (a bigint or 32 bytes; zero for the note a cross-out minted):
 * C = units·H + blinding·G, `pedersen_commit_xy`. */
function opensTo({ cx, cy }, units, blinding) {
  let u, r;
  try { u = BigInt(units); r = typeof blinding === 'bigint' ? blinding : bytes32ToBigint(bytes(blinding, 32, 'blinding')); } catch { return false; }
  if (u < 0n || u >= 1n << 64n || r < 0n || r >= SECP_N || (u === 0n && r === 0n)) return false;
  const parts = [u ? H.multiply(u) : null, r ? G.multiply(r) : null].filter(Boolean);
  const p = parts.length === 2 ? parts[0].add(parts[1]) : parts[0];
  if (p.equals(secp.ProjectivePoint.ZERO)) return false;
  const a = p.toAffine();
  return same(be32(a.x), cx) && same(be32(a.y), cy);
}

/** Plans the burn of 1 to 16 live notes: for each, its 225-byte 0x2B envelope signed by the note's own key and the commit output
 * that carries it. `burns` = [{ note: { txid, vout, value, priv, asset, commitment | cx+cy, bound, leaf, units, blinding }, mint,
 * poolRoot? }], `mint` = { inner, unitsOut, memo?, feeTo? } being the pool note the burn pays for (`gateDestCommitment`). The
 * destination is worked out here, and the note's opening (`units`, `blinding`) is checked against its commitment with `unitsOut` no
 * more than its units: the mint guest pays only a burn whose destination it can rebuild and whose note the minter can open, and a
 * burn it cannot pay is gone for good. A destination made elsewhere is taken as `dest` only with `rawDest: true`, unchecked. The
 * reveal then spends every commit output and every note in one transaction (`buildBurnReveal`). */
export function prepareBurn({ chainBinding, burns, carrierPriv, internalKey = TAP_NUMS, commitValue = 546, aux }) {
  const cb = bytes(chainBinding, 32, 'chain binding');
  if (!Array.isArray(burns) || burns.length === 0) fail('a burn names at least one note');
  if (burns.length > MAX_BURN_NOTES) fail(`a burn transaction burns at most ${MAX_BURN_NOTES} notes`);
  const items = burns.map((b) => {
    const note = noteOf(b.note, cb);
    if ((b.mint != null) === (b.dest != null)) fail('a burn names the pool note it pays for (mint), or a destination made elsewhere (dest, with rawDest)');
    if (b.dest != null && b.rawDest !== true) fail('a destination that was not built here is taken only with rawDest: nothing checks it before the note is burned');
    const dest = b.mint != null ? gateDestCommitment(b.mint) : bytes(b.dest, 32, 'dest commitment');
    if (isZero(dest)) fail('a burn names a destination');
    if (b.mint != null) {
      if (b.note.units == null || b.note.blinding == null) fail("a burn for a mint gives the note's opening (units and blinding): without it nobody can mint");
      if (!opensTo(note, b.note.units, b.note.blinding)) fail("the note's commitment does not open to the units and blinding given");
      if (BigInt(b.mint.unitsOut) > BigInt(b.note.units)) fail('a mint pays out no more than the burned note holds');
    }
    const body = burnBody({ asset: note.asset, poolRoot: b.poolRoot ?? ZERO32, nullifier: note.nullifier, dest, target: cb });
    const sig = bip340Sign(burnAuthMessage(cb, body, rawTxid(note.txid), note.vout), note.priv, aux);
    const envelope = concatBytes(body, sig);
    return { note, dest, envelope, commit: commitOutput({ payload: envelope, carrierPriv, internalKey, value: commitValue }) };
  });
  const ids = items.map((i) => outpointId(i.note));
  if (new Set(ids).size !== ids.length) fail('a note is named twice');
  return { flow: 'burn', chainBinding: cb, carrierPriv: bytes(carrierPriv, 32, 'carrier key'), items };
}

/** The burn reveal: vin 0..k-1 the carriers (commit outputs, `commitOutpoints` in plan order), vin k..2k-1 the notes, then own
 * funding inputs. Every input signs SIGHASH_DEFAULT (or SIGHASH_ALL); the outputs are the caller's.
 * The order is part of the burn. The relay tries each envelope, in input order, against every spent note it names that has no
 * burn yet, and stops for the whole transaction after MAX_BURN_NOTES signature checks (`relayBurns`). Notes of one nullifier (equal
 * amounts crossed out to one key) are told apart by that check alone: with carriers and notes in one order every envelope passes on
 * its first try, and in another order the checks run out (six such notes in reverse order record three burns; the other three are
 * retired with nothing recorded, and nothing brings them back). Whoever builds or signs a burn elsewhere (a PSBT tool, a wallet
 * that sorts its inputs) keeps the carriers and the notes in one order and runs `relayBurns` over the final bytes before it
 * broadcasts, as the last lines here do. */
export function buildBurnReveal(plan, { commitOutpoints, funding = [], outputs, sighash = SIGHASH_DEFAULT, version, locktime, aux }) {
  if (plan?.flow !== 'burn') fail('not a burn plan');
  if (!commitOutpoints || commitOutpoints.length !== plan.items.length) fail('one commit outpoint per burned note');
  const carriers = plan.items.map((it, i) => ownInput({ ...commitOutpoints[i], value: it.commit.value, priv: plan.carrierPriv, commit: it.commit, sighash }, 'carrier'));
  const notes = plan.items.map((it) => ownInput({ ...it.note, sighash }, 'note'));
  const fundingIns = ownFunding(funding, sighash, 'a burn reveal', 'is retired with nothing recorded, and with more than 255 note inputs no burn is recorded at all');
  const built = finish([...carriers, ...notes, ...fundingIns], outputs, { version, locktime, aux });
  const noteVins = notes.map((_, i) => carriers.length + i);
  const check = relayBurns(built.raw, plan.items.map((it, i) => ({ ...it.note, vin: noteVins[i], txidRaw: rawTxid(it.note.txid) })), plan.chainBinding);
  if (!check.wholeTx || check.burned.some((d, i) => !d || !same(d, plan.items[i].dest))) fail('the reveal would not burn every note it spends');
  return { ...built, noteVins, carrierVins: carriers.map((_, i) => i) };
}

/** The relay's burn rule (`gate_relay::tx_burns`) over a transaction and the live notes it spends ([{ vin, txidRaw, vout, asset,
 * authKey, nullifier }], ascending vin): when every note input signs the whole transaction, each note is burned by the first
 * 0x2B envelope, on any input, that names its nullifier, asset and this deployment and carries its owner's signature over that
 * note's outpoint; at most MAX_BURN_NOTES signatures are checked, one for each try of an envelope against a note that has no burn
 * yet, and at most MAX_BURN_NOTES envelopes for this deployment are read, whether or not they name a note. Returns
 * { wholeTx, burned: dest per note or null, checks, reads }. */
export function relayBurns(tx, notes, chainBinding) {
  const cb = bytes(chainBinding, 32, 'chain binding');
  const burned = notes.map(() => null);
  const wholeTx = noteInputsSignWholeTx(tx, notes.map((n) => n.vin));
  let checks = 0;
  let reads = 0;
  if (!wholeTx) return { wholeTx, burned, checks, reads };
  for (const { payload } of taprootEnvelopes(tx)) {
    if (checks >= MAX_BURN_NOTES || reads >= MAX_BURN_NOTES) break;
    const e = parseBurnEnvelope(payload);
    if (!e || !same(e.target, cb)) continue;
    reads += 1;
    // notes with one nullifier and asset (equal cross-outs to one key) are told apart by the burned outpoint in the signed
    // message, so an envelope is tried against each such note that has no burn yet, in input order, as `tx_burns` does
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      if (burned[i] || !same(n.nullifier, e.nullifier) || !same(n.asset, e.asset)) continue;
      checks += 1;
      if (!isZero(n.authKey) && bip340Verify(e.sig, burnAuthMessage(cb, e.body, n.txidRaw, n.vout), n.authKey)) { burned[i] = e.dest; break; }
      if (checks >= MAX_BURN_NOTES) break;
    }
  }
  return { wholeTx, burned, checks, reads };
}

// ── 0x39 bound transfer ──

/** Plans a bound transfer: `body` is the unsigned 0x39 envelope (target, asset, kernel, commitments, Bulletproofs+ range proof, as the wallet's
 * transfer kit builds it, its kernel over the notes in the order given), `notes` the live notes it spends in vin order, and
 * `outputKeys` the x-only key each new note is homed to, one per commitment (output i sits at vout i). Each note's key signs
 * `boundAuthMessage` and the signatures follow the body. The kernel and range proof are the kit's, and they are checked here over
 * these notes (`boundConserves`) before a commit output is made: the relay retires every note of a 0x39 that does not conserve. */
export function prepareBound({ chainBinding, body, notes, outputKeys, carrierPriv, internalKey = TAP_NUMS, commitValue = 546, aux }) {
  const cb = bytes(chainBinding, 32, 'chain binding');
  const b = bytes(body);
  const parsed = parseBoundEnvelopeSigned(b);
  if (!parsed) fail('not a 0x39 envelope body');
  if (parsed.sigs.length !== 0 || parsed.bodyLen !== b.length) fail('the 0x39 body already carries signatures');
  if (!same(parsed.target, cb)) fail('the 0x39 body targets another deployment');
  if (parsed.rangeProof.length !== bppProofLen(parsed.commitments.length)) fail('the 0x39 range proof is not a Bulletproofs+ proof over its outputs');
  if (!Array.isArray(notes) || notes.length === 0) fail('a bound transfer spends at least one note');
  if (notes.length > MAX_ENVELOPE_SPENDS) fail(`a bound transfer spends at most ${MAX_ENVELOPE_SPENDS} notes`);
  const ns = notes.map((n) => noteOf(n, cb));
  if (ns.some((n) => !same(n.asset, parsed.asset))) fail('every spent note is of the transfer asset');
  if (new Set(ns.map(outpointId)).size !== ns.length) fail('a note is named twice');
  if (!boundConserves({ asset: parsed.asset, notes: ns.map((n) => ({ txidRaw: rawTxid(n.txid), vout: n.vout, cx: n.cx, cy: n.cy })), commitments: parsed.commitments, rangeProof: parsed.rangeProof, kernelSig: parsed.kernelSig })) {
    fail('the 0x39 body does not conserve over these notes (its kernel or its range proof does not verify): the relay would retire every note it spends and onboard nothing');
  }
  if (!outputKeys || outputKeys.length !== parsed.commitments.length) fail('one output key per output commitment');
  const keys = outputKeys.map((k, i) => xonlyKey(k, `output key ${i}`));
  const msg = boundAuthMessage(cb, b, ns.map((n) => ({ txidRaw: rawTxid(n.txid), vout: n.vout })), keys);
  const envelope = concatBytes(b, ...ns.map((n) => bip340Sign(msg, n.priv, aux)));
  return { flow: 'bound', chainBinding: cb, carrierPriv: bytes(carrierPriv, 32, 'carrier key'), notes: ns, outputKeys: keys, envelope, commit: commitOutput({ payload: envelope, carrierPriv, internalKey, value: commitValue }) };
}

/** The bound reveal: vin 0 the carrier, vin 1..n the notes in plan order, then own funding; vout 0..N-1 P2TR to the planned keys
 * (`noteValues[i]` sats each, P2TR_DUST by default), then `outputs` (change).
 *
 * Funding. Every input of the transaction that is a live note counts as a note the transfer spends, and the kernel is over the
 * planned notes alone: one more live note among the inputs and the relay retires all of them and onboards nothing. Anyone can
 * home a live note on a P2TR key (an output of a 0x39 or of a 0x6F), so a P2TR coin of the wallet's may be one that somebody
 * else planted. A P2WPKH coin never is: only P2TR outputs are onboarded. So a funding input is P2WPKH, or a P2TR coin given with
 * `clean: true`, by which the caller says its creating transaction carries no 0x39 or 0x6F envelope on input 0 (the wallet's own
 * commit transaction's change is such a coin). Nothing here can check that. */
export function buildBoundReveal(plan, { commitOutpoint, funding = [], noteValues = null, outputs = [], sighash = SIGHASH_DEFAULT, version, locktime, aux }) {
  if (plan?.flow !== 'bound') fail('not a bound plan');
  const fundingIns = ownFunding(funding, sighash, 'a bound reveal', 'retires every note the transfer spends and onboards nothing');
  const carrier = ownInput({ ...commitOutpoint, value: plan.commit.value, priv: plan.carrierPriv, commit: plan.commit, sighash }, 'carrier');
  const notes = plan.notes.map((n) => ownInput({ ...n, sighash }, 'note'));
  const vals = noteValues ?? plan.outputKeys.map(() => P2TR_DUST);
  if (vals.length !== plan.outputKeys.length) fail('one value per bound output');
  const outs = [...plan.outputKeys.map((k, i) => ({ value: vals[i], script: p2trScript(k) })), ...outputs];
  const built = finish([carrier, ...notes, ...fundingIns], outs, { version, locktime, aux });
  const noteVins = notes.map((_, i) => 1 + i);
  const v = relayBound(built.raw, plan.notes.map((n, i) => ({ ...n, vin: noteVins[i], txidRaw: rawTxid(n.txid) })), plan.chainBinding);
  if (!v.ok) fail(`the reveal would not onboard: ${v.why}`);
  return { ...built, noteVins };
}

/** Whether a 0x39 conserves over the notes it spends, as the relay decides it (`verify_cxfer_bound_conservation`): the range proof
 * has a Bulletproofs+ proof's length for the outputs and verifies over them, and the kernel signature verifies under the x of
 * P = sum(inputs) - sum(outputs), over tacit-kernel-v1 (the asset, the spent outpoints in input order, the output commitments, and
 * a burned amount of zero), with P not the identity (outputs that sum to the inputs, with no new blinding, are refused).
 * `notes` = [{ txidRaw, vout, cx, cy }] in input order, `commitments` the outputs' 33-byte points. */
export function boundConserves({ asset, notes, commitments, rangeProof, kernelSig }) {
  try {
    if (notes.length === 0 || notes.length > 255 || commitments.length > 255) return false;
    if (rangeProof.length !== bppProofLen(commitments.length)) return false;
    const outs = commitments.map((c) => secp.ProjectivePoint.fromHex(bytesToHex(c)));
    const ins = notes.map((n) => secp.ProjectivePoint.fromAffine({ x: bytes32ToBigint(n.cx), y: bytes32ToBigint(n.cy) }));
    for (const p of ins) p.assertValidity();
    const sum = (ps) => ps.reduce((a, p) => a.add(p), secp.ProjectivePoint.ZERO);
    const excess = sum(ins).add(sum(outs).negate());
    if (excess.equals(secp.ProjectivePoint.ZERO)) return false;
    const msg = sha256(concatBytes(
      new TextEncoder().encode('tacit-kernel-v1'), asset, Uint8Array.of(notes.length),
      ...notes.map((n) => concatBytes(n.txidRaw, u32le(n.vout))),
      Uint8Array.of(commitments.length), ...commitments, new Uint8Array(8),
    ));
    if (!bip340Verify(kernelSig, msg, excess.toRawBytes(true).slice(1))) return false;
    return bppRangeVerify(outs, rangeProof);
  } catch { return false; }
}

/** The relay's 0x39 rule, without the kernel and range proof (`boundConserves`, which `prepareBound` holds a body to): input 0's envelope is a signed 0x39 for this deployment, every spent
 * note ([{ vin, txidRaw, vout, asset, authKey }], ascending vin) is of its asset and signs the whole transaction, each canonical
 * output is P2TR to a key that is a curve point, and one signature per note by the note's key verifies over `boundAuthMessage`. */
export function relayBound(tx, notes, chainBinding) {
  const cb = bytes(chainBinding, 32, 'chain binding');
  const env = extractTaprootEnvelope(tx);
  const p = env && parseBoundEnvelopeSigned(env);
  if (!p) return { ok: false, why: 'no 0x39 envelope on input 0' };
  if (notes.length < 1 || notes.length > MAX_ENVELOPE_SPENDS || !same(p.target, cb)) return { ok: false, why: 'target or spend count' };
  if (p.rangeProof.length !== bppProofLen(p.commitments.length)) return { ok: false, why: 'the range proof is not Bulletproofs+' };
  if (notes.some((n) => !same(n.asset, p.asset))) return { ok: false, why: 'asset' };
  const outs = readTx(tx).outputs;
  const keys = p.commitments.map((_, i) => { const k = outs[i] && p2trKeyOf(outs[i].spk); return k && isValidXonly(k) ? k : null; });
  if (keys.some((k) => !k)) return { ok: false, why: 'a canonical output is not P2TR to a key on the curve' };
  if (!noteInputsSignWholeTx(tx, notes.map((n) => n.vin))) return { ok: false, why: 'a note input does not sign the whole transaction' };
  if (p.sigs.length !== notes.length) return { ok: false, why: 'one signature per spent note' };
  const msg = boundAuthMessage(cb, env.slice(0, p.bodyLen), notes.map((n) => ({ txidRaw: n.txidRaw, vout: n.vout })), keys);
  if (!notes.every((n, i) => !isZero(n.authKey) && bip340Verify(p.sigs[i], msg, n.authKey))) return { ok: false, why: 'a note signature does not verify' };
  return { ok: true, outputKeys: keys };
}

// ── 0x6F cross-out mint ──

/** Plans the Bitcoin mint of a cross-out the gate's log holds: `claimId`, `asset` and `units` as the gate recorded them, and
 * `destKey` the x-only key the cross-out's dest commitment names (dest = btc_note_leaf(asset, units·H, destKey)); when the
 * gate's `destCommitment` is given it must be that leaf. The minted note is homed to output 0's P2TR key, so output 0 pays
 * `destKey`.
 *
 * The envelope is public and names no input: anyone can copy a pending 0x6F into a transaction of their own that pays output
 * 0 to the same key, and the first one folded consumes the claim. A wallet finds its minted note by claim id (the note at
 * output 0 of the folded transaction whose envelope names that claim), not by the txid of the reveal it broadcast. */
export function prepareCrossoutMint({ asset, claimId, units, destKey, destCommitment = null, carrierPriv, internalKey = TAP_NUMS, commitValue = 546 }) {
  const u = BigInt(units);
  if (u <= 0n || u >= 1n << 64n) fail('units are a non-zero 64-bit value');
  const a = bytes(asset, 32, 'asset');
  const claim = bytes(claimId, 32, 'claim id');
  const key = xonlyKey(destKey, 'destination key');
  const { cx, cy } = crossoutCommitment(u);
  const leaf = btcNoteLeaf(a, cx, cy, key);
  if (destCommitment != null && !same(bytes(destCommitment, 32, 'dest commitment'), leaf)) fail("the gate's cross-out names another note (asset, units or key)");
  const envelope = crossoutMintEnvelope({ asset: a, claimId: claim, cx, cy, units: u });
  return { flow: 'mint', asset: a, claimId: claim, units: u, destKey: key, cx, cy, leaf, carrierPriv: bytes(carrierPriv, 32, 'carrier key'), envelope, commit: commitOutput({ payload: envelope, carrierPriv, internalKey, value: commitValue }) };
}

/** The mint reveal: vin 0 the carrier, then own funding (no note inputs: a spent live note would be retired); vout 0 P2TR to
 * `destKey` (`mintValue` sats), then `outputs`.
 *
 * `admission` = { genesisHeight, tipHeight, times, entryTime } (exits.js crossoutMintReasons: the gate's genesis height, the Bitcoin
 * tip's height, the header times up to the tip and the cross-out's Ethereum block time) is required, and nothing is signed while
 * that rule gives a reason to wait: the guest folds a 0x6F only in a block whose cut-off has reached the cross-out's time, and a
 * reveal mined before that spends its fee and its commit output and mints nothing (the claim stays open, at the cost of a second
 * commit and reveal). The cut-off only rises, so a reveal built once the rule passes stays good. The header times are the caller's
 * read of Bitcoin: nothing here can check them. The error carries `reasons` and `wait: true`. */
export function buildCrossoutMintReveal(plan, { commitOutpoint, funding = [], mintValue = P2TR_DUST, outputs = [], sighash = SIGHASH_DEFAULT, version, locktime, aux, admission } = {}) {
  if (plan?.flow !== 'mint') fail('not a mint plan');
  if (admission == null || typeof admission !== 'object') fail('a mint reveal is built against the block time rule: give admission ({ genesisHeight, tipHeight, times, entryTime }), without which a mint mined too early would fold nothing');
  const reasons = crossoutMintReasons(admission);
  if (reasons.length) throw Object.assign(new Error(`btc-envelopes: the mint reveal is not built yet: ${reasons.join('; ')}`), { reasons, wait: true });
  const carrier = ownInput({ ...commitOutpoint, value: plan.commit.value, priv: plan.carrierPriv, commit: plan.commit, sighash }, 'carrier');
  const fundingIns = ownFunding(funding, sighash, 'a mint reveal', 'is retired with nothing recorded');
  const built = finish([carrier, ...fundingIns], [{ value: mintValue, script: p2trScript(plan.destKey) }, ...outputs], { version, locktime, aux });
  const env = extractTaprootEnvelope(built.raw);
  const m = env && parseCrossoutMintEnvelope(env);
  const k0 = p2trKeyOf(readTx(built.raw).outputs[0].spk);
  if (!m || !same(m.claimId, plan.claimId) || !k0 || !same(k0, plan.destKey)) fail('the reveal would not mint the planned note');
  return built;
}
