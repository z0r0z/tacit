// Sells TAC the regular bridge cannot carry, on the Bitcoin order book, and buys back TAC it can carry.
// Off unless FB_LP_STUCK_BOOK is dry or on. A provider that never sets it is unchanged.
//
//   FB_LP_STUCK_BOOK=dry     plan and alert; send nothing (the way to start)
//   FB_LP_STUCK_BOOK=on      send, and only through `broadcast` (with none set, it alerts and sends nothing)
//
// The floor is the provider's own config: a bid under `floorUnit` (sats per TAC) is not taken, a listing is priced at
// that unit and not under it, and a sale whose proceeds cannot buy back `minRecoverBps` of the note (at or under
// `maxBuyUnit`, after the book's own fee estimate) is not sent. Notes are sold whole. A split would add a transfer,
// and a long history is already over the proof's bound.
//
// What it will not spend: a clean note (the bridge can take it home), a note whose history could not be read, a manual
// bid (the bidder may be offline; the sale is a listing at the floor instead), or anything over the tick and day caps.
// One action a tick. The action is stored before it is sent, and a send that may have landed halts the loop.
//
//   planTick({ notes, book, cfg, sats, ... }) -> one action, or { skip }
//   holdingsOver({ bridges, size, ... })      what a provider holds after N bridges, with and without the loop
//   const loop = makeStuckBook({ cfg, notes, book, broadcast, vet, load, save, now, log, alert })
//   await loop.step()

import { buildBook, planBuy, planSell, withinBounds, satsForAmount, DUST, FEE_EST_SELL_SATS, FEE_EST_TAKE_SATS } from '../../dapp/btc-book.js';

const UNIT = 100_000_000n;
const DAY = 86400;
export const TAC_DECIMALS = 8;

const idOf = (n) => `${String(n.txid || '').toLowerCase()}:${Number(n.vout)}`;
const tacOf = (v) => {
  const a = BigInt(v);
  const neg = a < 0n;
  const x = neg ? -a : a;
  return `${neg ? '-' : ''}${x / UNIT}.${(x % UNIT).toString().padStart(8, '0').slice(0, 4)}`;
};
const asBig = (v) => {
  try { return BigInt(v); } catch { return null; }
};
const int = (name, v, lo, hi) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`stuckBook.${name} must be a whole number from ${lo} to ${hi} (got "${v}")`);
  return n;
};
const unitOf = (name, v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > 1e9) throw new Error(`stuckBook.${name} must be a price in sats per TAC (got "${v}")`);
  return n;
};
const tacUnits = (name, v) => {
  const t = String(v ?? '').trim();
  if (!/^\d{1,12}(\.\d{1,8})?$/.test(t)) throw new Error(`stuckBook.${name} must be an amount of TAC (got "${v}")`);
  const [w, f = ''] = t.split('.');
  return BigInt(w) * UNIT + BigInt(f.padEnd(8, '0').slice(0, 8));
};
const https = (name, v) => {
  const u = String(v || '').trim().replace(/\/$/, '');
  if (!/^https:\/\/[^\s/][^\s]*$/.test(u)) throw new Error(`stuckBook.${name} must be an https URL (got "${v}")`);
  return u;
};

// The lineage verdicts burndep-ux.js already returns. Anything it did not say stays unread, and unread is not sold.
export function classOfVerdict(v) {
  if (!v || typeof v !== 'object') return 'unread';
  if (v.state === 'tracked' || v.state === 'traced') return 'clean';
  if (v.state === 'long') return 'long';
  if (v.state === 'unprovable') return v.through === 'shielded' ? 'poolExit' : 'other';
  return 'unread';
}

// A trace body from POST /reflection/burndep/trace, read the way tools/fastbridge-lp-inventory.mjs reads it.
// A body that is not a clear verdict is unread: the loop does not guess.
export function verdictFromTrace(body) {
  if (!body || body.pending) return { state: 'unread' };
  if (body.ok) return { state: 'traced' };
  const m = String(body.error || '');
  if (/exceed|too long|maxDepth|provenance exceeded|more than \d+ transfers/i.test(m)) return { state: 'long' };
  const kind = /classified as '([a-z_]+)'/.exec(m);
  const op = /opcode 0x([0-9a-f]{2})/i.exec(m);
  if (op && /^6[cd]$/i.test(op[1])) return { state: 'unprovable', through: 'shielded' };
  if (kind) {
    const through = kind[1] === 'crossout_mint' ? 'arrived' : /^(swap|lp_|harvest|protocol_fee|farm)/.test(kind[1]) ? 'pool' : 'other';
    return { state: 'unprovable', through };
  }
  return { state: 'unread' };
}

const STUCK = new Set(['long', 'poolExit', 'other']);

// Bridge i of a hundred: a long note at 0, 20, 40, 60 and 80 (5%), a pool exit at 10 and 50 (2%), and the rest clean.
// 5% is the 2026-11-22 count (230 of 4,546). Pool exits were not in that count; 2% is this entry's assumption.
export function bridgeClass(i) {
  const m = Number(i) % 100;
  if (m % 20 === 0) return 'long';
  if (m === 10 || m === 50) return 'poolExit';
  return 'clean';
}

export function stuckBookConfig(C = {}, env = process.env) {
  const sw = env.FB_LP_STUCK_BOOK != null ? String(env.FB_LP_STUCK_BOOK).trim().toLowerCase() : '';
  if (sw && sw !== 'on' && sw !== 'off' && sw !== 'dry') throw new Error(`FB_LP_STUCK_BOOK must be on, dry or off (got "${env.FB_LP_STUCK_BOOK}")`);
  const mode = sw || 'off';
  if (mode === 'off') return { mode: 'off' };
  const b = (C && typeof C.stuckBook === 'object' && C.stuckBook) || {};
  const floorUnit = unitOf('floorUnit', b.floorUnit);
  const maxBuyUnit = unitOf('maxBuyUnit', b.maxBuyUnit);
  const minRecoverBps = int('minRecoverBps', b.minRecoverBps, 0, 10000);
  const maxPerTick = tacUnits('maxPerTickTac', b.maxPerTickTac);
  const maxPerDay = tacUnits('maxPerDayTac', b.maxPerDayTac);
  if (maxPerTick <= 0n || maxPerTick > maxPerDay) throw new Error('stuckBook.maxPerTickTac must be above 0 and not over maxPerDayTac');
  const out = {
    mode, floorUnit, maxBuyUnit, minRecoverBps, maxPerTick, maxPerDay,
    maxOpen: int('maxOpen', b.maxOpen ?? 1, 1, 3),
    everySecs: int('everySecs', b.everySecs ?? 600, 60, 86400),
    vetPerTick: int('vetPerTick', b.vetPerTick ?? 1, 1, 5),
    decimals: TAC_DECIMALS,
    bookBase: https('bookBase', b.bookBase),
    traceBase: https('traceBase', b.traceBase || b.bookBase),
  };
  return out;
}

const notePub = (n) => ({ txid: String(n.txid).toLowerCase(), vout: Number(n.vout), amount: n.amount, cls: n.cls });
const meetsFloor = (fills, floor) => fills.length > 0 && fills.every((f) => f.unit + 1e-9 >= floor);
const recoverOf = (back, amount) => (back > 0n ? Number((back * 10000n) / amount) : 0);

// One next action. `book` is buildBook's (dapp/btc-book.js). Amounts are base units (TAC has 8).
export function planTick({ notes = [], book, cfg, sats = 0, openIds = new Set(), soldToday = 0n, boughtToday = 0n, skipIds = new Set() }) {
  if (!book || !cfg || cfg.mode === 'off') return { skip: 'off' };
  const spend = Math.floor(Number(sats) || 0);
  if (spend >= DUST) {
    const room = cfg.maxPerDay - BigInt(boughtToday);
    if (room < 1n) return { skip: 'the day\'s buy limit is used' };
    const buy = planBuy(book, { spendSats: spend, maxUnit: cfg.maxBuyUnit, maxBase: room < cfg.maxPerTick ? room : cfg.maxPerTick });
    const fill = buy.fills[0];
    if (fill && fill.sats >= DUST && fill.sats <= spend && fill.unit <= cfg.maxBuyUnit * (1 + 1e-9) && withinBounds({ ...buy, fills: [fill], sats: fill.sats }, { maxSats: spend, maxUnit: cfg.maxBuyUnit })) {
      return { kind: 'buy', id: `buy:${fill.ask.id}:${fill.amount}`, askId: fill.ask.id, amount: fill.amount, sats: fill.sats, unit: fill.unit };
    }
    return { skip: 'proceeds are in hand and no ask is at or under the buy cap' };
  }
  const rows = [];
  for (const n of notes) {
    const amount = asBig(n && n.amount);
    if (amount == null || amount <= 0n || !Number.isInteger(Number(n.vout))) continue;
    rows.push({ txid: String(n.txid).toLowerCase(), vout: Number(n.vout), amount, cls: n.cls || 'unread' });
  }
  const stuck = rows.filter((n) => STUCK.has(n.cls) && !openIds.has(idOf(n)) && !skipIds.has(idOf(n)));
  if (!stuck.length) return { skip: rows.some((n) => n.cls === 'unread') ? 'a note is not classed yet' : 'no stuck note to sell' };
  const fit = stuck.filter((n) => n.amount <= cfg.maxPerTick && BigInt(soldToday) + n.amount <= cfg.maxPerDay);
  fit.sort((a, b) => (a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : (idOf(a) < idOf(b) ? -1 : 1)));
  for (const note of fit) {
    const sell = planSell(book, { sellBase: note.amount, minUnit: cfg.floorUnit, includeManual: false });
    if (sell.amount !== note.amount || !meetsFloor(sell.fills, cfg.floorUnit) || sell.needsBidder) continue;
    if (!withinBounds(sell, { maxBase: note.amount, minUnit: cfg.floorUnit })) continue;
    if (!Number.isInteger(sell.sats)) continue;
    const net = sell.sats - sell.feesEst;
    if (net < DUST) continue;
    const back = planBuy(book, { spendSats: net, maxUnit: cfg.maxBuyUnit });
    const recoverBps = recoverOf(back.amount, note.amount);
    if (recoverBps < cfg.minRecoverBps) continue;
    return {
      kind: 'sell', id: `sell:${idOf(note)}:${note.amount}`, cls: note.cls, note: notePub(note), amount: note.amount,
      sats: sell.sats, feesEst: sell.feesEst, minSats: net, unit: sell.worstUnit, recoverBps,
      fills: sell.fills.map((f) => ({ id: f.bid.id, amount: f.amount.toString(), sats: f.sats, unit: f.unit })),
    };
  }
  if (openIds.size < cfg.maxOpen) {
    for (const note of fit) {
      const gross = satsForAmount(note.amount, cfg.floorUnit, cfg.decimals);
      if (!Number.isInteger(gross) || gross < DUST) continue;
      const net = gross - FEE_EST_SELL_SATS - FEE_EST_TAKE_SATS;
      if (net < DUST) continue;
      const back = planBuy(book, { spendSats: net, maxUnit: cfg.maxBuyUnit });
      const recoverBps = recoverOf(back.amount, note.amount);
      if (recoverBps < cfg.minRecoverBps) continue;
      return {
        kind: 'list', id: `list:${idOf(note)}:${note.amount}`, cls: note.cls, note: notePub(note), amount: note.amount,
        unit: cfg.floorUnit, sats: gross, minSats: net, recoverBps,
      };
    }
  }
  if (!fit.length) return { skip: 'every stuck note is over the tick or the day cap, and a note is not split' };
  return { skip: 'no sale clears the floor and the recovery' };
}

const empty = (now) => ({
  v: 1, sats: 0, day: Math.floor(now / DAY), soldToday: 0n, boughtToday: 0n, bridged: 0n,
  open: [], toBridge: [], heldBack: [], spent: [], classed: {}, halted: null, pending: null, awaiting: null, last: null, said: {},
});

const packNote = (n) => ({ txid: n.txid, vout: n.vout, amount: n.amount.toString(), ...(n.cls ? { cls: n.cls } : {}) });
const unpackNote = (n) => ({ txid: n.txid, vout: n.vout, amount: BigInt(n.amount), ...(n.cls ? { cls: n.cls } : {}) });

function packResult(r) {
  if (!r) return null;
  const note = r.note && r.note.amount != null ? packNote({ txid: r.note.txid, vout: Number(r.note.vout), amount: asBig(r.note.amount) || 0n }) : undefined;
  return { ...r, ...(note ? { note } : {}) };
}
function pack(s) {
  const pending = s.pending ? {
    ...s.pending,
    amount: s.pending.amount != null ? s.pending.amount.toString() : undefined,
    note: s.pending.note ? packNote(s.pending.note) : undefined,
    result: packResult(s.pending.result),
  } : null;
  return {
    v: 1, sats: s.sats, day: s.day, soldToday: s.soldToday.toString(), boughtToday: s.boughtToday.toString(), bridged: s.bridged.toString(),
    open: s.open.map(packNote), toBridge: s.toBridge.map(packNote), heldBack: s.heldBack.map(packNote), spent: s.spent,
    classed: s.classed, halted: s.halted, pending, awaiting: s.awaiting ? packNote(s.awaiting) : null, last: s.last, said: s.said,
  };
}
function unpack(raw, now) {
  if (!raw || raw.v !== 1) return empty(now);
  const p = raw.pending;
  return {
    v: 1, sats: Number(raw.sats) || 0, day: Number(raw.day) || 0,
    soldToday: BigInt(raw.soldToday || 0), boughtToday: BigInt(raw.boughtToday || 0), bridged: BigInt(raw.bridged || 0),
    open: (raw.open || []).map(unpackNote), toBridge: (raw.toBridge || []).map(unpackNote), heldBack: (raw.heldBack || []).map(unpackNote),
    spent: Array.isArray(raw.spent) ? raw.spent : [], classed: raw.classed || {}, halted: raw.halted || null,
    pending: p ? { ...p, amount: p.amount != null ? BigInt(p.amount) : undefined, note: p.note ? unpackNote(p.note) : undefined, result: p.result || null } : null,
    awaiting: raw.awaiting ? unpackNote(raw.awaiting) : null, last: raw.last || null, said: raw.said || {},
  };
}

// The book the trade page reads: preauth sales, bid intents, and intent listings on /market.
export async function fetchBook({ base, asset, network = 'mainnet', fetchImpl = (...a) => fetch(...a), nowSec = Math.floor(Date.now() / 1000), myPubHex = null, timeoutMs = 15000, decimals = TAC_DECIMALS }) {
  const root = https('bookBase', base);
  const assetHex = String(asset || '').replace(/^0x/, '').toLowerCase();
  const get = async (path) => {
    let r;
    try { r = await fetchImpl(`${root}${path}`, { signal: AbortSignal.timeout(timeoutMs) }); }
    catch (e) { throw Object.assign(new Error(`stuck book: ${path} ${String(e && e.message || e).slice(0, 80)}`), { wait: true }); }
    if (!r.ok) throw Object.assign(new Error(`stuck book: ${path} answered ${r.status}`), { wait: true });
    return r.json();
  };
  const [sales, bidRows] = await Promise.all([
    get(`/assets/${assetHex}/preauth-sales?network=${network}&view=book`),
    get(`/assets/${assetHex}/bid-intents?network=${network}`),
  ]);
  let market = null;
  try { market = await get(`/market?network=${network}`); } catch { market = null; }
  const list = Array.isArray(sales) ? sales : (sales && (sales.sales || sales.listings)) || [];
  const bids = Array.isArray(bidRows) ? bidRows : (bidRows && (bidRows.intents || bidRows.bids)) || [];
  const makers = Array.isArray(market && market.listings) ? market.listings.filter((l) => l && l.kind === 'intent' && String(l.asset_id || '').replace(/^0x/, '').toLowerCase() === assetHex) : [];
  return buildBook({
    assetId: assetHex, decimals, nowSec, myPubHex,
    listings: [...list.map((x) => ({ ...x, kind: x.kind || 'preauth' })), ...makers],
    bids,
  });
}

function applyResult(s, action, result) {
  if (action.kind === 'sell' || (action.kind === 'list' && result.sats != null)) {
    const got = Number(result.sats);
    if (!Number.isInteger(got) || got < action.minSats) {
      if (Number.isInteger(got) && got > 0) s.sats += got;
      s.halted = `a fill of ${got} sats is under the ${action.minSats} the floor allows`;
      return s;
    }
    s.sats += got;
    s.soldToday += action.amount;
    s.spent.push(idOf(action.note));
    s.last = { kind: action.kind === 'list' ? 'list-fill' : 'sell', amount: tacOf(action.amount), sats: got, cls: action.cls };
    return s;
  }
  if (action.kind === 'list') {
    if (result.unit != null && Number(result.unit) + 1e-9 < action.unit) {
      s.halted = `a listing at ${result.unit} is under the floor ${action.unit}`;
      return s;
    }
    s.open.push({ txid: action.note.txid, vout: action.note.vout, amount: action.amount, cls: action.cls });
    s.soldToday += action.amount;
    s.spent.push(idOf(action.note));
    s.last = { kind: 'list', amount: tacOf(action.amount), unit: action.unit, cls: action.cls };
    return s;
  }
  if (action.kind === 'buy') {
    const note = result.note;
    const amount = note && asBig(note.amount);
    if (!note || !/^[0-9a-f]{64}$/.test(String(note.txid || '')) || !Number.isInteger(Number(note.vout)) || amount == null || amount < action.amount) {
      s.halted = 'a buy did not return the note it was meant to';
      return s;
    }
    const paid = Number(result.sats != null ? result.sats : action.sats);
    if (!Number.isInteger(paid) || paid < 0 || paid > s.sats || (result.unit != null && Number(result.unit) > action.unit * (1 + 1e-9))) {
      s.halted = 'a buy paid more than the plan allowed';
      return s;
    }
    s.sats -= paid;
    s.boughtToday += amount;
    s.awaiting = { txid: String(note.txid).toLowerCase(), vout: Number(note.vout), amount, askId: action.askId };
    s.last = { kind: 'buy', amount: tacOf(amount), sats: paid };
    return s;
  }
  s.halted = 'unknown action';
  return s;
}

export function makeStuckBook({ cfg, notes, book, broadcast = null, fills = null, vet = null, bridge = null, load = null, save = null, now = () => Math.floor(Date.now() / 1000), log = () => {}, alert = () => {} }) {
  let mem = null;
  let nextAt = -Infinity;
  const read = async (t) => unpack(mem || (load ? await load() : null), t);
  const write = async (s) => { mem = pack(s); if (save) await save(mem); };
  const say = (s, key, level, msg, extra) => {
    if (s.said[key]) return;
    s.said[key] = true;
    alert({ level, msg, ...extra });
  };

  function infoFrom(s) {
    if (!s) return { mode: cfg.mode, loading: true };
    return {
      mode: cfg.mode, halted: s.halted, floorUnit: cfg.floorUnit, maxBuyUnit: cfg.maxBuyUnit, minRecoverBps: cfg.minRecoverBps,
      sats: s.sats, soldToday: tacOf(s.soldToday), open: s.open.length, toBridge: s.toBridge.map(packNote), bridged: tacOf(s.bridged),
      heldBack: s.heldBack.length, last: s.last, pending: !!(s.pending || s.awaiting),
    };
  }
  let latest = null;

  async function resume(s, action) {
    let result;
    try { result = await broadcast(action); }
    catch (e) {
      if (e && e.sent) {
        s.halted = `a send of ${action.kind} may have landed and the reply was lost: ${String(e.message || e).slice(0, 120)}`;
        s.pending = null;
        await write(s);
        alert({ level: 'alert', msg: s.halted });
        return { did: 'halted', why: s.halted };
      }
      s.pending = null;
      await write(s);
      log({ level: 'warn', msg: 'stuck book: the send did not happen', error: String(e && e.message || e).slice(0, 160) });
      return { did: 'retry', why: 'the send did not happen' };
    }
    if (!result || result.ok !== true) {
      s.pending = null;
      await write(s);
      return { did: 'retry', why: 'the send was refused' };
    }
    s.pending = { ...action, result };
    await write(s);
    applyResult(s, action, result);
    s.pending = null;
    await write(s);
    if (s.halted) alert({ level: 'alert', msg: s.halted });
    else log({ level: 'info', msg: 'stuck book', ...s.last });
    return s.halted ? { did: 'halted', why: s.halted } : { did: action.kind, action };
  }

  async function step() {
    const t = now();
    let s = await read(t);
    latest = s;
    if (cfg.mode === 'off') return { did: 'off' };
    if (s.halted) return { did: 'halted', why: s.halted };
    if (s.pending) {
      if (cfg.mode !== 'on' || !broadcast) {
        say(s, 'pending-held', 'warn', 'stuck book has an order stored and nothing was sent');
        await write(s);
        return { did: 'held', why: 'an order is stored and nothing was sent' };
      }
      return resume(s, s.pending);
    }
    if (t < nextAt) return { did: 'wait' };
    nextAt = t + cfg.everySecs;
    const day = Math.floor(t / DAY);
    if (s.day !== day) { s.day = day; s.soldToday = 0n; s.boughtToday = 0n; }

    if (s.awaiting) {
      let verdict;
      try { verdict = vet ? await vet(s.awaiting) : { state: 'unread' }; }
      catch (e) {
        if (!(e && e.wait)) log({ level: 'warn', msg: 'stuck book: the bought note could not be classed', error: String(e && e.message || e).slice(0, 120) });
        await write(s);
        return { did: 'wait', why: 'the bought note is not classed yet' };
      }
      const cls = classOfVerdict(verdict);
      const note = { ...s.awaiting, cls };
      if (cls === 'clean') s.toBridge.push(note);
      else {
        s.heldBack.push(note);
        s.spent.push(idOf(note));
        alert({ level: 'warn', msg: 'stuck book bought a note the bridge cannot carry; it is held and not listed again', cls, amount: tacOf(note.amount) });
      }
      s.awaiting = null;
      await write(s);
    }

    if (cfg.mode === 'on' && bridge && s.toBridge.length) {
      const note = s.toBridge[0];
      try {
        const r = await bridge(note);
        if (r && r.ok) { s.toBridge.shift(); s.bridged += note.amount; await write(s); return { did: 'bridge', amount: tacOf(note.amount) }; }
      } catch (e) { log({ level: 'warn', msg: 'stuck book: bridge-home did not take the note', error: String(e && e.message || e).slice(0, 120) }); }
    }

    if (cfg.mode === 'on' && fills && s.open.length) {
      let got = [];
      try { got = await fills(s.open) || []; }
      catch (e) { if (!(e && e.wait)) log({ level: 'warn', msg: 'stuck book: a listing fill could not be read', error: String(e && e.message || e).slice(0, 120) }); }
      for (const f of got) {
        const o = s.open.find((x) => idOf(x) === `${String(f.txid || '').toLowerCase()}:${Number(f.vout)}`);
        if (!o) continue;
        const gross = satsForAmount(o.amount, cfg.floorUnit, cfg.decimals);
        const minSats = gross - FEE_EST_SELL_SATS - FEE_EST_TAKE_SATS;
        const gotSats = Number(f.sats);
        if (!Number.isInteger(gotSats) || gotSats < minSats) {
          s.halted = `a listing fill of ${gotSats} sats is under the floor`;
          await write(s);
          alert({ level: 'alert', msg: s.halted });
          return { did: 'halted', why: s.halted };
        }
        s.sats += gotSats;
        s.open = s.open.filter((x) => x !== o);
        s.last = { kind: 'list-fill', amount: tacOf(o.amount), sats: gotSats };
      }
      if (got.length) await write(s);
    }

    let held, bk;
    try { held = await notes(); bk = await book(); }
    catch (e) {
      const why = String(e && e.message || e).slice(0, 160);
      if (!(e && e.wait)) log({ level: 'warn', msg: 'stuck book: notes or the book could not be read', error: why });
      return { did: 'wait', why };
    }
    const classed = { ...s.classed };
    let vetLeft = cfg.vetPerTick;
    const ready = [];
    for (const n of held || []) {
      const amount = asBig(n.amount);
      if (amount == null) continue;
      const id = idOf(n);
      let cls = n.cls || classed[id];
      if (!cls && vet && vetLeft > 0) {
        vetLeft -= 1;
        try {
          cls = classOfVerdict(await vet(n));
          if (cls !== 'unread') classed[id] = cls;
        } catch (e) {
          cls = 'unread';
          if (!(e && e.wait)) log({ level: 'warn', msg: 'stuck book: a note could not be classed', error: String(e && e.message || e).slice(0, 120) });
        }
      }
      ready.push({ ...n, amount, cls: cls || 'unread' });
    }
    s.classed = classed;
    const openIds = new Set(s.open.map(idOf));
    const skipIds = new Set([...s.spent, ...s.heldBack.map(idOf), ...s.toBridge.map(idOf)]);
    const plan = planTick({ notes: ready, book: bk, cfg, sats: s.sats, openIds, soldToday: s.soldToday, boughtToday: s.boughtToday, skipIds });
    if (cfg.mode === 'dry') {
      if (plan.kind) say(s, `dry:${plan.id}`, 'info', `stuck book would ${plan.kind} ${tacOf(plan.amount)} TAC (${plan.cls || 'buy'})`, { recoverBps: plan.recoverBps, unit: plan.unit });
      else if (plan.skip) say(s, `dry-skip:${plan.skip}`, 'info', `stuck book: ${plan.skip}`);
      await write(s);
      return { did: 'dry', plan: plan.kind ? { ...plan, amount: tacOf(plan.amount) } : plan };
    }
    if (!plan.kind) {
      if (plan.skip && plan.skip.startsWith('proceeds')) say(s, 'proceeds', 'warn', `stuck book: ${plan.skip}`);
      await write(s);
      return { did: 'idle', why: plan.skip };
    }
    if (!broadcast) {
      say(s, 'no-broadcast', 'warn', 'stuck book is on and has an order, and nothing was sent: no broadcast is set');
      await write(s);
      return { did: 'held', plan: { kind: plan.kind, amount: tacOf(plan.amount) } };
    }
    const action = { ...plan, amount: plan.amount };
    s.pending = action;
    await write(s);
    return resume(s, action);
  }

  return { step, info: () => infoFrom(latest) };
}

// What the provider holds after `bridges` swaps of `size` (base units), starting from `start` lendable TAC.
// Clean notes are bridged home (the tool that already does that). Stuck notes are sold only when the book clears
// the floor. `fillLists` means a resting ask at the floor is taken; otherwise it stays listed.
// The fee is the fast bridge's own rate. The flat fee is not in this count.
export function holdingsOver({ bridges, size, start, feeBps = 30, book, cfg, fillLists = false, classOf = bridgeClass }) {
  const sz = BigInt(size);
  const evm = (sz * BigInt(10000 - feeBps)) / 10000n;
  let eth = BigInt(start), stuck = 0n, listed = 0n, back = 0n, sats = 0, soldToday = 0n, boughtToday = 0n;
  const wEth = { eth: BigInt(start), stuck: 0n };
  const wallet = [];
  const open = [];
  const spent = new Set();
  for (let i = 0; i < bridges; i++) {
    const cls = classOf(i);
    eth -= evm;
    wEth.eth -= evm;
    if (cls === 'clean') { eth += sz; wEth.eth += sz; }
    else {
      wallet.push({ txid: i.toString(16).padStart(64, '0'), vout: 0, amount: sz, cls });
      stuck += sz;
      wEth.stuck += sz;
    }
    if (!book || !cfg || cfg.mode === 'off') continue;
    for (let t = 0; t < 8; t++) {
      const plan = planTick({
        notes: wallet, book, cfg, sats, openIds: new Set(open.map(idOf)), soldToday, boughtToday, skipIds: spent,
      });
      if (!plan.kind) break;
      if (plan.kind === 'sell' || (plan.kind === 'list' && fillLists)) {
        sats += plan.minSats;
        soldToday += plan.amount;
        stuck -= plan.amount;
        const id = idOf(plan.note);
        spent.add(id);
        const at = wallet.findIndex((n) => idOf(n) === id);
        if (at >= 0) wallet.splice(at, 1);
        continue;
      }
      if (plan.kind === 'buy') {
        sats -= plan.sats;
        boughtToday += plan.amount;
        back += plan.amount;
        eth += plan.amount;
        continue;
      }
      if (plan.kind === 'list') {
        soldToday += plan.amount;
        stuck -= plan.amount;
        listed += plan.amount;
        const id = idOf(plan.note);
        spent.add(id);
        open.push(plan.note);
        const at = wallet.findIndex((n) => idOf(n) === id);
        if (at >= 0) wallet.splice(at, 1);
        break;
      }
      break;
    }
  }
  const row = (ethBal, stuckBal, listedBal, satsBal, backBal) => ({
    eth: ethBal.toString(), stuck: stuckBal.toString(), listed: listedBal.toString(), sats: satsBal, back: backBal.toString(),
    ethTac: tacOf(ethBal), stuckTac: tacOf(stuckBal), listedTac: tacOf(listedBal), backTac: tacOf(backBal),
  });
  return {
    bridges, size: sz.toString(), feeBps,
    without: row(wEth.eth, wEth.stuck, 0n, 0, 0n),
    with: row(eth, stuck, listed, sats, back),
  };
}

export { buildBook, DUST, FEE_EST_SELL_SATS, FEE_EST_TAKE_SATS, tacOf as tacText };
