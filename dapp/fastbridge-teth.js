// tETH brought back through a provider: the fast bridge (adaptor-xswap.js) for a token the pool mints on Bitcoin. The reflection (the pool's proof of
// Bitcoin) folds a plain transfer of TAC only, so here the lock, the claim and the refund are bound transfers (T_CXFER_BOUND, btc-bind.js boundKit),
// and the Ethereum side is the pool's ether.
//
// A provider pays on Ethereum for a lock it will take on Bitcoin hours before the reflection reaches it, so it takes a lock only when the reflection will
// fold it: a bound transfer of tETH naming this pool, every note input signing every output (reflect.rs, `dest_bound`), and every note input already in
// the reflection's live set, with the commitment the lock spends, unable to leave by another road. A bound note at a Taproot address can be spent
// into the pool by its key's signature alone (SPEC 6.3), so a lock spending one could be paid out twice: such a note is refused. It goes back to Ethereum
// by itself, with no provider.
//
// Pure: reads come in as arguments. The page and the provider use the same rules, so a page does not build a lock its provider would refuse.

import { keccak_256, bytesToHex, hexToBytes, concatBytes } from './vendor/tacit-deps.min.js';
import { pedersenCommit } from './bulletproofs.js';
import { bytesToPoint } from './bulletproofs-plus.js';
import { makeAdaptorBtcTx } from './adaptor-btc-tx.js';
import { boundKit, T_CXFER_BOUND } from './btc-bind.js';

export const TETH_ASSET = '3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34';

const strip = (h) => String(h ?? '').replace(/^0x/, '').toLowerCase();
const ZERO32 = /^0{64}$/;

// The Bitcoin transactions of a tETH swap: the fast bridge's own, as bound transfers homed to the pool `binding` names. `claimToTaproot` (a provider):
// what it takes lands at its Taproot address, where a bound note goes back to Ethereum by itself once the reflection has it (SPEC 6.3).
export const tethBtcTx = ({ prims, kit, binding, claimToTaproot = false }) =>
  makeAdaptorBtcTx({ prims, kit: boundKit(kit, binding), claimTo: claimToTaproot ? prims.p2trScript(prims.wallet.xonly()) : null });

// The reflection's names for a note: its outpoint key (keccak of the txid in internal order and the output) and its commitment hash (keccak of x and y).
export function outpointKey(txid, vout) {
  const le = new Uint8Array(4);
  new DataView(le.buffer).setUint32(0, vout >>> 0, true);
  return '0x' + bytesToHex(keccak_256(concatBytes(hexToBytes(strip(txid)).reverse(), le)));
}
export function commitmentHashOf(point) {
  const u = point.toRawBytes(false);
  return '0x' + bytesToHex(keccak_256(u.slice(1, 65)));
}
const openingHash = (amount, blinding) => commitmentHashOf(pedersenCommit(BigInt(amount), BigInt(blinding)));

// /reflection/live as a map from outpoint key to [key, commitment hash, asset, auth key, bound]
export function liveMapOf(json) {
  if (!Array.isArray(json?.liveTriples)) throw new Error('the live set has no notes');
  return new Map(json.liveTriples.map((t) => [String(t[0]).toLowerCase(), t]));
}

// Why the live entry for a note does not let it into a lock, or null.
export function noteRefusal(entry, hash, asset = TETH_ASSET) {
  if (!entry) return 'unproven';
  if (strip(entry[2]) !== asset) return 'not-teth';
  if (String(entry[1]).toLowerCase() !== hash) return 'mismatch';
  return Number(entry[4]) && !ZERO32.test(strip(entry[3])) ? 'can-leave' : null;
}

// Of a key's notes ({ txid, vout, amount, blinding }), the ones a lock may spend, and why each of the others may not.
export function sortNotes(notes, live, asset = TETH_ASSET) {
  const ok = [], held = [];
  for (const n of notes) {
    const why = noteRefusal(live.get(outpointKey(n.txid, n.vout)), openingHash(n.amount, n.blinding), asset);
    if (why) held.push({ ...n, why }); else ok.push(n);
  }
  return { ok, held };
}

// The guest's rule for a note input's signature (cxfer-core sig_binds_all_outputs): a 64-byte Taproot signature, or one ending in SIGHASH_ALL.
export function signsAllOutputs(witnessHex) {
  const w = String(witnessHex || '');
  if (!w) return false;
  return w.length === 128 || (parseInt(w.slice(-2), 16) & 0x7f) === 0x01;
}

// The provider machine's `policy.screen` for tETH (fastbridge-el.js): { why, retry } to refuse a lock, null to go on.
//   binding   the pool's chain binding          live()     the live set as liveMapOf makes it, read now
//   tacit     txOutputEnvelope, getParentEnvelopeData       fetchTx(txid)   an esplora transaction
export function tethLockScreen({ binding, live, tacit, fetchTx, asset = TETH_ASSET }) {
  const no = (why, retry = false) => ({ why, retry });
  return async (inputs, { tx = null, vout = 0 } = {}) => {
    if (!tx || !inputs.length) return no('the lock transaction was not read', true);
    const env = tacit.txOutputEnvelope(tx);
    const p = env && env.payload;
    if (!p || env.opcode !== T_CXFER_BOUND || p.length < 65 || bytesToHex(p.slice(1, 33)) !== strip(binding)) return no('the lock is not a bound transfer to this pool');
    if (bytesToHex(p.slice(33, 65)) !== asset) return no('the lock is not a transfer of tETH');
    if (!tx.vin.slice(1).every((i) => signsAllOutputs(i.witness && i.witness[0]))) return no('a note of the lock does not sign every output');
    const set = await live();
    // the reflection may already have passed the lock's block: then its inputs are gone from the set and the lock itself is in it
    const spk = strip(tx.vout[vout]?.scriptpubkey);
    const own = set.get(outpointKey(tx.txid, vout));
    if (own && strip(own[2]) === asset && spk.startsWith('5120') && strip(own[3]) === spk.slice(4)) return null;
    for (const i of inputs) {
      const parent = await fetchTx(i.txid);
      const penv = parent && tacit.txOutputEnvelope(parent);
      const data = penv ? await tacit.getParentEnvelopeData(penv, i.vout, i.txid) : null;
      if (!data) return no('a note of the lock could not be read just now', true);
      const why = noteRefusal(set.get(outpointKey(i.txid, i.vout)), commitmentHashOf(bytesToPoint(data.commitment)), asset);
      if (why === 'unproven') return no('the bridge\'s proof has not reached a note of this lock yet', true);
      if (why === 'can-leave') return no('a note of this lock can leave for Ethereum by itself, so it cannot be locked');
      if (why) return no('a note of this lock is not one the bridge\'s proof holds as tETH');
    }
    return null;
  };
}

// The live set read through the Tacit API, kept for `keepMs`.
export function liveReader({ base = 'https://api.tacit.finance', network = 'mainnet', fetchImpl = (...a) => fetch(...a), keepMs = 60000 } = {}) {
  let had = null;
  return async () => {
    if (had && Date.now() - had.at < keepMs) return had.map;
    const r = await fetchImpl(`${base.replace(/\/$/, '')}/reflection/live?network=${network}`, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`the live set could not be read (${r.status})`);
    had = { at: Date.now(), map: liveMapOf(await r.json()) };
    return had.map;
  };
}
