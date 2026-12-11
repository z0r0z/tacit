// Stuck-TAC pricing by class.
//
// A provider that takes TAC the bridge's proof cannot follow ends up holding
// Bitcoin TAC it cannot bring home, so its Ethereum-side capacity shrinks
// with every such bridge. Today the provider has one flat rate for all of
// it (`lineageBps`), and notes with a history longer than the proof folds
// (255 transfers) are not priced at all: they pass the screen as if clean.
//
// This module sorts a note's lineage verdict into a class and prices each
// class. It is pure: no chain reads, no storage, no dependencies. It is
// written to drop into the fast bridge beside the quoter
// (`dapp/fastbridge-provider.js`, `makeQuoter`) and the screen
// (`dapp/fast/wire.js`, `lineageScreen`), with the call sites described in
// PATCH-GUIDE.md. Nothing here imports or copies that code.
//
// Classes, from the verdict shapes `dapp/burndep-ux.js` `lineage()` returns:
//   clean    - tracked by the reflection, or traced within 255 hops: bridges home.
//   long     - traced past 255 hops: cannot be burned home. Priced today at zero.
//   shielded - unprovable through the Bitcoin shielded pool (opcode 0x6c/0x6d).
//   pool     - unprovable through a pool, farm or harvest trade.
//   arrived  - unprovable, arrived from Ethereum (a cross-out mint).
//   other    - unprovable for another reason, or a verdict shape we do not know.
//   unread   - the history could not be read just now: never priced, never taken.
//
// A lock is priced at its worst class, and the fee for a class is the cost of
// getting that TAC back to work. The default schedule mirrors the swap desk's
// published fee (`btcswap-desk/config.example.json`: 30 bps plus a flat
// 1 TAC), because the desk is the one priced exit from stuck TAC to tracked
// TAC: a provider that takes stuck TAC at that fee and exits through the desk
// is never out of pocket on the fee. Until a desk is funded and running, the
// desk fee is a floor, not a promise: a provider that has no exit should
// leave the class unset and refuse the note, which is what happens today when
// no lineage rate is set at all.
//
// Amounts are base units and fees are BigInt, as in the quoter. One TAC is
// taken as 10^8 base units, as in the example configs; the schedule itself
// only ever carries base units, so a different decimal only changes the
// flat fee a provider writes in its config.

// Worst first. The order is a policy choice, not a measurement: a class
// later in the list is one a provider is more likely to refuse or price
// higher, and a lock is priced at the worst class it spends. `unread` is
// worst because an unknown history must never be priced.
export const SEVERITY = ['clean', 'long', 'shielded', 'pool', 'arrived', 'other', 'unread'];

const isInt = (n) => Number.isInteger(n);

// The class of one lineage verdict. Unknown shapes fall to 'unread': a note
// we cannot classify is a note we must not price.
export function classOfVerdict(v) {
  if (!v || typeof v !== 'object') return 'unread';
  if (v.state === 'tracked' || v.state === 'traced') return 'clean';
  if (v.state === 'long') return 'long';
  if (v.state === 'unprovable') {
    if (v.through === 'shielded') return 'shielded';
    if (v.through === 'pool') return 'pool';
    if (v.through === 'arrived') return 'arrived';
    return 'other';
  }
  return 'unread';
}

// The worst class among verdicts, by SEVERITY. An empty set is clean.
export function lockClass(verdicts) {
  let worst = 'clean';
  for (const v of verdicts || []) {
    const c = classOfVerdict(v);
    if (SEVERITY.indexOf(c) > SEVERITY.indexOf(worst)) worst = c;
  }
  return worst;
}

// A fee schedule. `fallback` is the old flat rate, kept for providers that
// set one number for all stuck TAC. `byClass` sets a class apart; a class
// set to null is refused outright. A class with no entry falls back to the
// fallback, and with no fallback either it is refused. `clean` always costs
// nothing extra and `unread` is always refused.
//
//   { fallback: { bps: 30, flat: 100000000n } | null,
//     byClass: { long: { bps, flat } | null, shielded: ..., ... } }
export function feeForClass(cls, schedule) {
  if (cls === 'clean') return { bps: 0n, flat: 0n };
  if (cls === 'unread') return null;
  const s = schedule || {};
  const entry = s.byClass && Object.prototype.hasOwnProperty.call(s.byClass, cls) ? s.byClass[cls] : undefined;
  const raw = entry === undefined ? (s.fallback ?? null) : entry;
  if (raw == null) return null;
  if (!isInt(raw.bps) || raw.bps < 0 || raw.bps > 10000) return null;
  let flat;
  try { flat = BigInt(raw.flat ?? 0); } catch { return null; }
  if (flat < 0n) return null;
  return { bps: BigInt(raw.bps), flat };
}

// The extra fee for a lock of `amount` base units at its worst class.
// Returns { fee } or { refused, why }.
export function priceLock(amount, verdicts, schedule) {
  let a;
  try { a = BigInt(amount); } catch { return { refused: true, why: 'the amount is not a number' }; }
  if (a <= 0n) return { refused: true, why: 'the amount is not positive' };
  const cls = lockClass(verdicts);
  if (cls === 'unread') return { refused: true, why: 'the history of a note could not be read just now', retry: true };
  const fee = feeForClass(cls, schedule);
  if (fee == null) return { refused: true, why: `this provider does not take ${cls} TAC` };
  const extra = (a * fee.bps) / 10000n + fee.flat;
  if (extra >= a) return { refused: true, why: 'the amount does not cover the fee' };
  return { fee: extra, cls };
}

// The screen's half: does a quote cover the lock it is for? `quote` is the
// quote the lock answers: { lineage?: boolean, lineageClass?: string }.
// Returns null to go on, or { why, retry } to refuse the lock. This is the
// check `lineageScreen` grows: today it only looks at the `lineage` flag
// and never sees a 'long' note at all.
export function screenLock(verdicts, quote) {
  const list = verdicts || [];
  if (list.some((v) => classOfVerdict(v) === 'unread')) {
    return { why: 'the history of a note could not be read just now', retry: true };
  }
  const worst = lockClass(list);
  if (worst === 'clean') return null;
  if (!quote || quote.lineage !== true) {
    return { why: `a note this lock spends is ${worst} TAC, which this quote was not priced for` };
  }
  if (quote.lineageClass && quote.lineageClass !== 'any' && quote.lineageClass !== worst) {
    return { why: `this quote was priced for ${quote.lineageClass} TAC, but the lock spends ${worst} TAC` };
  }
  return null;
}

// The default schedule: the desk's published fee, for every stuck class.
// 30 bps + 100_000_000 base units (1 TAC at 10^8 per TAC). A provider
// copies this into its config and changes the classes it wants apart.
export const DESK_SCHEDULE = {
  fallback: { bps: 30, flat: 100000000n },
  byClass: {},
};
