// Stuck TAC pricing rule (docs/STUCK-TAC-BOUNTY.md, entry C).
//
// A provider that takes any TAC (`anyTac`) ends up holding Bitcoin TAC the regular bridge cannot carry home: a note whose history the
// bridge's proof does not follow (a pool exit, verdict 'unprovable') or one with too long a history (verdict 'long'). This rule lets such a
// provider take those notes only at a fee that covers the haircut it expects on them, by class, and only up to a cap on what it holds.
//
// It is a `policy.screen` like `lineageScreen` (wire.js), so it plugs in where that one does and needs no change to quotes, ads or pages:
//   screen(inputs, ctx) -> null to go on, or { why, retry } to refuse the lock.
// A provider opts in through its settings (wire.js `openProvider`): `anyTac: false` with
// `stuck: { haircutBps: { long, poolExit }, maxStuck, maxStuckByClass? }` swaps this screen in for `lineageScreen`, priced off the
// settings' `feeBps`. `maxStuckByClass: { long, poolExit }` optionally caps each class inside the total `maxStuck` cap (a provider may
// take plenty of `long` but little `poolExit`); without it only the total cap applies, as before.
// Without `stuck` nothing changes: `anyTac` providers take everything and screening providers keep `lineageScreen`.
// With `stuck`, the provider also advertises the dearest class's haircut as its `lineageBps` (stuckLineageBps), so a holder is quoted
// up front at a price that passes this screen: the quote is sealed (version 02, fastbridge-provider.js), its fee is the base fee plus
// that haircut, and the page already asks for such a quote when a history is turned away. A cheaper class then overpays by the
// difference (the ad carries one rate); a class with no haircut set is still refused, sealed quote or not.
// `ctx` is { value, amount } of the offer in base units (the TAC locked on Bitcoin and the TAC paid on Ethereum); a caller that passes no ctx
// gets the plain lineage screen's answer for anything not clean (refuse), so the rule is never looser than the screen it replaces.
//
// Classes, from the lineage verdicts (burndep-ux.js `lineage`):
//   clean     'tracked' or 'traced'            the regular bridge carries it home
//   long      'long'                           history over the proof's bound
//   poolExit  'unprovable'                     a history the proof does not follow (a pool exit and the like)
//   unread    no verdict or 'unread'           not known now: refused with retry, as lineageScreen does
// A lock is priced by its worst input: the whole value carries the haircut of its worst note, which is safe when notes are mixed.

const CLASS_OF = { tracked: 'clean', traced: 'clean', long: 'long', unprovable: 'poolExit' };
const RANK = { clean: 0, long: 1, poolExit: 2 };
const BPS = 10_000n;

export function classOf(verdict) {
  if (!verdict || verdict.state === 'unread') return 'unread';
  return CLASS_OF[verdict.state] || 'unread';
}

// The worst class among the verdicts of a lock's inputs ('unread' wins over all: nothing is priced on a guess).
export function worstClass(inputs, verdicts) {
  let worst = 'clean';
  for (const n of inputs) {
    const c = classOf(verdicts.get(`${n.txid}:${n.vout}`));
    if (c === 'unread') return 'unread';
    if (RANK[c] > RANK[worst]) worst = c;
  }
  return worst;
}

// Checks and normalizes the rule's config. Every limit is the provider's own and readable in its config; a class with no haircut set is not taken.
//   baseFeeBps      the provider's ordinary fee (its quote's feeBps); the class surcharge is on top of it
//   haircutBps      { long, poolExit }: the surcharge in basis points for each class; omitted or null = refuse that class
//   maxStuck        the most stuck TAC (base units) the provider will hold in all; a lock that would pass it is refused
//   maxStuckByClass { long, poolExit }: optional per-class caps inside `maxStuck`; a class left out is bounded only by the total
export function makeRule({ baseFeeBps = 0, haircutBps = {}, maxStuck = 0, maxStuckByClass = null } = {}) {
  const int = (x, name) => { if (typeof x !== 'number' || !Number.isInteger(x) || x < 0 || x > 10_000) throw new Error(`stuck-price: ${name} must be whole basis points 0..10000`); return x; };
  const units = (x, name) => {
    let v;
    try { if (typeof x === 'boolean' || (typeof x === 'number' && !Number.isInteger(x))) throw new Error(); v = BigInt(x); }
    catch { throw new Error(`stuck-price: ${name} must be whole base units`); }
    if (v < 0n) throw new Error(`stuck-price: ${name} must not be negative`);
    return v;
  };
  if (!haircutBps || typeof haircutBps !== 'object' || Array.isArray(haircutBps)) throw new Error('stuck-price: haircutBps must be { long, poolExit } in basis points');
  // a mistyped class name must be a config error at start, not a class silently never taken
  for (const k of Object.keys(haircutBps)) if (k !== 'long' && k !== 'poolExit') throw new Error(`stuck-price: haircutBps has no class '${k}' (long, poolExit)`);
  const base = int(baseFeeBps, 'baseFeeBps');
  const hc = {};
  for (const k of ['long', 'poolExit']) if (haircutBps[k] != null) {
    hc[k] = int(haircutBps[k], `haircutBps.${k}`);
    if (base + hc[k] > 10_000) throw new Error(`stuck-price: baseFeeBps + haircutBps.${k} is over the whole lock (10000 bps)`);
  }
  const cap = units(maxStuck, 'maxStuck');
  const byClass = {};
  if (maxStuckByClass != null) {
    if (typeof maxStuckByClass !== 'object' || Array.isArray(maxStuckByClass)) throw new Error('stuck-price: maxStuckByClass must be { long, poolExit } in base units');
    for (const k of Object.keys(maxStuckByClass)) if (k !== 'long' && k !== 'poolExit') throw new Error(`stuck-price: maxStuckByClass has no class '${k}' (long, poolExit)`);
    for (const k of ['long', 'poolExit']) if (maxStuckByClass[k] != null) {
      byClass[k] = units(maxStuckByClass[k], `maxStuckByClass.${k}`);
      // a class cap over the total can never bind: a mistyped limit, said at start rather than silently doing nothing
      if (byClass[k] > cap) throw new Error(`stuck-price: maxStuckByClass.${k} is over maxStuck, so it could never bind`);
      if (hc[k] == null) throw new Error(`stuck-price: maxStuckByClass.${k} caps a class with no haircutBps.${k}, which is never taken`);
    }
  }
  return Object.freeze({ baseFeeBps: base, haircutBps: Object.freeze(hc), maxStuck: cap, maxStuckByClass: Object.freeze(byClass) });
}

// The fee a lock of `value` in `cls` must pay, in base units (rounded up, so a provider is never short by a unit), or null when the class is not taken.
export function requiredFee(rule, cls, value) {
  if (cls === 'clean') return (BigInt(value) * BigInt(rule.baseFeeBps) + BPS - 1n) / BPS;
  const h = rule.haircutBps[cls];
  if (h == null) return null;
  return (BigInt(value) * BigInt(rule.baseFeeBps + h) + BPS - 1n) / BPS;
}

// The screen. `vet` is as for `lineageScreen`. `stuckHeld()` resolves to the stuck TAC the provider holds now (base units), either as one
// total or as a breakdown `{ long, poolExit, total? }` (total defaults to the sum); with none given the caps count only what this screen has
// let through since it was made (kept in memory), which is the safe side after a restart only if the provider passes its real holding, so a
// daemon should pass it. WARNING: the in-memory count resets when the screen is remade (a page reload or a daemon restart), so a provider
// that already holds stuck TAC must pass `stuckHeld`, or lower the caps by what it holds, before restarting. A total with no breakdown is
// weighed against each class cap whole (the holding might all be that class): the safe side, and a breakdown avoids the false refusals.
//
// The caps are reserved, not just checked: cap decisions run one at a time (a queue), each lock that passes adds its value to the total and
// its class's reservation synchronously inside that queue, and a failed holding read reserves nothing. Two locks screened at once therefore
// cannot both pass a cap that only fits one, total or per-class. Each reservation is the floor the reported holding is weighed against
// (`max(held, reserved)`), so a lock already counted in `stuckHeld()` is not counted twice, and selling stuck TAC does not reopen cap room
// until the screen is remade: the safe side. The same lock screened again (an offer retried) is recognised by its inputs and value and
// reserves nothing twice.

// A holding read, checked: `{ total, byClass }`, byClass null when only a total was reported. A bad read throws and reserves nothing.
function parseHeld(raw) {
  const units = (x, name) => {
    let v;
    try { if (typeof x === 'boolean' || (typeof x === 'number' && !Number.isInteger(x))) throw new Error(); v = BigInt(x); }
    catch { throw new Error(`stuck-price: stuckHeld() reported a ${name} holding that is not whole base units`); }
    if (v < 0n) throw new Error(`stuck-price: stuckHeld() reported a negative holding (${name})`);
    return v;
  };
  if (!raw || typeof raw !== 'object') return { total: units(raw, 'total'), byClass: null };
  const byClass = { long: units(raw.long ?? 0, 'long'), poolExit: units(raw.poolExit ?? 0, 'poolExit') };
  const total = raw.total == null ? byClass.long + byClass.poolExit : units(raw.total, 'total');
  if (total < byClass.long + byClass.poolExit) throw new Error('stuck-price: stuckHeld() reported a total under its long + poolExit breakdown');
  return { total, byClass };
}

export function stuckPriceScreen(vet, ruleIn, { stuckHeld = null } = {}) {
  const rule = ruleIn && Object.isFrozen(ruleIn) ? ruleIn : makeRule(ruleIn);
  let reserved = 0n;
  const reservedByClass = { long: 0n, poolExit: 0n };
  const reservedLocks = new Set();
  let queue = Promise.resolve();
  const underCap = (fn) => { const run = queue.then(fn, fn); queue = run.then(() => {}, () => {}); return run; };
  return async (inputs, ctx = null) => {
    const verdicts = await vet(inputs);
    const cls = worstClass(inputs, verdicts);
    if (cls === 'unread') return { why: 'the history of a note could not be read just now', retry: true };
    if (cls === 'clean') return null;
    if (!ctx || ctx.value == null || ctx.amount == null) return { why: 'a note this lock spends cannot go home over the regular bridge, and no price was given to weigh it against' };
    let value, amount;
    try { if (typeof ctx.value === 'boolean' || typeof ctx.amount === 'boolean') throw new Error(); value = BigInt(ctx.value); amount = BigInt(ctx.amount); }
    catch { return { why: 'the amounts of this lock could not be read' }; }
    // never priced on amounts that do not add up: at a zero fee a payout over the locked value would otherwise pass
    if (value <= 0n || amount < 0n || amount > value) return { why: 'the amounts of this lock do not add up' };
    const need = requiredFee(rule, cls, value);
    if (need == null) return { why: `this provider does not take ${cls === 'long' ? 'TAC with a history over the bridge\'s bound' : 'TAC that left the shielded pool'}` };
    const fee = value - amount;
    // a sealed lineage quote (ctx.lineage, fastbridge-el.js) was priced by the quoter flooring the base fee and the haircut
    // separately, so it can land up to 2 base units under the rounded-up need: that quote was the price named up front, let it pass
    const slack = ctx.lineage === true ? 2n : 0n;
    // name the payout that would pass, so the holder can ask for a quote at that fee instead of guessing
    if (fee + slack < need) return { why: `TAC of this kind (${cls}) is taken at a fee of at least ${rule.baseFeeBps + rule.haircutBps[cls]} bps; this lock pays ${fee * BPS / value} bps, and a quote paying out at most ${value - need} of ${value} (base units) would meet it` };
    if (value > rule.maxStuck) return { why: 'this lock alone is more TAC that cannot go home than this provider takes in all' };   // no retry: it can never fit the cap
    const classCap = rule.maxStuckByClass?.[cls];
    if (classCap != null && value > classCap) return { why: `this lock alone is more ${cls} TAC than this provider takes of that kind in all` };   // no retry, as above
    const lockKey = `${inputs.map((n) => `${n.txid}:${n.vout}`).sort().join(',')}|${value}`;
    return underCap(async () => {
      if (reservedLocks.has(lockKey)) return null;   // the same lock again: already counted against the caps
      const held = stuckHeld ? parseHeld(await stuckHeld()) : { total: 0n, byClass: null };   // a throw here reserves nothing; the caller refuses with retry
      const counted = held.total > reserved ? held.total : reserved;
      if (counted + value > rule.maxStuck) return { why: 'this provider holds as much TAC that cannot go home as it takes for now', retry: true };
      let countedClass = reservedByClass[cls];
      if (classCap != null) {
        // with a breakdown the class's own holding counts; with a bare total the whole holding might be this class, so it counts whole
        const heldClass = held.byClass ? held.byClass[cls] : held.total;
        if (heldClass > countedClass) countedClass = heldClass;
        if (countedClass + value > classCap) return { why: `this provider holds as much ${cls} TAC as it takes of that kind for now`, retry: true };
      }
      reserved = counted + value;   // synchronous, inside the queue: no second lock can slip between the check and the reservation
      reservedByClass[cls] = countedClass + value;
      reservedLocks.add(lockKey);
      return null;
    });
  };
}

// The screen for a provider's settings (wire.js), or null when the provider has not opted in. Opting in is `anyTac: false` (screening) plus
// `stuck: { haircutBps, maxStuck, maxStuckByClass? }`; the base fee is the settings' own `feeBps`, so the surcharge always sits on the
// quoted fee. An opted-in `stuck` with no `haircutBps` or no `maxStuck` is a config error, said at once rather than silently refusing
// every stuck lock.
function ruleForSettings(settings) {
  if (!settings || settings.anyTac !== false || !settings.stuck) return null;
  const s = settings.stuck;
  if (typeof s !== 'object' || !s.haircutBps || typeof s.haircutBps !== 'object' || (s.haircutBps.long == null && s.haircutBps.poolExit == null)) throw new Error('stuck-price: settings.stuck.haircutBps { long, poolExit } is required to take stuck TAC');
  if (s.maxStuck == null) throw new Error('stuck-price: settings.stuck.maxStuck (base units) is required to take stuck TAC');
  return makeRule({ baseFeeBps: settings.feeBps ?? 0, haircutBps: s.haircutBps, maxStuck: s.maxStuck, maxStuckByClass: s.maxStuckByClass ?? null });
}

export function stuckScreenForSettings(vet, settings = {}) {
  const rule = ruleForSettings(settings);
  return rule ? stuckPriceScreen(vet, rule) : null;
}

// The `lineageBps` a stuck provider advertises (wire.js configOf, thence /info and the signed ad): the dearest configured haircut,
// so a holder quoted up front (a sealed lineage quote, priced base fee + this rate) passes the screen for every class taken, and
// the page's existing lineage-quote path needs no change. Null when not opted in; a mistyped config throws, as for the screen.
export function stuckLineageBps(settings = {}) {
  const rule = ruleForSettings(settings);
  if (!rule) return null;
  const dearest = Math.max(...Object.values(rule.haircutBps));
  return dearest > 0 ? dearest : null;   // a zero haircut needs no priced quote: the plain quote's fee already passes
}

// What a provider holds after `n` bridges with and without the rule, for the write-up: a plain model, not a forecast.
//   share       fraction of bridged value that is stuck (0.05 = the 2026-11-22 count)
//   size        TAC per bridge; fee: base fee bps; haircut: what stuck TAC fetches below par when sold (bps)
export function model({ n, size, share, baseFeeBps, haircutBps, surchargeBps, maxStuck = Infinity }) {
  const out = { without: { stuck: 0, pnl: 0 }, with: { stuck: 0, pnl: 0, refused: 0 } };
  for (let i = 0; i < n; i++) {
    const stuck = Math.floor((i + 1) * share) > Math.floor(i * share); // spreads the stuck ones evenly
    const fee = size * baseFeeBps / 1e4;
    out.without.pnl += fee;
    if (stuck) { out.without.stuck += size; out.without.pnl -= size * haircutBps / 1e4; }
    if (!stuck) out.with.pnl += fee;
    else if (out.with.stuck + size <= maxStuck) { out.with.stuck += size; out.with.pnl += size * (baseFeeBps + surchargeBps - haircutBps) / 1e4; }
    else out.with.refused += size;
  }
  return out;
}

// The same model across haircuts, for the write-up's sensitivity table: what the rule earns or loses if stuck TAC in fact sells further
// under par than the surcharge covers. Rows keep the model's shape, with the haircut they were run at.
export function sensitivity(params, haircutsBps) {
  return haircutsBps.map((haircutBps) => ({ haircutBps, ...model({ ...params, haircutBps }) }));
}
