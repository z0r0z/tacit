// Turns this provider's unbridgeable Bitcoin TAC into clean TAC, then drives that TAC home.
// All chain writes are adapters: the daemon wires the existing book and bridge-home implementations.
import { planBuy, planSell } from '../../dapp/btc-book.js';

const DAY = 86400;
const TAC = 100_000_000n;
const MODES = new Set(['off', 'dry', 'on']);
const int = (name, value, lo, hi) => { const n = Number(value); if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`stuckLoop.${name} must be a whole number from ${lo} to ${hi} (got "${value}")`); return n; };

export const STUCK_LOOP_DEFAULTS = Object.freeze({
  mode: 'off', maxBuyUnit: 0, minRecoverBps: 9000, maxOpen: 1,
  maxPerTickTac: 1000, maxPerDayTac: 5000, everySecs: 300,
  listingTtlSecs: 6 * 3600, maxFee: 20, sellOtherUnprovable: false,
});

export function stuckLoopConfig(C = {}, env = process.env) {
  const raw = { ...STUCK_LOOP_DEFAULTS, ...((C && typeof C.stuckLoop === 'object' && C.stuckLoop) || {}) };
  const mode = (String(env.FB_LP_STUCK_LOOP ?? '').trim() || String(raw.mode ?? 'off').trim()).toLowerCase();
  if (!MODES.has(mode)) throw new Error(`FB_LP_STUCK_LOOP must be off, dry, or on (got "${env.FB_LP_STUCK_LOOP}")`);
  if (mode !== 'off' && !(Number(raw.floorUnit) > 0)) throw new Error('stuckLoop.floorUnit is required and must be positive when enabled');
  const out = {
    mode, floorUnit: mode === 'off' ? Number(raw.floorUnit || 0) : Number(raw.floorUnit), maxBuyUnit: Number(raw.maxBuyUnit || raw.floorUnit || 0),
    minRecoverBps: int('minRecoverBps', raw.minRecoverBps, 1, 10000), maxOpen: int('maxOpen', raw.maxOpen, 1, 50),
    maxPerTickTac: int('maxPerTickTac', raw.maxPerTickTac, 1, 1e9), maxPerDayTac: int('maxPerDayTac', raw.maxPerDayTac, 1, 1e9),
    everySecs: int('everySecs', raw.everySecs, 30, 86400), listingTtlSecs: int('listingTtlSecs', raw.listingTtlSecs, 60, 30 * DAY),
    maxFee: int('maxFee', raw.maxFee, 1, 1000), sellOtherUnprovable: raw.sellOtherUnprovable === true,
    bookBase: String(raw.bookBase || ''),
  };
  if (mode !== 'off' && out.maxBuyUnit <= 0) throw new Error('stuckLoop.maxBuyUnit must be positive when enabled');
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
  if (cls === 'unknown' || cls === 'unread' || /network|rate limit|unread|timeout/.test(why)) return 'unread';
  if (cls === 'other' || v.ok === false || /unprovable/.test(why)) return 'other-unprovable';
  return 'unread';
}

const keyOf = (n) => `${String(n.txid || '').toLowerCase()}:${Number(n.vout)}`;
const sellable = (c, cfg) => c === 'long' || c === 'pool-exit' || (c === 'other-unprovable' && cfg.sellOtherUnprovable);
const amountOf = (n) => BigInt(n.amount ?? n.amountBase ?? 0);
const utcDay = (t) => Math.floor(t / DAY);
const RECEIPTS_KEPT = 200;
const BRIDGE_STALL_SECS = DAY;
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
export function planTick({ cfg, notes = [], verdicts = {}, book, state = {}, busy = new Set(), now = Math.floor(Date.now() / 1000) }) {
  if (cfg.mode === 'off') return { action: 'off' };
  if (state.halted) return { action: 'halted', why: state.halted };
  const open = state.open || [];
  const stale = open.find((x) => now - x.at >= cfg.listingTtlSecs && !x.spent); // a listing whose buyer payment is in the mempool is kept until it confirms
  if (stale) return { action: 'cancel', listing: stale, why: 'listing TTL elapsed' };
  const clean = notes.find((n) => !busy.has(keyOf(n)) && classOfVerdict(verdicts[keyOf(n)] || n.verdict) === 'clean' && !(state.bridged || []).includes(keyOf(n)) && !(state.bridging || []).some((b) => b.key === keyOf(n)));
  if (clean) return { action: 'bridge-home', note: clean };
  // a sale whose payment is not yet seen: nothing new is sold, listed or bought until it is, but bridging and cancelling go on
  if (state.saleWaiting || (state.sales || []).length) return { action: 'pending', why: 'a sale is waiting for its payment' };
  if ((state.proceedsSats || 0) >= 546) {
    const buy = planBuy(book, { spendSats: state.proceedsSats, maxUnit: cfg.maxBuyUnit, includeIntents: false });
    return buy.fills.length ? { action: 'buy', plan: buy } : { action: 'hold-proceeds', sats: state.proceedsSats };
  }
  if (open.length >= cfg.maxOpen) return { action: 'cap', why: 'maxOpen' };
  const daySold = state.day === utcDay(now) ? BigInt(state.daySold || 0) + open.reduce((s, x) => s + BigInt(x.amount || 0), 0n) : 0n;
  const tickRoom = BigInt(cfg.maxPerTickTac) * TAC, dayRoom = BigInt(cfg.maxPerDayTac) * TAC - daySold;
  if (dayRoom <= 0n) return { action: 'cap', why: 'maxPerDayTac' };
  const listed = new Set(open.map((x) => x.note || `${String(x.txid || '').toLowerCase()}:${Number(x.vout)}`));
  if (state.pending?.note) listed.add(state.pending.note);
  for (const x of state.sales || []) if (x.note) listed.add(x.note);
  const note = notes.find((n) => { const a = amountOf(n); return !listed.has(keyOf(n)) && a > 0n && a <= tickRoom && a <= dayRoom && !busy.has(keyOf(n)) && sellable(classOfVerdict(verdicts[keyOf(n)] || n.verdict), cfg) && !(state.quarantined || []).includes(keyOf(n)); });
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

export function makeStuckLoop({ cfg, load, save, notes, verdicts, book, swaps = async () => [], reverseSwaps = async () => [], busyOutpoints = () => new Set(),
  sell = null, list = null, cancel = null, buy = null, bridgeHome = null, reconcile = null, reconcileOpen = null, now = () => Math.floor(Date.now() / 1000), log = () => {}, alert = () => {} }) {
  let last = { mode: cfg.mode, floorUnit: cfg.floorUnit, open: [], toBridge: 0, halted: null };
  const adapters = { sell, list, cancel, buy, 'bridge-home': bridgeHome };
  async function step() {
    if (cfg.mode === 'off') return { did: 'off' };
    const st = { open: [], bridged: [], bridging: [], quarantined: [], receipts: [], sales: [], ...((await load()) || {}) };
    if (!Array.isArray(st.sales)) st.sales = [];
    if (st.day !== utcDay(now())) { st.day = utcDay(now()); st.daySold = '0'; }
    // Sales waiting for their payment are a record of their own (st.sales), apart from st.pending, the journal of the one action now being sent.
    // A sale found in the journal (a send begun before a restart, or a state saved by an earlier version) is moved over first, so no other action can replace it.
    if (st.pending?.action === 'sell' && st.pending.note) {
      if (!st.sales.some((x) => x.note === st.pending.note)) st.sales.push(st.pending);
      st.pending = null; await save(st);
    }
    // Every waiting sale is looked at each tick, whatever else is in flight and whether or not the loop is halted: reading a receipt sends nothing.
    for (const sale of [...st.sales]) {
      let r;
      // a receipt that cannot be read now is read again next look; it must not stop the other sales, bridging or cancelling
      try { r = typeof reconcile === 'function' ? await reconcile(sale) : { status: 'waiting' }; }
      catch (e) { alert({ level: 'warn', msg: 'stuck loop: a waiting sale could not be checked, tried again next look', note: sale.note, error: String(e?.message || e).slice(0, 160) }); continue; }
      if (!r || r.status === 'waiting') {
        if (now() - Number(sale.alertedAt || sale.at || 0) >= cfg.listingTtlSecs) { sale.alertedAt = now(); alert({ level: 'warn', msg: `stuck loop: a sell has waited over ${Math.round(cfg.listingTtlSecs / 3600)} h for its payment`, note: sale.note }); }
        continue;
      }
      if (r.status !== 'filled') { if (!st.halted) st.halted = `pending sell could not be reconciled`; await save(st); return { did: 'halted', why: st.halted }; }
      // the record stays on an under-floor halt, so the receipt is not forgotten
      if (underFloor(r.fillUnit, BigInt(sale.amount || 0), cfg.floorUnit)) { if (!st.halted) { st.halted = `fill ${r.fillUnit} was below floor ${cfg.floorUnit}`; alert({ level: 'alert', msg: 'stuck loop halted on under-floor fill' }); } await save(st); return { did: 'halted', why: st.halted }; }
      creditSale(st, sale.note, r.sats, sale.amount);
      st.sales = st.sales.filter((x) => x !== sale && x.note !== sale.note);
      await save(st);
    }
    if (st.sales.length) await save(st);
    if (st.halted) return { did: 'halted', why: st.halted };
    // A bridge-home that was begun and not seen finishing is an in-flight record to service, never a sale to reconcile.
    if (st.pending?.possibleLand && st.pending.action === 'bridge-home') {
      const ref = st.pending.ref;
      if (ref?.txid && !st.bridging.some((b) => b.key === st.pending.note)) st.bridging.push(bridgeRef({ txid: ref.txid, vout: ref.vout, amount: ref.amount }));
      st.pending = null; await save(st);
    }
    // Any other action that was begun and not seen finishing is asked about, as before.
    if (st.pending?.possibleLand) {
      const r = typeof reconcile === 'function' ? await reconcile(st.pending) : { status: 'waiting' };
      if (!r || r.status === 'waiting') {
        if (now() - Number(st.pending.alertedAt || st.pending.at || 0) >= cfg.listingTtlSecs) { st.pending.alertedAt = now(); alert({ level: 'warn', msg: `stuck loop: a ${st.pending.action} has waited over ${Math.round(cfg.listingTtlSecs / 3600)} h to be confirmed`, note: st.pending.note }); }
        await save(st);
        return { did: 'pending', plan: { action: 'pending', why: `a ${st.pending.action} is unconfirmed` } };
      }
      st.halted = `pending ${st.pending.action} could not be reconciled`; await save(st); return { did: 'halted', why: st.halted };
    }
    const saleWaiting = st.sales.length > 0;
    if (st.open.length && typeof reconcileOpen === 'function') {
      for (const o of [...st.open]) {
        const r = await reconcileOpen(o);
        if (!r || r.status === 'waiting') { o.spent = !!r?.spent; continue; }
        if (r.status === 'filled') {
          // the record stays on an under-floor halt, so the receipt is not forgotten
          if (underFloor(r.fillUnit, BigInt(o.amount || 0), cfg.floorUnit)) { st.halted = `listing fill ${r.fillUnit} was below floor ${cfg.floorUnit}`; await save(st); return { did: 'halted', why: st.halted }; }
          creditSale(st, o.note || (o.txid ? `${String(o.txid).toLowerCase()}:${Number(o.vout)}` : o.id), r.sats, o.amount);
        }
        st.open = st.open.filter((x) => x.id !== o.id);
      }
      await save(st);
    }
    // Bridges in flight are serviced from the loop's own record, whether or not their source note is still unspent, and again after a restart.
    if (st.bridging.length && cfg.mode === 'on' && typeof bridgeHome === 'function') {
      for (const b of [...st.bridging]) {
        let r;
        try { r = await bridgeHome({ note: { txid: b.txid, vout: b.vout, amount: BigInt(b.amount) }, resume: true }); }
        catch (e) {
          if (e?.held === true) { st.halted = `bridge-home of ${b.key} halted: ${String(e.message || e).slice(0, 160)}`; await save(st); alert({ level: 'alert', msg: 'stuck loop halted on a held bridge-home', error: st.halted }); return { did: 'halted', why: st.halted }; }
          alert({ level: 'warn', msg: 'stuck loop: a bridge-home step did not finish, tried again next look', key: b.key, error: String(e?.message || e).slice(0, 160) });
          watchBridge(b, b.stage || 'error', now(), alert);
          continue;
        }
        if (r?.minted) { st.bridging = st.bridging.filter((x) => x.key !== b.key); st.bridged.push(b.key); }
        else if (r?.missing) { st.bridging = st.bridging.filter((x) => x.key !== b.key); alert({ level: 'warn', msg: 'stuck loop: no bridge record was found for a note, it is looked at again', key: b.key }); }
        else watchBridge(b, r?.stage || 'unknown', now(), alert);
      }
      await save(st);
    }
    const ns = await notes(), vs = await verdicts(ns), bk = await book();
    const busy = busyOutpoints(await swaps(), await reverseSwaps());
    const p = planTick({ cfg, notes: ns, verdicts: vs, book: bk, state: { ...st, saleWaiting }, busy, now: now() });
    last = { mode: cfg.mode, floorUnit: cfg.floorUnit, open: st.open, selling: st.sales.length, bridging: st.bridging.length, toBridge: ns.filter((n) => classOfVerdict(vs[keyOf(n)] || n.verdict) === 'clean').length, halted: st.halted || null, action: p.action };
    if (['off', 'nothing', 'hold', 'hold-proceeds', 'cap', 'halted', 'pending'].includes(p.action)) { await save(st); return { did: p.action, plan: p }; }
    if (cfg.mode === 'dry') { await save(st); alert({ level: 'info', msg: `stuck loop (dry): would ${p.action}`, action: p.action }); return { did: 'dry', plan: p }; }
    const send = adapters[p.action];
    if (typeof send !== 'function') { st.halted = `no ${p.action} sign/broadcast adapter`; await save(st); alert({ level: 'alert', msg: 'stuck loop halted: no send adapter', action: p.action }); return { did: 'halted', why: st.halted }; }
    const preRef = p.note ? { txid: p.note.txid, vout: Number(p.note.vout), amount: String(amountOf(p.note)), expectedSats: p.plan?.sats ?? p.sats ?? null } : null;
    st.pending = { action: p.action, at: now(), note: p.note ? keyOf(p.note) : null, amount: p.note ? String(amountOf(p.note)) : null, ref: preRef, possibleLand: true };
    await save(st); // before every externally visible send
    let result;
    try { result = await send(p); }
    catch (e) {
      if (e?.wait === true) { st.pending = null; await save(st); alert({ level: 'warn', msg: `stuck loop waits before ${p.action}`, error: String(e.message || e).slice(0, 160) }); return { did: 'wait', why: String(e.message || e) }; }
      if (e?.preflight === true) { st.pending = null; st.halted = `${p.action} preflight refused: ${String(e.message || e).slice(0, 160)}`; await save(st); alert({ level: 'alert', msg: 'stuck loop halted on preflight refusal', action: p.action, error: st.halted }); return { did: 'halted', why: st.halted }; }
      if (e?.held === true) { st.pending = null; st.halted = `${p.action} halted: ${String(e.message || e).slice(0, 160)}`; await save(st); alert({ level: 'alert', msg: 'stuck loop halted on a held bridge-home', action: p.action, error: st.halted }); return { did: 'halted', why: st.halted }; }
      st.halted = `${p.action} reply was lost or failed after send: ${String(e.message || e).slice(0, 160)}`; await save(st); alert({ level: 'alert', msg: 'stuck loop halted after uncertain send', action: p.action, error: st.halted }); return { did: 'halted', why: st.halted };
    }
    if (result && result.fillUnit != null && underFloor(result.fillUnit, p.note ? amountOf(p.note) : 0n, cfg.floorUnit)) { st.halted = `fill ${result.fillUnit} was below floor ${cfg.floorUnit}`; await save(st); alert({ level: 'alert', msg: 'stuck loop halted on under-floor fill' }); return { did: 'halted', why: st.halted }; }
    if (result?.pending) {
      // a send that is waiting for its payment leaves the journal for the sales record in one save, so there is no moment when neither holds it
      const rec = { ...st.pending, ref: result.ref || null };
      if (p.action === 'sell' && rec.note) { st.sales = st.sales.filter((x) => x.note !== rec.note); st.sales.push(rec); st.pending = null; } else st.pending = rec;
      await save(st); return { did: 'pending', result };
    }
    st.pending = null;
    if (p.action === 'list') st.open.push({ id: result.id, saleId: result.saleId || result.id, at: now(), note: keyOf(p.note), txid: p.note.txid, vout: Number(p.note.vout), amount: String(amountOf(p.note)), unit: p.unit, sats: p.sats, expectedSats: p.sats });
    if (p.action === 'cancel') st.open = st.open.filter((x) => x.id !== p.listing.id);
    if (p.action === 'sell') creditSale(st, keyOf(p.note), result.sats ?? p.plan.sats, amountOf(p.note));
    if (p.action === 'buy') { st.proceedsSats = Math.max(0, Number(st.proceedsSats || 0) - Number(result.sats ?? p.plan.sats)); if (result.note && classOfVerdict(result.verdict) !== 'clean') st.quarantined.push(keyOf(result.note)); }
    if (p.action === 'bridge-home') {
      if (result.minted) st.bridged.push(keyOf(p.note));
      else if (!st.bridging.some((b) => b.key === keyOf(p.note))) st.bridging.push(bridgeRef(p.note));
    }
    await save(st); log({ level: 'info', msg: `stuck loop: ${p.action} complete` });
    return { did: p.action, result };
  }
  return { step, info: () => ({ ...last }) };
}

export function holdingsOver({ startingLendable = 10000, bridgeAmount = 100, bridges = 100, feeBps = 30, longRate = 0.05, poolExitRate = 0.02, loop = false, homeSuccess = 1 }) {
  const received = bridgeAmount * (1 - feeBps / 10000), stuck = received * bridges * (longRate + poolExitRate), clean = received * bridges * (1 - longRate - poolExitRate);
  const recovered = loop ? stuck * homeSuccess : 0, awaiting = loop ? stuck * (1 - homeSuccess) : 0;
  return { ethereumLendable: startingLendable - bridgeAmount * bridges + clean + recovered, stuckBitcoin: loop ? 0 : stuck, cleanBitcoinAwaitingHome: awaiting, listed: 0, satsLeftover: 0, boughtAndMintedHome: recovered };
}
