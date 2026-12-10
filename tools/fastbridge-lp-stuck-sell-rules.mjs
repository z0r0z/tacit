// Stuck TAC, back to work: the rules of tools/fastbridge-lp-stuck-sell.mjs, with no chain and no key in them, so every limit is tried offline
// (tests/fastbridge-lp-stuck-sell.test.mjs).
//
// A provider that takes any TAC (`anyTac`) ends up holding Bitcoin TAC the regular bridge cannot carry home: notes out of the Bitcoin shielded pool, and notes
// with more history than the burn's proof folds (docs/STUCK-TAC-BOUNTY.md). Those notes are still TAC on Bitcoin. This sells them on the Bitcoin order book
// at a price never under a floor the provider writes in its own config, and spends what they fetched, and only that, on TAC from the same book that the
// bridge's own trace says it can carry. Those notes go into the inventory the bridge-home tool reads, which carries them to the pool like any other.
//
// HOW A LISTING BINDS. A whole note is listed by a signature alone (tacit.js publishPreauthSale): SIGHASH_SINGLE|ANYONECANPAY over the note as input 1
// and `min_price_sats` to the provider's own address as output 1, locktime 0. The price is enforced by Bitcoin, so a taker cannot pay less. But the
// signature does not expire: the book's `expiry` and a cancel only take the listing off the book, and anyone who kept the signature can still take the
// note at that price until the note itself moves. So every price signed is treated as a standing offer:
//   - a price is never signed under the floor (the one rule nothing overrides)
//   - a note's price only goes down, one step at a time (at most `stepBps` each `stepSecs`), and the lowest price ever signed is kept as the note's price
//   - the day's cap counts TAC newly offered (a first listing or a lower price), not TAC sold, because an offer cannot be taken back
//
// WHAT IT BUYS. An ask on the book is bought only if: it is not this key's, it is at or under `buy.ceilingSatsPerTac`, the sats it costs (with a reserve
// for the fees) are within what this tool's own sales have brought in and not yet spent, within the day's and the one buy's cap, and the bridge's trace
// of its note answers `ok` with room for the one more transfer the purchase adds (`buy.maxHops`). The trace is the regular bridge's own question.
//
//   stuckSellConfig(raw)                                   -> cfg (throws on anything set and not valid)
//   refAsk(sales, { ourPub, minRefUnits, now })            -> the lowest other ask, sats per TAC (rounded down), or null
//   planSells({ notes, state, sales, ourPub, cfg, now })   -> { actions: [{ kind: 'list' | 'lower' | 'republish', note, satsPerTac, priceSats }], skipped: [{ note, why }] }
//   settleOf({ entry, outspend, spendTx, payoutScriptHex })-> { status: 'open' } | { status: 'sold', sats, txid } | { status: 'gone', txid, why }
//   planBuys({ sales, ourPub, state, cfg, now })           -> the asks it may buy, cheapest first, and why the others are not
//   buyAccepts(trace, cfg)                                 -> whether a trace's answer lets a note be bought
//   classifyTrace(status, body)                            -> the inventory's class for the bridge's answer about a note
//   newState(), rollDay(state, now), budgetOf(state), exposureOf(state)

export const UNIT = 10n ** 8n;                         // TAC base units in one TAC
export const DUST = 546;
export const BPS = 10000n;
export const STUCK_CLASSES = Object.freeze(['shielded-pool exit', 'too long', 'pool/farm trade', 'arrived from Ethereum', 'other']);
const DAY = 86400;

export const STUCK_SELL_DEFAULTS = Object.freeze({
  floorSatsPerTac: null,          // required before anything is signed: the least it ever asks for one TAC
  startSatsPerTac: null,          // the first price when the book shows no other ask big enough to go by (default: the floor and 25%)
  undercutBps: 0,                 // how far under the lowest other ask a price is set (never under the floor)
  stepBps: 300,                   // the most a price is lowered at one time
  stepSecs: 6 * 3600,             // the least time between two prices of one note
  expirySecs: 7 * DAY,            // how long the book shows a listing (the signature itself does not lapse; see above)
  classes: ['shielded-pool exit', 'too long'],
  minNoteTac: '1',                // smaller notes are left alone (the take's fees are a large share of them)
  minRefTac: '10',                // an ask smaller than this is not taken as the market price (a 1 TAC ask cannot drag the price)
  maxListedTac: '5000',           // the most TAC on offer at once
  maxOfferedPerDayTac: '2000',    // the most TAC put under a new or lower price in a UTC day
  buy: {
    enabled: false,
    ceilingSatsPerTac: null,      // required to buy: the most it pays for one TAC
    minTac: '10',                 // smaller asks are not bought
    maxPerBuySats: 500_000,       // the most one purchase pays the seller
    maxPerDaySats: 2_000_000,     // the most paid to sellers in a UTC day
    feeReserveSats: 15_000,       // charged to the budget for each take's commit and reveal (a take is about 3,000 sats at a few sat/vB)
    maxHops: 200,                 // the bridge's proof folds 255; a bought note has one more transfer than the ask's note
    minExpirySecs: 600,           // an ask about to leave the book is not bought
  },
});

const isTac = (v) => /^\d{1,12}(\.\d{1,8})?$/.test(String(v));
export const tacUnits = (t) => { const [w, f = ''] = String(t).split('.'); return BigInt(w) * UNIT + BigInt(f.padEnd(8, '0').slice(0, 8)); };
export const fmtTac = (u) => { const v = BigInt(u); return `${(v / UNIT).toLocaleString('en-US')}.${String(v % UNIT).padStart(8, '0').slice(0, 2)}`; };
const keyOf = (n) => `${String(n.txid).toLowerCase()}:${Number(n.vout)}`;
const ceilDiv = (a, b) => (a + b - 1n) / b;

function intIn(name, v, lo, hi) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`stuckSell.${name} must be a whole number from ${lo} to ${hi} (got "${v}")`);
  return n;
}
function tacIn(name, v) {
  if (!isTac(v)) throw new Error(`stuckSell.${name} must be an amount of TAC, up to 8 places (got "${v}")`);
  return tacUnits(v);
}

// The settings, from a `stuckSell` block. A value that is set and not valid stops the tool: it never runs on a guess. A floor is not required to look
// (plan, status), only to sign: `cfg.canSell` says whether one is set, and `cfg.canBuy` whether buying is on with a ceiling.
export function stuckSellConfig(raw = {}) {
  const r = { ...STUCK_SELL_DEFAULTS, ...(raw && typeof raw === 'object' ? raw : {}) };
  const b = { ...STUCK_SELL_DEFAULTS.buy, ...(raw && typeof raw.buy === 'object' && raw.buy ? raw.buy : {}) };
  const floor = r.floorSatsPerTac == null ? null : intIn('floorSatsPerTac', r.floorSatsPerTac, 1, 100_000_000);
  const start = r.startSatsPerTac == null ? (floor == null ? null : Math.ceil(floor * 1.25)) : intIn('startSatsPerTac', r.startSatsPerTac, 1, 100_000_000);
  if (floor != null && start < floor) throw new Error(`stuckSell.startSatsPerTac (${start}) is under the floor (${floor})`);
  if (!Array.isArray(r.classes) || !r.classes.length) throw new Error('stuckSell.classes must list at least one class of note');
  for (const c of r.classes) {
    if (c === 'bridgeable') throw new Error('stuckSell.classes must not name "bridgeable": those notes go home over the bridge, and are never sold here');
    if (!STUCK_CLASSES.includes(c)) throw new Error(`stuckSell.classes: "${c}" is not a class the inventory gives (${STUCK_CLASSES.join(', ')})`);
  }
  const ceiling = b.ceilingSatsPerTac == null ? null : intIn('buy.ceilingSatsPerTac', b.ceilingSatsPerTac, 1, 100_000_000);
  const cfg = {
    floorSatsPerTac: floor, startSatsPerTac: start,
    undercutBps: intIn('undercutBps', r.undercutBps, 0, 2000), stepBps: intIn('stepBps', r.stepBps, 1, 2000),
    stepSecs: intIn('stepSecs', r.stepSecs, 600, 30 * DAY), expirySecs: intIn('expirySecs', r.expirySecs, 3600, 30 * DAY),
    classes: [...new Set(r.classes)],
    minNoteUnits: tacIn('minNoteTac', r.minNoteTac), minRefUnits: tacIn('minRefTac', r.minRefTac),
    maxListedUnits: tacIn('maxListedTac', r.maxListedTac), maxOfferedPerDayUnits: tacIn('maxOfferedPerDayTac', r.maxOfferedPerDayTac),
    buy: {
      enabled: b.enabled === true, ceilingSatsPerTac: ceiling, minUnits: tacIn('buy.minTac', b.minTac),
      maxPerBuySats: intIn('buy.maxPerBuySats', b.maxPerBuySats, DUST, 100_000_000), maxPerDaySats: intIn('buy.maxPerDaySats', b.maxPerDaySats, 0, 1_000_000_000),
      feeReserveSats: intIn('buy.feeReserveSats', b.feeReserveSats, 0, 1_000_000), maxHops: intIn('buy.maxHops', b.maxHops, 1, 254),
      minExpirySecs: intIn('buy.minExpirySecs', b.minExpirySecs, 0, DAY),
    },
  };
  // buying above what it sells for at the least would turn a sale into a loss on every round; the tool says so rather than guess which was meant
  if (cfg.buy.enabled && ceiling == null) throw new Error('stuckSell.buy.enabled needs buy.ceilingSatsPerTac: the most it pays for one TAC');
  cfg.canSell = floor != null;
  cfg.canBuy = cfg.buy.enabled && ceiling != null;
  return cfg;
}

// What a note of `amount` units costs at `satsPerTac`, in whole sats, rounded UP (the seller never gets less than its price), and never under dust
export function saleSats(amount, satsPerTac) {
  const s = ceilDiv(BigInt(amount) * BigInt(satsPerTac), UNIT);
  return Number(s < BigInt(DUST) ? BigInt(DUST) : s);
}
// An ask's price for one TAC, rounded down (for showing and for following the market; comparisons use atMost, which is exact)
export function perTacOf(sale) {
  const a = BigInt(sale.asset_opening.amount);
  return a > 0n ? Number((BigInt(sale.min_price_sats) * UNIT) / a) : Infinity;
}
// whether an ask asks no more than `satsPerTac` for one TAC: exact, no rounding
export const atMost = (sale, satsPerTac) => BigInt(sale.min_price_sats) * UNIT <= BigInt(satsPerTac) * BigInt(sale.asset_opening.amount);

const saleOk = (s) => s && s.asset_opening && /^\d+$/.test(String(s.asset_opening.amount)) && BigInt(s.asset_opening.amount) > 0n
  && Number.isInteger(s.min_price_sats) && s.min_price_sats >= DUST && s.asset_outpoint && /^[0-9a-f]{64}$/i.test(String(s.asset_outpoint.txid || ''))
  && Number.isInteger(Number(s.asset_outpoint.vout)) && /^[0-9a-f]{32}$/i.test(String(s.sale_id || ''));
const liveAt = (s, now, slack = 0) => !s.expired && Number(s.expiry || 0) > now + slack;
const mine = (s, ourPub) => String(s.seller_pubkey || '').toLowerCase() === String(ourPub || '').toLowerCase();

// The market as the book shows it: the lowest price for one TAC among other sellers' live asks of at least `minRefUnits`
export function refAsk(sales, { ourPub, minRefUnits = 0n, now }) {
  let best = null;
  for (const s of sales || []) {
    if (!saleOk(s) || mine(s, ourPub) || !liveAt(s, now)) continue;
    if (BigInt(s.asset_opening.amount) < BigInt(minRefUnits)) continue;
    const p = perTacOf(s);
    if (best == null || p < best) best = p;
  }
  return best;
}

export const newState = () => ({ v: 1, notes: {}, sold: [], gone: [], buys: {}, proceedsSats: 0, spentSats: 0, day: { date: null, offeredUnits: '0', boughtSats: 0 } });
export function rollDay(state, now) {
  const date = new Date(now * 1000).toISOString().slice(0, 10);
  if (!state.day || state.day.date !== date) state.day = { date, offeredUnits: '0', boughtSats: 0 };
  return state.day;
}
// what this tool's sales have brought in and not yet spent on buys (a buy that is under way, or failed after its commit, is counted as spent)
export const budgetOf = (state) => Math.max(0, Number(state.proceedsSats || 0) - Number(state.spentSats || 0));
// the least the notes on offer bring if every one is taken at the lowest price it was ever offered at
export function exposureOf(state) {
  let units = 0n, sats = 0;
  for (const e of Object.values(state.notes || {})) { if (e.status !== 'listed') continue; units += BigInt(e.amount); sats += saleSats(e.amount, e.signedLow); }
  return { units, sats };
}

// The price of a note's next offer: the first, or the next step down; null when it stays as it is.
function nextPrice({ entry, ref, cfg, now }) {
  const floor = cfg.floorSatsPerTac;
  const follow = ref == null ? null : Math.floor((ref * (10000 - cfg.undercutBps)) / 10000);
  if (!entry) return Math.max(floor, follow ?? cfg.startSatsPerTac);
  if (now - Number(entry.signedAt || 0) < cfg.stepSecs) return null;               // not yet time to lower it
  if (ref != null && ref >= entry.signedLow) return null;                          // nobody asks less: it is the best ask, and stays
  if (entry.signedLow <= floor) return null;                                       // at the floor: nothing lower is ever signed
  const step = Math.ceil((entry.signedLow * (10000 - cfg.stepBps)) / 10000);       // one step down, rounded up (it is lowered by at most the step)
  const p = Math.max(floor, step, follow ?? 0);
  return p < entry.signedLow ? p : null;
}

// What to sign this tick. `notes` are the notes held now: confirmed, unspent, opened, each { txid, vout, amount, cls }. `sales` is the book (every
// seller). Nothing here signs: the tool signs what this returns, after it has saved the price it is about to sign.
export function planSells({ notes, state, sales, ourPub, cfg, now }) {
  const actions = [], skipped = [];
  if (!cfg.canSell) return { actions, skipped: [{ note: null, why: 'no floor in the config (stuckSell.floorSatsPerTac): nothing is listed' }] };
  const day = rollDay(state, now);
  let offered = BigInt(day.offeredUnits || '0');
  let listed = exposureOf(state).units;
  const ref = refAsk(sales, { ourPub, minRefUnits: cfg.minRefUnits, now });
  const onBook = new Map();
  for (const s of sales || []) if (saleOk(s) && mine(s, ourPub) && liveAt(s, now)) onBook.set(keyOf(s.asset_outpoint), s);
  // the biggest notes first: a cap reached leaves the small ones for another day
  const sorted = [...(notes || [])].sort((a, b) => (BigInt(b.amount) > BigInt(a.amount) ? 1 : BigInt(b.amount) < BigInt(a.amount) ? -1 : 0));
  for (const n of sorted) {
    const k = keyOf(n), amount = BigInt(n.amount), entry = state.notes[k];
    if (entry && entry.status && entry.status !== 'listed') { skipped.push({ note: n, why: `already ${entry.status}` }); continue; }
    if (!cfg.classes.includes(n.cls)) { skipped.push({ note: n, why: `class "${n.cls}" is not one this sells` }); continue; }
    if (n.busy) { skipped.push({ note: n, why: `in use: ${n.busy}` }); continue; }
    // a listing of this key's that this tool did not make (a market maker on the same address, or a hand listing): left alone
    if (!entry && onBook.has(k)) { skipped.push({ note: n, why: 'already listed by this key, not by this tool' }); continue; }
    if (amount < cfg.minNoteUnits) { skipped.push({ note: n, why: `under ${fmtTac(cfg.minNoteUnits)} TAC` }); continue; }
    const p = nextPrice({ entry, ref, cfg, now });
    if (p == null) {
      // the price stands; if the book let the listing lapse, it goes back up at the same price (no new offer: that signature is out there anyway)
      if (entry && !onBook.has(k) && entry.signedLow < cfg.floorSatsPerTac) { skipped.push({ note: n, why: `offered at ${entry.signedLow} before the floor was raised to ${cfg.floorSatsPerTac}: not listed again (that signature still stands until the note moves)` }); continue; }
      if (entry && !onBook.has(k)) actions.push({ kind: 'republish', note: n, satsPerTac: entry.signedLow, priceSats: saleSats(amount, entry.signedLow) });
      continue;
    }
    if (p < cfg.floorSatsPerTac) throw new Error('internal: a price under the floor was planned');      // cannot happen; refuses rather than sign it
    if (offered + amount > cfg.maxOfferedPerDayUnits) { skipped.push({ note: n, why: `the day's cap of ${fmtTac(cfg.maxOfferedPerDayUnits)} TAC offered is reached` }); continue; }
    if (!entry && listed + amount > cfg.maxListedUnits) { skipped.push({ note: n, why: `the cap of ${fmtTac(cfg.maxListedUnits)} TAC on offer at once is reached` }); continue; }
    offered += amount;
    if (!entry) listed += amount;
    actions.push({ kind: entry ? 'lower' : 'list', note: n, satsPerTac: p, priceSats: saleSats(amount, p), was: entry ? entry.signedLow : null, ref });
  }
  return { actions, skipped, ref };
}

// Record that a price is about to be signed (called BEFORE the signature leaves the tool, and saved: a crash after the book took it must not leave a
// higher price on record than the one that is out there)
export function markOffered(state, action, now) {
  const k = keyOf(action.note), day = rollDay(state, now);
  const prev = state.notes[k];
  if (action.kind !== 'republish') day.offeredUnits = String(BigInt(day.offeredUnits || '0') + BigInt(action.note.amount));
  state.notes[k] = {
    txid: String(action.note.txid).toLowerCase(), vout: Number(action.note.vout), amount: String(action.note.amount), cls: action.note.cls, status: 'listed',
    signedLow: prev ? Math.min(prev.signedLow, action.satsPerTac) : action.satsPerTac,
    signedAt: action.kind === 'republish' && prev ? prev.signedAt : now, firstAt: prev ? prev.firstAt : now, saleId: prev ? prev.saleId : null,
    prices: [...((prev && prev.prices) || []), ...(action.kind === 'republish' ? [] : [{ satsPerTac: action.satsPerTac, at: now }])],
  };
  return state.notes[k];
}

// Whether a listed note has gone, and how. A take spends the note and pays the seller at the output of the same index (SIGHASH_SINGLE); anything else
// that spent it (the provider's own transfer, a bridge-home) is `gone`, and alerted, never counted as proceeds.
export function settleOf({ entry, outspend, spendTx, payoutScriptHex }) {
  if (!outspend || !outspend.spent) return { status: 'open' };
  const txid = String(outspend.txid || (spendTx && spendTx.txid) || '');
  if (!spendTx || !Array.isArray(spendTx.vin) || !Array.isArray(spendTx.vout)) return { status: 'unknown', txid, why: 'the spending transaction could not be read' };
  // a spend in the mempool can still be replaced (a take signals RBF): nothing is booked until it is confirmed
  if (!(spendTx.status && spendTx.status.confirmed)) return { status: 'open', pending: txid };
  // SIGHASH_SINGLE pairs the note's input with the output of the same index: input 1 and output 1 in a take of one listing, input 1+i and output 1+i
  // for the i-th lot of a batch take (tacit.js _takePreauthSaleBatch)
  const idx = spendTx.vin.findIndex((v) => v && String(v.txid).toLowerCase() === entry.txid && Number(v.vout) === entry.vout);
  const out = idx >= 1 ? spendTx.vout[idx] : null;
  // and it is spent by the listing's own signature (SIGHASH_SINGLE|ANYONECANPAY, 0x83), not by a transfer of the key's that happens to pay it there
  const w = (spendTx.vin[idx] && spendTx.vin[idx].witness) || [];
  const byListing = w.length === 2 && /83$/i.test(String(w[0] || ''));
  if (out && byListing && String(out.scriptpubkey || '').toLowerCase() === String(payoutScriptHex).toLowerCase()) {
    const least = saleSats(entry.amount, entry.signedLow);
    if (Number(out.value) >= least) return { status: 'sold', sats: Number(out.value), txid };
    return { status: 'gone', txid, why: `taken for ${out.value} sats, under the ${least} it was offered at (this cannot happen with a signature of this tool's)` };
  }
  return { status: 'gone', txid, why: 'spent by a transaction that is not a take of its listing' };
}
export function applySettle(state, entry, r, now) {
  if (r.status === 'sold') {
    entry.status = 'sold'; entry.soldFor = r.sats; entry.soldTx = r.txid; entry.soldAt = now;
    state.proceedsSats = Number(state.proceedsSats || 0) + r.sats;
    state.sold = [...(state.sold || []), { txid: entry.txid, vout: entry.vout, amount: entry.amount, sats: r.sats, tx: r.txid, at: now }].slice(-500);
  } else if (r.status === 'gone') {
    entry.status = 'gone'; entry.goneTx = r.txid; entry.why = r.why;
    state.gone = [...(state.gone || []), { txid: entry.txid, vout: entry.vout, tx: r.txid, why: r.why, at: now }].slice(-200);
  }
}

// The asks it may buy now, cheapest for one TAC first. Each must still pass the bridge's trace (buyAccepts) before it is bought.
export function planBuys({ sales, ourPub, state, cfg, now }) {
  const out = [], refused = [];
  if (!cfg.canBuy) return { asks: out, refused: [{ sale: null, why: 'buying is off (stuckSell.buy.enabled with a ceiling)' }], budget: 0 };
  const day = rollDay(state, now), budget = budgetOf(state);
  const open = Object.entries(state.buys || {}).find(([, b]) => b.stage === 'taking' || b.stage === 'failed');
  if (open) return { asks: out, refused: [{ sale: null, why: `a buy (${open[0]}) did not finish: buying is held until it is resolved (the tool's resolve command)` }], budget, held: open[0] };
  for (const s of sales || []) {
    if (!saleOk(s) || mine(s, ourPub)) continue;
    const why = (() => {
      if (!liveAt(s, now, cfg.buy.minExpirySecs)) return 'leaves the book too soon';
      if (state.buys && state.buys[s.sale_id]) return `already ${state.buys[s.sale_id].stage}`;
      if (BigInt(s.asset_opening.amount) < cfg.buy.minUnits) return `under ${fmtTac(cfg.buy.minUnits)} TAC`;
      if (!atMost(s, cfg.buy.ceilingSatsPerTac)) return `over the ceiling of ${cfg.buy.ceilingSatsPerTac} sats for one TAC`;
      if (s.min_price_sats > cfg.buy.maxPerBuySats) return `over ${cfg.buy.maxPerBuySats} sats for one buy`;
      if (s.min_price_sats + cfg.buy.feeReserveSats > budget) return `over what the sales have brought in and not yet spent (${budget} sats, ${cfg.buy.feeReserveSats} kept for fees)`;
      if (Number(day.boughtSats || 0) + s.min_price_sats > cfg.buy.maxPerDaySats) return `over the day's cap of ${cfg.buy.maxPerDaySats} sats`;
      return null;
    })();
    if (why) refused.push({ sale: s, why }); else out.push(s);
  }
  out.sort((a, b) => { const x = BigInt(a.min_price_sats) * BigInt(b.asset_opening.amount), y = BigInt(b.min_price_sats) * BigInt(a.asset_opening.amount); return x < y ? -1 : x > y ? 1 : 0; });
  return { asks: out, refused, budget };
}
export const buyAccepts = (trace, cfg) => !!trace && trace.cls === 'bridgeable' && Number.isInteger(trace.hops) && trace.hops + 1 <= cfg.buy.maxHops;
// a buy's sats are counted as spent before the take is sent, so a crash in the middle never lets the same proceeds pay twice
export function markBuying(state, sale, trace, now, cfg) {
  const day = rollDay(state, now);
  // the take's own commit and reveal are paid from the key's sats too: each buy is charged `feeReserveSats` for them, so the buys never spend more
  // than the sales brought in (the reserve is set above what a take costs; see the config)
  const cost = sale.min_price_sats + cfg.buy.feeReserveSats;
  state.spentSats = Number(state.spentSats || 0) + cost;
  day.boughtSats = Number(day.boughtSats || 0) + sale.min_price_sats;
  state.buys[sale.sale_id] = { stage: 'taking', sats: cost, price: sale.min_price_sats, amount: String(sale.asset_opening.amount), from: { txid: sale.asset_outpoint.txid, vout: Number(sale.asset_outpoint.vout) }, hops: trace.hops, at: now };
  return state.buys[sale.sale_id];
}

// The bridge's answer about a note (POST /reflection/burndep/trace), as tools/fastbridge-lp-inventory.mjs classes it. `null` while it is still working.
export function classifyTrace(status, j) {
  if (status === 429) return null;
  if (j && j.pending) return null;
  if (j && j.ok) return { cls: 'bridgeable', hops: Number.isInteger(j.hops) ? j.hops : null };
  const m = String((j && j.error) || status);
  const op = /opcode 0x([0-9a-f]{2})/i.exec(m), kind = /classified as '([a-z_]+)'/.exec(m);
  if (/does not recogni/.test(m) || (op && /^6[cd]$/i.test(op[1]))) return { cls: 'shielded-pool exit', why: m.slice(0, 90) };
  if (kind) return { cls: kind[1] === 'crossout_mint' ? 'arrived from Ethereum' : /^(swap|lp_|harvest|protocol_fee|farm)/.test(kind[1]) ? 'pool/farm trade' : 'other', why: m.slice(0, 90) };
  if (/exceed|too long|more than \d+ transfers|max.?depth/i.test(m)) return { cls: 'too long', why: m.slice(0, 90) };
  return { cls: 'other', why: m.slice(0, 120) };
}

// Errors of a take that are raised before its commit is sent: nothing was spent, so the buy's sats go back to the budget. Any other failure keeps them
// counted as spent (the commit may hold them; tacit.js keeps a recovery record of it) and is alerted.
const BEFORE_COMMIT = /no sats spent|preauth sale not found|preauth sale has expired|insufficient sats for commit|cannot take your own|refusing to take|amount out of range|malformed|mismatch/i;
const AFTER_COMMIT = /commit tx broadcast|recoverable|locked at|commit-locked/i;
export const spentNothing = (e) => { const m = String((e && e.message) || e || ''); return BEFORE_COMMIT.test(m) && !AFTER_COMMIT.test(m); };

// One look: settle what was taken, list and lower, then at most one buy. Everything outside goes through `io`, so the same loop runs offline in the tests.
//   io.heldNotes()               the key's notes now: [{ txid, vout, amount, cls, busy? }], confirmed, unspent, opened (amount is the opened one)
//   io.sales()                   the TAC book (every seller's preauth sales)
//   io.outspend(txid, vout)      { spent, txid }      io.fetchTx(txid)  the transaction, as an explorer gives it
//   io.publish({ note, priceSats, expiry })  -> sale id      io.cancel(saleId)  takes this key's listing off the book
//   io.trace({ txid, vout })     the bridge's answer, classified (classifyTrace), or null while it cannot say
//   io.take(sale)                buys an ask -> { reveal_txid }      io.addBridgeable(record)  hands a bought note to the bridge-home tool's inventory
// With send false, it settles (reading only) and says what it would sign and buy; nothing is signed, published or bought.
export function makeStuckSeller({ cfg, io, ourPub, payoutScriptHex, load, save, now = () => Math.floor(Date.now() / 1000), log = () => {}, alert = () => {} }) {
  if (!/^0014[0-9a-f]{40}$|^5120[0-9a-f]{64}$/i.test(String(payoutScriptHex || ''))) throw new Error('the payout script must be the key\'s own P2WPKH or P2TR script');
  const said = new Set();
  const once = (k, a) => { if (!said.has(k)) { said.add(k); alert(a); } };
  return {
    async tick({ send = false } = {}) {
      const t = now(), state = (await load()) || newState();
      rollDay(state, t);
      const did = { settled: [], signed: [], bought: null, plan: null, buys: null };
      // 1. what was taken: read only, so it runs dry as well
      for (const entry of Object.values(state.notes)) {
        if (entry.status !== 'listed') continue;
        let r;
        try {
          const os = await io.outspend(entry.txid, entry.vout);
          r = os && os.spent ? settleOf({ entry, outspend: os, spendTx: await io.fetchTx(os.txid), payoutScriptHex }) : { status: 'open' };
        } catch (e) { log({ level: 'warn', msg: 'stuck-sell: a listed note could not be read', note: `${entry.txid}:${entry.vout}`, error: String((e && e.message) || e).slice(0, 160) }); continue; }
        if (r.status === 'open') continue;
        if (r.status === 'unknown') { log({ level: 'warn', msg: 'stuck-sell: ' + r.why, note: `${entry.txid}:${entry.vout}` }); continue; }
        applySettle(state, entry, r, t);
        did.settled.push({ note: `${entry.txid}:${entry.vout}`, ...r });
        if (r.status === 'sold') alert({ level: 'info', msg: 'stuck-sell: a stuck note was sold', tac: fmtTac(entry.amount), sats: r.sats, tx: r.txid });
        else alert({ level: 'warn', msg: 'stuck-sell: a listed note was spent by something that is not a take of its listing', note: `${entry.txid}:${entry.vout}`, tx: r.txid, why: r.why });
      }
      for (const [id, b] of Object.entries(state.buys || {})) if (b.stage === 'taking' || b.stage === 'failed') once('buy:' + id, { level: 'error', msg: 'stuck-sell: a buy did not finish; its sats stay counted as spent until it is looked at (the wallet keeps a recovery record of a commit)', sale: id, sats: b.sats });
      await save(state);

      // 2. list and lower
      const notes = await io.heldNotes();
      const sales = await io.sales();
      const plan = planSells({ notes, state, sales, ourPub, cfg, now: t });
      did.plan = plan;
      if (send && cfg.canSell) {
        const mineOnBook = new Map();
        for (const s of sales || []) if (saleOk(s) && mine(s, ourPub) && liveAt(s, t)) mineOnBook.set(keyOf(s.asset_outpoint), s);
        for (const a of plan.actions) {
          const k = keyOf(a.note);
          if (a.satsPerTac < cfg.floorSatsPerTac || a.priceSats < saleSats(a.note.amount, cfg.floorSatsPerTac)) throw new Error('internal: refusing to sign under the floor');
          const live = mineOnBook.get(k);
          if (live && a.kind !== 'republish') {
            try { await io.cancel(live.sale_id); }
            catch (e) { log({ level: 'warn', msg: 'stuck-sell: the listing could not be taken off the book to lower it; it stays as it is', note: k, error: String((e && e.message) || e).slice(0, 160) }); continue; }
          }
          const entry = markOffered(state, a, t);
          await save(state);                                          // the price is on record before it is signed
          try {
            entry.saleId = await io.publish({ note: a.note, priceSats: a.priceSats, expiry: t + cfg.expirySecs });
            await save(state);
            did.signed.push({ kind: a.kind, note: k, satsPerTac: a.satsPerTac, priceSats: a.priceSats });
            log({ level: 'info', msg: `stuck-sell: ${a.kind === 'list' ? 'listed' : a.kind === 'lower' ? 'lowered' : 'listed again'}`, note: k, tac: fmtTac(a.note.amount), satsPerTac: a.satsPerTac, sats: a.priceSats });
          } catch (e) { log({ level: 'warn', msg: 'stuck-sell: the listing was not taken by the book; its price stays on record and it is tried again', note: k, error: String((e && e.message) || e).slice(0, 160) }); }
        }
      }

      // 3. at most one buy, and only with what the sales brought in
      const pb = planBuys({ sales, ourPub, state, cfg, now: t });
      did.buys = { candidates: pb.asks.length, budget: pb.budget, refused: pb.refused.length };
      if (send && cfg.canBuy) {
        let traced = 0;
        for (const s of pb.asks) {
          if (traced >= 2) break;                                     // the trace is rate limited (five at once, one a minute after)
          traced++;
          const tr = await io.trace({ txid: s.asset_outpoint.txid, vout: Number(s.asset_outpoint.vout) }).catch(() => null);
          if (!buyAccepts(tr, cfg)) { log({ level: 'info', msg: 'stuck-sell: an ask passed over: the bridge would not carry its note home', sale: s.sale_id, trace: tr ? tr.cls + (tr.hops != null ? ` (${tr.hops} transfers)` : '') : 'no answer' }); continue; }
          const rec = markBuying(state, s, tr, t, cfg);
          await save(state);                                          // its sats are spent on record before the take
          try {
            const r = await io.take(s);
            rec.stage = 'bought'; rec.tx = r.reveal_txid;
            const note = { txid: r.reveal_txid, vout: 0, amount: String(s.asset_opening.amount), cls: 'bridgeable', hops: tr.hops + 1, via: 'stuck-sell' };
            await io.addBridgeable(note);
            await save(state);
            did.bought = { sale: s.sale_id, tx: r.reveal_txid, sats: s.min_price_sats, tac: fmtTac(s.asset_opening.amount) };
            alert({ level: 'info', msg: 'stuck-sell: bought TAC the bridge can carry home; it is in the inventory for tools/fastbridge-lp-bridge-home.mjs', tac: fmtTac(s.asset_opening.amount), sats: s.min_price_sats, tx: r.reveal_txid });
          } catch (e) {
            if (spentNothing(e)) {
              rec.stage = 'refused'; rec.error = String((e && e.message) || e).slice(0, 200);
              state.spentSats -= rec.sats; state.day.boughtSats -= s.min_price_sats;
              log({ level: 'warn', msg: 'stuck-sell: the ask could not be bought; nothing was spent', sale: s.sale_id, error: rec.error });
            } else {
              rec.stage = 'failed'; rec.error = String((e && e.message) || e).slice(0, 200);
              alert({ level: 'error', msg: 'stuck-sell: a buy failed after it may have spent sats; buying is held until it is looked at', sale: s.sale_id, error: rec.error });
            }
            await save(state);
          }
          break;                                                      // one buy a look
        }
      }
      return did;
    },
  };
}

// A buy that did not finish, settled by hand after looking at the chain: `bought` (the note arrived: its reveal transaction is given, and it goes to the
// inventory), `nothing` (no sats left the key: they go back to the budget), or `lost` (sats were spent and nothing came: they stay spent).
export function resolveBuy(state, saleId, outcome, { tx = null, now }) {
  const b = state.buys && state.buys[saleId];
  if (!b) throw new Error(`no buy ${saleId} on record`);
  if (b.stage !== 'taking' && b.stage !== 'failed') throw new Error(`buy ${saleId} is ${b.stage}, not one to resolve`);
  if (outcome === 'bought') {
    if (!/^[0-9a-f]{64}$/.test(String(tx || ''))) throw new Error('resolve bought needs the take\'s reveal transaction id');
    b.stage = 'bought'; b.tx = tx; b.resolvedAt = now;
    return { txid: tx, vout: 0, amount: b.amount, cls: 'bridgeable', hops: b.hops + 1, via: 'stuck-sell' };
  }
  if (outcome === 'nothing') {
    state.spentSats = Math.max(0, Number(state.spentSats || 0) - b.sats);
    const day = rollDay(state, now);
    if (new Date(b.at * 1000).toISOString().slice(0, 10) === day.date) day.boughtSats = Math.max(0, Number(day.boughtSats || 0) - Number(b.price ?? b.sats));
    b.stage = 'refused'; b.resolvedAt = now;
    return null;
  }
  if (outcome === 'lost') { b.stage = 'lost'; b.resolvedAt = now; return null; }
  throw new Error('resolve takes bought, nothing or lost');
}
