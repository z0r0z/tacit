// A price for stuck TAC, by class (docs/STUCK-TAC-BOUNTY.md, option C).
//
// The prototype already in the tree (`lineageBps`, fastbridge-price.js) is one flat rate for every
// history the bridge's proof cannot follow, with no derivation, no distinction between a long
// history and a pool exit, and no bound on how much stuck TAC a provider accumulates. A flat rate
// that is too low still drains Ethereum-side capacity on every stuck bridge; one that is too high
// refuses by price. This module is the missing policy layer, and nothing else:
//
//   classifyVerdict(verdict)            burndep-ux.js lineage verdict -> 'clean' | 'long' | 'poolExit' | 'unread'
//   deriveExtraBps(classConfig)         the extra rate for a class, from its expected haircut and costs
//   priceStuckLock({ ... })             accept/refuse a lock's notes, with the extra fee to keep, or a reason
//   toLegacyLineageBps(policy)          the single rate the existing lineageBps quote flow can carry today
//
// It is pure and imports nothing, so a page, a test and the LP daemon's image take it alike (as
// fastbridge-price.js). It moves no funds, reads no chain and changes no deployed contract, ad or
// quote format: a provider that does not configure it keeps screening exactly as today, and a
// provider that does can advertise the derived maximum through the existing `lineageBps` field
// until per-class fields are rolled out (see docs/STUCK-TAC-PRICING.md).
//
// Safe by default, in this order:
//   - no policy, or a policy that does not parse: stuck notes are refused, clean notes are untouched;
//   - a note whose history could not be read ('unread', or no verdict) is refused with retry: true.
//     A price never buys a guess (the same rule lineageScreen already applies);
//   - stuck inventory is capped as a share of the provider's inventory, read from its own config;
//   - the extra rate rises as that cap fills, and is itself capped: past the cap the answer is a
//     refusal, never an unbounded price;
//   - every rate is an integer number of basis points and every fee is BigInt, rounded up, so the
//     provider never keeps less than the rate it named because of rounding.

export const STUCK_CLASSES = ['clean', 'long', 'poolExit'];

// The proof folds at most 255 transfers (burndep-ux.js MAX_HOPS_SOURCE); a traced note past that
// is 'long'. Kept here so a verdict that carries only `hops` still classifies.
export const MAX_CLEAN_HOPS = 255;

// Starting assumptions, not market data: a provider is expected to replace the haircut with the
// discount its own Bitcoin-side book actually gives stuck TAC, and the holding time with how long
// resale actually takes it. The entry is the formula and the bounds, not these numbers.
//   long:     300 haircut + 50 resale fee + 14 days * 2 capital + 50 risk = 428 bps
//   poolExit: 500 haircut + 50 resale fee + 20 days * 2 capital + 75 risk = 665 bps
// A pool exit is priced above a long history because it has no path home even in principle today
// (the proof does not follow a history through the shielded pool), while a long history is a bound
// that a future proof generation could raise; `recoveryBps` lets a provider credit that chance
// explicitly instead of hiding it in a lower haircut.
export const DEFAULT_STUCK_POLICY = Object.freeze({
  // At most this share (bps) of inventory may sit in stuck TAC at once.
  maxStuckBps: 2000,
  // The extra rate never exceeds this, however full the stuck book is: past it, refuse.
  maxExtraBps: 2500,
  classes: Object.freeze({
    clean: Object.freeze({ haircutBps: 0, resaleFeeBps: 0, holdingDays: 0, capitalBpsPerDay: 0, riskBps: 0, recoveryBps: 0 }),
    long: Object.freeze({ haircutBps: 300, resaleFeeBps: 50, holdingDays: 14, capitalBpsPerDay: 2, riskBps: 50, recoveryBps: 0 }),
    poolExit: Object.freeze({ haircutBps: 500, resaleFeeBps: 50, holdingDays: 20, capitalBpsPerDay: 2, riskBps: 75, recoveryBps: 0 }),
  }),
});

const isBps = (v, max = 10000) => Number.isInteger(v) && v >= 0 && v <= max;
const ceilDiv = (a, b) => (a + b - 1n) / b;

// A lineage verdict as burndep-ux.js `lineage()` returns it:
//   { state: 'tracked' }                       the reflection tracks the note: clean
//   { state: 'traced', hops }                  followed to the etch within the bound: clean
//   { state: 'long', hops, max }               followed, but past the proof's bound: long
//   { state: 'unprovable', through }           through: 'shielded' (a pool exit, opcode 0x6d),
//                                              'pool' | 'arrived' | 'other': no path home either,
//                                              so priced with pool exits rather than waved through
//   { state: 'unread' } | null | undefined     not read: never priced
export function classifyVerdict(verdict) {
  if (!verdict || typeof verdict !== 'object') return 'unread';
  switch (verdict.state) {
    case 'tracked': return 'clean';
    case 'traced': return Number.isInteger(verdict.hops) && verdict.hops > MAX_CLEAN_HOPS ? 'long' : 'clean';
    case 'long': return 'long';
    case 'unprovable': return 'poolExit';
    default: return 'unread';
  }
}

// The extra rate for one class, in bps: what resale is expected to lose (haircut + resale fee),
// what the locked capital costs while it waits, and a risk margin, less any recovery the provider
// chooses to credit. Null when the config does not parse, so a typo refuses rather than misprices.
export function deriveExtraBps(classConfig) {
  if (!classConfig || typeof classConfig !== 'object') return null;
  const { haircutBps, resaleFeeBps = 0, holdingDays = 0, capitalBpsPerDay = 0, riskBps = 0, recoveryBps = 0 } = classConfig;
  if (!isBps(haircutBps) || !isBps(resaleFeeBps) || !isBps(riskBps) || !isBps(recoveryBps)) return null;
  if (!Number.isInteger(holdingDays) || holdingDays < 0 || holdingDays > 3650) return null;
  if (!isBps(capitalBpsPerDay, 1000)) return null;
  const total = haircutBps + resaleFeeBps + holdingDays * capitalBpsPerDay + riskBps - recoveryBps;
  return Math.max(0, total);
}

// The policy with defaults filled in, or null when what was given does not parse. `policy` may be
// a partial override of DEFAULT_STUCK_POLICY; a class given replaces that class whole, so a
// provider never silently inherits half a haircut it did not write.
export function readStuckPolicy(policy) {
  if (policy == null) return null;
  if (typeof policy !== 'object') return null;
  const maxStuckBps = policy.maxStuckBps ?? DEFAULT_STUCK_POLICY.maxStuckBps;
  const maxExtraBps = policy.maxExtraBps ?? DEFAULT_STUCK_POLICY.maxExtraBps;
  if (!isBps(maxStuckBps) || maxStuckBps === 0 || !isBps(maxExtraBps) || maxExtraBps === 0) return null;
  const classes = {};
  for (const name of STUCK_CLASSES) {
    const cfg = (policy.classes && policy.classes[name]) ?? DEFAULT_STUCK_POLICY.classes[name];
    const bps = deriveExtraBps(cfg);
    if (bps == null) return null;
    classes[name] = { config: cfg, baseBps: bps };
  }
  if (classes.clean.baseBps !== 0) return null; // clean TAC pays the ordinary fee and no more
  return { maxStuckBps, maxExtraBps, classes };
}

// How full the stuck book already is, in bps of its cap. The extra rate scales from its base at an
// empty book to 1.5x at a full one, so the last stuck TAC a provider takes is its dearest and the
// book fills slowly as it approaches the cap instead of stopping without warning.
export function utilizationBps({ stuckHeld, inventory, maxStuckBps }) {
  const held = BigInt(stuckHeld ?? 0), inv = BigInt(inventory ?? 0);
  if (inv <= 0n || !isBps(maxStuckBps) || maxStuckBps === 0) return null;
  const cap = (inv * BigInt(maxStuckBps)) / 10000n;
  if (cap <= 0n) return null;
  const used = (held * 10000n) / cap;
  return used > 10000n ? 10000 : Number(used);
}

export function extraBpsAt(baseBps, usedBps) {
  // base * (1 + used/2), rounded up: 1.0x empty, 1.5x full.
  return Number(ceilDiv(BigInt(baseBps) * BigInt(20000 + usedBps), 20000n));
}

// Price one lock. Inputs:
//   amount      total the lock carries, base units (BigInt or integer string)
//   notes       [{ amount?, verdict }] the notes the lock spends; a note with no amount is priced
//               at the worst class present, on the whole amount, rather than guessed at
//   policy      as readStuckPolicy; null/absent refuses stuck notes and passes clean ones
//   inventory   the provider's lendable inventory, base units (for the stuck cap)
//   stuckHeld   stuck TAC already held, base units
//   feeBps, flatFee   the ordinary fee, as fastbridge-provider.js `price` computes it
// Returns { ok: true, class, extraBps, extraFee, fee, evmAmount, stuckAmount, breakdown }
//      or { ok: false, why, retry? }.
export function priceStuckLock({ amount, notes, policy = null, inventory = 0, stuckHeld = 0, feeBps = 0, flatFee = 0 } = {}) {
  const total = BigInt(amount ?? 0);
  if (total <= 0n) return { ok: false, why: 'the amount is not positive' };
  if (!Array.isArray(notes) || notes.length === 0) return { ok: false, why: 'the lock spends no notes that were read', retry: true };
  const read = readStuckPolicy(policy);
  if (policy != null && !read) return { ok: false, why: 'the stuck-TAC pricing policy in this provider\'s config does not parse' };

  const classified = notes.map((n) => ({ amount: n && n.amount != null ? BigInt(n.amount) : null, cls: classifyVerdict(n && n.verdict) }));
  if (classified.some((n) => n.cls === 'unread')) {
    return { ok: false, why: 'the history of a note could not be read just now', retry: true };
  }
  const worst = classified.reduce((w, n) => (STUCK_CLASSES.indexOf(n.cls) > STUCK_CLASSES.indexOf(w) ? n.cls : w), 'clean');
  const stuckNotes = classified.filter((n) => n.cls !== 'clean');
  const ordinaryFee = (total * BigInt(feeBps ?? 0)) / 10000n + BigInt(flatFee ?? 0);

  if (stuckNotes.length === 0) {
    if (total <= ordinaryFee) return { ok: false, why: 'the amount does not cover the fee' };
    return { ok: true, class: 'clean', extraBps: 0, extraFee: 0n, fee: ordinaryFee, evmAmount: total - ordinaryFee, stuckAmount: 0n, breakdown: [] };
  }
  if (!read) return { ok: false, why: 'a note this lock spends has a history the bridge\'s proof does not follow, which this provider does not take' };

  // The stuck part of the lock: the stuck notes' own amounts when every note carries one and they
  // add up to the lock, otherwise the whole lock (a lock is taken whole or not at all).
  const amountsKnown = classified.every((n) => n.amount != null && n.amount > 0n)
    && classified.reduce((s, n) => s + n.amount, 0n) === total;
  const stuckAmount = amountsKnown ? stuckNotes.reduce((s, n) => s + n.amount, 0n) : total;

  const inv = BigInt(inventory ?? 0), held = BigInt(stuckHeld ?? 0);
  const cap = (inv * BigInt(read.maxStuckBps)) / 10000n;
  if (cap <= 0n) return { ok: false, why: 'this provider has no room for TAC with a history the bridge does not follow right now', retry: true };
  if (held + stuckAmount > cap) {
    return { ok: false, why: 'this provider is holding as much TAC with a history the bridge does not follow as its policy allows', retry: true };
  }
  const used = utilizationBps({ stuckHeld: held, inventory: inv, maxStuckBps: read.maxStuckBps });

  const breakdown = [];
  let extraFee = 0n;
  const priced = amountsKnown ? stuckNotes : [{ amount: total, cls: worst }];
  for (const n of priced) {
    const bps = extraBpsAt(read.classes[n.cls].baseBps, used);
    if (bps > read.maxExtraBps) return { ok: false, why: 'the price for this history is above the most this provider will charge for it' };
    const fee = ceilDiv(n.amount * BigInt(bps), 10000n);
    extraFee += fee;
    breakdown.push({ class: n.cls, amount: n.amount, baseBps: read.classes[n.cls].baseBps, extraBps: bps, extraFee: fee });
  }
  const fee = ordinaryFee + extraFee;
  if (total <= fee) return { ok: false, why: 'the amount does not cover the fee' };
  return {
    ok: true,
    class: worst,
    // the effective rate on the whole lock, so a quote can be compared with a flat lineageBps
    extraBps: Number(ceilDiv(extraFee * 10000n, total)),
    extraFee, fee, evmAmount: total - fee, stuckAmount, breakdown,
  };
}

// The one rate the existing quote flow can carry: the dearest class at a full book, so a quote
// sealed today as version 02 never keeps less than this policy would charge. Null when there is
// no usable policy, which is exactly when `lineageBps` should not be advertised.
export function toLegacyLineageBps(policy) {
  const read = readStuckPolicy(policy);
  if (!read) return null;
  const dearest = Math.max(...STUCK_CLASSES.map((name) => extraBpsAt(read.classes[name].baseBps, 10000)));
  return dearest > 0 && dearest <= read.maxExtraBps && dearest <= 10000 ? dearest : null;
}
