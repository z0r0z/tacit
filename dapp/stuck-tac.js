// Stuck TAC, priced by class and measured against the book it would actually exit into (docs/STUCK-TAC-RECOVERY.md).
//
// A fast bridge provider lends private TAC on Ethereum and takes TAC on Bitcoin. It carries that TAC home over the regular
// bridge to lend it again, and the bridge's burn proof follows only some notes: one that came out of the Bitcoin shielded
// pool, one with more than 255 transfers behind it, and the other histories `lineage` (burndep-ux.js) calls unprovable
// cannot go home. A provider that takes any TAC (`anyTac`) therefore drains: every such bridge leaves value on Bitcoin it
// cannot lend again. A provider that screens refuses the holder instead. The one price that exists today, `lineageBps`,
// is a single rate for every unprovable history, names no price at all for a long one (which the screen lets through at
// the ordinary fee), and is a number the provider guessed.
//
// This module is the judgement both sides share, with no imports, so a page, the daemon and a test take it alike (it is at
// the top of dapp/ for that, as fastbridge-price.js is):
//
//   - what class a note's verdict is, and the worst class a lock spends;
//   - what selling that TAC into the Bitcoin order book really returns, walked bid by bid, so a haircut is measured from
//     depth that exists and not assumed (a bid far under the floor, a closed or expired one, and a listing repeated for
//     the same coin are not depth);
//   - whether a provider's per-class policy takes a class at all, and at what add-on over its ordinary fee. The ordinary
//     fee is never counted as covering the haircut: it pays for the bridge (the take, the settle, the wait), and counting
//     it twice is how a provider that looks covered still drains;
//   - the recovery trace: sell the stuck TAC, buy tracked TAC with the proceeds, bridge that home, and what is lendable
//     again — each leg at the book's own prices, with the part the book cannot take said plainly;
//   - the provider's holdings after N bridges, with and without the rule, so the numbers in a write-up are this code's.
//
// Nothing here moves funds, reads a chain or names a price on its own: a policy that names no price for a class refuses
// it, an unread history is never priced, and an amount the book cannot take above the provider's floor is refused rather
// than priced on a haircut invented for depth that is not there.

// The classes a verdict can be, worst last in the order a lock is judged by: an unread note wins over everything, because
// a price never buys a guess. `arrived` (a cross-out mint), `pool` (a pool, farm or swap trade) and `other` are the
// unprovable histories `lineage` tells apart by `through`; `shielded` is an exit from the Bitcoin shielded pool, the one
// no later trade makes provable; `long` is provable in principle and past the proof's 255 transfers in fact.
export const STUCK_CLASSES = ['clean', 'long', 'arrived', 'pool', 'other', 'shielded', 'unread'];
const RANK = Object.fromEntries(STUCK_CLASSES.map((c, i) => [c, i]));
export const isStuckClass = (c) => typeof c === 'string' && c in RANK && c !== 'clean' && c !== 'unread';

// One note's class from its `lineage` verdict ({ state, through }): tracked and traced notes the proof follows are clean.
export function classOfVerdict(v) {
  if (!v || typeof v.state !== 'string') return 'unread';
  if (v.state === 'tracked' || v.state === 'traced') return 'clean';
  if (v.state === 'long') return 'long';
  if (v.state === 'unprovable') return ['shielded', 'pool', 'arrived', 'other'].includes(v.through) ? v.through : 'other';
  return 'unread';
}

// The class a lock is priced and screened by: the worst of its notes, because the provider ends up holding all of them
// and the one it cannot carry home is the one that decides what the lock costs it. No notes is no lock, and unread.
export function classOfLock(verdicts) {
  const list = [...(verdicts || [])];
  if (!list.length) return 'unread';
  return list.map(classOfVerdict).reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'clean');
}

// Whether a quote priced for `quoteClass` may settle a lock of `lockClass`: a clean lock settles under any quote, and a
// stuck lock under a quote priced for its own class or a dearer one (the holder paid at least what its history costs;
// refusing it would fail a bridge that was overpaid, not underpaid). A cheaper class's quote is not a down payment on a
// dearer one: the classes exit at different haircuts, and letting one stand for another is the single-rate guess this
// replaces. An unread lock is covered by nothing.
export const coversClass = (quoteClass, lockClass) => lockClass === 'clean'
  || (isStuckClass(quoteClass) && isStuckClass(lockClass) && RANK[quoteClass] >= RANK[lockClass]);

// The class in words, for a receipt that says why a bridge costs more. It names the history the note actually has; the
// old line called every priced history a shielded-pool exit, which is wrong for most of them.
export const classText = (cls) => ({
  long: 'this TAC has more than 255 transfers behind it, more than the regular bridge’s proof can carry',
  shielded: 'this TAC came out of the Bitcoin shielded pool, which the regular bridge’s proof cannot follow',
  pool: 'this TAC’s history runs through a pool or farm trade, which the regular bridge’s proof cannot follow',
  arrived: 'this TAC came over from Ethereum, and the regular bridge’s proof cannot follow it back',
  other: 'this TAC has a history the regular bridge’s proof cannot follow',
}[cls] || 'this TAC has a history the regular bridge’s proof cannot follow');

// ── the book ─────────────────────────────────────────────────────────────────────────────────────────────────────────
// A book is { bids, asks } (the saved book's `listings` are its asks), each entry { amount, price_sats } in the order
// book's own shape: `amount` in base units (a bid's `remaining_amount` when it names one), `price_sats` the whole price
// in sats for that amount. Entries the book itself has closed or let expire, and a second listing of a coin already
// listed, are not depth and are dropped before any price is read from them.
const big = (v) => { try { const b = BigInt(v); return b > 0n ? b : null; } catch { return null; } };
function entries(book, side, now) {
  const raw = (side === 'bid' ? book?.bids : book?.asks || book?.listings) || [];
  const seen = new Set(), out = [];
  for (const e of raw) {
    if (!e || e.expired === true || (e.state && String(e.state).toUpperCase() !== 'OPEN')) continue;
    if (now != null && Number.isFinite(Number(e.expiry)) && Number(e.expiry) <= now) continue;
    const amount = big(e.remaining_amount ?? e.amountBase ?? e.amount), priceSats = big(e.price_sats ?? e.priceSats);
    if (!amount || !priceSats) continue;
    const coin = e.asset_utxo ? `${e.asset_utxo.txid}:${e.asset_utxo.vout}` : e.bid_id || e.intent_id || null;
    if (coin) { if (seen.has(coin)) continue; seen.add(coin); }
    out.push({ amount, priceSats, minFill: big(e.min_fill_amount ?? e.minFill) || 0n });
  }
  return out;
}
// sats per whole TAC as a float, for ordering and for a haircut in basis points; the sats a fill pays are kept exact.
const satPerTac = (e, unit) => (Number(e.priceSats) * Number(unit)) / Number(e.amount);
const byPrice = (unit, dir) => (a, b) => dir * (satPerTac(a, unit) - satPerTac(b, unit));

// The best ask is what tracked TAC costs to buy back, so it is the reference a haircut is measured against unless the
// caller names its own (a provider that values its inventory at another mark says so, rather than the book deciding).
// An ask under one whole TAC is dust, not a mark: left in, a fraction-of-a-TAC listing at a low price would shrink
// every haircut measured against it, which is the junk-bid trick on the other side of the book.
export function referenceOf(book, { decimals = 8, now = book?.captured_at ?? null } = {}) {
  const unit = 10n ** BigInt(decimals), asks = entries(book, 'ask', now).filter((e) => e.amount >= unit).sort(byPrice(unit, 1));
  return asks.length ? satPerTac(asks[0], unit) : null;
}

// What selling `amountBase` of stuck TAC into the book returns: bids walked from the highest, none taken under
// `floorSatPerTac` (the provider's own floor, read from its config: a bid at a fraction of a sat per TAC is not an exit,
// it is somebody hoping a seller does not look), a bid not filled under its own minimum. What the book cannot take
// above the floor is `unfilledBase`, said as itself: pricing it anyway would invent the depth the measurement is for.
export function exitQuote(book, amountBase, { decimals = 8, floorSatPerTac = 0, referenceSatPerTac = null, now = book?.captured_at ?? null } = {}) {
  const unit = 10n ** BigInt(decimals), want = BigInt(amountBase);
  const bids = entries(book, 'bid', now).filter((e) => satPerTac(e, unit) >= floorSatPerTac).sort(byPrice(unit, -1));
  const depthBase = bids.reduce((s, e) => s + e.amount, 0n);
  let left = want, filledBase = 0n, proceedsSats = 0n;
  const fills = [];
  for (const e of bids) {
    if (left <= 0n) break;
    const take = left < e.amount ? left : e.amount;
    if (take < e.minFill) continue;                       // the book will not fill under its minimum: that depth is not this sale's
    const sats = (take * e.priceSats) / e.amount;         // exact, rounded down: a fill never pays a sat the bid did not name
    fills.push({ amountBase: take, sats, satPerTac: satPerTac(e, unit) });
    filledBase += take; proceedsSats += sats; left -= take;
  }
  const reference = referenceSatPerTac ?? referenceOf(book, { decimals, now });
  const avgSatPerTac = filledBase > 0n ? (Number(proceedsSats) * Number(unit)) / Number(filledBase) : null;
  const haircutBps = reference && avgSatPerTac != null ? Math.max(0, Math.round((1 - avgSatPerTac / reference) * 10000)) : null;
  return { filledBase, unfilledBase: want - filledBase, proceedsSats, depthBase, fills, referenceSatPerTac: reference, avgSatPerTac, haircutBps };
}

// ── the policy ───────────────────────────────────────────────────────────────────────────────────────────────────────
// A provider's stuck policy, from its own config: { classes: { long: { bps } | { marginBps }, shielded: … },
// floorSatPerTac, maxShareBps, maxAddBps }. A class priced { bps } is taken at that add-on over the ordinary fee. A
// class priced { marginBps } is taken at the haircut measured on the book in hand plus that margin, so the price moves
// with the depth that would really take the note back out. A class named neither way is refused. `maxShareBps` caps
// what share of the provider's inventory may sit stuck on Bitcoin: past it, one more stuck bridge is refused however
// well priced, because the drain this stops is a balance-sheet share, not a per-bridge loss.
export function stuckPolicyOf(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const classes = {};
  // Only a stuck class can be priced: naming `clean` or `unread` is a policy that cannot be read (unread is never
  // priced, clean needs no add-on), and advertising either in terms would invite a quote nobody should settle.
  if (raw.classes?.clean != null || raw.classes?.unread != null || raw.clean != null || raw.unread != null) return null;
  for (const cls of STUCK_CLASSES.filter(isStuckClass)) {
    const c = raw.classes?.[cls] ?? raw[cls];
    if (c == null) continue;
    const bps = Number.isInteger(c) ? c : c.bps, marginBps = c && typeof c === 'object' ? c.marginBps : null;
    if (Number.isInteger(bps) && bps > 0 && bps <= 10000) classes[cls] = { bps };
    else if (Number.isInteger(marginBps) && marginBps >= 0 && marginBps <= 10000) classes[cls] = { marginBps };
    else return null;                                     // a price that cannot be read is no policy: the provider screens as it did
  }
  if (!Object.keys(classes).length) return null;
  const num = (v, hi) => (Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= hi ? Number(v) : null);
  return {
    classes,
    floorSatPerTac: num(raw.floorSatPerTac, 1e9) ?? 0,
    maxShareBps: num(raw.maxShareBps, 10000),
    maxAddBps: num(raw.maxAddBps, 10000),
  };
}
// The fixed add-ons a policy can advertise in terms (`stuckBps`): a margin-priced class has no fixed number to publish,
// so it is left out rather than advertised at a guess; such a provider quotes that class only when asked with a book.
export const stuckBpsOf = (policy) => {
  const p = stuckPolicyOf(policy); if (!p) return null;
  const out = Object.fromEntries(Object.entries(p.classes).filter(([, c]) => c.bps).map(([k, c]) => [k, c.bps]));
  return Object.keys(out).length ? out : null;
};

// Whether this provider takes a lock of `cls` for `amountBase`, and at what add-on. Refusals carry their reason, so a
// page can say which wall the holder met. The add-on is over and above the ordinary fee, and the ordinary fee is not
// counted toward it: the haircut is what the stuck TAC loses against tracked TAC, and only the add-on is kept against
// that loss.
export function stuckPrice(policy, cls, amountBase, book = null, { holdingsBase = 0n, inventoryBase = null, decimals = 8, now = book?.captured_at ?? null } = {}) {
  const p = stuckPolicyOf(policy), amount = BigInt(amountBase);
  if (cls === 'clean') return { ok: true, cls, addBps: 0, haircutBps: 0 };
  if (cls === 'unread' || !isStuckClass(cls)) return { ok: false, cls, why: 'the history of this TAC could not be read, so it is not priced' };
  if (!p || !p.classes[cls]) return { ok: false, cls, why: `this provider does not take TAC of this history (${cls})` };
  if (p.maxShareBps != null && inventoryBase != null && BigInt(inventoryBase) > 0n
    && (BigInt(holdingsBase) + amount) * 10000n > BigInt(inventoryBase) * BigInt(Math.round(p.maxShareBps)))
    return { ok: false, cls, why: 'this provider already holds as much stuck TAC as its policy allows' };
  const exit = book ? exitQuote(book, amount, { decimals, floorSatPerTac: p.floorSatPerTac, now }) : null;
  if (exit && exit.unfilledBase > 0n)
    return { ok: false, cls, why: 'the Bitcoin order book cannot take this much stuck TAC above this provider’s floor', exit };
  const named = p.classes[cls];
  let addBps, haircutBps = exit ? exit.haircutBps : null;
  if (named.bps) addBps = named.bps;
  else {
    if (!exit || haircutBps == null) return { ok: false, cls, why: 'this class is priced from the order book, and no book was read' };
    addBps = haircutBps + named.marginBps;
  }
  if (addBps > 10000 || (p.maxAddBps != null && addBps > p.maxAddBps))
    return { ok: false, cls, why: 'the price this history needs is over what this provider will charge', addBps, haircutBps, exit };
  return { ok: true, cls, addBps, haircutBps, exit };
}

// ── recovery ─────────────────────────────────────────────────────────────────────────────────────────────────────────
// The trace a holder of stuck TAC actually walks: sell it into the bids above the floor, buy tracked TAC from the asks
// with what that returned, bridge the tracked TAC home, and lend it again. Each leg is priced by the book in hand, the
// Bitcoin fees are named per leg, and what the book cannot take stays stuck and is said so. A leg's fee is the
// bridge's own measure for a Bitcoin step, about 1,000 sats at 1 to 2 sat/vB (docs/BRIDGE.md), and the bridge home the
// same again; a caller with its own rates names them. At the book's prices that fixed cost is why recovery is a batch
// operation: under a few hundred TAC the fees, not the haircut, are the loss.
export function recoveryPlan(book, stuckBase, { decimals = 8, floorSatPerTac = 0, legFeeSats = 1000, bridgeFeeSats = 1000, now = book?.captured_at ?? null } = {}) {
  const unit = 10n ** BigInt(decimals), stuck = BigInt(stuckBase);
  const sale = exitQuote(book, stuck, { decimals, floorSatPerTac, now });
  const feesSats = BigInt(legFeeSats * 2 + bridgeFeeSats);
  let spend = sale.proceedsSats > feesSats ? sale.proceedsSats - feesSats : 0n;
  const asks = entries(book, 'ask', now).sort(byPrice(unit, 1));
  let trackedBase = 0n, spentSats = 0n;
  const buys = [];
  for (const e of asks) {
    if (spend <= 0n) break;
    const whole = spend >= e.priceSats;
    const got = whole ? e.amount : (spend * e.amount) / e.priceSats;
    if (got <= 0n || got < e.minFill) continue;           // an ask filled under its own minimum is not a buy either
    const sats = whole ? e.priceSats : spend;
    buys.push({ amountBase: got, sats, satPerTac: satPerTac(e, unit) });
    trackedBase += got; spentSats += sats; spend -= sats;
  }
  const filled = sale.filledBase;
  return {
    stuckBase: stuck, soldBase: filled, unfilledBase: sale.unfilledBase, proceedsSats: sale.proceedsSats,
    feesSats, legFeeSats, bridgeFeeSats, spentSats, leftSats: spend,
    trackedBase, lendableRestoredBase: trackedBase, buys, fills: sale.fills,
    haircutBps: sale.haircutBps,
    realisedBps: filled > 0n ? Math.max(0, Math.round((1 - Number(trackedBase) / Number(filled)) * 10000)) : null,
    recoveredBps: stuck > 0n ? Math.round((Number(trackedBase) / Number(stuck)) * 10000) : null,
  };
}

// ── the numbers after N bridges ──────────────────────────────────────────────────────────────────────────────────────
// Expected values, in whole TAC: a provider starts with `startTac` lendable on Ethereum, bridges average `bridgeTac`,
// `shares` of them arrive in each class, and a stuck class loses `haircutsBps` of its face on exit. Without the rule
// the provider takes any TAC: clean bridges come home, stuck ones stay on Bitcoin, and its lendable side falls by
// every stuck face. With the rule a class is taken only at its add-on (`addBps`, null refuses it): the add-on is kept
// from the payout, so it offsets the stuck face held, and a refused bridge moves nothing at all.
export function simulate({ startTac = 100000, bridgeTac = 100, n = 1000, shares = {}, haircutsBps = {}, addBps = {} } = {}) {
  const run = (rule) => {
    let poolSide = startTac, stuckHeld = 0, expectedLoss = 0, addOns = 0, refused = 0;
    for (const [cls, share] of Object.entries(shares)) {
      const face = n * bridgeTac * share;
      if (cls === 'clean') continue;                      // it bridges home whole: the pool side is where it started
      if (rule && addBps[cls] == null) { refused += face; continue; }
      stuckHeld += face;
      poolSide -= face;                                   // paid out on Ethereum, held on Bitcoin, not lendable again
      expectedLoss += (face * (haircutsBps[cls] ?? 0)) / 10000;
      if (rule) { const kept = (face * addBps[cls]) / 10000; addOns += kept; poolSide += kept; }
    }
    const r4 = (v) => Math.round(v * 10000) / 10000;
    return { poolSide: r4(poolSide), stuckHeld: r4(stuckHeld), expectedLoss: r4(expectedLoss), addOns: r4(addOns), refused: r4(refused), netLoss: r4(expectedLoss - addOns) };
  };
  return { without: run(false), with: run(true) };
}

// ── the screen ───────────────────────────────────────────────────────────────────────────────────────────────────────
// The provider machine's `policy.screen`, shared by the page provider and the daemon so both judge a lock the same way:
// { why, retry } to refuse, null to go on. `vet(notes)` returns a Map of note id (`txid:vout`) to its lineage verdict.
// Without a policy this is today's screen exactly: an unprovable note is refused unless the quote was priced for such a
// history (`lineage`), a long one passes at the ordinary fee, and an unread one asks again. With a class policy a stuck
// lock settles only under a quote priced for its own worst class, and only a class the policy names: a long lock no
// longer slips through at the ordinary fee, and a cheaper class's quote (or an old single-rate one, which names no
// class) does not settle a dearer lock. A definite refusal stands even beside an unread note, as the old screen had it.
export function lineageScreen(vet, policy = null) {
  const stuck = stuckPolicyOf(policy);
  return async (inputs, { lineage = false, lineageClass = null } = {}) => {
    const verdicts = await vet(inputs);
    const at = (n) => verdicts.get(`${n.txid}:${n.vout}`);
    const unread = inputs.some((n) => !at(n) || at(n).state === 'unread');
    if (stuck) {
      const cls = classOfLock(inputs.map(at).filter((v) => v && v.state !== 'unread'));
      if (cls !== 'clean' && cls !== 'unread' && !(stuck.classes[lineageClass] && coversClass(lineageClass, cls)))
        return { why: `a note this lock spends is ${cls} TAC, which this provider takes only at its ${cls} price` };
      if (unread) return { why: 'the history of a note could not be read just now', retry: true };
      return null;
    }
    if (!lineage && inputs.some((n) => at(n)?.state === 'unprovable')) return { why: 'a note this lock spends has a history the bridge\'s proof does not follow, which this provider does not take' };
    if (unread) return { why: 'the history of a note could not be read just now', retry: true };
    return null;
  };
}
