// Automated rebalance loop for stuck Bitcoin TAC in a fast-bridge TAC provider (fastbridge-lp/).
//
// A forward TAC provider takes Bitcoin TAC and lends private TAC on Ethereum. Notes that exited the Bitcoin shielded
// pool (opcode 0x6d) or carry more than 255 transfers cannot be burned back over the regular reflection bridge: without
// a way out, Ethereum-side lendable capacity drains with every such bridge.
//
// This module classifies confirmed, unspent, non-busy Bitcoin TAC notes at the provider's main address using the
// reflection's live set (dapp/btcswap-notes.js) and routes ONLY confirmed `untracked` (stuck) notes through explicit,
// floor-bounded venues:
//   1. Self-recycle to the provider's own derived reverse address (lib/reverse.mjs), where ETH -> BTC users pay
//      Ethereum private pool TAC straight back into the forward pool at 0 bps haircut (earning the reverse spread).
//   2. Atomic swap for tracked TAC on a configured btcswap-desk (dapp/btcswap-holder.js + deskClient) when the desk's
//      all-in discount (rate + flat fee) is at or below `maxDiscountBps` and its timelock is within `maxCsvBlocks`.
//   3. Floor-bounded Bitcoin order-book sell (optional hook), accepting only bids at or above `10000 - maxDiscountBps`.
//
// Safety defaults:
//   - Off unless FB_LP_STUCK_REBALANCE=dry|on or config stuckRebalance.mode is set.
//   - `new` notes (reflection height has not yet reached their block) are NEVER treated as stuck.
//   - Outpoints named in any open forward or reverse swap (busyOutpoints) or an active rebalance are NEVER touched.
//   - Nothing is sold or swapped below the configured floor (`maxDiscountBps`), and daily/per-swap caps are hard limits.
//   - Durable state is written before any broadcast or swap start so a restart resumes rather than sending twice.
//
//   const r = makeStuckRebalancer({ cfg, readNotes, tracking, ... })
//   await r.step()     one look: dry-run report, live rebalance step, wait, or nothing to do
//   r.info()           optional summary fields added to /info when enabled

import { busyOutpoints } from './recycle.mjs';

const DAY = 86400;
const TAC_DECIMALS = 10n ** 8n;
const errText = (e) => String((e && e.message) || e).slice(0, 200);
const lc = (s) => String(s || '').replace(/^0x/, '').toLowerCase();

export const STUCK_REBALANCE_DEFAULTS = Object.freeze({
  mode: 'off',               // 'off' | 'dry' | 'on'
  everySecs: 600,            // how often the loop checks stuck inventory
  minSwapTac: '10',          // least stuck TAC to move/swap in one action
  maxSwapTac: '500',         // most stuck TAC in one action
  maxPerDayTac: '2000',      // most stuck TAC rebalanced per UTC day
  maxDiscountBps: 150,       // floor: never accept > 1.50% all-in haircut (rate + flat fee)
  maxCsvBlocks: 288,         // maximum holder timelock accepted on a btcswap-desk quote
  confirmLooks: 2,           // consecutive looks calling for rebalance before acting
  cooldownSecs: 3600,        // minimum wait between finished rebalance actions
  maxFeeRate: 25,            // maximum Bitcoin fee rate (sat/vB) for reverse moves
  maxFeeShareBps: 50,        // maximum fee share (bps) when moving to reverse address
  alertStuckTac: '200',      // alert when stuck TAC held >= this amount
  alertStuckShareBps: 1000,  // alert when stuck TAC share of total TAC >= 10%
  maxReverseTac: '2000',     // ceiling on Bitcoin TAC held at the reverse address
  preferReverse: true,       // prefer 0-haircut self-recycle to reverse side when headroom exists
  desks: Object.freeze([]),  // https:// URLs of btcswap-desk servers
});

export function tacToUnits(v, name = 'amount') {
  const s = String(v ?? '').trim();
  if (!/^\d{1,12}(\.\d{1,8})?$/.test(s)) throw new Error(`stuckRebalance.${name} must be a non-negative TAC amount with up to 8 decimals (got "${v}")`);
  const [w, f = ''] = s.split('.');
  return BigInt(w) * TAC_DECIMALS + BigInt(f.padEnd(8, '0').slice(0, 8));
}

export function unitsToTac(u) {
  const x = BigInt(u);
  const neg = x < 0n ? '-' : '';
  const a = x < 0n ? -x : x;
  const w = a / TAC_DECIMALS;
  const f = (a % TAC_DECIMALS).toString().padStart(8, '0').replace(/0+$/, '');
  return f ? `${neg}${w}.${f}` : `${neg}${w}`;
}

export function stuckRebalanceConfig(C = {}, env = process.env) {
  const raw = C && typeof C.stuckRebalance === 'object' && C.stuckRebalance ? C.stuckRebalance : {};
  const merged = { ...STUCK_REBALANCE_DEFAULTS, ...raw };
  if (C && C.stuckRebalance === false) merged.mode = 'off';

  const has = (k) => env[k] != null && String(env[k]).trim() !== '';
  if (has('FB_LP_STUCK_REBALANCE')) {
    merged.mode = String(env.FB_LP_STUCK_REBALANCE).trim().toLowerCase();
  } else {
    merged.mode = String(merged.mode || 'off').trim().toLowerCase();
  }
  if (!['off', 'dry', 'on'].includes(merged.mode)) {
    throw new Error(`FB_LP_STUCK_REBALANCE / stuckRebalance.mode must be on, dry or off (got "${merged.mode}")`);
  }

  const int = (name, val, lo, hi) => {
    const n = Number(val);
    if (!Number.isInteger(n) || n < lo || n > hi) {
      throw new Error(`stuckRebalance.${name} must be a whole number from ${lo} to ${hi} (got "${val}")`);
    }
    return n;
  };

  if (has('FB_LP_STUCK_EVERY_SECS')) merged.everySecs = env.FB_LP_STUCK_EVERY_SECS;
  if (has('FB_LP_STUCK_MIN_TAC')) merged.minSwapTac = env.FB_LP_STUCK_MIN_TAC;
  if (has('FB_LP_STUCK_MAX_TAC')) merged.maxSwapTac = env.FB_LP_STUCK_MAX_TAC;
  if (has('FB_LP_STUCK_MAX_DAY_TAC')) merged.maxPerDayTac = env.FB_LP_STUCK_MAX_DAY_TAC;
  if (has('FB_LP_STUCK_MAX_DISCOUNT_BPS')) merged.maxDiscountBps = env.FB_LP_STUCK_MAX_DISCOUNT_BPS;
  if (has('FB_LP_STUCK_MAX_CSV_BLOCKS')) merged.maxCsvBlocks = env.FB_LP_STUCK_MAX_CSV_BLOCKS;
  if (has('FB_LP_STUCK_CONFIRM_LOOKS')) merged.confirmLooks = env.FB_LP_STUCK_CONFIRM_LOOKS;
  if (has('FB_LP_STUCK_COOLDOWN_SECS')) merged.cooldownSecs = env.FB_LP_STUCK_COOLDOWN_SECS;
  if (has('FB_LP_STUCK_MAX_FEE_RATE')) merged.maxFeeRate = env.FB_LP_STUCK_MAX_FEE_RATE;
  if (has('FB_LP_STUCK_MAX_FEE_SHARE_BPS')) merged.maxFeeShareBps = env.FB_LP_STUCK_MAX_FEE_SHARE_BPS;
  if (has('FB_LP_STUCK_ALERT_TAC')) merged.alertStuckTac = env.FB_LP_STUCK_ALERT_TAC;
  if (has('FB_LP_STUCK_ALERT_SHARE_BPS')) merged.alertStuckShareBps = env.FB_LP_STUCK_ALERT_SHARE_BPS;
  if (has('FB_LP_STUCK_MAX_REVERSE_TAC')) merged.maxReverseTac = env.FB_LP_STUCK_MAX_REVERSE_TAC;
  if (has('FB_LP_STUCK_PREFER_REVERSE')) {
    const pr = String(env.FB_LP_STUCK_PREFER_REVERSE).trim().toLowerCase();
    if (pr !== 'on' && pr !== 'off') throw new Error(`FB_LP_STUCK_PREFER_REVERSE must be on or off (got "${env.FB_LP_STUCK_PREFER_REVERSE}")`);
    merged.preferReverse = pr === 'on';
  }

  let desks = Array.isArray(merged.desks) ? merged.desks.map((u) => String(u).trim().replace(/\/$/, '')).filter(Boolean) : [];
  if (env.FB_LP_STUCK_DESKS != null) {
    desks = String(env.FB_LP_STUCK_DESKS).split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);
  }
  for (const u of desks) {
    if (!/^https:\/\/[^\s/][^\s]*$/.test(u)) {
      throw new Error(`stuckRebalance.desks must contain https URLs (got "${u}")`);
    }
  }

  const out = {
    mode: merged.mode,
    everySecs: int('everySecs', merged.everySecs, 60, 86400),
    minSwapUnits: tacToUnits(merged.minSwapTac, 'minSwapTac'),
    maxSwapUnits: tacToUnits(merged.maxSwapTac, 'maxSwapTac'),
    maxPerDayUnits: tacToUnits(merged.maxPerDayTac, 'maxPerDayTac'),
    maxDiscountBps: int('maxDiscountBps', merged.maxDiscountBps, 1, 5000),
    maxCsvBlocks: int('maxCsvBlocks', merged.maxCsvBlocks, 12, 2016),
    confirmLooks: int('confirmLooks', merged.confirmLooks, 1, 10),
    cooldownSecs: int('cooldownSecs', merged.cooldownSecs, 0, 7 * DAY),
    maxFeeRate: int('maxFeeRate', merged.maxFeeRate, 1, 500),
    maxFeeShareBps: int('maxFeeShareBps', merged.maxFeeShareBps, 1, 1000),
    alertStuckUnits: tacToUnits(merged.alertStuckTac, 'alertStuckTac'),
    alertStuckShareBps: int('alertStuckShareBps', merged.alertStuckShareBps, 100, 10000),
    maxReverseUnits: tacToUnits(merged.maxReverseTac, 'maxReverseTac'),
    preferReverse: merged.preferReverse !== false,
    desks,
  };

  if (out.minSwapUnits <= 0n) throw new Error('stuckRebalance.minSwapTac must be greater than 0');
  if (out.minSwapUnits > out.maxSwapUnits) throw new Error('stuckRebalance.minSwapTac must not exceed stuckRebalance.maxSwapTac');
  if (out.maxSwapUnits > out.maxPerDayUnits) throw new Error('stuckRebalance.maxSwapTac must not exceed stuckRebalance.maxPerDayTac');
  return out;
}

// Separate confirmed unspent Bitcoin TAC notes by reflection tracking status.
// Only `untracked` notes not referenced by any open swap or pending rebalance are eligible as stuck.
// `new` notes (whose block height has not yet been passed by the reflection) are never treated as stuck.
export function classifyTacNotes(notes = [], trackingMap = new Map(), { busy = new Set(), spending = new Set() } = {}) {
  const tracked = [], bound = [], fresh = [], stuck = [], busySkipped = [];
  const seen = new Set();
  for (const n of notes) {
    if (!n || !n.txid || !Number.isInteger(Number(n.vout))) continue;
    const key = `${String(n.txid).toLowerCase()}:${Number(n.vout)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const amt = BigInt(n.amount ?? 0);
    if (amt <= 0n) continue;
    if (busy.has(key) || spending.has(key)) { busySkipped.push(n); continue; }
    const status = trackingMap.get(key) || 'new';
    if (status === 'tracked') tracked.push(n);
    else if (status === 'bound') bound.push(n);
    else if (status === 'untracked') stuck.push(n);
    else fresh.push(n);
  }
  const sum = (list) => list.reduce((s, n) => s + BigInt(n.amount ?? 0), 0n);
  const tTracked = sum(tracked), tBound = sum(bound), tFresh = sum(fresh), tStuck = sum(stuck);
  return {
    tracked, bound, fresh, stuck, busySkipped,
    totals: { tracked: tTracked, bound: tBound, fresh: tFresh, stuck: tStuck, all: tTracked + tBound + tFresh + tStuck },
  };
}

// Compute all-in haircut in basis points, rounded UP against the provider so a quote cannot slip past the floor.
export function haircutBpsOf(amountIn, amountOut) {
  const a = BigInt(amountIn), o = BigInt(amountOut);
  if (a <= 0n) throw new Error('amountIn must be positive');
  if (o >= a) return 0;
  if (o <= 0n) return 10000;
  const diff = a - o;
  return Number((diff * 10000n + a - 1n) / a);
}

// Strictly validate a btcswap-desk quote against asset, amount, expiry, timelock, and maxDiscountBps floor.
export function evaluateDeskQuote({ quote, amount, asset, cfg, now = () => Math.floor(Date.now() / 1000) }) {
  if (!quote || typeof quote !== 'object' || quote.ok === false) {
    return { ok: false, floorBreached: false, why: (quote && quote.why) || 'desk returned no quote' };
  }
  if (asset && lc(quote.asset) !== lc(asset)) {
    return { ok: false, floorBreached: false, why: 'desk quote asset mismatch' };
  }
  let qIn, qOut;
  try { qIn = BigInt(quote.value); qOut = BigInt(quote.out); } catch {
    return { ok: false, floorBreached: false, why: 'desk quote amounts are not integers' };
  }
  const want = BigInt(amount);
  if (qIn !== want) return { ok: false, floorBreached: false, why: `desk quote input ${qIn} does not match ${want}` };
  if (qOut <= 0n || qOut > want) return { ok: false, floorBreached: false, why: 'desk quote output out of bounds' };
  if (Number(quote.csvHolder) > cfg.maxCsvBlocks) {
    return { ok: false, floorBreached: false, why: `desk csvHolder ${quote.csvHolder} exceeds maxCsvBlocks ${cfg.maxCsvBlocks}` };
  }
  if (Number(quote.validUntil) < now() + 60) {
    return { ok: false, floorBreached: false, why: 'desk quote expires too soon' };
  }
  const haircutBps = haircutBpsOf(want, qOut);
  const floorOut = (want * BigInt(10000 - cfg.maxDiscountBps) + 9999n) / 10000n;
  if (qOut < floorOut || haircutBps > cfg.maxDiscountBps) {
    return {
      ok: false, floorBreached: true, haircutBps, maxDiscountBps: cfg.maxDiscountBps,
      why: `desk haircut ${haircutBps} bps exceeds floor ${cfg.maxDiscountBps} bps`,
    };
  }
  return { ok: true, floorBreached: false, haircutBps, out: qOut, discount: want - qOut, quote };
}

// Floor check for selling stuck TAC on a Bitcoin order book (bidOut in equivalent TAC units net of fees).
export function evaluateOrderBookBid({ amount, bidOut, cfg }) {
  const a = BigInt(amount), o = BigInt(bidOut ?? 0);
  if (a <= 0n || o <= 0n) return { ok: false, floorBreached: false, why: 'no order-book bid' };
  const haircutBps = haircutBpsOf(a, o);
  const floorOut = (a * BigInt(10000 - cfg.maxDiscountBps) + 9999n) / 10000n;
  if (o < floorOut || haircutBps > cfg.maxDiscountBps) {
    return {
      ok: false, floorBreached: true, haircutBps, maxDiscountBps: cfg.maxDiscountBps,
      why: `order-book haircut ${haircutBps} bps exceeds floor ${cfg.maxDiscountBps} bps`,
    };
  }
  return { ok: true, floorBreached: false, haircutBps, out: o, discount: a - o };
}

// Choose whole stuck notes (largest-first to minimize inputs) whose sum fits within [minSwapUnits, ceiling].
export function selectNotesForRebalance(stuckNotes = [], { cfg, movedToday = 0n, ceiling = null, maxInputs = 8 }) {
  const dayRoom = cfg.maxPerDayUnits > BigInt(movedToday) ? cfg.maxPerDayUnits - BigInt(movedToday) : 0n;
  if (dayRoom < cfg.minSwapUnits) return { skip: `daily limit reached (${unitsToTac(movedToday)} / ${unitsToTac(cfg.maxPerDayUnits)} TAC)` };
  let cap = cfg.maxSwapUnits < dayRoom ? cfg.maxSwapUnits : dayRoom;
  if (ceiling != null) {
    const c = BigInt(ceiling);
    if (c < cap) cap = c;
  }
  if (cap < cfg.minSwapUnits) return { skip: `venue headroom (${unitsToTac(cap)} TAC) below minimum ${unitsToTac(cfg.minSwapUnits)} TAC` };

  const sorted = stuckNotes.slice().sort((a, b) => {
    const da = BigInt(a.amount), db = BigInt(b.amount);
    if (da !== db) return db > da ? 1 : -1;
    return `${a.txid}:${a.vout}` < `${b.txid}:${b.vout}` ? -1 : 1;
  });

  const picked = [];
  let sum = 0n;
  for (const n of sorted) {
    if (picked.length >= maxInputs) break;
    const a = BigInt(n.amount);
    if (sum + a > cap) continue;
    picked.push(n);
    sum += a;
  }
  if (!picked.length || sum < cfg.minSwapUnits) {
    return { skip: `selectable stuck notes (${unitsToTac(sum)} TAC) under minimum ${unitsToTac(cfg.minSwapUnits)} TAC` };
  }
  return { notes: picked, amount: sum };
}

// Pure planner: chooses between reverse-side self-recycle (0 bps haircut), best floor-compliant btcswap-desk,
// or floor-compliant order-book bid. Never selects a venue above `maxDiscountBps`.
export function planStuckRebalance({
  classified,
  reverseHeadroom = 0n,
  reverseEnabled = false,
  deskCandidates = [],    // [{ url, notes, amount, evalResult }]
  orderBookCandidate = null, // { notes, amount, evalResult, meta }
  cfg,
  movedToday = 0n,
  quiet = true,
}) {
  if (!cfg || cfg.mode === 'off') return { skip: 'off' };
  if (!quiet) return { skip: 'a swap is under way' };
  if (!classified || classified.totals.stuck < cfg.minSwapUnits) {
    return { skip: `stuck TAC (${unitsToTac(classified ? classified.totals.stuck : 0n)} TAC) under minimum ${unitsToTac(cfg.minSwapUnits)} TAC` };
  }
  const dayRoom = cfg.maxPerDayUnits > BigInt(movedToday) ? cfg.maxPerDayUnits - BigInt(movedToday) : 0n;
  if (dayRoom < cfg.minSwapUnits) {
    return { skip: `daily limit reached (${unitsToTac(movedToday)} / ${unitsToTac(cfg.maxPerDayUnits)} TAC)` };
  }

  const options = [];
  const floorBreaches = [];

  // 1. Reverse-side self-recycle: moves stuck TAC to provider's own derived reverse address (0 bps haircut)
  if (reverseEnabled && BigInt(reverseHeadroom) >= cfg.minSwapUnits) {
    const sel = selectNotesForRebalance(classified.stuck, { cfg, movedToday, ceiling: BigInt(reverseHeadroom) });
    if (sel.notes) {
      options.push({
        venue: 'reverse',
        priority: cfg.preferReverse ? 0 : 1,
        haircutBps: 0,
        notes: sel.notes,
        amount: sel.amount,
        expectedOut: sel.amount,
      });
    }
  }

  // 2. btcswap-desk atomic swap (stuck -> tracked TAC)
  for (const cand of deskCandidates) {
    if (!cand || !cand.evalResult) continue;
    if (cand.evalResult.ok) {
      options.push({
        venue: 'desk',
        priority: 1,
        url: cand.url,
        haircutBps: cand.evalResult.haircutBps,
        notes: cand.notes,
        amount: cand.amount,
        expectedOut: cand.evalResult.out,
        quote: cand.evalResult.quote,
      });
    } else if (cand.evalResult.floorBreached) {
      floorBreaches.push({ venue: 'desk', url: cand.url, haircutBps: cand.evalResult.haircutBps, why: cand.evalResult.why });
    }
  }

  // 3. Bitcoin order-book sell (floor-protected)
  if (orderBookCandidate && orderBookCandidate.evalResult) {
    if (orderBookCandidate.evalResult.ok) {
      options.push({
        venue: 'orderbook',
        priority: 2,
        haircutBps: orderBookCandidate.evalResult.haircutBps,
        notes: orderBookCandidate.notes,
        amount: orderBookCandidate.amount,
        expectedOut: orderBookCandidate.evalResult.out,
        meta: orderBookCandidate.meta || null,
      });
    } else if (orderBookCandidate.evalResult.floorBreached) {
      floorBreaches.push({ venue: 'orderbook', haircutBps: orderBookCandidate.evalResult.haircutBps, why: orderBookCandidate.evalResult.why });
    }
  }

  if (options.length) {
    options.sort((a, b) => a.haircutBps - b.haircutBps || a.priority - b.priority || (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0));
    return options[0];
  }

  if (floorBreaches.length) {
    floorBreaches.sort((a, b) => a.haircutBps - b.haircutBps);
    const best = floorBreaches[0];
    return {
      skip: `every venue breaches the ${cfg.maxDiscountBps} bps floor (best: ${best.venue} at ${best.haircutBps} bps)`,
      floorBreached: true,
      bestHaircutBps: best.haircutBps,
      maxDiscountBps: cfg.maxDiscountBps,
      breaches: floorBreaches,
    };
  }

  return { skip: 'no eligible venue with liquidity or headroom right now' };
}

export function makeStuckRebalancer({
  cfg,
  asset,
  readNotes,
  tracking,
  fwd,
  rev = null,
  ethFree = async () => 0n,
  reverseEnabled = false,
  reverseBalance = async () => 0n,
  desks = [],             // [{ url, info(), quote(amount) }]
  orderBook = null,       // { bid(amount) -> { out, meta } }
  quiet = async () => true,
  sendToReverse = null,   // async ({ notes, amount, feeRate }) -> { txid, feeSats }
  checkReverseTx = null,  // async (txid) -> { confirmations, spentBy? }
  startDeskSwap = null,   // async ({ url, notes, amount, quote }) -> { swapId }
  stepDeskSwap = null,    // async (swapId) -> { phase, out?, why? }
  sellOrderBook = null,   // async ({ notes, amount, expectedOut, meta }) -> { id, out }
  feeRate = null,         // async (cap) -> sat/vB
  load,
  save,
  now = () => Math.floor(Date.now() / 1000),
  log = () => {},
  alert = () => {},
}) {
  let st = null, busy = false, halted = null, last = null;
  let confirm = { venue: null, count: 0 };
  const said = new Map();
  const sayOnce = (k, o, secs = 6 * 3600) => {
    if (now() - (said.get(k) ?? -Infinity) >= secs) { said.set(k, now()); alert(o); }
  };
  const day = () => Math.floor(now() / DAY);

  async function state() {
    if (st) {
      if (st.day !== day()) { st.day = day(); st.movedToday = '0'; }
      return st;
    }
    const kept = await load().catch(() => null);
    st = {
      v: 1, day: day(), movedToday: '0', totalRebalanced: '0', totalHaircut: '0',
      actions: 0, lastAt: null, pending: null, history: [],
      ...(kept && kept.v === 1 ? kept : {}),
    };
    if (st.day !== day()) { st.day = day(); st.movedToday = '0'; }
    return st;
  }
  const keep = () => save({ id: 'stuck-rebalance', ...st });

  const spendingOutpoints = (cur) => {
    const s = new Set();
    if (cur && cur.pending && Array.isArray(cur.pending.notes)) {
      for (const n of cur.pending.notes) s.add(`${String(n.txid).toLowerCase()}:${Number(n.vout)}`);
    }
    return s;
  };

  async function finishPending(cur, { outUnits, ref, extra = {} }) {
    const amount = BigInt(cur.pending.amount);
    const out = BigInt(outUnits);
    const haircut = amount > out ? amount - out : 0n;
    const hBps = haircutBpsOf(amount, out);
    cur.movedToday = String(BigInt(cur.movedToday) + amount);
    cur.totalRebalanced = String(BigInt(cur.totalRebalanced) + amount);
    cur.totalHaircut = String(BigInt(cur.totalHaircut) + haircut);
    cur.actions += 1;
    cur.lastAt = now();
    const entry = { venue: cur.pending.venue, amount: String(amount), out: String(out), haircutBps: hBps, ref, at: now(), ...extra };
    cur.history = [...(cur.history || []), entry].slice(-50);
    cur.pending = null;
    await keep();
    alert({ level: 'info', msg: 'stuck-rebalance: stuck TAC rebalanced', ...entry, tac: unitsToTac(amount), outTac: unitsToTac(out) });
    return entry;
  }

  async function advancePending(cur) {
    const p = cur.pending;
    if (!p) return null;

    if (p.venue === 'reverse') {
      if (!p.txid) {
        if (!sendToReverse) { halted = 'reverse sender missing'; return { did: 'halted' }; }
        let rate = null;
        if (feeRate) {
          try { rate = await feeRate(cfg.maxFeeRate); } catch (e) {
            log({ level: 'info', msg: 'stuck-rebalance: waiting on Bitcoin fee rate', error: errText(e) });
            return { did: 'waiting', why: errText(e) };
          }
        }
        const sent = await sendToReverse({ notes: p.notes, amount: BigInt(p.amount), feeRate: rate });
        p.txid = sent.txid;
        p.feeSats = sent.feeSats ?? null;
        await keep();
        log({ level: 'info', msg: 'stuck-rebalance: sent stuck TAC to reverse address', txid: p.txid, tac: unitsToTac(p.amount) });
        return { did: 'sent', venue: 'reverse', txid: p.txid };
      }
      if (checkReverseTx) {
        const s = await checkReverseTx(p.txid).catch(() => null);
        if (s && s.confirmations > 0) {
          await finishPending(cur, { outUnits: BigInt(p.amount), ref: p.txid });
          return { did: 'done', venue: 'reverse', txid: p.txid };
        }
      }
      return { did: 'waiting', venue: 'reverse', txid: p.txid };
    }

    if (p.venue === 'desk') {
      if (!p.swapId) {
        if (!startDeskSwap) { halted = 'desk swap starter missing'; return { did: 'halted' }; }
        const started = await startDeskSwap({ url: p.url, notes: p.notes, amount: BigInt(p.amount), quote: p.quote });
        p.swapId = started.swapId;
        await keep();
        log({ level: 'info', msg: 'stuck-rebalance: started btcswap-desk swap', swapId: p.swapId, url: p.url, tac: unitsToTac(p.amount) });
        return { did: 'started', venue: 'desk', swapId: p.swapId };
      }
      if (stepDeskSwap) {
        const res = await stepDeskSwap(p.swapId);
        if (res && res.phase === 'done') {
          await finishPending(cur, { outUnits: BigInt(res.out ?? p.expectedOut), ref: p.swapId, extra: { url: p.url } });
          return { did: 'done', venue: 'desk', swapId: p.swapId };
        }
        if (res && (res.phase === 'refunded' || res.phase === 'desk-took')) {
          const why = res.why || res.phase;
          cur.pending = null;
          cur.lastAt = now();
          await keep();
          alert({ level: 'warn', msg: `stuck-rebalance: desk swap ended in ${res.phase}`, swapId: p.swapId, url: p.url, why });
          return { did: res.phase, venue: 'desk', swapId: p.swapId, why };
        }
        return { did: 'waiting', venue: 'desk', swapId: p.swapId, phase: res && res.phase };
      }
      return { did: 'waiting', venue: 'desk', swapId: p.swapId };
    }

    if (p.venue === 'orderbook') {
      if (!p.orderId) {
        if (!sellOrderBook) { halted = 'orderbook seller missing'; return { did: 'halted' }; }
        const res = await sellOrderBook({ notes: p.notes, amount: BigInt(p.amount), expectedOut: BigInt(p.expectedOut), meta: p.meta });
        p.orderId = res.id;
        await finishPending(cur, { outUnits: BigInt(res.out ?? p.expectedOut), ref: res.id });
        return { did: 'done', venue: 'orderbook', orderId: res.id };
      }
      return { did: 'waiting', venue: 'orderbook', orderId: p.orderId };
    }

    halted = `unknown pending venue "${p.venue}"`;
    alert({ level: 'error', msg: `stuck-rebalance: halted: ${halted}` });
    return { did: 'halted' };
  }

  async function step() {
    if (cfg.mode === 'off') return { did: 'off' };
    if (halted) return { did: 'halted', why: halted };
    if (busy) return { did: 'busy' };
    busy = true;
    try {
      const cur = await state();

      // Always finish/advance an in-flight rebalance before looking for new work
      if (cur.pending) {
        return await advancePending(cur);
      }

      const [notes, fwdRecs, revRecs, freeEthTac] = await Promise.all([
        readNotes(),
        fwd ? fwd.list().catch(() => []) : [],
        rev ? rev.list().catch(() => []) : [],
        ethFree().catch(() => 0n),
      ]);
      const trMap = await tracking(notes);
      const bSet = busyOutpoints(fwdRecs, revRecs);
      const classified = classifyTacNotes(notes, trMap, { busy: bSet, spending: spendingOutpoints(cur) });

      // Check stuck concentration alerts regardless of cooldown
      const denom = classified.totals.all + BigInt(freeEthTac ?? 0n);
      const stuckShareBps = denom > 0n ? Number((classified.totals.stuck * 10000n) / denom) : 0;
      if (classified.totals.stuck >= cfg.alertStuckUnits || (denom > 0n && stuckShareBps >= cfg.alertStuckShareBps)) {
        sayOnce('stuck-high', {
          level: 'warn',
          msg: 'stuck-rebalance: stuck Bitcoin TAC above alert threshold',
          stuckTac: unitsToTac(classified.totals.stuck),
          stuckShareBps,
          notes: classified.stuck.length,
        });
      }

      if (cur.lastAt != null && now() - cur.lastAt < cfg.cooldownSecs) {
        last = { at: now(), stuckUnits: String(classified.totals.stuck), trackedUnits: String(classified.totals.tracked), freshUnits: String(classified.totals.fresh), plan: 'cooldown' };
        return { did: 'cooldown' };
      }

      const isQuiet = await quiet().catch(() => false);
      let reverseHeadroom = 0n;
      if (reverseEnabled) {
        const revBal = BigInt(await reverseBalance().catch(() => cfg.maxReverseUnits));
        reverseHeadroom = cfg.maxReverseUnits > revBal ? cfg.maxReverseUnits - revBal : 0n;
      }

      const movedToday = BigInt(cur.movedToday);
      const deskCandidates = [];
      for (const d of desks) {
        try {
          const info = d.info ? await d.info() : null;
          const deskCap = info && info.available != null ? BigInt(info.available) : null;
          const deskMax = info && info.maxAmount != null ? BigInt(info.maxAmount) : null;
          let ceiling = deskCap;
          if (deskMax != null && (ceiling == null || deskMax < ceiling)) ceiling = deskMax;
          const sel = selectNotesForRebalance(classified.stuck, { cfg, movedToday, ceiling });
          if (!sel.notes) continue;
          const q = await d.quote(sel.amount);
          const ev = evaluateDeskQuote({ quote: q, amount: sel.amount, asset, cfg, now });
          deskCandidates.push({ url: d.url, notes: sel.notes, amount: sel.amount, evalResult: ev });
        } catch (e) {
          log({ level: 'info', msg: 'stuck-rebalance: desk quote failed', url: d.url, error: errText(e) });
        }
      }

      let orderBookCandidate = null;
      if (orderBook && typeof orderBook.bid === 'function') {
        try {
          const sel = selectNotesForRebalance(classified.stuck, { cfg, movedToday });
          if (sel.notes) {
            const b = await orderBook.bid(sel.amount);
            if (b && b.out != null) {
              orderBookCandidate = { notes: sel.notes, amount: sel.amount, evalResult: evaluateOrderBookBid({ amount: sel.amount, bidOut: b.out, cfg }), meta: b.meta || null };
            }
          }
        } catch (e) {
          log({ level: 'info', msg: 'stuck-rebalance: order-book quote failed', error: errText(e) });
        }
      }

      const plan = planStuckRebalance({
        classified, reverseHeadroom, reverseEnabled, deskCandidates, orderBookCandidate,
        cfg, movedToday, quiet: isQuiet,
      });

      last = {
        at: now(),
        stuckUnits: String(classified.totals.stuck),
        trackedUnits: String(classified.totals.tracked),
        freshUnits: String(classified.totals.fresh),
        stuckShareBps,
        plan: plan.skip ? `skip: ${plan.skip}` : `${plan.venue} ${unitsToTac(plan.amount)} TAC (${plan.haircutBps} bps)`,
      };

      if (plan.skip) {
        confirm = { venue: null, count: 0 };
        if (plan.floorBreached) {
          sayOnce('floor-breach', {
            level: 'warn',
            msg: 'stuck-rebalance: refusing to rebalance below configured floor',
            bestHaircutBps: plan.bestHaircutBps,
            maxDiscountBps: cfg.maxDiscountBps,
            stuckTac: unitsToTac(classified.totals.stuck),
          });
        }
        return { did: 'skip', why: plan.skip, floorBreached: !!plan.floorBreached };
      }

      if (cfg.mode === 'dry') {
        log({ level: 'info', msg: 'stuck-rebalance: dry run would rebalance', venue: plan.venue, tac: unitsToTac(plan.amount), expectedOutTac: unitsToTac(plan.expectedOut), haircutBps: plan.haircutBps, notes: plan.notes.length });
        return { did: 'dry', plan };
      }

      confirm = confirm.venue === plan.venue ? { venue: plan.venue, count: confirm.count + 1 } : { venue: plan.venue, count: 1 };
      if (confirm.count < cfg.confirmLooks) {
        log({ level: 'info', msg: 'stuck-rebalance: waiting for confirmation look', venue: plan.venue, look: confirm.count, need: cfg.confirmLooks });
        return { did: 'confirming', look: confirm.count, need: cfg.confirmLooks };
      }
      confirm = { venue: null, count: 0 };

      // Persist pending intent BEFORE any broadcast or swap lock so crashes never send twice
      cur.pending = {
        venue: plan.venue,
        amount: String(plan.amount),
        expectedOut: String(plan.expectedOut),
        haircutBps: plan.haircutBps,
        notes: plan.notes.map((n) => ({ txid: n.txid, vout: n.vout, value: n.value, amount: String(n.amount), blinding: n.blinding != null ? String(n.blinding) : undefined, height: n.height })),
        url: plan.url || null,
        quote: plan.quote || null,
        meta: plan.meta || null,
        startedAt: now(),
      };
      await keep();
      return await advancePending(cur);
    } catch (e) {
      log({ level: 'warn', msg: 'stuck-rebalance: step failed', error: errText(e) });
      return { did: 'error', error: errText(e) };
    } finally {
      busy = false;
    }
  }

  function info() {
    return {
      mode: cfg.mode,
      maxDiscountBps: cfg.maxDiscountBps,
      maxPerDayUnits: String(cfg.maxPerDayUnits),
      movedTodayUnits: st ? st.movedToday : null,
      totalRebalancedUnits: st ? st.totalRebalanced : null,
      totalHaircutUnits: st ? st.totalHaircut : null,
      actions: st ? st.actions : null,
      pending: st && st.pending ? { venue: st.pending.venue, amount: st.pending.amount, haircutBps: st.pending.haircutBps, txid: st.pending.txid || null, swapId: st.pending.swapId || null } : null,
      halted,
      last,
    };
  }

  return { step, info, state };
}

// Deterministic offline simulator: compares provider Ethereum-side lendable TAC and stranded stuck Bitcoin TAC
// after N forward bridges with and without the stuck-TAC rebalance loop. All amounts in base units (1e8 = 1 TAC).
export function simulateProviderBridges({
  bridges = 100,
  bridgeAmountTac = 100,
  startEthTac = 10000,
  longHistoryShare = 0.0506,  // 230 / 4,546 measured on 2026-11-22 (docs/STUCK-TAC-BOUNTY.md)
  poolExitShare = 0.03,
  forwardFeeBps = 30,
  reverseShareOfFlow = 0.25,  // reverse ETH -> BTC demand as share of forward volume (when reverse enabled)
  reverseFeeBps = 30,
  deskFeeBps = 30,
  deskFlatTac = 1,
  maxDiscountBps = 150,
  minSwapTac = 50,
  maxSwapTac = 500,
  maxPerDayTac = 2000,
  bridgesPerDay = 25,
} = {}) {
  const amt = BigInt(Math.round(bridgeAmountTac)) * TAC_DECIMALS;
  const startEth = BigInt(Math.round(startEthTac)) * TAC_DECIMALS;
  const deskFlat = BigInt(Math.round(deskFlatTac)) * TAC_DECIMALS;
  const cfg = stuckRebalanceConfig({
    stuckRebalance: { mode: 'on', minSwapTac: String(minSwapTac), maxSwapTac: String(maxSwapTac), maxPerDayTac: String(maxPerDayTac), maxDiscountBps },
  }, {});

  // Deterministic pseudo-uniform schedule matching the exact stuck shares
  const stuckRate = longHistoryShare + poolExitShare;
  const isStuck = (i) => Math.floor((i + 1) * stuckRate) > Math.floor(i * stuckRate);

  function runScenario(kind) {
    let ethFree = startEth;
    let btcTracked = 0n;
    let stuckNotes = [];
    let reverseInventory = 0n;
    let movedToday = 0n;
    let totalRebalanced = 0n;
    let totalHaircut = 0n;
    let floorRefusals = 0;
    let totalForwardFees = 0n;
    let totalReverseFees = 0n;

    for (let i = 0; i < bridges; i++) {
      if (i > 0 && i % bridgesPerDay === 0) movedToday = 0n;

      // Forward bridge: user locks `amt` BTC TAC, provider lends `amt - fee` ETH pool TAC
      const fwdFee = (amt * BigInt(forwardFeeBps)) / 10000n;
      const lent = amt - fwdFee;
      ethFree -= lent;
      totalForwardFees += fwdFee;

      if (isStuck(i)) {
        stuckNotes.push({ txid: i.toString(16).padStart(64, '0'), vout: 0, amount: amt });
      } else {
        // Tracked BTC TAC bridges home over regular reflection bridge -> back to ETH lendable capacity
        btcTracked += amt;
        ethFree += amt;
        btcTracked -= amt;
      }

      if (kind === 'baseline') continue;

      // Simulate reverse demand consuming stuck TAC moved to reverse address (pays ETH pool TAC + reverse fee)
      if (kind === 'reverse+desk' && reverseInventory > 0n) {
        const revDemand = (amt * BigInt(Math.round(reverseShareOfFlow * 10000))) / 10000n;
        const filled = reverseInventory < revDemand ? reverseInventory : revDemand;
        if (filled > 0n) {
          const revFee = (filled * BigInt(reverseFeeBps)) / 10000n;
          reverseInventory -= filled;
          ethFree += filled + revFee;
          totalReverseFees += revFee;
        }
      }

      // Run stuck-TAC planner
      const trMap = new Map(stuckNotes.map((n) => [`${n.txid}:${n.vout}`, 'untracked']));
      const classified = classifyTacNotes(stuckNotes, trMap);
      const revHeadroom = kind === 'reverse+desk' ? (cfg.maxReverseUnits > reverseInventory ? cfg.maxReverseUnits - reverseInventory : 0n) : 0n;

      const deskSel = selectNotesForRebalance(classified.stuck, { cfg, movedToday });
      const deskCandidates = [];
      if (deskSel.notes) {
        const effDeskBps = kind === 'floor-breach' ? 500 : deskFeeBps;
        const out = deskSel.amount - (deskSel.amount * BigInt(effDeskBps)) / 10000n - deskFlat;
        const quote = { id: `q-${i}`, asset: 'aa', value: String(deskSel.amount), out: String(out > 0n ? out : 0n), csvHolder: 288, validUntil: 10000 };
        const ev = evaluateDeskQuote({ quote, amount: deskSel.amount, asset: 'aa', cfg, now: () => 0 });
        deskCandidates.push({ url: 'https://desk.example', notes: deskSel.notes, amount: deskSel.amount, evalResult: ev });
      }

      const plan = planStuckRebalance({
        classified,
        reverseEnabled: kind === 'reverse+desk',
        reverseHeadroom: revHeadroom,
        deskCandidates,
        cfg,
        movedToday,
        quiet: true,
      });

      if (plan.floorBreached) { floorRefusals += 1; continue; }
      if (plan.skip) continue;

      const used = new Set(plan.notes.map((n) => `${n.txid}:${n.vout}`));
      stuckNotes = stuckNotes.filter((n) => !used.has(`${n.txid}:${n.vout}`));
      movedToday += plan.amount;
      totalRebalanced += plan.amount;

      if (plan.venue === 'reverse') {
        reverseInventory += plan.amount;
      } else if (plan.venue === 'desk') {
        totalHaircut += plan.amount - plan.expectedOut;
        // Resulting tracked TAC bridges back to ETH over regular reflection bridge
        ethFree += plan.expectedOut;
      }
    }

    // Drain any remaining reverse inventory sold to ongoing ETH -> BTC flow in steady state? Keep explicit!
    const stuckRemaining = stuckNotes.reduce((s, n) => s + n.amount, 0n);
    return {
      scenario: kind,
      bridges,
      startEthTac: unitsToTac(startEth),
      endEthTac: unitsToTac(ethFree),
      ethDeltaTac: unitsToTac(ethFree - startEth),
      stuckHeldTac: unitsToTac(stuckRemaining),
      reverseHeldTac: unitsToTac(reverseInventory),
      totalRebalancedTac: unitsToTac(totalRebalanced),
      totalHaircutTac: unitsToTac(totalHaircut),
      forwardFeesTac: unitsToTac(totalForwardFees),
      reverseFeesTac: unitsToTac(totalReverseFees),
      floorRefusals,
    };
  }

  return {
    baseline: runScenario('baseline'),
    deskOnly: runScenario('desk-only'),
    reversePlusDesk: runScenario('reverse+desk'),
    floorBreach: runScenario('floor-breach'),
  };
}
