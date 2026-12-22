// Bridge burns the reflection holds pending that no proof bundle has been registered for.
//
// A burn is recorded pending when its block is folded without a bundle, and it completes in a later batch once a bundle
// is registered. The burn's own page registers one after the burn is mined; a page that never gets there (closed too
// soon, an old tab, another browser) leaves the burn's TAC unmintable until someone registers one. This counts those
// burns, and the height of the oldest, so the wait is visible.
//
//   records     the snapshot's pendingDepositRecords
//   registered  display txids (hex, any case, with or without 0x) that have a bundle registered
//   -> { count, oldestHeight }   oldestHeight is null when none

const norm = (t) => String(t || '').replace(/^0x/, '').toLowerCase();

// A burn names in its envelope the one pool that can mint it (that pool's chain binding, folded into the burn id). One
// that names anything else can never be minted here, whatever bundle is registered for it. With no readable binding
// configured, nothing is ruled out.
export function mintsHere(record, binding) {
  const ours = norm(binding);
  return !/^[0-9a-f]{64}$/.test(ours) || !record.target || norm(record.target) === ours;
}

// The open burns in the order a sweep reads them, so that one which keeps failing never holds the others back: first
// those not read yet, oldest and newest by turns, then the rest, longest unread first.
//   open      pending records, oldest first (the snapshot's own order)
//   lookedAt  (record) -> when the sweep last read it, 0 or undefined for never
export function burnSweepOrder(open, lookedAt = () => 0) {
  const rows = open.map((r) => ({ r, at: lookedAt(r) || 0 }));
  const fresh = rows.filter((x) => !x.at).map((x) => x.r);
  const turns = [];
  for (let i = 0, j = fresh.length - 1; i <= j; i++, j--) {
    turns.push(fresh[i]);
    if (j !== i) turns.push(fresh[j]);
  }
  return turns.concat(rows.filter((x) => x.at).sort((a, b) => a.at - b.at).map((x) => x.r));
}

//   binding     this pool's chain binding: burns that name another are not counted (see mintsHere)
export function burnsAwaitingBundle(records, registered, binding = null) {
  const have = new Set([...(registered || [])].map(norm));
  const open = (Array.isArray(records) ? records : []).filter((r) => r && !r.completed && r.burnTxidDisplay && !have.has(norm(r.burnTxidDisplay)) && mintsHere(r, binding));
  const heights = open.map((r) => Number(r.height)).filter(Number.isFinite);
  return { count: open.length, oldestHeight: heights.length ? Math.min(...heights) : null };
}
