// Whether the note a provider would hold after a fast-bridge take can still be burned home.
//
// The take is two confidential transfers, not one. The holder locks its notes (lockTransfer in
// dapp/adaptor-btc-tx.js) and the provider claims that lock into its own wallet (claimTransfer).
// Each transfer is one hop of the burn proof's provenance. The page burns a note only while that
// walk is at most HOME_MAX hops (MAX_HOPS_SOURCE in dapp/burndep-ux.js, 255). The guest refuses a
// blob of more than PROOF_MAX transfers (ncx > 256 in cxfer-core burn_deposit.rs), one past the
// page. A note the page will still burn can be made into one it will not, by this lock.
//
// What this does not do: a note the page already will not burn (more than HOME_MAX hops) stays the
// provider's own rule, and a pool exit (opcode 0x6d) or any other history the proof does not follow
// stays a note only a provider that takes any TAC is offered. A tracked verdict carries no hop
// count, because the reflection already holds that note, so a tracked note is not refused here.
//
//   classOf(verdict) -> { cls: 'home' | 'direct' | 'over' | 'exit' | 'unread', hops? }
//   judgeSpend(notes, verdictAt, { allowExit, allowOver }) -> { ok, code?, drop?, low?, high? }
//   holdingsAfter({ start, size, feeBps, home, direct, split, exit, withBudget }) -> { lendable, stuck, taken }
//
// `direct`: the holder can still burn the note, and the lock plus the claim would put the provider's
// note past HOME_MAX. `over`: already past HOME_MAX. `split`: each counted note would survive the
// two hops on its own, and spending them together might not (the histories may not overlap). Without
// the transfer ids the bound is the safe one: the sum of the hop counts, which is the count when the
// histories are disjoint. When every counted note carries `txids` (the tracer's set of transfers),
// the count is the size of the union.

export const HOME_MAX = 255;
export const PROOF_MAX = 256;
export const FAST_EXTRA = 2;

const noteId = (n) => `${n.txid}:${Number(n.vout)}`;

export function classOf(verdict, { extra = FAST_EXTRA, homeMax = HOME_MAX } = {}) {
  if (!verdict || verdict.state == null || verdict.state === 'unread') return { cls: 'unread' };
  if (verdict.state === 'unprovable') return { cls: 'exit', through: verdict.through || null };
  if (verdict.state === 'tracked' && !Number.isInteger(verdict.hops)) return { cls: 'home', tracked: true };
  if (!Number.isInteger(verdict.hops) || verdict.hops < 0) return verdict.state === 'long' ? { cls: 'over', hops: null } : { cls: 'unread' };
  const hops = verdict.hops;
  if (hops > homeMax) return { cls: 'over', hops };
  if (hops + extra > homeMax) return { cls: 'direct', hops };
  return { cls: 'home', hops };
}

const deepest = (rows) => rows.slice().sort((a, b) => b.c.hops - a.c.hops || (a.id < b.id ? -1 : 1))[0];

// The notes a lock would actually spend. `verdictAt(note)` is the lineage verdict, or null when it
// could not be read. `allowExit` is a provider that takes any TAC. `allowOver` defaults to true:
// a note already past HOME_MAX is the provider's rule, as it was.
export function judgeSpend(notes, verdictAt, { allowExit = false, allowOver = true, extra = FAST_EXTRA, homeMax = HOME_MAX } = {}) {
  const opt = { extra, homeMax };
  const rows = (notes || []).map((n) => ({ n, id: noteId(n), c: classOf(verdictAt(n), opt) }));
  const unread = rows.filter((r) => r.c.cls === 'unread');
  if (unread.length) return { ok: false, code: 'unread', drop: [], unread: unread.map((r) => r.id) };
  const exits = rows.filter((r) => r.c.cls === 'exit');
  const overs = rows.filter((r) => r.c.cls === 'over');
  const directs = rows.filter((r) => r.c.cls === 'direct');
  const homes = rows.filter((r) => r.c.cls === 'home' || r.c.cls === 'direct');
  if (directs.length) return { ok: false, code: 'direct', drop: directs.map((r) => r.id), hops: directs.map((r) => r.c.hops) };
  if ((exits.length || overs.length) && homes.length) return { ok: false, code: 'poison', drop: homes.map((r) => r.id) };
  if (exits.length && !allowExit) return { ok: false, code: 'exit', drop: exits.map((r) => r.id) };
  if (overs.length && !allowOver) return { ok: false, code: 'over', drop: overs.map((r) => r.id) };
  const hopRows = rows.filter((r) => r.c.cls === 'home' && Number.isInteger(r.c.hops));
  if (!hopRows.length) return { ok: true, cls: exits.length ? 'exit' : overs.length ? 'over' : 'home' };
  const withIds = hopRows.every((r) => Array.isArray(verdictAt(r.n)?.txids));
  let low, high;
  if (withIds) {
    const set = new Set();
    for (const r of hopRows) for (const t of verdictAt(r.n).txids) set.add(String(t));
    low = high = set.size + extra;
  } else {
    const hs = hopRows.map((r) => r.c.hops);
    low = Math.max(...hs) + extra;
    high = hs.reduce((s, h) => s + h, 0) + extra;
  }
  if (high <= homeMax) return { ok: true, cls: 'home', low, high };
  return { ok: false, code: 'split', drop: [deepest(hopRows).id], low, high };
}

// One step of choosing notes. `pick(room)` is the notes a lock for the amount would spend from what
// is left, or null when they do not cover it. Returns { ok: true, notes } (the notes a later pick
// may draw from) or { ok: false, code }. An empty room that never covered anything is left as it
// was: the caller already handles a lock that cannot be built.
export function narrow(notes, pick, verdictAt, opt) {
  let room = (notes || []).slice();
  const dropped = [];
  for (let i = 0; i < (notes || []).length + 1; i++) {
    const picked = pick(room);
    if (!picked || !picked.length) return dropped.length ? { ok: false, code: failCode(dropped), dropped } : { ok: true, notes: room };
    const decision = judgeSpend(picked, verdictAt, opt);
    if (decision.ok) return { ok: true, notes: room, picked, decision, dropped };
    if (decision.code === 'unread') return { ok: false, code: 'unread', unread: decision.unread, dropped };
    const ids = new Set(decision.drop);
    if (!picked.some((n) => ids.has(noteId(n)))) return { ok: false, code: decision.code, dropped };
    room = room.filter((n) => !ids.has(noteId(n)));
    dropped.push(decision);
  }
  return { ok: false, code: failCode(dropped), dropped };
}

const failCode = (dropped) => (dropped.some((d) => d.code === 'direct') ? 'direct' : dropped.some((d) => d.code === 'poison') ? 'poison' : 'split');

// What a provider holds after a run of bridges, in the same units as `start` and `size`.
// A home bridge is taken and the Bitcoin note is burned home, so the provider keeps the fee.
// A direct bridge, a split bridge (two histories in one lock) and an exit stay on Bitcoin when
// they are taken: the provider has paid the payout and cannot burn what it received.
// With the budget, a direct note and a split lock are not taken. An exit still is, on its own.
export function holdingsAfter({ start, size, feeBps = 30, home = 0, direct = 0, split = 0, exit = 0, withBudget = false }) {
  const s = BigInt(start), z = BigInt(size), fee = BigInt(feeBps);
  const kept = (n) => (z * fee * BigInt(n)) / 10000n;
  const paid = (n) => z * BigInt(n) - kept(n);
  const stuckN = withBudget ? exit : direct + split + exit;
  return {
    lendable: s + kept(home) - paid(stuckN),
    stuck: z * BigInt(stuckN),
    taken: home + stuckN,
    kept: kept(home),
    paid: paid(stuckN),
  };
}
