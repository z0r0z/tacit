// What the page says about money that has not landed yet, and what a balance has earned. Pure parts and a small journal, no network and no wasm:
// starfish-v2-wallet.js feeds them what its verified scan saw. tests/starfish-activity.test.mjs runs this under node.

const hexOf = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const live32 = (b) => b.length === 32 && b.some(Boolean);

// What identifies a posted spend in a landed block: its deposit's body, or the leaves it makes (with the nullifiers it uses, to tell a spend of
// the same notes by someone else). `p` is the posted bytes: anchor, asset, flags, a deposit's shares/amount/body, then the ten public words.
export function marksOf(p) {
  const deposit = p[64] & 1, at = 65 + (deposit ? 48 : 0);
  if (p.length < at + 10 * 32) return null;
  const word = (i) => p.subarray(at + i * 32, at + (i + 1) * 32);
  const words = (ids) => ids.map(word).filter(live32).map(hexOf);
  return { body: deposit ? hexOf(p.subarray(81, 113)) : null, out: words([5, 6]), nf: words([3, 4]) };
}

const key = (short) => `tacit-v2-activity:${short}`;
export function readRows(storage, short) {
  try {
    const rows = JSON.parse(storage.getItem(key(short)) || '[]');
    return Array.isArray(rows) ? rows.filter((r) => r && r.id && r.marks && /^\d+$/.test(String(r.units))) : [];
  } catch { return []; }
}
function writeRows(storage, short, rows) {
  try { storage.setItem(key(short), JSON.stringify(rows)); } catch { /* the display is all that is lost */ }
}
const same = (a, b) => (a.marks.body ? a.marks.body === b.marks.body : !b.marks.body && a.marks.out.join() === b.marks.out.join());
export function addRow(storage, short, row) {
  if (!storage || !row.id || !row.marks) return;
  writeRows(storage, short, [...readRows(storage, short).filter((r) => !same(r, row)), { ...row, units: String(row.units), state: 'open' }]);
}
export function renameRow(storage, short, from, to) {
  if (!storage) return;
  writeRows(storage, short, readRows(storage, short).map((r) => (String(r.id) === String(from) ? { ...r, id: to } : r)));
}
/// A deposit whose Ethereum transaction never went through: shown once ("nothing was taken"), then it goes by itself after NOTMADE_SHOWN_MS.
export function markNotMade(storage, short, id, now = Date.now()) {
  if (!storage) return;
  writeRows(storage, short, readRows(storage, short).map((r) => (String(r.id) === String(id) ? { ...r, state: 'notmade', endedAt: now } : r)));
}
export const NOTMADE_SHOWN_MS = 10 * 60_000;
/// A deposit that was made, is held no more and no block took: it went back to its refund address. The row says so until it is dismissed (and reads as
/// landed if the scan finds it in a block after all).
export function markReturned(storage, short, id) {
  if (!storage) return;
  writeRows(storage, short, readRows(storage, short).map((r) => (String(r.id) === String(id) ? { ...r, state: 'returned' } : r)));
}
export function dropRow(storage, short, id) {
  if (!storage) return;
  writeRows(storage, short, readRows(storage, short).filter((r) => String(r.id) !== String(id)));
}

export const LANDED_SHOWN_MS = 10 * 60_000;
// Where each row stands now. `seen` is what the verified scan has taken: { leaves, nullifiers, deposits } as sets of bare hex. A row is landed only
// when its own output (or deposit) is in a verified block; what the node says can make it refused, never landed.
export async function settleRows(rows, seen, { txStatus, receipt, now = Date.now() }) {
  const out = [];
  for (const r of rows) {
    const landed = r.marks.body ? seen.deposits.has(r.marks.body) : r.marks.out.some((l) => seen.leaves.has(l));
    if (landed) {
      const landedAt = r.landedAt || now;
      if (now - landedAt < LANDED_SHOWN_MS) out.push({ ...r, state: 'landed', landedAt });
      continue;
    }
    if (r.state === 'notmade') { if (now - Number(r.endedAt || now) < NOTMADE_SHOWN_MS) out.push(r); continue; }
    if (r.state === 'returned') { out.push(r); continue; }
    if (!r.marks.body && r.marks.nf.some((n) => seen.nullifiers.has(n))) { out.push({ ...r, state: 'superseded' }); continue; }
    let { mined = false } = r;
    if (r.txHash && !mined) {
      const t = await Promise.resolve(txStatus?.(r.txHash)).catch(() => null);
      if (t === 'reverted') { out.push({ ...r, state: 'failed' }); continue; }
      mined = t === 'mined';
    }
    if (r.state === 'failed') { out.push(r); continue; }
    const answer = await Promise.resolve(receipt?.(r.id)).catch(() => null);
    let state = r.txHash && !mined ? 'sent' : 'waiting';
    if (answer === 'refused' || (r.state === 'refused' && answer == null)) state = r.marks.body ? 'reclaimable' : 'refused';
    else if (r.state === 'reclaimable' && answer == null) state = 'reclaimable';
    out.push({ ...r, mined, state });
  }
  return out;
}
// Merges settled rows into what is stored now: a row added while the reads were out is kept, one dropped meanwhile stays dropped.
export function commitRows(storage, short, before, settled) {
  const next = [];
  for (const cur of readRows(storage, short)) {
    const original = before.find(r => same(r, cur));
    if (!original || original.state !== cur.state) { next.push(cur); continue; }
    const s = settled.find((r) => same(r, cur));
    // A replacement may reuse the deposit body. An older scan cannot
    // replace its transaction or reopen a known failure.
    if (cur.kind === 'deposit' && (cur.txHash !== original.txHash ||
        (cur.state === 'landed' && s && s.state !== 'landed') ||
        (cur.state === 'failed' && s && s.state !== 'landed'))) next.push(cur);
    else if (s) next.push({ ...s, id: cur.id });
  }
  writeRows(storage, short, next);
  return next;
}

// still on its way: also while its leader restarts or it is being sent again (the wallet's `standing` says those over a row). `held` and `reclaimable` are not: the node refused them
const OPEN = new Set(['open', 'sent', 'waiting', 'restarting', 'resending', 'stalled']);
// { [asset]: { arriving, leaving } } in value units. Landed, refused and failed rows count for nothing: a landed one is in the balance already.
export function totalsOf(rows, incoming = []) {
  const out = {};
  const at = (a) => (out[a] ||= { arriving: 0n, leaving: 0n });
  for (const r of rows) {
    if (!OPEN.has(r.state) || r.kind === 'combine') continue;   // a merge moves nothing out: its notes stay the wallet's
    at(r.asset)[r.kind === 'deposit' ? 'arriving' : 'leaving'] += BigInt(r.units);
  }
  for (const n of incoming) if (BigInt(n.units) > 0n) at(n.asset).arriving += BigInt(n.units);
  return out;
}

// The notes a node holds for this wallet that are news to it: not a leaf a verified block already made, and not an output of this wallet's own
// waiting spends (its change).
export function newLeaves(leaves, seenLeaves, rows) {
  const own = new Set(rows.flatMap((r) => r.marks.out));
  return leaves.map((l, i) => [String(l).replace(/^0x/, '').toLowerCase(), i]).filter(([l]) => !seenLeaves.has(l) && !own.has(l)).map(([, i]) => i);
}

// What the shares held now have gained from the pool's rate since they were acquired, in value units, or null when it cannot be told.
// Average cost: shares a block adds cost what they pay out at the rate that block left; shares a block takes away take their part of the cost
// with them (a send and its change are one block, so only the net leaves). `poolAt(height)` is that block's verified { pool, shares } for the
// asset, `worth(pool, shares, held)` what `held` shares pay out, `now` the rate the balance is shown at.
export function earnedFor(notes, asset, poolAt, now, worth) {
  const delta = new Map();
  const add = (h, v) => delta.set(h, (delta.get(h) || 0n) + v);
  for (const n of notes) {
    if (Number(n.asset) !== Number(asset)) continue;
    if (!Number.isSafeInteger(n.made) || n.made < 1 || !/^\d+$/.test(String(n.value))) return null;
    add(n.made, BigInt(n.value));
    if (n.spent != null) add(n.spent, -BigInt(n.value));
  }
  let held = 0n, cost = 0n;
  for (const h of [...delta.keys()].sort((a, b) => a - b)) {
    const d = delta.get(h);
    if (d > 0n) {
      const p = poolAt(h);
      if (!p) return null;
      cost += worth(p.pool, p.shares, d);
    } else if (d < 0n) {
      if (held + d < 0n) return null;
      cost = cost * (held + d) / held;
    }
    held += d;
  }
  if (held <= 0n || !now) return null;
  return worth(now.pool, now.shares, held) - cost;
}

// Public words 13 and 14 of a block's public values: two assets a word, pool and shares u64 each, the first asset in the top half.
export function poolsOf(pv) {
  const u64 = (at) => BigInt('0x' + hexOf(pv.subarray(at, at + 8)));
  return [0, 1, 2, 3].map((a) => ({ pool: u64(13 * 32 + a * 16), shares: u64(13 * 32 + a * 16 + 8) }));
}
