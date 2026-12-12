// Turns this provider's unbridgeable Bitcoin TAC into clean TAC, then drives that TAC home.
// All chain writes are adapters: the daemon wires the existing book and bridge-home implementations.
import { planBuy, planSell } from '../../dapp/btc-book.js';

const DAY = 86400;
const TAC = 100_000_000n;
const MODES = new Set(['off', 'dry', 'on']);
const int = (name, value, lo, hi) => { const n = Number(value); if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`stuckLoop.${name} must be a whole number from ${lo} to ${hi} (got "${value}")`); return n; };

export const STUCK_LOOP_DEFAULTS = Object.freeze({
  mode: 'off', minRecoverBps: 9000, maxOpen: 1,
  maxPerTickTac: 1000, maxPerDayTac: 5000, everySecs: 300,
  listingTtlSecs: 6 * 3600, saleTimeoutSecs: DAY, feeRetrySecs: 1800, maxFee: 20, sellOtherUnprovable: false,
});

export function stuckLoopConfig(C = {}, env = process.env) {
  const raw = { ...STUCK_LOOP_DEFAULTS, ...((C && typeof C.stuckLoop === 'object' && C.stuckLoop) || {}) };
  const mode = (String(env.FB_LP_STUCK_LOOP ?? '').trim() || String(raw.mode ?? 'off').trim()).toLowerCase();
  if (!MODES.has(mode)) throw new Error(`FB_LP_STUCK_LOOP must be off, dry, or on (got "${env.FB_LP_STUCK_LOOP}")`);
  // the two prices are set explicitly, each its own number: the ceiling is never taken from the floor
  const price = (name) => {
    const v = raw[name];
    if (mode === 'off') return Number(v || 0);
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
    if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) throw new Error(`stuckLoop.${name} is required and must be a positive number when enabled (got "${v}")`);
    return n;
  };
  const out = {
    mode, floorUnit: price('floorUnit'), maxBuyUnit: price('maxBuyUnit'),
    minRecoverBps: int('minRecoverBps', raw.minRecoverBps, 1, 10000), maxOpen: int('maxOpen', raw.maxOpen, 1, 50),
    maxPerTickTac: int('maxPerTickTac', raw.maxPerTickTac, 1, 1e9), maxPerDayTac: int('maxPerDayTac', raw.maxPerDayTac, 1, 1e9),
    everySecs: int('everySecs', raw.everySecs, 30, 86400), listingTtlSecs: int('listingTtlSecs', raw.listingTtlSecs, 60, 30 * DAY),
    saleTimeoutSecs: int('saleTimeoutSecs', raw.saleTimeoutSecs, 600, 30 * DAY), feeRetrySecs: int('feeRetrySecs', raw.feeRetrySecs, 60, DAY),
    maxFee: int('maxFee', raw.maxFee, 1, 1000), sellOtherUnprovable: raw.sellOtherUnprovable === true,
    bookBase: String(raw.bookBase || ''),
  };
  if (mode !== 'off' && !/^https:\/\//.test(out.bookBase)) throw new Error('stuckLoop.bookBase must be an https URL when enabled');
  if (out.maxPerTickTac > out.maxPerDayTac) throw new Error('stuckLoop.maxPerTickTac must not exceed maxPerDayTac');
  return out;
}

export function classOfVerdict(v = {}) {
  const cls = String(v.cls || v.class || '').toLowerCase(), why = String(v.why || v.reason || '').toLowerCase();
  if (cls === 'bridgeable' || v.ok === true) return 'clean';
  if (cls === 'unknown' || cls === 'unread') return 'unread'; // no verdict, whatever its message says ("rate limit exceeded" is not a long history)
  if (cls === 'too long' || /too long|more than .*transfer|max.?depth|exceed/.test(why)) return 'long';
  if (cls.includes('shielded') || v.through === 'shielded' || /opcode\s*0x?6d|pool exit|shielded/.test(why)) return 'pool-exit';
  if (/network|rate limit|unread|timeout/.test(why)) return 'unread';
  if (cls === 'other' || v.ok === false || /unprovable/.test(why)) return 'other-unprovable';
  return 'unread';
}

const keyOf = (n) => `${String(n.txid || '').toLowerCase()}:${Number(n.vout)}`;
const listingKey = (x) => x.note || (x.txid ? `${String(x.txid).toLowerCase()}:${Number(x.vout)}` : null);
const sellable = (c, cfg) => c === 'long' || c === 'pool-exit' || (c === 'other-unprovable' && cfg.sellOtherUnprovable);
const amountOf = (n) => BigInt(n.amount ?? n.amountBase ?? 0);
const utcDay = (t) => Math.floor(t / DAY);
const RECEIPTS_KEPT = 200;
const BRIDGE_STALL_SECS = DAY;
const ALERT_EVERY_SECS = 6 * 3600; // a condition that lasts (fees too high, a cancel that keeps failing) is reported at most this often
// The sats a listing asks for are rounded up, so a sale at that price is never under the floor; a fill within one sat of rounding is not under it either.
const listPrice = (amount, unit, decimals) => { const scaled = BigInt(Math.max(1, Math.round(unit * 1e8))), d = 10n ** BigInt(decimals) * 100_000_000n; return Number((amount * scaled + d - 1n) / d); };
const underFloor = (fillUnit, amount, floor) => Number(fillUnit) < floor - (amount > 0n ? 1e8 / Number(amount) : 0) - 1e-9;
// A sale's sats are added to the buyback budget once: the receipt's key (the sold note's outpoint) is kept, so a replayed record cannot add them twice.
function creditSale(st, receiptKey, sats, amount) {
  const seen = st.receipts || (st.receipts = []);
  if (receiptKey && seen.includes(receiptKey)) return false;
  st.proceedsSats = Number(st.proceedsSats || 0) + Number(sats);
  st.daySold = String(BigInt(st.daySold || 0) + BigInt(amount || 0));
  if (receiptKey) { seen.push(receiptKey); if (seen.length > RECEIPTS_KEPT) seen.splice(0, seen.length - RECEIPTS_KEPT); }
  return true;
}
function watchBridge(b, stage, nowSec, alert) {
  if (stage !== b.stage || !b.movedAt) { b.stage = stage; b.movedAt = nowSec; return; }
  if (nowSec - b.movedAt >= BRIDGE_STALL_SECS && nowSec - Number(b.alertedAt || 0) >= BRIDGE_STALL_SECS) { b.alertedAt = nowSec; alert({ level: 'warn', msg: 'stuck loop: a bridge-home has made no progress for a day', key: b.key, stage }); }
}
const bridgeRef = (n) => ({ key: keyOf(n), txid: String(n.txid), vout: Number(n.vout), amount: String(amountOf(n)) });

export function recoveryFor({ amount, sellSats, sellFees = 0, book, cfg }) {
  const budget = Math.max(0, Math.floor(sellSats - sellFees));
  const buy = planBuy(book, { spendSats: budget, maxUnit: cfg.maxBuyUnit, maxBase: amount, includeIntents: false });
  const recovered = buy.amount > amount ? amount : buy.amount;
  const bps = amount > 0n ? Number((recovered * 10000n) / amount) : 0;
  return { ok: bps >= cfg.minRecoverBps, bps, buy, recovered };
}

// Pure decision for one look. Actions are deliberately serial: bridge clean holdings first; while sale proceeds exist, buy before selling another note.
// While bridge-home is waiting for fees (state.feeWait, newer than feeRetrySecs) it is skipped, so buying, selling and listing go on.
export function planTick({ cfg, notes = [], verdicts = {}, book, state = {}, busy = new Set(), now = Math.floor(Date.now() / 1000) }) {
  if (cfg.mode === 'off') return { action: 'off' };
  if (state.halted) return { action: 'halted', why: state.halted };
  const open = state.open || [];
  const stale = open.find((x) => now - x.at >= cfg.listingTtlSecs && !x.spent); // a listing whose buyer payment is in the mempool is kept until it confirms
  if (stale) return { action: 'cancel', listing: stale, why: 'listing TTL elapsed' };
  const feeWait = !!state.feeWait && now - Number(state.feeWait.at || 0) < cfg.feeRetrySecs;
  const clean = !feeWait && notes.find((n) => !busy.has(keyOf(n)) && classOfVerdict(verdicts[keyOf(n)] || n.verdict) === 'clean' && !(state.bridged || []).includes(keyOf(n)) && !(state.bridging || []).some((b) => b.key === keyOf(n)));
  if (clean) return { action: 'bridge-home', note: clean };
  // a sale whose payment is not yet seen: nothing new is sold, listed or bought until it is, but bridging and cancelling go on
  if (state.saleWaiting || (state.sales || []).length) return { action: 'pending', why: 'a sale is waiting for its payment' };
  if ((state.proceedsSats || 0) >= 546) {
    const buy = planBuy(book, { spendSats: state.proceedsSats, maxUnit: cfg.maxBuyUnit, includeIntents: false });
    return buy.fills.length ? { action: 'buy', plan: buy } : { action: 'hold-proceeds', sats: state.proceedsSats };
  }
  // a listing being cancelled can still be taken by a buyer until the cancel confirms, so it stays reserved like an open one, across a day change too
  const outstanding = [...open, ...(state.closing || [])];
  if (outstanding.length >= cfg.maxOpen) return { action: 'cap', why: 'maxOpen' };
  const daySold = (state.day === utcDay(now) ? BigInt(state.daySold || 0) : 0n) + outstanding.reduce((s, x) => s + BigInt(x.amount || 0), 0n);
  const tickRoom = BigInt(cfg.maxPerTickTac) * TAC, dayRoom = BigInt(cfg.maxPerDayTac) * TAC - daySold;
  if (dayRoom <= 0n) return { action: 'cap', why: 'maxPerDayTac' };
  // a note is offered once: not while it is listed, being cancelled, in the journal, waiting for a payment (also after its timeout), or bought and not yet judged
  const listed = new Set([...open, ...(state.closing || [])].map(listingKey));
  if (state.pending?.note) listed.add(state.pending.note);
  for (const x of [...(state.sales || []), ...(state.lateSales || [])]) if (x.note) listed.add(x.note);
  for (const k of [...(state.quarantined || []), ...(state.bought || [])]) listed.add(k);
  const note = notes.find((n) => { const a = amountOf(n); return !listed.has(keyOf(n)) && a > 0n && a <= tickRoom && a <= dayRoom && !busy.has(keyOf(n)) && sellable(classOfVerdict(verdicts[keyOf(n)] || n.verdict), cfg); });
  if (!note) return { action: 'nothing' };
  const amount = amountOf(note), sell = planSell(book, { sellBase: amount, minUnit: cfg.floorUnit, includeManual: false });
  if (sell.amount === amount && sell.fills.length === 1) {
    const recovery = recoveryFor({ amount, sellSats: sell.sats, sellFees: sell.feesEst, book, cfg });
    if (recovery.ok) return { action: 'sell', note, plan: sell, recovery };
  }
  const listedSats = listPrice(amount, cfg.floorUnit, book.decimals);
  const recovery = recoveryFor({ amount, sellSats: listedSats, sellFees: 1600, book, cfg });
  return recovery.ok ? { action: 'list', note, unit: cfg.floorUnit, sats: listedSats, recovery } : { action: 'hold', note, why: `recovery ${recovery.bps} bps is below ${cfg.minRecoverBps}` };
}

const PASSIVE = new Set(['off', 'nothing', 'hold', 'hold-proceeds', 'cap', 'halted', 'pending']);
const short = (e) => String(e?.message || e).slice(0, 160);
const sameListing = (a, b) => a === b || (!!a.id && a.id === b.id) || (!!a.note && a.note === b.note);

// The operator's way out of a halt (tools/stuck-loop-reset.mjs): clears the halt and says what it did, in the state itself.
// `dropPending` moves an unresolved journal entry to `unbooked` (kept, never deleted); `release` lets a note that was held back (a sale past its timeout,
// a quarantined or a bought note) be offered again. Records of money not yet booked (open, closing, sales, unbooked) are never removed here.
export function resetStuckState(state, { dropPending = false, release = [], now = Math.floor(Date.now() / 1000) } = {}) {
  const st = structuredClone(state || {});
  const done = { at: now, halted: st.halted || null, droppedPending: null, released: [] };
  st.halted = null;
  if (dropPending && st.pending) { (st.unbooked || (st.unbooked = [])).push({ ...st.pending, why: 'dropped by the operator on reset', at: now }); done.droppedPending = st.pending.action; st.pending = null; }
  for (const k of release) {
    const key = String(k).toLowerCase();
    const before = (st.lateSales || []).length + (st.quarantined || []).length + (st.bought || []).length;
    st.lateSales = (st.lateSales || []).filter((x) => x.note !== key);
    st.quarantined = (st.quarantined || []).filter((x) => x !== key);
    st.bought = (st.bought || []).filter((x) => x !== key);
    if ((st.lateSales.length + st.quarantined.length + st.bought.length) < before) done.released.push(key);
  }
  (st.resets || (st.resets = [])).push(done);
  if (st.resets.length > 20) st.resets.splice(0, st.resets.length - 20);
  return { state: st, done };
}

export function makeStuckLoop({ cfg, load, save, notes, verdicts, book, swaps = async () => [], reverseSwaps = async () => [], busyOutpoints = () => new Set(),
  sell = null, list = null, cancel = null, buy = null, bridgeHome = null, reconcile = null, reconcileOpen = null, now = () => Math.floor(Date.now() / 1000), log = () => {}, alert = () => {} }) {
  // what /info shows: counts and the mode only, never an outpoint, a sale id or a price of an open listing
  let last = { mode: cfg.mode, floorUnit: cfg.floorUnit, open: 0, closing: 0, selling: 0, bridging: 0, toBridge: 0, halted: false };
  const adapters = { sell, list, cancel, buy, 'bridge-home': bridgeHome };
  async function step() {
    if (cfg.mode === 'off') return { did: 'off' };
    const st = { open: [], closing: [], bridged: [], bridging: [], quarantined: [], bought: [], receipts: [], sales: [], lateSales: [], unbooked: [], ...((await load()) || {}) };
    for (const k of ['open', 'closing', 'bridged', 'bridging', 'quarantined', 'bought', 'receipts', 'sales', 'lateSales', 'unbooked']) if (!Array.isArray(st[k])) st[k] = [];
    const t = now();
    const every = (key, a) => { const seen = st.alertedAt || (st.alertedAt = {}); if (t - Number(seen[key] || 0) < ALERT_EVERY_SECS) return; seen[key] = t; alert(a); };
    const halt = async (why, msg, extra = {}) => { if (!st.halted) st.halted = why; await save(st); alert({ level: 'alert', msg, error: why, ...extra }); return { did: 'halted', why: st.halted }; };
    if (st.day !== utcDay(t)) { st.day = utcDay(t); st.daySold = '0'; }
    // Sales waiting for their payment are a record of their own (st.sales), apart from st.pending, the journal of the one action now being sent.
    // A sale found in the journal (a send begun before a restart, or a state saved by an earlier version) is moved over first, so no other action can replace it.
    if (st.pending?.action === 'sell' && st.pending.note) {
      if (!st.sales.some((x) => x.note === st.pending.note)) st.sales.push(st.pending);
      st.pending = null; await save(st);
    }
    // Every waiting sale is looked at each tick, whatever else is in flight and whether or not the loop is halted: reading a receipt sends nothing.
    // A sale with no payment after saleTimeoutSecs moves to lateSales: still read every look (a late payment is booked), but no longer holding other actions.
    for (const bucket of ['sales', 'lateSales']) {
      for (const sale of [...st[bucket]]) {
        let r;
        // a receipt that cannot be read now is read again next look; it must not stop the other sales, bridging or cancelling
        try { r = typeof reconcile === 'function' ? await reconcile(sale) : { status: 'waiting' }; }
        catch (e) { alert({ level: 'warn', msg: 'stuck loop: a waiting sale could not be checked, tried again next look', note: sale.note, error: short(e) }); continue; }
        if (!r || r.status === 'waiting') {
          if (bucket === 'sales' && !r?.spent && t - Number(sale.at || 0) >= cfg.saleTimeoutSecs) {
            st.sales = st.sales.filter((x) => x !== sale); st.lateSales.push({ ...sale, lateAt: t });
            alert({ level: 'warn', msg: `stuck loop: a sell had no payment within ${Math.round(cfg.saleTimeoutSecs / 3600)} h; it is still watched but no longer holds other actions`, note: sale.note });
          } else if (bucket === 'sales' && t - Number(sale.alertedAt || sale.at || 0) >= cfg.listingTtlSecs) { sale.alertedAt = t; alert({ level: 'warn', msg: `stuck loop: a sell has waited over ${Math.round(cfg.listingTtlSecs / 3600)} h for its payment`, note: sale.note }); }
          continue;
        }
        if (r.status !== 'filled') {
          // the record is kept in unbooked, so a reset does not meet the same halt again and the receipt is not forgotten
          st[bucket] = st[bucket].filter((x) => x !== sale); st.unbooked.push({ ...sale, why: `sell reconcile answered ${r.status}`, at: t });
          return halt('pending sell could not be reconciled', 'stuck loop halted: a sell was spent and its payment could not be booked', { note: sale.note });
        }
        // the record stays on an under-floor halt, so the receipt is not forgotten
        if (underFloor(r.fillUnit, BigInt(sale.amount || 0), cfg.floorUnit)) return halt(`fill ${r.fillUnit} was below floor ${cfg.floorUnit}`, 'stuck loop halted on under-floor fill', { note: sale.note });
        creditSale(st, sale.note, r.sats, sale.amount);
        st[bucket] = st[bucket].filter((x) => x !== sale && x.note !== sale.note);
        await save(st);
      }
    }
    if (st.sales.length || st.lateSales.length) await save(st);
    if (st.halted) return { did: 'halted', why: st.halted };
    // A bridge-home that was begun and not seen finishing is an in-flight record to service, never a sale to reconcile.
    if (st.pending?.possibleLand && st.pending.action === 'bridge-home') {
      const ref = st.pending.ref;
      if (ref?.txid && !st.bridging.some((b) => b.key === st.pending.note)) st.bridging.push(bridgeRef({ txid: ref.txid, vout: ref.vout, amount: ref.amount }));
      st.pending = null; await save(st);
    }
    // A cancel is a spend of the listed note to this wallet, which the adapter only sends while the note is unspent: one begun before a restart is simply
    // dropped from the journal. Its listing is still open and past its TTL, so the next plan cancels it again, and the adapter finds it already spent if it was.
    // The listing is marked as possibly cancelled, so a spend back to this wallet is read as the cancel and not as a sale that paid nothing.
    if (st.pending?.possibleLand && st.pending.action === 'cancel') {
      const o = st.open.find((x) => (st.pending.listing && x.id === st.pending.listing) || (st.pending.note && listingKey(x) === st.pending.note));
      if (o && !o.cancelAt) o.cancelAt = Number(st.pending.at || t);
      st.pending = null; await save(st);
    }
    // A list or a buy begun before a restart is asked about: the adapter reads the book and the chain to say whether it was sent.
    if (st.pending?.possibleLand) {
      const p0 = st.pending;
      let r;
      try { r = typeof reconcile === 'function' ? await reconcile(p0) : { status: 'waiting' }; }
      catch (e) { every('pending-read', { level: 'warn', msg: `stuck loop: an unconfirmed ${p0.action} could not be checked, tried again next look`, error: short(e) }); await save(st); return { did: 'pending', plan: { action: 'pending', why: `a ${p0.action} is unconfirmed` } }; }
      const status = r?.status || 'waiting';
      if (status === 'waiting') {
        if (t - Number(p0.at || 0) >= cfg.saleTimeoutSecs) return halt(`pending ${p0.action} stayed unconfirmed for ${Math.round(cfg.saleTimeoutSecs / 3600)} h`, `stuck loop halted: a ${p0.action} was never confirmed`, { note: p0.note });
        if (t - Number(p0.alertedAt || p0.at || 0) >= cfg.listingTtlSecs) { p0.alertedAt = t; alert({ level: 'warn', msg: `stuck loop: a ${p0.action} has waited over ${Math.round(cfg.listingTtlSecs / 3600)} h to be confirmed`, note: p0.note }); }
        await save(st);
        return { did: 'pending', plan: { action: 'pending', why: `a ${p0.action} is unconfirmed` } };
      }
      if (p0.action === 'list' && (status === 'listed' || status === 'spent')) {
        // the listing reached the book (or its note is already spent): it is tracked as an open listing, so a fill is booked and the TTL cancels it
        const ref = p0.ref || {};
        st.open.push({ id: r.id || null, saleId: r.id || null, at: Number(p0.at || t), note: p0.note, txid: ref.txid, vout: Number(ref.vout), amount: p0.amount, unit: p0.unit ?? null, sats: ref.expectedSats, expectedSats: ref.expectedSats, recovered: true });
        st.pending = null; await save(st); log({ level: 'info', msg: `stuck loop: an interrupted list was found ${status === 'listed' ? 'on the book' : 'already spent'}, tracked as open` });
      } else if ((p0.action === 'list' || p0.action === 'buy') && status === 'not-sent') {
        st.pending = null; await save(st); log({ level: 'info', msg: `stuck loop: an interrupted ${p0.action} was never sent` });
      } else if (p0.action === 'buy' && status === 'bought') {
        st.proceedsSats = Math.max(0, Number(st.proceedsSats || 0) - Number(r.sats ?? p0.ref?.sats ?? 0));
        if (r.note) noteBought(st, keyOf(r.note), r.verdict);
        st.pending = null; await save(st); log({ level: 'info', msg: 'stuck loop: an interrupted buy had landed, booked' });
      } else if (p0.action === 'buy' && status === 'lost') {
        st.pending = null; await save(st); alert({ level: 'warn', msg: 'stuck loop: an interrupted buy lost the sale to another buyer; the proceeds are still held' });
      } else {
        return halt(`pending ${p0.action} could not be reconciled (${status})`, `stuck loop halted: an interrupted ${p0.action} could not be reconciled`, { note: p0.note });
      }
    }
    const saleWaiting = st.sales.length > 0;
    // Open listings, and cancelled ones until the cancel confirms: a buyer may still take one before the cancel lands, and that fill is booked.
    if ((st.open.length || st.closing.length) && typeof reconcileOpen === 'function') {
      for (const [bucket, o] of [...st.open.map((o) => ['open', o]), ...st.closing.map((o) => ['closing', o])]) {
        let r;
        try { r = await reconcileOpen(o); }
        catch (e) { every('open-read', { level: 'warn', msg: 'stuck loop: a listing could not be checked, tried again next look', error: short(e) }); continue; }
        if (!r || r.status === 'waiting') {
          o.spent = !!r?.spent;
          // a cancel that has not landed after saleTimeoutSecs is sent again (the adapter does nothing if the note is spent by then)
          if (bucket === 'closing' && !o.spent && t - Number(o.cancelAt || 0) >= cfg.saleTimeoutSecs) { st.closing = st.closing.filter((x) => x !== o); const { cancelAt, cancelTxid, ...rest } = o; st.open.push({ ...rest, at: 0 }); }
          continue;
        }
        if (r.status === 'cancelled') { st[bucket] = st[bucket].filter((x) => x !== o); continue; }
        if (r.status === 'filled') {
          // the record stays on an under-floor halt, so the receipt is not forgotten
          if (underFloor(r.fillUnit, BigInt(o.amount || 0), cfg.floorUnit)) return halt(`listing fill ${r.fillUnit} was below floor ${cfg.floorUnit}`, 'stuck loop halted on under-floor fill', { listing: o.id });
          creditSale(st, listingKey(o) || o.id, r.sats, o.amount);
          st[bucket] = st[bucket].filter((x) => x !== o);
          continue;
        }
        // spent, with no payment the loop can book: never dropped in silence
        st[bucket] = st[bucket].filter((x) => x !== o); st.unbooked.push({ ...o, why: `listing reconcile answered ${r.status}`, spentBy: r.txid || null, at: t });
        return halt('a listing was spent without a payment the loop can book', 'stuck loop halted: a listing was spent and its payment could not be booked', { listing: o.id });
      }
      await save(st);
    }
    // Bridges in flight are serviced from the loop's own record, whether or not their source note is still unspent, and again after a restart.
    if (st.bridging.length && cfg.mode === 'on' && typeof bridgeHome === 'function') {
      for (const b of [...st.bridging]) {
        let r;
        try { r = await bridgeHome({ note: { txid: b.txid, vout: b.vout, amount: BigInt(b.amount) }, resume: true }); }
        catch (e) {
          if (e?.held === true) return halt(`bridge-home of ${b.key} halted: ${short(e)}`, 'stuck loop halted on a held bridge-home');
          alert({ level: 'warn', msg: 'stuck loop: a bridge-home step did not finish, tried again next look', key: b.key, error: short(e) });
          watchBridge(b, b.stage || 'error', t, alert);
          continue;
        }
        if (r?.minted) { st.bridging = st.bridging.filter((x) => x.key !== b.key); st.bridged.push(b.key); }
        else if (r?.missing) { st.bridging = st.bridging.filter((x) => x.key !== b.key); alert({ level: 'warn', msg: 'stuck loop: no bridge record was found for a note, it is looked at again', key: b.key }); }
        else watchBridge(b, r?.stage || 'unknown', t, alert);
      }
      await save(st);
    }
    const ns = await notes(), vs = await verdicts(ns), bk = await book();
    // a bought note is judged once the bridge has a verdict on it: a clean one is bridged home, a stuck one is quarantined and never sold again
    for (const k of [...st.bought]) {
      const n = ns.find((x) => keyOf(x) === k);
      if (!n) continue;
      const c = classOfVerdict(vs[k] || n.verdict);
      if (c === 'unread') continue;
      st.bought = st.bought.filter((x) => x !== k);
      if (c !== 'clean' && !st.quarantined.includes(k)) { st.quarantined.push(k); alert({ level: 'warn', msg: 'stuck loop: a bought note is stuck too; it is kept and not sold again', note: k }); }
    }
    const busy = busyOutpoints(await swaps(), await reverseSwaps());
    const plan = () => planTick({ cfg, notes: ns, verdicts: vs, book: bk, state: { ...st, saleWaiting }, busy, now: t });
    let p = plan();
    last = { mode: cfg.mode, floorUnit: cfg.floorUnit, open: st.open.length, closing: st.closing.length, selling: st.sales.length + st.lateSales.length, bridging: st.bridging.length, toBridge: ns.filter((n) => classOfVerdict(vs[keyOf(n)] || n.verdict) === 'clean').length, halted: !!st.halted, feeWait: !!st.feeWait, action: p.action };
    for (let tries = 0; ; tries++) {
      if (PASSIVE.has(p.action)) { await save(st); return { did: p.action, plan: p }; }
      if (cfg.mode === 'dry') { await save(st); alert({ level: 'info', msg: `stuck loop (dry): would ${p.action}`, action: p.action }); return { did: 'dry', plan: p }; }
      const send = adapters[p.action];
      if (typeof send !== 'function') return halt(`no ${p.action} sign/broadcast adapter`, 'stuck loop halted: no send adapter', { action: p.action });
      st.pending = journalOf(p, t);
      // the cancel intent is kept on the listing itself: if the spend goes out and the reply is lost, the journal is cleared but the next look still reads that spend as the cancel
      if (p.action === 'cancel') { const o = st.open.find((x) => sameListing(x, p.listing)); if (o && !o.cancelAt) o.cancelAt = t; }
      await save(st); // before every externally visible send
      let result;
      try { result = await send(p); }
      catch (e) {
        if (e?.wait === true && p.action === 'bridge-home' && tries === 0) {
          // fees are over maxFee: bridge-home waits feeRetrySecs, the rest of this look goes on, and the wait is reported once per ALERT_EVERY_SECS
          st.pending = null;
          st.feeWait = { at: t, why: short(e), alertedAt: Number(st.feeWait?.alertedAt || 0) };
          if (t - st.feeWait.alertedAt >= ALERT_EVERY_SECS) { st.feeWait.alertedAt = t; alert({ level: 'warn', msg: 'stuck loop: bridge-home waits for lower fees; other actions go on', error: st.feeWait.why }); }
          await save(st);
          p = plan(); last.action = p.action;
          if (PASSIVE.has(p.action)) { await save(st); return { did: 'wait', why: st.feeWait.why, plan: p }; }
          continue;
        }
        if (e?.wait === true) { st.pending = null; every(`wait:${p.action}`, { level: 'warn', msg: `stuck loop waits before ${p.action}`, error: short(e) }); await save(st); return { did: 'wait', why: String(e.message || e) }; }
        if (p.action === 'cancel') {
          // a cancel is idempotent (a 404 from the book, or a spend that already landed, changes nothing): it is tried again next look, never a halt
          st.pending = null; const o = st.open.find((x) => sameListing(x, p.listing)); if (o) o.cancelTries = Number(o.cancelTries || 0) + 1;
          every('cancel-retry', { level: 'warn', msg: 'stuck loop: a cancel failed, tried again next look', error: short(e) }); await save(st);
          return { did: 'cancel-retry', why: short(e) };
        }
        if (e?.preflight === true) { st.pending = null; return halt(`${p.action} preflight refused: ${short(e)}`, 'stuck loop halted on preflight refusal', { action: p.action }); }
        if (e?.held === true) { st.pending = null; return halt(`${p.action} halted: ${short(e)}`, 'stuck loop halted on a held bridge-home', { action: p.action }); }
        return halt(`${p.action} reply was lost or failed after send: ${short(e)}`, 'stuck loop halted after uncertain send', { action: p.action });
      }
      if (result && result.fillUnit != null && underFloor(result.fillUnit, p.note ? amountOf(p.note) : 0n, cfg.floorUnit)) return halt(`fill ${result.fillUnit} was below floor ${cfg.floorUnit}`, 'stuck loop halted on under-floor fill');
      if (result?.pending) {
        // a send that is waiting for its payment leaves the journal for the sales record in one save, so there is no moment when neither holds it
        const rec = { ...st.pending, ref: result.ref || null };
        if (p.action === 'sell' && rec.note) { st.sales = st.sales.filter((x) => x.note !== rec.note); st.sales.push(rec); st.pending = null; } else st.pending = rec;
        await save(st); return { did: 'pending', result };
      }
      st.pending = null;
      if (p.action === 'list') st.open.push({ id: result.id, saleId: result.saleId || result.id, at: t, note: keyOf(p.note), txid: p.note.txid, vout: Number(p.note.vout), amount: String(amountOf(p.note)), unit: p.unit, sats: p.sats, expectedSats: p.sats });
      if (p.action === 'cancel') {
        // the listing is watched until its cancel confirms: a buyer who takes it first is booked as a sale
        const o = st.open.find((x) => sameListing(x, p.listing)) || p.listing;
        st.open = st.open.filter((x) => !sameListing(x, p.listing));
        st.closing.push({ ...o, cancelAt: t, cancelTxid: result?.cancelTxid || null });
      }
      if (p.action === 'sell') creditSale(st, keyOf(p.note), result.sats ?? p.plan.sats, amountOf(p.note));
      if (p.action === 'buy') { st.proceedsSats = Math.max(0, Number(st.proceedsSats || 0) - Number(result.sats ?? p.plan.sats)); if (result.note) noteBought(st, keyOf(result.note), result.verdict); }
      if (p.action === 'bridge-home') {
        st.feeWait = null;
        if (result.minted) st.bridged.push(keyOf(p.note));
        else if (!st.bridging.some((b) => b.key === keyOf(p.note))) st.bridging.push(bridgeRef(p.note));
      }
      await save(st); log({ level: 'info', msg: `stuck loop: ${p.action} complete` });
      return { did: p.action, result };
    }
  }
  return { step, info: () => ({ ...last }) };
}

// The journal entry saved before a send: enough for a restarted loop to ask the book and the chain whether it went out.
function journalOf(p, t) {
  const base = { action: p.action, at: t, possibleLand: true, note: p.note ? keyOf(p.note) : null, amount: p.note ? String(amountOf(p.note)) : null, unit: p.unit ?? null };
  if (p.note) return { ...base, ref: { txid: p.note.txid, vout: Number(p.note.vout), amount: String(amountOf(p.note)), expectedSats: p.plan?.sats ?? p.sats ?? null } };
  if (p.action === 'buy') { const f = p.plan?.fills?.[0], ao = f?.ask?.raw?.asset_outpoint; return { ...base, ref: { txid: ao?.txid ?? null, vout: ao?.vout ?? null, sats: f?.sats ?? p.plan?.sats ?? null, amount: f?.amount != null ? String(f.amount) : null } }; }
  if (p.action === 'cancel') return { ...base, note: listingKey(p.listing) || null, listing: p.listing.id || null };
  return { ...base, ref: null };
}

// A bought note with no verdict yet waits in `bought` (not sold, not quarantined) until the bridge judges it.
function noteBought(st, k, verdict) {
  const c = verdict ? classOfVerdict(verdict) : 'unread';
  if (c === 'clean') return;
  if (c === 'unread') { if (!st.bought.includes(k)) st.bought.push(k); if (st.bought.length > RECEIPTS_KEPT) st.bought.splice(0, st.bought.length - RECEIPTS_KEPT); return; }
  if (!st.quarantined.includes(k)) st.quarantined.push(k);
}

export function holdingsOver({ startingLendable = 10000, bridgeAmount = 100, bridges = 100, feeBps = 30, longRate = 0.05, poolExitRate = 0.02, loop = false, homeSuccess = 1 }) {
  const received = bridgeAmount * (1 - feeBps / 10000), stuck = received * bridges * (longRate + poolExitRate), clean = received * bridges * (1 - longRate - poolExitRate);
  const recovered = loop ? stuck * homeSuccess : 0, awaiting = loop ? stuck * (1 - homeSuccess) : 0;
  return { ethereumLendable: startingLendable - bridgeAmount * bridges + clean + recovered, stuckBitcoin: loop ? 0 : stuck, cleanBitcoinAwaitingHome: awaiting, listed: 0, satsLeftover: 0, boughtAndMintedHome: recovered };
}
