// Post-quantum stealth exits: ERC-8441 scheme 3 (hybrid ML-KEM-768 + secp256k1) on the ERC-5564 Announcer. Off unless asked for (the chain client's
// `pq` option, the node's TACIT_PQ_EXITS=1, the leader's ANNOUNCE_PQ=1): a scheme 3 announcement is 1,121 bytes against scheme 1's 33.
//
// What it adds over scheme 1 (stealth-withdraw.js): a recorder who later solves secp256k1 still cannot link an announcement to the recipient's
// meta-address without also breaking ML-KEM-768. The ML-KEM-768 is the one Tacit's post-quantum memos use (vendor/tacit-pq.min.js, evm-pool-pq.js).
//
//   meta-address      spending_pk (33) ‖ viewing_pk_ec (33) ‖ ek (1,184)                 1,250 bytes, st:eth:0x… or the ERC-6538 registry, schemeId 3
//   ephemeralPubKey   epk (33) ‖ ct (1,088)                                               1,121 bytes
//   ss                SHA3-256("pq-stealth/hybrid-payment/v1" ‖ ss_ec ‖ ss_pq ‖ epk ‖ ct ‖ viewing_pk_ec ‖ ek), ss_ec = x of esk·viewing_pk_ec
//   one-time key      spending_pk + H(ss)·G, H(ss) = SHA-256("pq-stealth/offset/v1" ‖ ss), in 1..n-1
//   view tag          SHA-256("pq-stealth/view-tag/v1" ‖ ss)[0], metadata[0]
//   tracking key      viewing_ec (32) ‖ d (32) ‖ z (32); ML-KEM-768 keygen(d ‖ z) gives the decapsulation key
// Vectors from the erc8441-ts reference (github.com/siriusthemaster/erc8441-ts) are in tests/vectors/erc8441-scheme3-exit.json.
import { secp, sha256, keccak_256, concatBytes } from './vendor/tacit-deps.min.js';
import { ml_kem768 } from './vendor/tacit-pq.min.js';
import { sha3_256 } from './sha3.js';
import { REGISTRY, checksum } from './stealth-withdraw.js';

export const PQ_SCHEME_ID = 3;
export const PQ_SCHEME_TOPIC = '0x' + '3'.padStart(64, '0');
export const PQ_META_LEN = 1250, PQ_EPK_LEN = 1121, KEM_EK = 1184, KEM_CT = 1088;
const DS_COMBINER = 'pq-stealth/hybrid-payment/v1', DS_OFFSET = 'pq-stealth/offset/v1', DS_VIEW_TAG = 'pq-stealth/view-tag/v1';

const te = new TextEncoder();
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const hx = (b) => '0x' + hex(b);
const unhex = (h) => { const s = String(h).replace(/^0x/, ''); if (s.length % 2 || /[^0-9a-fA-F]/.test(s)) throw new Error('stealth-pq: not hex'); return Uint8Array.from(s.match(/../g) || [], (x) => parseInt(x, 16)); };
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const sel = (sig) => hex(keccak_256(te.encode(sig)).slice(0, 4));
const N = secp.CURVE.n, P = secp.ProjectivePoint;
const big = (b) => BigInt(hx(b));
const addressOfPoint = (pt) => checksum(hex(keccak_256(pt.toRawBytes(false).slice(1)).slice(12)));
const point = (b, what) => { if (b.length !== 33 || (b[0] !== 2 && b[0] !== 3)) throw new Error(`stealth-pq: ${what} is not a compressed point`); return P.fromHex(hex(b)); };

/// A scheme 3 meta-address (st:eth:0x + 2,500 hex, or bytes) → { spendingPk, viewingPk, ek, meta } with both points checked on the curve.
export function parsePqMeta(input) {
  const b = input instanceof Uint8Array ? input : unhex(String(input || '').trim().replace(/^st:eth:/i, ''));
  if (b.length !== PQ_META_LEN) throw new Error('stealth-pq: a scheme 3 meta-address is 1250 bytes');
  const spendingPk = b.slice(0, 33), viewingPk = b.slice(33, 66), ek = b.slice(66);
  point(spendingPk, 'the spending key'); point(viewingPk, 'the viewing key');
  return { spendingPk, viewingPk, ek, meta: hx(b) };
}
export const isPqMeta = (s) => /^(st:eth:)?(0x)?[0-9a-fA-F]{2500}$/i.test(String(s || '').trim());

const offsetOf = (ss) => { const h = big(sha256(concatBytes(te.encode(DS_OFFSET), ss))); return h > 0n && h < N ? h : null; };
const tagOf = (ss) => sha256(concatBytes(te.encode(DS_VIEW_TAG), ss))[0];
const combine = (ssEc, ssPq, epk, ct, viewingPk, ek) => sha3_256(concatBytes(te.encode(DS_COMBINER), ssEc, ssPq, epk, ct, viewingPk, ek));
const ecdhX = (sk, pk) => secp.getSharedSecret(sk, pk, true).slice(1);

/// Sender: the one-time address for a scheme 3 meta-address and the announcement's public half. `esk` and `m` (32 bytes each) only for tests.
export function deriveStealthPq(meta, { esk = null, m = null } = {}) {
  const { spendingPk, viewingPk, ek } = parsePqMeta(meta);
  for (let draw = 0; draw < 8; draw++) {
    const e = esk ? unhex(esk) : secp.utils.randomPrivateKey();
    const epk = secp.getPublicKey(e, true);
    const r = ml_kem768.encapsulate(ek, m ? unhex(m) : undefined);       // noble runs FIPS 203's encapsulation key check
    const ss = combine(ecdhX(e, viewingPk), r.sharedSecret, epk, r.cipherText, viewingPk, ek);
    const off = offsetOf(ss);
    if (off === null) { if (esk) throw new Error('stealth-pq: H(ss) out of range for the given randomness'); continue; }
    const pt = point(spendingPk, 'the spending key').add(P.BASE.multiply(off));
    return { stealthAddress: addressOfPoint(pt), ephemeralPublicKey: hx(concatBytes(epk, r.cipherText)), viewTag: hx(Uint8Array.of(tagOf(ss))) };
  }
  throw new Error('stealth-pq: no usable randomness');
}

/// The fields a spend carries (POST /spend `announce`, scheme 3) and what the wallet keeps.
export function stealthExitPq(meta, test = {}) {
  const d = deriveStealthPq(meta, test);
  return { to: d.stealthAddress, announce: { scheme: PQ_SCHEME_ID, ephemeralPublicKey: d.ephemeralPublicKey, viewTag: d.viewTag }, kept: { ...d, scheme: PQ_SCHEME_ID, meta: parsePqMeta(meta).meta } };
}

/// ERC-6538 under schemeId 3: the 1,250-byte meta-address an address registered, or null.
export async function pqMetaOf(address, rpcCall) {
  const data = '0x' + sel('stealthMetaAddressOf(address,uint256)') + word(BigInt(checksum(address))) + word(PQ_SCHEME_ID);
  const r = String(await rpcCall('eth_call', [{ to: REGISTRY, data }, 'latest']) || '0x').replace(/^0x/, '');
  if (r.length < 128) return null;
  const off = Number(BigInt('0x' + r.slice(0, 64))), len = Number(BigInt('0x' + r.slice(off * 2, off * 2 + 64)));
  if (len !== PQ_META_LEN) return null;
  try { return parsePqMeta(r.slice(off * 2 + 64, off * 2 + 64 + len * 2)).meta; } catch { return null; }
}

// ---- receive side ----

/// The recipient's scanner from its tracking key (viewing_ec ‖ d ‖ z) and spending public key.
export function pqScanner(trackingKey, spendingPk) {
  const t = unhex(trackingKey);
  if (t.length !== 96) throw new Error('stealth-pq: a tracking key is 96 bytes');
  const v = t.slice(0, 32), { publicKey: ek, secretKey: dk } = ml_kem768.keygen(t.slice(32));
  return { v, viewingPk: secp.getPublicKey(v, true), ek, dk, spendingPk: unhex(spendingPk) };
}

/// One scheme 3 announcement (its stealth address, ephemeralPubKey, metadata) → { stealthAddress, ss } when it is the scanner's, else null.
/// A malformed one is a skip, never an error; the announced address decides, not the view tag alone.
export function openPq(sc, { stealthAddress, ephemeralPublicKey, metadata }) {
  try {
    // sizes first, on the text: anyone may announce, and a huge one must not be decoded to find out it is the wrong size
    const hl = (x) => String(x ?? '').replace(/^0x/, '').length;
    if (hl(ephemeralPublicKey) !== PQ_EPK_LEN * 2 || hl(metadata) < 2 || hl(metadata) > 2048) return null;
    const e = unhex(ephemeralPublicKey), md = unhex(metadata);
    if (e.length !== PQ_EPK_LEN || md.length < 1) return null;
    const epk = e.slice(0, 33), ct = e.slice(33);
    point(epk, 'epk');
    const ss = combine(ecdhX(sc.v, epk), ml_kem768.decapsulate(ct, sc.dk), epk, ct, sc.viewingPk, sc.ek);
    if (tagOf(ss) !== md[0]) return null;
    const off = offsetOf(ss);
    if (off === null) return null;
    const a = addressOfPoint(point(sc.spendingPk, 'the spending key').add(P.BASE.multiply(off)));
    return a.toLowerCase() === String(stealthAddress).toLowerCase() ? { stealthAddress: a, ss: hx(ss) } : null;
  } catch { return null; }
}

/// The one-time private key for a match: (spending_sk + H(ss)) mod n.
export const pqStealthKey = (spendingSk, ss) => '0x' + ((big(unhex(spendingSk)) + offsetOf(unhex(ss))) % N).toString(16).padStart(64, '0');

/// Announcer logs → the scheme 3 payments `sc` can open, each with its one-time private key when `spendingSk` is given.
export function scanStealthPq(logs, sc, spendingSk = null) {
  const out = [];
  for (const l of logs || []) {
    try {
      const t = l.topics || [];
      if (BigInt(t[1]) !== 3n) continue;
      const d = String(l.data).replace(/^0x/, ''), at = (o) => Number(BigInt('0x' + d.slice(o * 2, o * 2 + 64)));
      const bytesAt = (o) => '0x' + d.slice(o * 2 + 64, o * 2 + 64 + at(o) * 2);
      const a = { stealthAddress: checksum(String(t[2]).slice(-40)), ephemeralPublicKey: bytesAt(at(0)), metadata: bytesAt(at(32)) };
      const m = openPq(sc, a);
      if (!m) continue;
      const md = a.metadata.slice(2), s = md.slice(2, 10);
      const token = s === 'a9059cbb' ? checksum(md.slice(10, 50)) : s === 'eeeeeeee' ? 'ETH' : null;
      out.push({ ...a, caller: checksum(String(t[3]).slice(-40)), viewTag: '0x' + md.slice(0, 2), token, amount: token && md.length >= 114 ? BigInt('0x' + md.slice(50, 114)) : null,
        ...(spendingSk ? { stealthPrivateKey: pqStealthKey(spendingSk, m.ss) } : {}) });
    } catch { /* a log that does not read is a skip */ }
  }
  return out;
}
