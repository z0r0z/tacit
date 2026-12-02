// Pricing and exposure rule for TAC a provider cannot bridge home: a class, an expected-haircut floor, and a cap.
// No imports, so the fast page, the daemon, a test and the built image take the very same rule.
//
//   clean  the burn proof follows the note's history back to the etch: the ordinary fee is enough
//   long   more than 255 transfers behind it (splitting does not reset the count)
//   exit   the note came out of the Bitcoin shielded pool (opcode 0x6d), or the tracer could not follow it home
//
// A provider that screens says `lineageBps` in its signed ad: the rate it keeps for a note the proof cannot follow.
// The rate is read as the exit price. The long price is the higher of the model floor below and the provider's
// own `longBps` when it names one. A price under the floor is no price: the provider takes none of that class.
// New fields are optional. A provider with no `lineageBps` keeps its old behaviour and refuses both classes.

export const STUCK_CLASSES = Object.freeze(['clean', 'long', 'exit']);

// Expected haircut, in basis points: `P(eventually sold rather than bridged home) * (1 - recovery)`, plus a margin.
// These are defaults a provider may replace in its own config; they are never read from a holder's request.
// long: 50% sold at 12% off -> 600 bps expected, +25% margin -> 750 bps.
// exit: 80% sold at 25% off -> 2000 bps expected, +25% margin -> 2500 bps.
export const STUCK_MODEL = Object.freeze({
  long: Object.freeze({ pBps: 5000, lossBps: 1200, marginBps: 2500 }),
  exit: Object.freeze({ pBps: 8000, lossBps: 2500, marginBps: 2500 }),
});

const ceilDiv = (a, b) => (a + b - 1n) / b;
const bpsInt = (v) => (Number.isInteger(v) && v >= 0 && v <= 10000 ? v : null);
export const noteId = (n) => `${n.txid}:${n.vout}`;

// The floor is rounded UP: a haircut estimate is never allowed to round down into a loss for the provider.
export function modelFloorBps(cls, model = STUCK_MODEL) {
  if (cls === 'clean') return 0;
  if (cls !== 'long' && cls !== 'exit') return null;
  const m = (cls === 'long' ? model?.long : model?.exit) ?? STUCK_MODEL[cls];
  const p = bpsInt(m.pBps), loss = bpsInt(m.lossBps), margin = bpsInt(m.marginBps);
  if (p == null || loss == null || margin == null) throw new Error('stuck: a model rate is out of range');
  return Number(ceilDiv(BigInt(p) * BigInt(loss) * BigInt(10000 + margin), 10000n * 10000n));
}

// Which class a lock spends, from the tracer's verdicts (burndep-ux.js `lineage`). `unread` is never guessed at.
// The worst class of all the notes wins: one pool exit in a lock prices the whole lock as an exit.
export function classify(verdicts, notes) {
  let cls = 'clean';
  for (const n of notes) {
    const v = verdicts instanceof Map ? verdicts.get(noteId(n)) : verdicts && verdicts[noteId(n)];
    if (!v || v.state === 'unread' || v.state === 'unreadable') return 'unread';
    const through = String(v.through || '');
    if (v.state === 'unprovable' || /shielded|0x6d/i.test(through)) return 'exit';
    if (v.state === 'long' || (Number.isInteger(v.hops) && Number.isInteger(v.max) && v.hops > v.max)) cls = 'long';
  }
  return cls;
}

// The extra rate the provider must be paid for this class, or null when it has no price for it.
// `terms.lineageBps` is the signed exit rate; `terms.longBps` is optional and local to the provider.
export function requiredBps(cls, terms, model = STUCK_MODEL) {
  if (cls === 'clean') return 0;
  if (cls !== 'long' && cls !== 'exit') return null;
  const signed = bpsInt(terms?.lineageBps);             // the one stuck rate the signed ad carries
  if (!signed) return null;                            // a provider that prices nothing takes no stuck TAC
  const floor = modelFloorBps(cls, model);
  if (cls === 'exit') return signed >= floor ? signed : null;
  // A long history has no separate ad member. Its price is the model floor, which a provider can raise locally.
  // The signed rate must still cover the dearest class it says it takes, or the provider would keep more than its ad.
  if (signed < modelFloorBps('exit', model)) return null;
  const longPrice = bpsInt(terms?.longBps);
  if (longPrice != null && longPrice < floor) return null;
  return Math.max(longPrice ?? floor, floor);
}

// The extra fee in base units, rounded UP to the provider's advantage.
export function stuckFeeOf(amount, cls, terms, model = STUCK_MODEL) {
  const bps = requiredBps(cls, terms, model);
  if (bps == null) return null;
  return ceilDiv(BigInt(amount) * BigInt(bps), 10000n);
}

// How much TAC it cannot bridge home the provider may hold, as bps of the inventory it has to lend.
// No cap configured means the old behaviour. A cap with no readable inventory refuses with `retry`,
// so an unreachable Ethereum node never quietly opens the door.
export function withinCap({ held = 0n, amount = 0n, available = null, capBps = null } = {}) {
  if (capBps == null) return { ok: true };
  const cap = bpsInt(capBps);
  if (cap == null || cap < 1 || cap > 9000) return { ok: false, why: 'the provider\'s stuck-exposure cap is out of range' };
  if (available == null) return { ok: false, retry: true, why: 'the provider could not read its own inventory just now' };
  const after = BigInt(held) + BigInt(amount), room = BigInt(available) * BigInt(cap);
  if (after * 10000n > room) return { ok: false, why: 'taking this lock would put more TAC in the provider\'s hands than its own cap for TAC it cannot bridge home' };
  return { ok: true };
}
