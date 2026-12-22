// Points for tETH held on Bitcoin: a campaign of its own with a pocket of its own (points-indexer.js setupBtcHold). Pure checks and counting here; storage and the
// day's tally in points-btchold-service.js.
//
// A holder registers notes: each one's outpoint and opening (amount, blinding), signed by the key that locks it (dapp/btchold-claim.js says what is signed). A note
// counts only if the reflection (the pool's proof of Bitcoin) holds it live as tETH with exactly that opening, so its amount is proven and it is bridge-backed, only if
// the signing key controls the output (P2WPKH, or the untweaked P2TR a bridged mint pays), and only if its value cannot leave while the output stays unspent: a note
// bound to the pool with an owner key can be spent there by a signature alone (SPEC 6.3, the fast lane), so it counts only while the pool has not recorded it spent,
// and only if bound to this pool, whose record can be watched (a note made ready to come back fast). The proof trails Bitcoin by hours, so a note
// it has not reached yet may be registered too; it counts for nothing until the reflection holds it as registered (points-btchold-service.js). It earns for each UTC day
// it is held in full: registered before the day began, and when the day ends unspent on Bitcoin and still live in the reflection, so the same tETH can never count
// twice in a day. 1 point = 0.001 tETH held for a day.
//
// Self-contained: the service's image holds worker-relay alone (no dapp/), so the signed text, the commitment and the signature check are written here and held equal
// to the dapp's by the tests (tests/points-btchold.test.mjs).
import { sha256 } from '@noble/hashes/sha2.js';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes, concatBytes } from '@noble/hashes/utils';
import * as secp from '@noble/secp256k1';

const Pt = secp.ProjectivePoint, N = secp.CURVE.n, FIELD = secp.CURVE.p;
// the pool's second generator (SPEC §2): a commitment is amount·H + blinding·G
const H = Pt.fromHex('02bd7bf40fb5db2f7e0a1e8660ca13df55bb0d9f904e36e6297361f00376865e56');
const mul = (pt, k) => { const s = ((k % N) + N) % N; return s === 0n ? Pt.ZERO : pt.multiply(s); };
const num = (b) => BigInt('0x' + bytesToHex(b));
export const commitPoint = (amount, blinding) => mul(H, BigInt(amount)).add(mul(Pt.BASE, BigInt(blinding)));

// BIP-340: a signature (R.x ‖ s) of a 32-byte message under an x-only key
export function verifyBip340(sig, msg, xonly) {
  if (sig.length !== 64 || msg.length !== 32 || xonly.length !== 32) return false;
  const rx = sig.slice(0, 32), s = num(sig.slice(32));
  if (s >= N || num(xonly) >= FIELD) return false;
  let key;
  try { key = Pt.fromHex('02' + bytesToHex(xonly)); } catch { return false; }
  const tag = sha256(new TextEncoder().encode('BIP0340/challenge'));
  const e = num(sha256(concatBytes(tag, tag, rx, xonly, msg))) % N;
  const R = mul(Pt.BASE, s).add(mul(key, e).negate());
  if (R.equals(Pt.ZERO)) return false;
  const r = R.toRawBytes(true);
  return r[0] === 2 && bytesToHex(r.slice(1)) === bytesToHex(rx);
}

// The text a holder signs, as the page writes it (dapp/btchold-claim.js).
export const BTCHOLD_TAG = 'tacit-points:teth-btc:v1';
export const BTCHOLD_MAX_NOTES = 20;
const bare = (h) => String(h).toLowerCase().replace(/^0x/, '');
export function btcHoldText({ address, notes }) {
  return [BTCHOLD_TAG, String(address).toLowerCase(), ...notes.map((n) => `${bare(n.txid)}:${Number(n.vout)}:${BigInt(n.amount)}:${bare(n.blinding)}`)].join('\n');
}

export const TETH_ASSET = '0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34';
export const UNIT = 100_000n;                 // 0.001 tETH (8 decimals): the smallest amount a bridge to Bitcoin moves
export const MAX_DAY_UNITS = 1_000_000;       // the most one address counts in a day (1,000 tETH): the feed campaign's own guard
export class RegError extends Error {}

const HEX64 = /^[0-9a-f]{64}$/;

export function parseRegistration(body) {
  if (!body || typeof body !== 'object') throw new RegError('send a registration');
  const address = String(body.address ?? '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(address)) throw new RegError('address must be an Ethereum address');
  const pubkey = String(body.pubkey ?? '').toLowerCase();
  if (!/^0[23][0-9a-f]{64}$/.test(pubkey)) throw new RegError('pubkey must be a compressed public key');
  const sig = String(body.sig ?? '').toLowerCase();
  if (!/^[0-9a-f]{128}$/.test(sig)) throw new RegError('sig must be a 64-byte signature');
  if (!Array.isArray(body.notes) || !body.notes.length || body.notes.length > BTCHOLD_MAX_NOTES) throw new RegError(`list 1 to ${BTCHOLD_MAX_NOTES} notes`);
  const seen = new Set();
  const notes = body.notes.map((n) => {
    const txid = String(n?.txid ?? '').toLowerCase(), vout = Number(n?.vout), blinding = String(n?.blinding ?? '').toLowerCase().replace(/^0x/, '');
    let amount = -1n;
    try { amount = BigInt(n?.amount); } catch { /* refused below */ }
    if (!HEX64.test(txid) || !Number.isInteger(vout) || vout < 0 || vout > 0xffff) throw new RegError('a note needs its txid and output');
    if (amount < 0n || amount >= 1n << 64n) throw new RegError('a note needs its amount');      // zero is a real padding output: refused on its own, not the whole list
    if (!HEX64.test(blinding)) throw new RegError('a note needs its blinding');
    const outpoint = `${txid}:${vout}`;
    if (seen.has(outpoint)) throw new RegError('a note is listed twice');
    seen.add(outpoint);
    return { txid, vout, amount, blinding, outpoint };
  });
  return { address, pubkey, sig, notes };
}

export function signatureHolds({ address, pubkey, sig, notes }) {
  const msg = sha256(new TextEncoder().encode(btcHoldText({ address, notes })));
  try { return verifyBip340(hexToBytes(sig), msg, hexToBytes(pubkey.slice(2))); } catch { return false; }
}

// The reflection's names for a note: its outpoint key (keccak of the txid in internal order and the output) and its commitment hash (keccak of x and y).
export function outpointKey(txid, vout) {
  const le = new Uint8Array(4);
  new DataView(le.buffer).setUint32(0, vout, true);
  return '0x' + bytesToHex(keccak_256(concatBytes(hexToBytes(txid).reverse(), le)));
}
const be32 = (v) => hexToBytes(v.toString(16).padStart(64, '0'));
export function commitmentHash(amount, blinding) {
  const p = commitPoint(amount, BigInt('0x' + blinding)).toAffine();
  return '0x' + bytesToHex(keccak_256(concatBytes(be32(p.x), be32(p.y))));
}

// Why the reflection's live triple [key, commitment hash, asset, auth key, bound] for a note does not count it, given the hash of the registered opening, or null.
// 'can-leave' (bound with an owner key: the fast lane can take it with no Bitcoin spend) is last, so a note refused for that alone has the right asset and opening.
export function tripleRefusal(t, hash) {
  if (String(t[2]).toLowerCase() !== TETH_ASSET) return 'not-teth';
  if (String(t[1]).toLowerCase() !== hash) return 'wrong-opening';
  return Number(t[4]) && !/^0x0{64}$/.test(String(t[3])) ? 'can-leave' : null;
}

// `live`: Map(outpoint key -> live triple). Why a note does not count, or null.
export function noteRefusal(note, live) {
  const t = live.get(outpointKey(note.txid, note.vout));
  if (!t) return 'not-proven';
  let h = '';
  try { h = commitmentHash(note.amount, note.blinding); } catch { /* no hash matches */ }
  return tripleRefusal(t, h);
}

// The pool's names for a note bound to it (dapp/confidential-pool.js btcNoteLeafBound and nullifier): when the fast lane takes the note to Ethereum, the pool
// records this nullifier spent, though the Bitcoin output stays unspent.
const h32 = (h) => hexToBytes(bare(h).padStart(64, '0'));
export function boundNullifier({ asset = TETH_ASSET, amount, blinding, authKey, binding }) {
  const p = commitPoint(amount, BigInt('0x' + bare(blinding))).toAffine();
  const leaf = keccak_256(concatBytes(h32(asset), be32(p.x), be32(p.y), h32(authKey), h32(binding), new TextEncoder().encode('tacit-btc-note-bound')));
  return '0x' + bytesToHex(keccak_256(concatBytes(leaf, new TextEncoder().encode('spent'))));
}
// the pool's name in a bound note (dapp/confidential-pool-ux.js chainBindingHex)
export const chainBinding = (chainId, pool) => '0x' + bytesToHex(keccak_256(hexToBytes(BigInt(chainId).toString(16).padStart(64, '0') + bare(pool).padStart(40, '0'))));
// A transaction's Tacit envelope payload, or null: it sits in the first input's witness as <key> CHECKSIG FALSE IF <magic> <version> <payload pushes> ENDIF,
// and the payload begins with the opcode.
export function tacitPayload(tx) {
  const script = tx?.vin?.[0]?.witness?.[1];
  if (!script) return null;
  let b;
  try { b = hexToBytes(String(script)); } catch { return null; }
  if (b.length < 36 || b[0] !== 32 || b[33] !== 0xac || b[34] !== 0x00 || b[35] !== 0x63) return null;
  const pushes = [];
  for (let p = 36; p < b.length;) {
    const op = b[p++];
    if (op === 0x68) break;
    let n;
    if (op >= 1 && op <= 75) n = op;
    else if (op === 0x4c) n = b[p++];
    else if (op === 0x4d) { n = b[p] | (b[p + 1] << 8); p += 2; }
    else if (op === 0x00) n = 0;
    else return null;
    pushes.push(b.slice(p, p + n)); p += n;
  }
  return pushes.length > 2 ? concatBytes(...pushes.slice(2)) : null;
}

// The pool a transaction's envelope binds its notes to (T_CXFER_BOUND, 0x39: the opcode, then the target), or null.
export function boundTarget(tx) {
  const payload = tacitPayload(tx);
  return payload && payload.length >= 33 && payload[0] === 0x39 ? '0x' + bytesToHex(payload.slice(1, 33)) : null;
}

// the output script is one this key alone spends: its P2WPKH address, or its untweaked x-only as a Taproot output (where a bridged mint pays)
export function lockedByKey(scriptHex, pubkey) {
  const s = String(scriptHex ?? '').toLowerCase();
  return s === '0014' + bytesToHex(ripemd160(sha256(hexToBytes(pubkey)))) || s === '5120' + pubkey.slice(2);
}

// What the chain says spent a note (an esplora outspend), for `day`: unspent, or spent in a block after the day ended. A spend not yet in a block does not count.
export function heldThroughDay(spend, day) {
  if (!spend || typeof spend.spent !== 'boolean') throw new Error('the spend of a note could not be read');
  if (!spend.spent) return true;
  return !!spend.status?.confirmed && Number(spend.status.block_time) >= (day + 1) * 86400;
}

export function unitsOf(sum) {
  const u = sum / UNIT;
  return u > BigInt(MAX_DAY_UNITS) ? MAX_DAY_UNITS : Number(u);
}
