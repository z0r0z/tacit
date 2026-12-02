// Points for tETH held on Bitcoin: a campaign of its own with a pocket of its own (points-indexer.js setupBtcHold). Pure checks and counting here; storage and the
// day's tally in points-btchold-service.js.
//
// A holder registers notes: each one's outpoint and opening (amount, blinding), signed by the key that locks it (dapp/btchold-claim.js says what is signed). A note
// counts only if the reflection (the pool's proof of Bitcoin) holds it live as tETH with exactly that opening, so its amount is proven and it is bridge-backed, only if
// the signing key controls the output (P2WPKH, or the untweaked P2TR a bridged mint pays), and only if its value cannot leave while the output stays unspent: a note
// bound to the pool with an owner key can be spent there by a signature alone (SPEC 6.3, the fast lane), so it is refused. It earns for each UTC day it is held in full:
// registered before the day began, and when the day ends unspent on Bitcoin and still live in the reflection, so the same tETH can never count twice in a day.
// 1 point = 0.001 tETH held for a day.
import { sha256, ripemd160, keccak_256, bytesToHex, hexToBytes, concatBytes } from '../../../dapp/vendor/tacit-deps.min.js';
import { pedersenCommit, verifySchnorr } from '../../../dapp/bulletproofs.js';
import { btcHoldText, BTCHOLD_MAX_NOTES } from '../../../dapp/btchold-claim.js';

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
    if (amount <= 0n || amount >= 1n << 64n) throw new RegError('a note needs its amount');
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
  try { return verifySchnorr(hexToBytes(sig), msg, hexToBytes(pubkey.slice(2))); } catch { return false; }
}

// The reflection's names for a note: its outpoint key (keccak of the txid in internal order and the output) and its commitment hash (keccak of x and y).
export function outpointKey(txid, vout) {
  const le = new Uint8Array(4);
  new DataView(le.buffer).setUint32(0, vout, true);
  return '0x' + bytesToHex(keccak_256(concatBytes(hexToBytes(txid).reverse(), le)));
}
const be32 = (v) => hexToBytes(v.toString(16).padStart(64, '0'));
export function commitmentHash(amount, blinding) {
  const p = pedersenCommit(amount, BigInt('0x' + blinding)).toAffine();
  return '0x' + bytesToHex(keccak_256(concatBytes(be32(p.x), be32(p.y))));
}

// `live`: Map(outpoint key -> the reflection's live triple [key, commitment hash, asset, auth key, bound]). Why a note does not count, or null.
export function noteRefusal(note, live) {
  const t = live.get(outpointKey(note.txid, note.vout));
  if (!t) return 'not-proven';
  if (String(t[2]).toLowerCase() !== TETH_ASSET) return 'not-teth';
  if (Number(t[4]) && !/^0x0{64}$/.test(String(t[3]))) return 'can-leave';      // bound with an owner key: the fast lane can take it without a Bitcoin spend
  let h;
  try { h = commitmentHash(note.amount, note.blinding); } catch { return 'wrong-opening'; }
  return String(t[1]).toLowerCase() === h ? null : 'wrong-opening';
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
