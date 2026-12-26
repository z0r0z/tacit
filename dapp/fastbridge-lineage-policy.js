// A pricing and policy rule for TAC the regular bridge cannot carry home (the stuck TAC bounty, docs/STUCK-TAC-BOUNTY.md, option C).
//
// Today a provider that screens by history has one price for every note the bridge's proof cannot follow: its `lineageBps`
// (fastbridge-price.js). That is not enough to take such TAC safely, because the two kinds of stuck TAC are not worth the
// same, and one kind is not priced at all: a note whose history is too long comes back from the lineage walk as `long`, not
// `unprovable`, so the screen in fast/wire.js lets it through at the clean price. This file tells the kinds apart, says what
// each must pay, and refuses the rest. A provider takes stuck TAC only at a fee that covers its expected haircut for that
// kind, within limits it reads in its own config; anything it cannot price, read or fit within those limits is refused.
//
// No imports, as fastbridge-price.js: a page, a test and the daemon's image take it alike. Amounts are base units (BigInt);
// rates are basis points of the amount. Every field this adds anywhere is optional: a provider with no policy here keeps
// the screen and the prices it has today, unchanged.

// The burn proof walks a note's history back to the etch in at most this many transfers (cxfer-core: `ncx > 256` is refused;
// burndep-ux.js MAX_HOPS_BURN_HOME). A note at the limit is one transfer from stuck, so the warn band starts well before it.
export const HISTORY_LIMIT = 256;
export const WARN_HOPS = 192;

// The classes, worst last as `worstClass` ranks them. `long-warn` and `long-stuck` are the brief's one class, long history,
// split where it matters: a warn-band note still goes home today, an over-limit one does not.
export const LINEAGE_CLASSES = ['clean', 'long-warn', 'long-stuck', 'pool-exit', 'unknown'];
const RANK = { clean: 0, 'long-warn': 1, 'long-stuck': 2, 'pool-exit': 3, unknown: 4 };

// The default policy. The haircuts are stated assumptions, not measurements (the write-up says so): a stuck note is worth
// what the Bitcoin order book pays for TAC that cannot go home, less the cost and the wait of selling it there. Each fee
// leaves 500 bps over its haircut, so a provider that prices at the defaults is paid for the risk it carries, and no more
// than that is asked of the holder. The share caps bound how much of a provider's book any one stuck kind may become, so a
// run of stuck notes stops at the cap instead of draining the whole inventory (the failure the brief describes).
// A class may also name a `utilizationSlopeBps`: an optional surcharge on its fee that rises with how full that class's
// share of the book already is — nothing while the class is empty, the whole slope when this lock would fill the class
// to its cap (the dynamic fee of the provider daemon's stuck policy, kept here in share terms). Zero or absent, as in
// these defaults: no surcharge, and the fee is the class's `feeBps` alone. The surcharge only ever raises the fee; it
// never takes it under the fee, and so never under the haircut the fee covers.
export const DEFAULT_LINEAGE_POLICY = Object.freeze({
  warnHops: WARN_HOPS,
  historyLimit: HISTORY_LIMIT,
  classes: Object.freeze({
    clean: Object.freeze({ feeBps: 0, haircutBps: 0, maxShareBps: 10000, utilizationSlopeBps: 0 }),
    'long-warn': Object.freeze({ feeBps: 100, haircutBps: 50, maxShareBps: 5000, utilizationSlopeBps: 0 }),
    'long-stuck': Object.freeze({ feeBps: 2000, haircutBps: 1500, maxShareBps: 1000, utilizationSlopeBps: 0 }),
    'pool-exit': Object.freeze({ feeBps: 3000, haircutBps: 2500, maxShareBps: 500, utilizationSlopeBps: 0 }),
    unknown: null, // no price: a note nobody could classify is never taken
  }),
  // the least a provider sells stuck TAC for, as a share of its face (bps): never below the floor its own config names
  resaleFloorBps: Object.freeze({ clean: 10000, 'long-warn': 9500, 'long-stuck': 7000, 'pool-exit': 6000, unknown: null }),
});

const hopsOf = (v) => {
  const h = v && (v.hops ?? v.transfers ?? v.ncx);
  return Number.isInteger(h) && h >= 0 ? h : null;
};
const isPoolExit = (v) => {
  if (!v) return false;
  if (v.poolExit === true || v.through === 'shielded') return true;
  const op = String(v.opcode ?? v.op ?? '').toLowerCase().replace(/^0x/, '');
  return op === '6d' || op === '6c'; // a shielded pool exit (0x6d) and the pool move beside it, as burndep-ux.js reads them
};

// One note's class, from the verdict the lineage walk gives it (burndep-ux.js `lineage`: tracked / traced / long /
// unprovable / unread, with `hops` and, for an unprovable history, what it goes `through`), or from the raw facts of the
// note ({ hops } / { transfers }, { opcode } / { through } / { poolExit }). A pool exit is a pool exit whatever its hop
// count. An unprovable history that is not a pool exit (a pool or farm trade, TAC that arrived from Ethereum, anything
// else) has no class here and is `unknown`: no price in this rule covers it, so it is refused, not guessed at.
export function classifyVerdict(v, policy = DEFAULT_LINEAGE_POLICY) {
  const warn = policy?.warnHops ?? WARN_HOPS, limit = policy?.historyLimit ?? HISTORY_LIMIT;
  if (!v || typeof v !== 'object') return { cls: 'unknown', stuck: false, hops: null, reason: 'no verdict for this note' };
  if (isPoolExit(v)) return { cls: 'pool-exit', stuck: true, hops: hopsOf(v), reason: 'its history goes through Bitcoin\'s shielded pool, which the bridge\'s proof does not follow' };
  const hops = hopsOf(v);
  const byHops = () => (hops >= limit ? { cls: 'long-stuck', stuck: true, hops, reason: `${hops} transfers behind it, over the ${limit} the burn proof walks` }
    : hops >= warn ? { cls: 'long-warn', stuck: false, hops, reason: `${hops} transfers behind it, inside the warn band before the ${limit} the burn proof walks` }
    : { cls: 'clean', stuck: false, hops, reason: 'its history is followed to the etch' });
  switch (v.state) {
    case 'tracked': return hops != null && hops >= warn ? byHops() : { cls: 'clean', stuck: false, hops, reason: 'tracked by the reflection' };
    case 'traced': return hops == null ? { cls: 'clean', stuck: false, hops, reason: 'traced to the etch' } : byHops();
    case 'long': return hops != null && hops < warn ? { cls: 'long-warn', stuck: false, hops, reason: 'a long history, under the warn band as read' } : { cls: 'long-stuck', stuck: true, hops, reason: 'its history is longer than the burn proof walks' };
    case 'unprovable': return { cls: 'unknown', stuck: true, hops, reason: `a history the bridge's proof does not follow${v.through ? ` (through ${v.through})` : ''}, and not a pool exit: no class here prices it` };
    case 'unread': return { cls: 'unknown', stuck: false, hops, reason: 'its history could not be read' };
    default: return hops != null && !v.state ? byHops() : { cls: 'unknown', stuck: false, hops, reason: `a verdict this rule does not know (${String(v.state)})` };
  }
}
export const classifyNote = classifyVerdict;

// The worst class of a set of notes: a lock is priced and limited by the worst note it spends.
export const worstClass = (list) => (list.length ? list.reduce((w, c) => (RANK[c.cls] > RANK[w] ? c.cls : w), 'clean') : 'unknown');

// A provider's own policy, read from its config (the page's settings or the daemon's config file) and checked. A class
// the config does not name, or names with a fee under its haircut, is disabled: the provider does not take that kind at
// any price, which is the safe reading of a config that says nothing. Unknown fields are ignored, so a config written
// for a newer rule still reads. Not an object at all: no policy, and `decide` then takes clean notes only.
export function policyFrom(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const band = (x, lo, hi, dflt) => (x == null ? dflt : Number.isInteger(x) && x >= lo && x <= hi ? x : null);
  const warnHops = band(raw.warnHops, 1, 255, WARN_HOPS), historyLimit = band(raw.historyLimit, 2, 4096, HISTORY_LIMIT);
  if (warnHops == null || historyLimit == null || warnHops >= historyLimit) return null;
  const classes = {};
  for (const cls of LINEAGE_CLASSES) {
    if (cls === 'unknown') { classes[cls] = null; continue; }
    const e = raw.classes && raw.classes[cls];
    // clean is never priced by this rule (`decide` takes it at the ordinary fee), so a config naming a clean fee is
    // read as the default rather than silently half-applied
    if (cls === 'clean') { classes[cls] = { feeBps: 0, haircutBps: 0, maxShareBps: 10000, utilizationSlopeBps: 0 }; continue; }
    if (e == null) { classes[cls] = null; continue; }
    // a slope that does not read (not an integer, or outside 0..10000) disables the class, as any other bad field does:
    // a surcharge nobody can predict is not charged on a guess
    const slope = e && e.utilizationSlopeBps;
    const ok = e && Number.isInteger(e.feeBps) && Number.isInteger(e.haircutBps) && Number.isInteger(e.maxShareBps)
      && e.haircutBps >= 0 && e.feeBps >= e.haircutBps && e.feeBps <= 10000 && e.maxShareBps >= 1 && e.maxShareBps <= 10000
      && (slope == null || (Number.isInteger(slope) && slope >= 0 && slope <= 10000));
    classes[cls] = ok ? { feeBps: e.feeBps, haircutBps: e.haircutBps, maxShareBps: e.maxShareBps, utilizationSlopeBps: slope ?? 0 } : null;
  }
  const resaleFloorBps = {};
  for (const cls of LINEAGE_CLASSES) {
    const f = raw.resaleFloorBps && raw.resaleFloorBps[cls];
    resaleFloorBps[cls] = cls === 'unknown' ? null : Number.isInteger(f) && f >= 0 && f <= 10000 ? f : (DEFAULT_LINEAGE_POLICY.resaleFloorBps[cls] ?? null);
  }
  return { warnHops, historyLimit, classes, resaleFloorBps };
}

// The fee a class must pay on an amount, rounded up so a small amount never rounds under its haircut; null when the
// class has no price under this policy (unknown, or a kind the provider's config does not enable). This is the class's
// own fee alone: `decide` may require more on top when the class names a utilization slope and what the provider
// already holds is said (see `slopeBpsFor`).
export function requiredFee(amount, cls, policy = DEFAULT_LINEAGE_POLICY) {
  const e = policy && policy.classes && policy.classes[cls];
  if (!e) return null;
  let a; try { a = BigInt(amount); } catch { return null; }
  if (a <= 0n) return null;
  return (a * BigInt(e.feeBps) + 9999n) / 10000n;
}
// What a class is expected to lose, on an amount: the haircut the fee must cover.
export function expectedHaircut(amount, cls, policy = DEFAULT_LINEAGE_POLICY) {
  const e = policy && policy.classes && policy.classes[cls];
  if (!e) return null;
  let a; try { a = BigInt(amount); } catch { return null; }
  if (a <= 0n) return null;
  return (a * BigInt(e.haircutBps)) / 10000n;
}

// The utilization surcharge a class charges on a lock, in bps over its fee: its `utilizationSlopeBps` scaled by how
// full the class's share of the book this lock would leave it — the held share counted with this lock in, against the
// share the class's cap allows. Nothing (0) when the class names no slope, when nothing is said of what is held (the
// utilization cannot be read, so none is charged), or for the clean class; null when the class has no price at all.
// Rounded up, and never more than the slope itself: at the cap the whole slope is charged, and the cap refuses beyond.
export function slopeBpsFor({ cls, policy = DEFAULT_LINEAGE_POLICY, held = null, amount } = {}) {
  const e = policy && policy.classes && policy.classes[cls];
  if (!e) return null;
  const slope = e.utilizationSlopeBps ?? 0;
  if (!slope || !held || held.total == null || !held.byClass) return 0;
  let total, mine;
  try { total = BigInt(held.total) + BigInt(amount); mine = BigInt(held.byClass[cls] ?? 0) + BigInt(amount); } catch { return 0; }
  if (total <= 0n || mine < 0n || !(e.maxShareBps > 0)) return 0;
  const num = BigInt(slope) * mine * 10000n, den = BigInt(e.maxShareBps) * total;
  const applied = Number((num + den - 1n) / den);
  return applied > slope ? slope : applied;
}

// The rule itself. `verdicts`: the lineage verdicts of the notes a lock would spend (an array, or the Map the walk
// returns). `amount`: what the lock carries. `lineageFee`: what the price of this lock keeps for the lineage alone, over
// the provider's ordinary fee (null when the price cannot be read: a stuck kind is then refused, a clean one is not
// held up by a price it does not use). `held` (optional): what the provider already holds, { total, byClass }, each in
// base units; the share caps are judged with this lock counted in. `resaleBps` (optional): what a resale of this kind
// would fetch now, as bps of face; under the class's floor the lock is refused, so nothing is taken that would have to
// be sold below the floor in the provider's config. Resolves to { ok: true, cls, requiredFee, haircut } or
// { ok: false, cls, why, retry } — retry where reading again could change the answer, as the screen beside it does.
export function decide({ verdicts, amount, lineageFee = null, policy = DEFAULT_LINEAGE_POLICY, held = null, resaleBps = null } = {}) {
  const list = verdicts instanceof Map ? [...verdicts.values()] : Array.isArray(verdicts) ? verdicts : [];
  if (!list.length) return { ok: false, cls: 'unknown', why: 'the history of a note could not be read just now', retry: true };
  const classified = list.map((v) => classifyVerdict(v, policy || DEFAULT_LINEAGE_POLICY));
  const cls = worstClass(classified);
  let a;
  try { a = BigInt(amount); } catch { return { ok: false, cls, why: 'the amount of this lock cannot be read' }; }
  if (a <= 0n) return { ok: false, cls, why: 'the amount of this lock cannot be read' };
  if (classified.some((c) => c.cls === 'unknown')) {
    const bad = classified.find((c) => c.cls === 'unknown');
    return { ok: false, cls: 'unknown', why: `a note this lock spends cannot be priced: ${bad.reason}`, retry: bad.reason === 'its history could not be read' };
  }
  if (cls === 'clean') return { ok: true, cls, requiredFee: 0n, haircut: 0n };
  const e = policy && policy.classes && policy.classes[cls];
  if (!e) return { ok: false, cls, why: `this provider's policy names no price for ${cls} TAC, so it does not take it` };
  // the share cap first, judged with this lock counted in; the utilization slope is read off the same numbers
  let slopeBps = 0;
  if (held && held.total != null && held.byClass) {
    let total, mine;
    try { total = BigInt(held.total) + a; mine = BigInt(held.byClass[cls] ?? 0) + a; } catch { return { ok: false, cls, why: 'what this provider already holds could not be read just now, so its share caps cannot be checked', retry: true }; }
    if (total < a || mine < a || mine > total) return { ok: false, cls, why: 'what this provider already holds could not be read just now, so its share caps cannot be checked', retry: true };
    if (mine * 10000n > BigInt(e.maxShareBps) * total) return { ok: false, cls, why: `this lock would put more of this provider's book in ${cls} TAC than its policy allows (${e.maxShareBps / 100}% at most)` };
    slopeBps = slopeBpsFor({ cls, policy, held, amount: a }) ?? 0;
  }
  const feeBps = e.feeBps + slopeBps;
  if (feeBps > 10000) return { ok: false, cls, why: `the ${cls} fee in this provider's policy, with its utilization surcharge, would take more than the whole amount` };
  const need = (a * BigInt(feeBps) + 9999n) / 10000n;
  if (lineageFee == null) return { ok: false, cls, why: `the price of this lock could not be read, so its ${cls} fee cannot be checked` };
  let fee;
  try { fee = BigInt(lineageFee); } catch { return { ok: false, cls, why: `the price of this lock could not be read, so its ${cls} fee cannot be checked` }; }
  if (fee < need) return { ok: false, cls, why: `this lock is priced under the ${cls} fee in this provider's policy (${feeBps} bps of the amount${slopeBps ? `, ${e.feeBps} and a utilization surcharge of ${slopeBps}` : ''} covers the expected ${e.haircutBps} bps haircut)` };
  if (resaleBps != null) {
    const floor = policy.resaleFloorBps && policy.resaleFloorBps[cls];
    if (floor != null && (!Number.isInteger(resaleBps) || resaleBps < floor || resaleBps > 10000)) return { ok: false, cls, why: `stuck TAC of this kind would sell under the floor in this provider's policy (${floor / 100}% of face)` };
  }
  return { ok: true, cls, requiredFee: need, haircut: expectedHaircut(a, cls, policy), slopeBps };
}

// A `policy.screen` for fastbridge-el.js, in the shape of the one in fast/wire.js: { why, retry } to refuse a lock, null
// to go on. `vet(notes)` is the lineage walk, as there. `priceOf(inputs, opts)` says what the lock's own quote keeps for
// the lineage ({ amount, lineageFee }), or null when it cannot be read; the quote is passed in `opts` by the locker, and
// a screen called without one (an older locker) still takes clean locks and refuses stuck ones it cannot price. A note
// with no verdict stops the lock, as an unread one does today.
export function makeLineagePolicyScreen({ vet, policy = DEFAULT_LINEAGE_POLICY, priceOf = null } = {}) {
  return async (inputs, opts = {}) => {
    const verdicts = await vet(inputs);
    const at = (n) => (verdicts instanceof Map ? verdicts.get(`${n.txid}:${n.vout}`) : verdicts && verdicts[`${n.txid}:${n.vout}`]);
    if (inputs.some((n) => !at(n) || at(n).state === 'unread')) return { why: 'the history of a note could not be read just now', retry: true };
    const priced = priceOf ? priceOf(inputs, opts) : null;
    // a quote that was not priced for a lineage (`lineage` not set on the call, as the locker passes it) keeps nothing
    // for one, whatever its amounts: a stuck kind is judged against a lineage fee of zero and refused
    const d = decide({ verdicts: inputs.map(at), amount: priced ? priced.amount : 1n, lineageFee: priced ? (opts.lineage === true ? priced.lineageFee : 0n) : null, policy, held: opts.held ?? null });
    // with no price read, `decide` judged a unit amount: a clean lock is a clean lock at any amount, and nothing else passed
    if (!d.ok) return { why: d.why, ...(d.retry ? { retry: true } : {}) };
    return null;
  };
}
