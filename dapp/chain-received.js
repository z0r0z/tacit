// A record of the payments a Tacit chain account has been paid, kept on the device that saw them (the chain's notes carry no time or block of their own,
// so a wallet can only say when it first saw one). Pure: the page hands in what it read (the notes it holds, the payments the leader is still holding
// for it, the chain's height) and a store, and this keeps the list, one line a payment, newest last.
//
//   state = { v: 1, base: bool, known: [short leaf keys], list: [{ k, units, at, h }] }
//
// `units` is the payment in TAC units (1e-8) the moment it was first seen, a decimal string; `at` is that moment (ms); `h` the chain's height when the
// payment was first seen LANDED (null while the leader still holds it). The first look of a device only learns the notes it already holds (`base`):
// those are the account's past, not payments this list can date. A note the account made itself (a change note, a merge, a shield) is never listed.

export const RECV_KEY = 'tacit-chain-received-v1';
export const RECV_MAX = 3000;
export const RECV_KNOWN_MAX = 20000;

const short = (key) => String(key).replace(/^0x/, '').toLowerCase().slice(0, 16);
const blank = () => ({ v: 1, base: false, known: [], list: [] });
const storeKey = (pub) => `${RECV_KEY}:${String(pub).replace(/^0x/, '').toLowerCase()}`;

export function recvLoad(store, pub) {
  try {
    const s = JSON.parse(store?.getItem(storeKey(pub)) || 'null');
    if (!s || s.v !== 1 || !Array.isArray(s.known) || !Array.isArray(s.list)) return blank();
    return { v: 1, base: !!s.base, known: s.known.filter((x) => typeof x === 'string'), list: s.list.filter((e) => e && typeof e.k === 'string' && /^\d+$/.test(String(e.units)) && Number.isFinite(e.at)) };
  } catch { return blank(); }
}
export function recvSave(store, pub, st) {
  try { store?.setItem(storeKey(pub), JSON.stringify(st)); return true; } catch { return false; }
}

/// What a look at the chain found. `notes`: the notes the account holds after a scan that went through, [{ key, units }] (null when none was read); `pending`: the payments the leader holds for it, same shape.
/// `own(key)` says a note is the account's own work. `height`: the chain's height, or null. `at`: now (ms). Changes `st`; returns the payments newly
/// listed ([{ k, units, at, h }]) those listed before whose block is now known (`landed`), and whether anything changed (to save).
export function recvSee(st, { notes = null, pending = [], own = () => false, height = null, at = Date.now() } = {}) {
  const known = new Set(st.known), have = new Map(st.list.map((e) => [e.k, e])), added = [], landed = [];
  let changed = false;
  const h = Number.isSafeInteger(height) && height >= 0 ? height : null;
  const learn = (k) => { if (known.has(k)) return false; known.add(k); st.known.push(k); changed = true; return true; };
  // a payment the leader holds is someone else's by what it is (a shield waits on its deposit and the account's own spends are skipped by `own`)
  for (const n of pending) {
    const k = short(n.key);
    if (own(n.key) || have.has(k) || !(BigInt(n.units) > 0n)) continue;
    learn(k);
    const e = { k, units: String(n.units), at, h: null };
    st.list.push(e); have.set(k, e); added.push(e); changed = true;
  }
  // `notes` is null for a look that only asked the leader (nothing was scanned, so nothing may be learnt as the account's past)
  const first = !st.base && !!notes;
  for (const n of notes || []) {
    const k = short(n.key), e = have.get(k);
    if (e) { if (e.h == null && h != null) { e.h = h; landed.push(e); changed = true; } learn(k); continue; }
    const fresh = learn(k);
    if (!fresh || first || own(n.key) || !(BigInt(n.units) > 0n)) continue;
    const x = { k, units: String(n.units), at, h };
    st.list.push(x); have.set(k, x); added.push(x); changed = true;
  }
  if (first) { st.base = true; changed = true; }
  if (st.list.length > RECV_MAX) st.list.splice(0, st.list.length - RECV_MAX);
  if (st.known.length > RECV_KNOWN_MAX) st.known.splice(0, st.known.length - RECV_KNOWN_MAX);
  return { added, landed, changed };
}

/// The list newest first, ready to show: [{ k, units (bigint), at, h }].
export const recvRows = (st) => [...st.list].reverse().map((e) => ({ k: e.k, units: BigInt(e.units), at: e.at, h: e.h }));

const plain = (units) => { const v = BigInt(units), w = v / 100000000n, f = String(v % 100000000n).padStart(8, '0').replace(/0+$/, ''); return f ? `${w}.${f}` : String(w); };
/// The whole list as CSV, oldest first: when it was first seen (UTC), the amount in TAC, the Tacit block it was seen in (empty while unlanded).
export function recvCsv(st) {
  const rows = st.list.map((e) => `${new Date(e.at).toISOString()},${plain(e.units)},${e.h ?? ''}`);
  return ['seen_utc,amount_tac,tacit_block', ...rows].join('\n') + '\n';
}
