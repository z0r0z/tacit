// TAC orders: one book for every resting order on zSwap's two order boards (the Swapboard's fixed orders and the Dutchboard's sliding ones) and on TAC's
// Bitcoin order book, drawn as curves against the pool's price, with a ticket to place a fixed, sliding or private order and one to take the best price across
// zSwap's two. A Bitcoin price is taken in the Bitcoin market (trade/btc-ticket.js).
// The calldata and the pricing are evm-limit-orders.js and evm-dutch-orders.js (both run against a mainnet fork); this file reads, draws and sends.
import { makeConnect } from '/trade/connect.js?cb=d1a9b785';
import { $, esc, ethCall, rpc, word, wordAt, now as wallNow, fmtUnits, parseUnits, plain, usd, sig, short } from '/trade/util.js?cb=d4b2bf29';
import { drawCurves, pctFrom, durText, horizonFor } from '/trade/orders/curves.js?cb=4574d64c';
import { mountBtcTicket } from '/trade/btc-ticket.js?cb=dfe90363';
import { ladderLevels, foldFarAsks } from '/btc-book.js';
import { satsFmt } from '/trade/fmt.js?cb=5c0001b1';
import { makeLots } from '/trade/lots.js?cb=f0b666f0';
import { kindOf, resolveRecipient } from '/trade/orders/names.js?cb=adb40914';
import { SWAPBOARD, EXPIRY_CHOICES, buildPlaceOrder, buildCancel, readTacOrders, readInitial, filledBps, legsFromPrice, encQuoteFill, decQuoteFill } from '/evm-limit-orders.js?cb=2ac64ba4';
import {
  DUTCHBOARD, TAC_ERC20, WETH, E18, DURATION_CHOICES, curveLegs, buildPlaceCurve, buildDutchCancel, buildDutchFill, encTakeFor, decTakeFor, readDutchListings,
  dutchRow, swapRow, unitAt, visibleTo, canTake, bestPlan, topOfBook, buildSwapFill,
} from '/evm-dutch-orders.js?cb=7c427657';

const PRECISION_POOL = '0x0155358241411dB868BA714aE7c83A27087e3D6E', ETH_USD_FEED = '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419', MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
// The nudges from the pool price, in percent, on the side of the pool each price belongs on: nobody is offered a button that sells under it or buys over it.
// (Where a moving price ends is the exception: a fall that goes through the pool's price, or a climb that does, is one that is sure to be taken.)
const BANDS = {
  price: { sell: [0, 1, 5, 10, 25], buy: [0, -1, -5, -10, -25] },
  from: { sell: [0, 5, 10, 25, 50], buy: [0, -5, -10, -25, -50] },
  to: { sell: [-5, -1, 0, 1, 5], buy: [-5, -1, 0, 1, 5] },
};
const KEY = 'tacit-orders-v1';
const lc = (s) => String(s || '').toLowerCase();
const ls = { get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { } } };
const pref = ls.get(KEY, {});

// ── state ──────────────────────────────────────────────────────────────────────
const S = {
  raw: [], rows: [], loaded: false, failed: false, truncated: false,
  amm: null, ethUsd: null, marketRead: false, chain: { t: 0, at: 0 }, gas: null, slowAt: 0, bal: null, weth: 0n,
  filter: ['all', 'sell', 'buy', 'mine'].includes(pref.filter) ? pref.filter : 'all', hover: null, focus: null,
  venue: pref.venue === 'btc' ? 'btc' : 'eth', tab: 'place', busy: false, seq: 0, map: null, drag: null, fresh: null,
  P: { side: pref.side === 'sell' ? 'sell' : 'buy', unit: pref.unit === 'eth' ? 'eth' : 'usd', typed: { price: '', from: '', to: '' }, type: ['fixed', 'curve', 'otc'].includes(pref.type) ? pref.type : 'fixed', amt: '', price: null, from: null, to: null,
    dur: DURATION_CHOICES.some(([v]) => v === pref.dur) ? pref.dur : '86400', stop: false, exp: EXPIRY_CHOICES.some(([v]) => v === pref.exp) ? pref.exp : '604800', partial: true,
    recip: '', rec: null, recErr: '', recBusy: false, touched: { price: false, from: false, to: false }, ack: false },
  T: { side: 'buy', amt: '', pin: null, plan: null, pool: null, poolKey: '', ack: false },
};
const keep = () => ls.set(KEY, { venue: S.venue, filter: S.filter, side: S.P.side, type: S.P.type, dur: S.P.dur, exp: S.P.exp, unit: S.P.unit });
const chainNow = () => (S.chain.t ? S.chain.t + (wallNow() - S.chain.at) : wallNow());
const me = () => W.account || null;
// A region that is written again with the markup it already holds has the button or box in it replaced: a press that was landing on it is lost and so is the
// focus. The regions passed here keep what they were last given and ignore a write that is the same.
function still(el) {
  if (!el || el.__still) return el;
  const { get, set } = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
  let last = null;
  Object.defineProperty(el, 'innerHTML', { configurable: true, get() { return get.call(this); }, set(v) { v = String(v); if (v !== last) { last = v; set.call(this, v); } } });
  el.__still = true;
  return el;
}

// ── Bitcoin ────────────────────────────────────────────────────────────────────
// The same ticket on TAC's Bitcoin order book (trade/btc-ticket.js): the price page's card, with an order at the person's own price beside the one that trades now.
let btcTicket = null;
function toast(msg, kind = '', ms = 5000) {
  const t = document.createElement('div');
  t.className = `btoast ${kind}`; t.setAttribute('role', 'status'); t.textContent = msg; t.popover = 'manual'; document.body.append(t);
  t.showPopover?.();
  setTimeout(() => t.remove(), ms);
}
const btcOn = () => { try { return localStorage.getItem('tacit-trade-btc') !== '0'; } catch { return true; } };      // (the price page's own switch for the Bitcoin market)
function setVenue(v, { save = true } = {}) {
  if (S.busy) return;                                      // an Ethereum order under way keeps its ticket on screen
  S.venue = v === 'btc' && btcOn() ? 'btc' : 'eth'; if (save) keep();
  document.querySelector('.p-ticket').classList.toggle('on-btc', S.venue === 'btc');
  $('#tk-venue').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.venue === S.venue)));
  btcTicket.show(S.venue === 'btc');
  paintMap();                                              // (the price being written on the Ethereum ticket is on the map only while that ticket is)
}
// Bitcoin's order book as rows beside zSwap's: one a price (the same listings at one price are one press in the Bitcoin market), its sats turned into ETH per TAC
// at the two dollar rates, so one scale and one sort hold both. They are for the map, the list and the head only. What the Ethereum ticket fills is picked from
// S.rows, which never holds one.
// (the bridge's list of what it can carry is a big read: it is asked for once the orders are on the page)
const lots = makeLots({ keccak: () => import('/vendor/tacit-deps.min.js').then((m) => m.keccak_256), asks: () => btcTicket?.book?.asks, on: btcOn, changed: () => { paintHero(); paintCards(true); } });
// What the bridge to Ethereum says of the TAC at a price: 'stay' when it tracks none of it, 'part' when some, 'young' when it has not looked yet, '' otherwise.
function bridgeOf(r) {
  if (r.venue !== 'btc' || r.kind !== 'sell' || r.mine) return '';
  const st = r.ids.map((id) => lots.state.get(id)), stay = st.filter((s) => s === 'untracked').length;
  return stay === r.count ? 'stay' : stay ? 'part' : lots.live && st.some((s) => s !== 'tracked') ? 'young' : '';
}
// TAC on offer on Bitcoin is called a good price (in green) only once the bridge is known to carry all of it: TAC that may have to stay on Bitcoin is not the same
// thing for less. Until the bridge's list is read nothing is said either way.
const crosses = (r) => r.venue !== 'btc' || r.kind !== 'sell' || (!!lots.live && r.ids.every((id) => lots.state.get(id) === 'tracked'));
const BTC_LEVELS = 12;
let btcMade = { of: null, rows: [], more: 0 };
function btcBook() {
  const b = btcOn() ? btcTicket?.book : null, rate = btcTicket?.btcUsd && S.ethUsd ? btcTicket.btcUsd / S.ethUsd : 0;
  if (!b || !rate) return { rows: [], more: 0 };
  if (btcMade.of === b && btcMade.rate === rate) return btcMade;
  let more = 0;
  const side = (levels, kind) => {
    for (const l of levels.slice(BTC_LEVELS)) more += l.count;
    return levels.slice(0, BTC_LEVELS).map((l) => ({
      key: `b-${kind}-${l.key}`, venue: 'btc', kind, mine: l.flag === 'mine', flag: l.flag, unit: l.unit, count: l.count, sats: l.sats, ids: l.rows.map((r) => r.id), live: true, started: true, private: false, curve: null,
      ends: Math.min(...l.rows.map((r) => r.expiry).filter(Boolean)), tac: l.amount * 10n ** 10n, eth: BigInt(Math.round(l.sats * rate * 1e10)), priceNow: BigInt(Math.round(l.unit * rate * 1e10)),
    }));
  };
  const { near, far } = foldFarAsks(ladderLevels(b.asks, 'ask'));      // (asks over three times the cheapest are not prices anybody trades at: the price page folds them too)
  more += far?.count || 0;
  return (btcMade = { of: b, rate, rows: [...side(near, 'sell'), ...side(ladderLevels(b.bids, 'bid'), 'buy')], get more() { return more; } });
}
const btcRows = () => btcBook().rows;
function takeBtc(key) {
  const r = btcRows().find((x) => x.key === key);
  if (!r) { toast('That price is no longer on offer.'); paintCards(); return; }
  setVenue('btc', { save: false });
  const buy = r.kind === 'sell';
  if (S.venue === 'btc') btcTicket.show(true, buy ? 'buy' : 'sell');
  btcTicket.open(r.mine ? { focus: 'orders' } : { side: buy ? 'buy' : 'sell', type: 'market', atUnit: r.unit, flag: r.flag });
}

// ── wallet ─────────────────────────────────────────────────────────────────────
const say = (t) => { $('#status').innerHTML = t || ''; };
const txLink = (h) => `<a href="https://etherscan.io/tx/${esc(h)}" target="_blank" rel="noopener noreferrer">${esc(h.slice(0, 10))}…↗</a>`;
const connect = makeConnect({
  describe: 'TAC orders: fixed, sliding and private', name: 'tacit orders', say: (t) => say(t), busy: () => S.busy, rewards: false,
  onChange: () => {
    if (S.bal && S.bal.who !== W.account) { S.bal = null; S.weth = 0n; repaintAll(); }      // another account: the last one's balances are not shown while this one's are read
    btcTicket?.walletMoved(W.account);
    readBalances().then(() => { repaintAll(); openLink(); });
  },
});
const { wallet, W } = connect;

// Reads can overlap (the half-minute pass, one after a send, one for a new account): the one that was asked last wins, so an older answer that lands late cannot
// put back a balance or an order that has since gone.
let balStarted = 0, balApplied = 0;
async function readBalances() {
  const who = W.account, mine = ++balStarted;
  if (!who) { S.bal = null; S.weth = 0n; balApplied = mine; return; }
  const [eth, tac, weth] = await Promise.all([
    rpc('eth_getBalance', [who, 'latest']).then((x) => BigInt(x), () => null),
    ethCall(TAC_ERC20, '0x70a08231' + word(BigInt(who))).then((x) => wordAt(x, 0), () => null),
    ethCall(WETH, '0x70a08231' + word(BigInt(who))).then((x) => wordAt(x, 0), () => 0n),
  ]);
  if (W.account === who && mine > balApplied) {
    balApplied = mine;
    if (eth == null && tac == null && S.bal?.who === who) return;      // a read that failed whole does not wipe a good one from this account
    S.bal = { eth, tac, who }; S.weth = weth;
  }
}

// ── reads ──────────────────────────────────────────────────────────────────────
// The pool's price moves, so it is read every pass. The dollar price, the chain's clock (the page counts on from it) and the gas price barely move in two
// minutes: they are read the first time and then every couple of minutes, and again at once if that read came back short.
const SLOW_MS = 150e3;
async function readMarket() {
  const slow = !S.slowAt || Date.now() - S.slowAt > SLOW_MS;
  const [root, feed, ts, gas] = await Promise.all([
    ethCall(PRECISION_POOL, '0x2af1f249').catch(() => null), slow ? ethCall(ETH_USD_FEED, '0xfeaf968c').catch(() => null) : null,
    slow ? ethCall(MULTICALL3, '0x0f28c97d').catch(() => null) : null, slow ? rpc('eth_gasPrice', []).then((x) => BigInt(x), () => null) : null,
  ]);
  if (root) { const r = Number(wordAt(root, 0)) / 1e18; if (r > 0) S.amm = 1 / (r * r); }
  if (feed && wordAt(feed, 3) > BigInt(wallNow() - 6 * 3600) && wordAt(feed, 1) > 0n) S.ethUsd = Number(wordAt(feed, 1)) / 1e8;
  if (ts) S.chain = { t: Number(wordAt(ts, 0)), at: wallNow() };
  if (gas) S.gas = gas;
  if (slow && feed && ts && gas) S.slowAt = Date.now();
  S.marketRead = true;
}
// An order's opening ask never changes, so how much of it is filled needs that one read once, then only what is left (which the boards read already gives).
const openingB = new Map();
let bookStarted = 0, bookApplied = 0;
async function readBook() {
  const mine = ++bookStarted;
  try {
    const [d, s] = await Promise.all([readDutchListings({ ethCall, maker: lc(me()) }), readTacOrders({ ethCall, window: 600, chunk: 200, maker: lc(me()) })]);
    const who = lc(me());
    if (who) {
      await Promise.all(s.rows.filter((o) => lc(o.maker) === who).slice(0, 12).map(async (o) => {
        let first = openingB.get(String(o.id));
        if (first == null) { first = await readInitial({ ethCall, id: o.id }); if (first > 0n) openingB.set(String(o.id), first); }
        o.filled = filledBps(first, o.aB);
      }));
    }
    if (mine > bookApplied) {
      bookApplied = mine;
      S.raw = [...d.rows.map((l) => ({ board: 'dutch', l })), ...s.rows.map((o) => ({ board: 'swap', o }))];
      S.truncated = d.truncated || s.truncated; S.loaded = true; S.failed = false;
    }
  } catch { if (!S.loaded) S.failed = true; }
  reprice();
}
// The rows as they stand now: a sliding order's price moves with the chain's clock, so they are made again from what was read.
function reprice() {
  const t = chainNow();
  S.rows = S.raw.map((x) => (x.board === 'dutch' ? dutchRow(x.l, x.l.kind, t) : swapRow(x.o, t))).filter(Boolean);
  if (S.T.pin && !S.rows.some((r) => r.key === S.T.pin)) S.T.pin = null;      // the order it named is gone: back to the best price
}
// What is left of an order under 1 TAC is the crumb a run of fills leaves behind: a price on it is not one anybody can trade at, so it is not the book (not on
// the map, not a row, not the best price, not a leg of a fill). Its maker still sees it, to cancel and take the rest back. The price page's ladder has the same rule.
const DUST = 10n ** 18n;
const isMine = (r) => (r.venue === 'btc' ? r.mine : lc(r.maker) === lc(me()));
const visible = () => S.rows.filter((r) => visibleTo(r, me()) && (r.live || isMine(r)) && (r.tac >= DUST || isMine(r)));
const mineRows = () => S.rows.filter(isMine);
const shown = () => [...visible(), ...btcRows()];      // what the map, the list and the head draw: zSwap's orders and Bitcoin's prices
const countOf = (rows) => rows.reduce((n, r) => n + (r.count || 1), 0);
const ammE18 = () => (S.amm ? BigInt(Math.round(S.amm * 1e18)) : null);

// ── formatting ─────────────────────────────────────────────────────────────────
const f18 = (p) => Number(p) / 1e18;
const pxTxt = (p) => (p ? sig(f18(p), 4) : '—');
const pcTxt = (pc, d = 1) => (Math.abs(pc) < 0.05 ? 'at pool' : `${pc > 0 ? '+' : '−'}${Math.abs(pc).toFixed(Math.abs(pc) >= 10 ? 0 : d)}%`);
// Prices lead in dollars; ETH per TAC is the contract's unit and sits beside it. How far a price is from the pool is said in words (above / below), and
// colour says who it favours: green beats the pool for whoever is on the other end of this price (the taker on a card, the maker on the ticket), red does not.
const pctN = (a) => (a >= 10 ? a.toFixed(0) : a.toFixed(1));
const vsPool = (pc) => (Math.abs(pc) < 0.5 ? 'at the pool' : pc >= 100 ? `${(1 + pc / 100).toFixed(1)}× the pool` : `${pctN(Math.abs(pc))}% ${pc > 0 ? 'above' : 'below'} the pool`);
const vsShort = (pc) => (Math.abs(pc) < 0.5 ? 'at pool' : pc >= 100 ? `${(1 + pc / 100).toFixed(1)}× pool` : `${pctN(Math.abs(pc))}% ${pc > 0 ? 'above' : 'below'}`);
const tone = (good) => (good == null || Math.abs(good) < 0.5 ? '' : good > 0 ? 'good' : 'bad');
const usdPx = (p) => (S.ethUsd && p ? usd(f18(p) * S.ethUsd) : null);        // a price (ETH per TAC, 18 decimals) in dollars per TAC
const priceTxt = (p) => usdPx(p) || `${pxTxt(p)} ETH`;
const roundSig = (v, n = 5) => { const t = v.toString(); if (t.length <= n) return v; const m = 10n ** BigInt(t.length - n); return ((v + m / 2n) / m) * m; };
const usdOf = (eth) => (S.ethUsd && Number.isFinite(eth) ? usd(eth * S.ethUsd) : '');
const span = (t) => { if (t <= 0) return 'now'; const d = Math.floor(t / 86400), h = Math.floor((t % 86400) / 3600), m = Math.floor((t % 3600) / 60); return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${Math.max(1, m)}m`; };
// (an amount too small for the digits shown reads "<0.01", never a bare 0: a card that says 0 TAC cannot be told from an empty one)
const tacTxt = (w) => (w > 0n && w < 10n ** 16n ? '<0.01' : fmtUnits(w, 18, w >= 10n ** 20n ? 0 : 2));
const ethTxt = (w) => (w > 0n && w < 10n ** 13n ? '<0.00001' : fmtUnits(w, 18, w >= 10n ** 18n ? 3 : 5));
// How far a price sits from the pool, signed so that + is always better for whoever takes it.
const edge = (r) => (S.amm ? (r.kind === 'sell' ? -1 : 1) * pctFrom(f18(r.priceNow), S.amm) : null);
const beats = (r) => (edge(r) || 0) >= 0.5;      // an order that gives whoever takes it a better price than the pool does
const sum = (rows, k) => rows.reduce((a, r) => a + r[k], 0n);
const worth = (w) => { const v = S.ethUsd ? (Number(w) / 1e18) * S.ethUsd : 0; return v >= 1 ? usd(v >= 100 ? Math.round(v) : v).replace(/\.00$/, '') : ''; };      // wei of ETH in dollars, whole ones from a hundred up; nothing when it is under a dollar or not known

// ── a price as the ticket reads it ─────────────────────────────────────────────
// An order's price is ETH per TAC on the boards (`S.P[f]`, 18 decimals). People think of it in dollars, so that is what the field takes, turned over at the
// dollar price of ETH the page reads; the switch in the field takes ETH per TAC instead. A dollar price that was typed stays as typed when that rate moves, and the
// ETH price under it follows, up to the moment the order is sent.
const unitNow = () => (S.P.unit === 'usd' && (S.ethUsd || !S.marketRead) ? 'usd' : 'eth');
const usd8 = () => BigInt(Math.round((S.ethUsd || 0) * 1e8));
const fromUsd = (text) => { const v = parseUnits(String(text).replace(/^\s*\$/, ''), 18), r = usd8(); return v && v > 0n && r > 0n ? (v * 10n ** 8n) / r : null; };
const digits4 = (x) => (x > 0 && Number.isFinite(x) ? Number(x.toPrecision(4)).toFixed(12).replace(/0+$/, '').replace(/\.$/, '') : '');
const readPrice = (text) => (unitNow() === 'usd' ? fromUsd(text) : parseUnits(text, 18));
const shownPrice = (f) => (S.P.typed[f] || (!S.P[f] ? '' : unitNow() === 'usd' ? digits4(f18(S.P[f]) * (S.ethUsd || 0)) : plain(S.P[f], 18)));
// A price `pc` percent from the pool, rounded the way the field shows it, so what is placed is what is read.
function atPct(pc) {
  const v = S.amm * (1 + pc / 100);
  return (unitNow() === 'usd' && S.ethUsd ? fromUsd(digits4(v * S.ethUsd)) : null) || roundSig(BigInt(Math.round(v * 1e18)));
}

function typeOf(r) {
  if (r.private) return 'Private';
  if (r.board === 'dutch') return r.kind === 'sell' ? 'Descending' : 'Climbing';
  return 'Fixed';
}
function seriesOf(r, t) {
  const left = r.curve ? Math.max(0, r.curve.t1 - t) : 0, sliding = !!r.curve && left > 0;
  const p0 = f18(r.priceNow), end = r.curve ? f18(r.curve.to) : p0;
  const btc = r.venue === 'btc';
  const label = `${r.kind === 'sell' ? 'Selling' : 'Buying'} ${tacTxt(r.tac)} TAC${btc ? ' on Bitcoin' : ''} at ${priceTxt(r.priceNow)}${S.amm ? `, ${vsPool(pctFrom(p0, S.amm))}` : ''}${sliding ? `, ${r.kind === 'sell' ? 'falling' : 'climbing'} to ${priceTxt(r.curve.to)}` : ''}`;
  return { key: r.key, label, tag: `${tacTxt(r.tac)} TAC`, far: priceTxt(r.priceNow), size: Number(r.tac) / 1e18, kind: r.kind, fixed: !sliding, p0, p1: end, t0: 0, t1: left, mine: isMine(r), mark: btc ? 'c-btc' : null, fn: sliding && r.kind === 'buy' ? (dt) => f18(unitAt(r, t + dt)) : null };
}

const coin = (c) => `<svg class="tk xs oc-c" aria-hidden="true"><use href="#c-${c}"/></svg>`;

// ── hero ───────────────────────────────────────────────────────────────────────
function paintHero() {
  const px = $('#px'), sub = $('#px-sub');
  if (S.amm == null) { px.textContent = '…'; return; }
  px.textContent = S.ethUsd ? usd(S.amm * S.ethUsd) : sig(S.amm, 4);
  const top = topOfBook(visible(), me()), a = ammE18();
  // the same small-label stats as the price page's head: what the pool says, the best a taker can get from the orders on either side, and what is on the boards
  const st = (label, v) => `<span class="st"><i>${label}</i> <span class="v">${v}</span></span>`;
  // (the better of zSwap's best and Bitcoin's; one's own is not an offer to oneself. The lowest price is the lowest, the first row of the list: TAC the bridge does
  // not track says so beside its price, as it does there)
  const on = { sell: null, buy: null };
  for (const r of btcRows()) if (!r.mine && (!on[r.kind] || (r.kind === 'sell' ? r.priceNow < on.sell.priceNow : r.priceNow > on.buy.priceNow))) on[r.kind] = r;
  const ask = on.sell && (!top.ask || on.sell.priceNow < top.ask) ? on.sell : null, bid = on.buy && (!top.bid || on.buy.priceNow > top.bid) ? on.buy : null;
  const best = (label, p, sign, btc) => {
    if (!S.loaded) return st(label, '<span class="mute">…</span>');
    if (!(p && a)) return st(label, '<span class="mute">None yet</span>');
    const pc = pctFrom(f18(p), S.amm), good = btc && !crosses(btc) ? 0 : -sign * pc, br = btc ? bridgeOf(btc) : '';
    // (the bridge's word takes the place of the distance from the pool, which the order's own row has: the head stays one line)
    return st(label, `${btc ? `${coin('btc')}<span class="sr">on Bitcoin, </span>` : ''}<b class="num">${priceTxt(p)}</b> ${br ? `<span class="oc-t${br === 'young' ? '' : ' stay'}" title="${BRIDGE_SAYS[br]}">${BRIDGE[br]}</span>` : `<span class="${good >= 0.5 ? 'good' : 'mute'}">${vsShort(pc)}</span>`}`);
  };
  const open = shown().filter((r) => r.live), total = worth(sum(open, 'eth'));
  sub.innerHTML = `<span class="stats">${st('Pool price', `<b class="num">${sig(S.amm, 4)}</b> ETH per TAC`)}${best('Cheapest seller', ask ? ask.priceNow : top.ask, 1, ask)}${best('Best buyer', bid ? bid.priceNow : top.bid, -1, bid)}${st('Open orders', !S.loaded ? '<span class="mute">…</span>' : `<b class="num">${countOf(open)}</b>${open.length && total ? ` worth ${total}` : ''}`)}</span>`;
}

// ── map ────────────────────────────────────────────────────────────────────────
const filtered = () => {
  const rows = shown();
  if (S.filter === 'sell') return rows.filter((r) => r.kind === 'sell');
  if (S.filter === 'buy') return rows.filter((r) => r.kind === 'buy');
  if (S.filter === 'mine') return [...mineRows(), ...btcRows().filter(isMine)];
  return rows;
};
function previewSeries() {
  const P = S.P;
  if (S.venue === 'btc' || S.tab !== 'place' || S.amm == null) return null;
  if (P.type === 'curve') {
    if (!P.from || !P.to) return null;
    const ok = P.side === 'sell' ? P.from >= P.to : P.to >= P.from, dur = Number(P.dur);
    if (!ok) return null;
    const a = f18(P.from), b = f18(P.to), sell = P.side === 'sell';
    // a bid asks a TAC total that falls in a straight line, so its price in ETH per TAC is the reciprocal of one
    const fn = sell ? (dt) => a + (b - a) * Math.min(1, dt / dur) : (dt) => 1 / (1 / a + (1 / b - 1 / a) * Math.min(1, dt / dur));
    return { key: 'new', kind: P.side, fixed: false, p0: a, p1: b, t0: 0, t1: dur, ghost: true, mine: true, fn: sell ? null : fn };
  }
  if (!P.price) return null;
  return { key: 'new', kind: P.side, fixed: true, p0: f18(P.price), p1: f18(P.price), t0: 0, t1: 0, ghost: true, mine: true };
}
// A drawing is made again only when what it shows has changed. A sliding order's price moves a little every second, but not by a pixel: prices are compared to
// four digits and the time left to the minute. (Typing an amount changes nothing on the map; a window that is resized does.)
const q4 = (v) => (Number.isFinite(v) ? v.toPrecision(4) : '');
const drawnAs = (s) => `${s.key},${s.kind},${s.fixed ? 1 : 0},${s.mine ? 1 : 0},${s.ghost ? 1 : 0},${s.faint ? 1 : 0},${q4(s.p0)},${q4(s.p1)},${Math.round(s.t1 / 60)},${s.label || ''}`;
function paintMap() {
  const host = $('#map');
  const t = chainNow(), rows = filtered().filter((r) => r.live);
  const series = rows.map((r) => seriesOf(r, t)), pv = previewSeries();
  const empty = !(S.loaded || (S.failed && series.length)) || S.amm == null ? `<p class="chart-empty">${S.failed ? 'Could not read the order boards.' : 'Reading the order boards…'}</p>`
    : !series.length && !pv ? '<p class="chart-empty">No orders here yet. Place the first one.</p>' : null;
  if (empty) { if (host.__sig !== empty) { host.__sig = empty; host.innerHTML = empty; } return; }
  const all = pv ? [...series, pv] : series, focus = S.focus || S.hover;
  const drawn = [host.clientWidth, host.clientHeight, focus, q4(S.amm), Math.round(S.ethUsd || 0), S.drag ? 'd' : '', ...all.map(drawnAs)].join('|');
  if (host.__sig === drawn) return paintGrips();
  host.__sig = drawn;
  // (while a price is being dragged the scale stays as it was: an axis that moved under the hand would move the price with it)
  S.map = drawCurves(host, { series: all, amm: S.amm, usd: S.ethUsd ? S.amm * S.ethUsd : 0, fmtUsd: usd, horizon: S.drag?.horizon || horizonFor(all), span: S.drag?.span, focus, onPick: (k) => { pickRow(k); }, onHover: (k) => { setHover(k); }, label: 'Orders against the pool price' });
  paintGrips();
}
// The price of the order being written sits on the map as a grip: drag it (or use the arrow keys on it) and the ticket's price follows. A fixed price has one, a
// moving one has where it starts and where it ends. They are elements over the drawing, kept while it is made again, so a drag is never cut off.
const grips = $('#grips'), GRIP = { price: 'Your price', from: 'Start', to: 'End' };
const pcOf = (f) => pctFrom(f18(S.P[f]), S.amm);
function paintGrips() {
  const m = S.map, list = m && S.amm != null && S.tab === 'place' && S.venue !== 'btc' ? (S.P.type === 'curve' ? ['from', 'to'] : ['price']).filter((f) => S.P[f]) : [];
  for (const g of [...grips.children]) if (!list.includes(g.dataset.grip)) g.remove();
  for (const f of list) {
    let g = grips.querySelector(`[data-grip="${f}"]`);
    if (!g) {
      g = document.createElement('button');
      g.type = 'button'; g.dataset.grip = f; g.setAttribute('role', 'slider'); g.setAttribute('aria-orientation', 'vertical');
      g.innerHTML = `<span class="gw">${GRIP[f]}</span><b class="num"></b><svg viewBox="0 0 10 16" aria-hidden="true"><path d="M2 6l3-3 3 3M2 10l3 3 3-3"/></svg>`;
      grips.append(g);
    }
    const pc = pcOf(f), x0 = m.x(0), x1 = m.x(m.horizon), at = f === 'price' ? (x0 + x1) / 2 : m.x(f === 'from' ? 0 : Number(S.P.dur)), t = priceTxt(S.P[f]);
    g.className = `grip ${S.P.side}${S.drag?.f === f ? ' on' : ''}`;
    if (g.children[1].textContent !== t) g.children[1].textContent = t;
    const half = g.offsetWidth / 2 || 50;
    g.style.left = `${Math.round(Math.min(Math.max(at, x0 + half + 4), Math.max(x0 + half + 4, x1 - half)))}px`; g.style.top = `${m.y(pc).toFixed(1)}px`;
    g.setAttribute('aria-label', f === 'price' ? 'Your price' : f === 'from' ? 'The price it starts at' : 'The price it ends at');
    g.setAttribute('aria-valuemin', String(-Math.round(m.span))); g.setAttribute('aria-valuemax', String(Math.round(m.span)));
    g.setAttribute('aria-valuenow', pc.toFixed(1)); g.setAttribute('aria-valuetext', `${t}, ${vsPool(pc)}`);
  }
}
// A price from the map, in percent from the pool. A moving order only moves one way, so its two ends stop at each other.
function setFromMap(f, pc) {
  const sell = S.P.side === 'sell';
  if (S.P.type === 'curve') {
    if (f === 'from' && S.P.to) pc = sell ? Math.max(pc, pcOf('to')) : Math.min(pc, pcOf('to'));
    if (f === 'to' && S.P.from) pc = sell ? Math.min(pc, pcOf('from')) : Math.max(pc, pcOf('from'));
  }
  setBand(f, pc); updateTicket();
}
grips.addEventListener('pointerdown', (e) => {
  const g = e.target.closest('[data-grip]');
  if (!g || e.button || !S.map) return;
  e.preventDefault(); g.focus({ preventScroll: true }); g.setPointerCapture(e.pointerId);
  const box = g.getBoundingClientRect();
  S.drag = { f: g.dataset.grip, id: e.pointerId, span: S.map.span, horizon: S.map.horizon, dy: e.clientY - (box.top + box.height / 2), frame: 0, y: null };
  g.classList.add('on');
});
grips.addEventListener('pointermove', (e) => {
  const d = S.drag;
  if (!d || d.id !== e.pointerId) return;
  d.y = e.clientY;
  d.frame ||= requestAnimationFrame(() => {
    d.frame = 0;
    if (S.drag !== d || !S.map) return;
    const box = $('#map').getBoundingClientRect(), edgeAt = d.span * 0.97, step = d.span <= 15 ? 0.1 : d.span <= 50 ? 0.5 : 1;
    const raw = S.map.pctAt((d.y - d.dy - box.top) * (S.map.height / box.height)), pc = Math.round(Math.min(edgeAt, Math.max(-edgeAt, raw)) / step) * step;
    setFromMap(d.f, Math.abs(pc) < d.span * 0.025 ? 0 : pc);      // (the pool's own price holds it a little)
  });
});
const dropGrip = (e) => { const d = S.drag; if (!d || d.id !== e.pointerId) return; cancelAnimationFrame(d.frame); S.drag = null; grips.querySelector('.on')?.classList.remove('on'); paintMap(); };
for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) grips.addEventListener(ev, dropGrip);
grips.addEventListener('keydown', (e) => {
  const g = e.target.closest('[data-grip]'), by = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }[e.key];
  if (!g || (!by && e.key !== 'Home')) return;
  e.preventDefault();
  setFromMap(g.dataset.grip, e.key === 'Home' ? 0 : Math.round((pcOf(g.dataset.grip) + by * (e.shiftKey ? 5 : 1)) * 10) / 10);
});

// ── the rows ───────────────────────────────────────────────────────────────────
// One line an order: its price and how far that is from the pool, what is left of it, how long it is open, and the button. Only an order that beats the pool is
// green and has the full button: the others wait for the price to come to them.
const satsTxt = (n) => (n >= 1e6 ? `${Number((n / 1e6).toPrecision(3))}M` : satsFmt(n));      // (the exact figure is in the Bitcoin market, where it is paid)
const BRIDGE = { stay: 'no bridge', part: 'part no bridge', young: 'not checked' };
const BRIDGE_SAYS = { stay: 'The bridge to Ethereum does not track this TAC: it may have to stay on Bitcoin.', young: 'The bridge has not checked this TAC yet: it cannot say if it will cross.' };
BRIDGE_SAYS.part = BRIDGE_SAYS.stay;
function btcCardHtml(r) {
  const sell = r.kind === 'sell', br = bridgeOf(r), good = !r.mine && crosses(r) && beats(r), one = r.count === 1, left = Number.isFinite(r.ends) ? r.ends - wallNow() : 0, value = worth(r.eth);
  const where = S.amm ? `<span class="oc-e${good ? ' good' : ''}">${vsPool(pctFrom(f18(r.priceNow), S.amm)).replace(/(above|below) the pool/, '$1<i> the pool</i>')}</span>` : '';
  const how = sell ? (r.flag === 'maker' ? (one ? 'Whole only, once the seller confirms' : 'Each sold whole, once its seller confirms') : r.flag === 'part' ? '' : one ? 'Whole only' : 'Each sold whole') : r.flag === 'manual' ? 'Settles when the bidder is online' : r.flag === 'auto' ? 'Settles within minutes' : '';
  const act = r.mine ? `<button class="btn ghost oc-b" type="button" data-act="btc" data-key="${esc(r.key)}" aria-label="Manage yours on Bitcoin">Manage</button>`
    : `<button class="btn oc-b ${good ? '' : 'alt'}" type="button" data-act="btc" data-key="${esc(r.key)}" aria-label="${sell ? 'Buy' : 'Sell'} on Bitcoin, ${sell ? 'up' : 'down'} to ${priceTxt(r.priceNow)} a TAC">${sell ? 'Buy' : 'Sell'}</button>`;
  return `<article class="oc ${r.kind} btc${r.mine ? ' mine' : ''}${good ? ' beats' : ''}" data-key="${esc(r.key)}" tabindex="0" aria-label="${esc(seriesOf(r, 0).label)}${r.mine ? ', yours' : ''}">
    <div class="oc-p"><b class="num">${priceTxt(r.priceNow)}${coin('btc')}</b>${where}</div>
    <div class="oc-kv"><b class="num">${tacTxt(r.tac)} TAC</b><span class="num">${satsTxt(r.sats)} sats${value ? ` · ${value}` : ''}</span></div>
    <div class="oc-l">${r.mine ? `<span class="oc-k">${sell ? 'Selling' : 'Buying'}</span>` : ''}${br ? `<span class="oc-t${br === 'young' ? '' : ' stay'}">${BRIDGE[br]}</span>` : ''}<span>${one ? `${span(left)} left` : `${r.count} ${sell ? 'listings' : 'bids'}`}</span>${how ? `<span>${how}</span>` : ''}</div>
    <div class="oc-a">${act}</div>
  </article>`;
}
function cardHtml(r, t) {
  if (r.head) return headHtml(r);
  if (r.venue === 'btc') return btcCardHtml(r);
  const mine = isMine(r), sell = r.kind === 'sell', left = r.curve ? Math.max(0, r.curve.t1 - t) : 0, good = !mine && beats(r);
  const chips = [];
  if (r.private) chips.push(`<span class="oc-t pv">${mine ? `Private, for ${esc(short(r.counterparty))}` : 'Private, for you'}</span>`);
  if (!r.live) chips.push('<span class="oc-t off">Expired</span>');
  else if (!r.started) chips.push('<span class="oc-t off">Not started</span>');
  let line;
  if (r.curve && left > 0) line = `${sell ? 'Falls' : 'Climbs'} to <b class="num">${priceTxt(r.curve.to)}</b> in ${span(left)}`;
  else if (r.curve) line = `Rests at <b class="num">${priceTxt(r.curve.to)}</b>`;
  else line = !r.live ? 'Closed' : r.expiry > 0n ? `${span(Number(r.expiry) - t)} left` : 'Until filled';
  const where = S.amm ? `<span class="oc-e${good ? ' good' : ''}">${vsPool(pctFrom(f18(r.priceNow), S.amm)).replace(/(above|below) the pool/, '$1<i> the pool</i>')}</span>` : '';      // (a phone leaves the words in <i> out)
  const filled = r.filledBps > 0 ? `${r.filledBps < 100 ? 'under 1' : Math.min(99, Math.round(r.filledBps / 100))}% filled` : '';
  const what = `${tacTxt(r.tac)} TAC at ${priceTxt(r.priceNow)}`;
  const act = mine
    ? `<button class="linkbtn" type="button" data-copy="${esc(`${location.origin}/trade/tac/orders/?o=${r.key}`)}" aria-label="Copy the link to this order">Link</button><button class="btn ghost oc-b" type="button" data-act="cancel" data-key="${r.key}" aria-label="${r.live ? 'Cancel' : 'Reclaim'} ${what}"${S.busy ? ' disabled' : ''}>${r.live ? 'Cancel' : 'Reclaim'}</button>`
    : canTake(r, me()) ? `<button class="btn oc-b ${good ? '' : 'alt'}" type="button" data-act="take" data-key="${r.key}" aria-label="${sell ? 'Buy' : 'Sell'} ${what}">${sell ? 'Buy' : 'Sell'}</button>`
      : `<span class="oc-na">${r.private ? 'Private' : 'Soon'}</span>`;
  const value = worth(r.eth);
  return `<article class="oc ${r.kind}${mine ? ' mine' : ''}${good ? ' beats' : ''}${S.T.pin === r.key ? ' chosen' : ''}${S.fresh === r.key ? ' new' : ''}" data-key="${r.key}" tabindex="0" aria-label="${esc(seriesOf(r, t).label)}${mine ? ', yours' : ''}">
    <div class="oc-p"><b class="num">${priceTxt(r.priceNow)}${coin('eth')}</b>${where}</div>
    <div class="oc-kv"><b class="num">${tacTxt(r.tac)} TAC</b><span class="num">${sig(Number(r.eth) / 1e18, 4)} ETH${value ? ` · ${value}` : ''}</span></div>
    <div class="oc-l">${mine ? `<span class="oc-k">${sell ? 'Selling' : 'Buying'}</span>` : ''}${chips.join('')}<span>${line}</span>${!r.partial && !r.curve ? '<span>Whole only</span>' : ''}${filled ? `<span>${filled}</span>` : ''}</div>
    ${r.curve && left > 0 ? `<div class="oc-s" data-spark="${r.key}"></div>` : ''}
    <div class="oc-a">${act}</div>
  </article>`;
}
// A heading over each group: yours first, then who sells and who buys, each with what there is in all.
const HEAD = { mine: 'Yours', sell: 'Selling TAC', buy: 'Buying TAC' };
function headHtml(h) {
  const v = worth(h.eth), all = h.head === 'sell' ? `<b class="num">${tacTxt(h.tac)}</b> TAC for sale` : h.head === 'buy' ? `${h.btc && v ? `<b class="num">${v}</b> waiting to buy` : `<b class="num">${sig(Number(h.eth) / 1e18, 4)}</b> ETH waiting to buy${v ? `<i> · ${v}</i>` : ''}`}` : '';
  return `<div class="oh ${h.head}" data-key="${h.key}"><h3>${HEAD[h.head]}</h3><span>${all}</span></div>`;
}
// The cards on the page, by key. A pass makes new only the cards whose markup changed (a sliding order's price, a fill, the filter): the others keep their
// drawing, their focus and the press that is landing on them. While a press is down no card is replaced (it would never land), and a card the keyboard is in is left as
// it is until the keyboard leaves it. A pass the clock starts (`auto`) adds, takes away and moves none under a hand that is on the cards (the pointer over them, or the
// keyboard in one, and it has moved or pressed a key in the last HOLD_MS: a pointer left resting, or a tap's leftover hover and focus, holds them no longer), so a press
// lands on the order it was aimed at; what a person does themselves, or a send, changes the cards at once (a card the keyboard was in is made new with the focus put back).
const HOLD_MS = 15000;
let touchedAt = -Infinity, restoring = false;      // (`restoring`: the page's own focus, put back on a card it made new, is not a hand)
const cardEls = new Map();
let pressing = false, pressTimer = 0;
const press = (on) => { clearTimeout(pressTimer); pressing = on; if (on) pressTimer = setTimeout(() => { pressing = false; }, 3000); };
const cardTpl = document.createElement('template');
const cardFrom = (html) => { cardTpl.innerHTML = html.trim(); return cardTpl.content.firstElementChild; };
function syncCards(host, order, t, auto = false) {
  const hand = performance.now() - touchedAt < HOLD_MS && (host.matches(':hover') || host.contains(document.activeElement));
  const holding = auto && cardEls.size > 0 && hand;      // (with a note on show there are no cards to hold: the ones that arrive are added)
  if (host.__note !== null) { host.replaceChildren(); host.__note = null; }      // what was there is a note (or the page's own first line), not cards
  const rowOf = new Map(order.map((r) => [r.key, r])), made = [];
  if (!holding) for (const [key, c] of cardEls) if (!rowOf.has(key)) { c.el.remove(); cardEls.delete(key); }
  for (const r of order) {
    const html = cardHtml(r, t), c = cardEls.get(r.key);
    if (c ? c.html === html || pressing || (auto && hand && c.el.contains(document.activeElement)) : holding) continue;
    const el = cardFrom(html), inside = c && c.el.contains(document.activeElement) ? document.activeElement : null;
    const stops = (x) => [...x.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')], at = inside ? stops(c.el).indexOf(inside) : -1;
    if (c) c.el.replaceWith(el);
    if (inside) { const to = at >= 0 ? stops(el)[at] : null; restoring = true; try { (to && !to.disabled ? to : el).focus({ preventScroll: true }); } finally { restoring = false; } }
    cardEls.set(r.key, { el, html }); made.push(r.key);
  }
  if (!holding) { let at = host.firstElementChild; for (const r of order) { const el = cardEls.get(r.key).el; if (el === at) at = at.nextElementSibling; else host.insertBefore(el, at); } }
  for (const key of made) {
    const el = cardEls.get(key).el.querySelector('[data-spark]');
    if (el) drawCurves(el, { series: [seriesOf(rowOf.get(key), t)], amm: S.amm, mini: true, width: 120, height: 30 });
  }
}
// Under the list: what of it is not there. One chain's orders are drawn without the other's when those could not be read, and said to be so.
function moreHtml() {
  const out = [], b = btcBook(), on = btcOn();
  if (S.failed && b.rows.length) out.push('Could not read the order boards on Ethereum. <button type="button" class="linkbtn" data-act="reload">Try again</button>');
  if (on && (S.loaded || S.failed)) {
    if (btcTicket?.failed) out.push('Could not read the orders on Bitcoin. They are read again in a minute.');
    else if (!btcTicket?.book) out.push('Reading the orders on Bitcoin…');
    else if (!b.of && (btcTicket.book.asks.length || btcTicket.book.bids.length) && S.marketRead) out.push('The dollar rates could not be read, so the orders on Bitcoin are not shown.');
    if (b.more && S.filter !== 'mine') out.push(`${b.more} more on Bitcoin, further from the price. <a href="/trade/tac/?lane=btc">See them on the Price page</a>`);
  }
  const said = new Set((S.loaded || S.failed ? filtered() : []).map(bridgeOf));
  if (said.has('stay') || said.has('part')) out.push(`<span class="oc-t stay">no bridge</span> ${BRIDGE_SAYS.stay}`);
  if (said.has('young')) out.push(`<span class="oc-t">not checked</span> ${BRIDGE_SAYS.young}`);
  return out.map((x) => `<p class="note">${x}</p>`).join('');
}
function paintCards(auto = false) {
  const host = $('#cards'), t = chainNow(), rows = filtered();
  const n = { sell: 0, buy: 0, mine: mineRows().length + countOf(btcRows().filter(isMine)) };
  for (const r of shown()) if (r.live) n[r.kind] += r.count || 1;
  still($('#cards-more')).innerHTML = moreHtml(); $('#map-key').hidden = !btcRows().length;
  document.querySelectorAll('[data-filter]').forEach((b) => { b.setAttribute('aria-pressed', String(b.dataset.filter === S.filter)); const c = b.querySelector('i.n'); if (c) c.textContent = b.dataset.filter === 'all' ? '' : n[b.dataset.filter] || ''; });
  document.querySelector('[data-filter="mine"]').hidden = !me() && !btcRows().some(isMine);
  const note = !S.loaded && !(S.failed && rows.length) ? `<p class="note">${S.failed ? 'Could not read the order boards. <button type="button" class="linkbtn" data-act="reload">Try again</button>' : 'Reading the order boards…'}</p>`
    : !rows.length ? `<p class="note">${S.filter === 'mine' ? 'You have no open orders.' : 'No orders here yet.'}</p>` : null;
  if (note) { cardEls.clear(); if (host.__note !== note) { host.__note = note; host.innerHTML = note; } return; }
  // yours first, then best price first: asks cheapest first, then bids dearest first (equal prices keep the boards' order)
  const byPrice = (a, b) => (a.kind === b.kind ? (a.kind === 'sell' ? (a.priceNow < b.priceNow ? -1 : a.priceNow > b.priceNow ? 1 : 0) : (a.priceNow > b.priceNow ? -1 : a.priceNow < b.priceNow ? 1 : 0)) : a.kind === 'sell' ? -1 : 1);
  const group = (head, list) => (list.length ? [{ key: `h-${head}`, head, tac: sum(list, 'tac'), eth: sum(list, 'eth'), btc: list.some((r) => r.venue === 'btc') }, ...list.sort(byPrice)] : []);
  const others = rows.filter((r) => !isMine(r));
  syncCards(host, [...group('mine', rows.filter(isMine)), ...group('sell', others.filter((r) => r.kind === 'sell')), ...group('buy', others.filter((r) => r.kind === 'buy'))], t, auto);
  applyFocus();
}
function applyFocus() {
  const k = S.focus || S.hover;
  document.querySelectorAll('.oc').forEach((c) => c.classList.toggle('hl', !!k && c.dataset.key === k));
}
function setHover(k) { if (S.hover === k) return; S.hover = k; applyFocus(); if (!S.focus) paintMap(); }
function pickRow(k) {
  const el = document.querySelector(`.oc[data-key="${CSS.escape(k)}"]`);
  if (!el) return;
  S.focus = k; applyFocus(); paintMap();
  el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  setTimeout(() => { if (S.focus === k) { S.focus = null; applyFocus(); paintMap(); } }, 2400);
}

// ── the ticket ─────────────────────────────────────────────────────────────────
const host = $('#ticket');
const seg = (name, items, cur, cls = '') => `<div class="seg ${cls}" role="group" data-seg="${name}">${items.map(([v, l]) => `<button type="button" data-v="${v}" aria-pressed="${v === cur}">${l}</button>`).join('')}</div>`;
const bandChips = (name) => `<div class="chips" data-chips="${name}" role="group" aria-label="From the pool price">${BANDS[name][S.P.side].map((b) => `<button type="button" data-band="${b}" aria-pressed="false">${b === 0 ? 'Pool' : `${b > 0 ? '+' : '−'}${Math.abs(b)}%`}</button>`).join('')}</div>`;
const amtChips = (name) => `<div class="chips" data-chips="${name}" role="group">${[25, 50, 75, 100].map((p) => `<button type="button" data-share="${p}" aria-pressed="false">${p === 100 ? 'Max' : `${p}%`}</button>`).join('')}</div>`;
const field = (f, ph, unit, cls = '') => `<div class="amt ${cls}"><input data-f="${f}" inputmode="${cls === 'long' ? 'text' : 'decimal'}" placeholder="${ph}" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" aria-label="${esc(ph)}">${unit ? `<span class="u">${unit}</span>` : ''}</div>`;

// A price: dollars per TAC, or ETH per TAC by the switch in it. The hint beside its label reads it in the other one and says how far from the pool it is.
const priceField = (f, label) => `<div class="lbl"><span>${label}</span><span class="mute" id="${f}-h"></span></div>
  <div class="amt px" data-of="${f}"><span class="cur" aria-hidden="true">$</span><input data-f="${f}" inputmode="decimal" placeholder="0.00" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other"><button type="button" class="u sw" id="unit-${f}" data-act="unit"><span></span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 2.5v11M2.5 5 5 2.5 7.5 5M11 13.5v-11M8.5 11 11 13.5 13.5 11"/></svg></button></div>${bandChips(f)}`;
const TABS = [['place', 'Place an order'], ['take', 'Fill orders']];
function placeShell() {
  const P = S.P, sell = P.side === 'sell', curve = P.type === 'curve', otc = P.type === 'otc';
  const how = curve ? `${sell ? 'Falls' : 'Climbs'} steadily until someone takes it.` : otc ? 'Only the address you name can take it.' : '';
  return `${seg('tab', TABS, S.tab, 'big')}
    ${seg('side', [['buy', 'Buy TAC'], ['sell', 'Sell TAC']], P.side)}
    ${seg('type', [['fixed', 'Fixed'], ['curve', sell ? 'Descending' : 'Climbing'], ['otc', 'Private']], P.type)}
    ${how ? `<p class="note how">${how}</p>` : ''}
    <div class="lbl"><span id="amt-l">${sell ? 'TAC to sell' : 'ETH to spend'}</span><button class="linkbtn" id="bal" type="button" data-act="max" hidden></button></div>
    ${field('amt', '0.00', `<svg class="tk sm" aria-hidden="true"><use href="#tk-${sell ? 'tac' : 'eth'}"/></svg>${sell ? 'TAC' : 'ETH'}`)}
    ${amtChips('amt')}
    ${curve ? `${priceField('from', 'Starts at')}${priceField('to', sell ? 'Falls to' : 'Climbs to')}
      <div class="lbl"><span>Over</span></div>${seg('dur', DURATION_CHOICES, P.dur, 'sm')}
      <label class="ack"><input type="checkbox" data-f="stop"><span>Take the order down when the slide ends. Otherwise it rests at the end price until it fills or you cancel.</span></label>`
      : priceField('price', 'Price per TAC')}
    ${otc ? `<div class="lbl"><span>For</span><span id="rec-s" class="mute"></span></div>${field('recip', '0x… or name.wei', '', 'long')}` : ''}
    <div class="oc-prev" id="prev" aria-hidden="true"></div>
    <div id="sum"></div>
    ${curve ? '' : `<div class="slip"><span class="mute">Open for</span>${seg('exp', EXPIRY_CHOICES, P.exp, 'sm')}</div>
      <label class="ack"><input type="checkbox" data-f="partial"><span>${otc ? 'Let it fill in parts. Otherwise the whole order is taken at once.' : 'Let it fill in parts. Otherwise a taker must take the whole order.'}</span></label>`}
    <div id="ack"></div>
    <button class="btn" id="go" type="button" data-act="go">Connect wallet</button>`;
}
function takeShell() {
  const T = S.T, buy = T.side === 'buy';
  return `${seg('tab', TABS, S.tab, 'big')}
    ${seg('tside', [['buy', 'Buy TAC'], ['sell', 'Sell TAC']], T.side)}
    <div id="pin"></div>
    <div class="lbl"><span>${buy ? 'ETH to spend' : 'TAC to sell'}</span><button class="linkbtn" id="bal" type="button" data-act="max" hidden></button></div>
    ${field('tamt', '0.00', `<svg class="tk sm" aria-hidden="true"><use href="#tk-${buy ? 'eth' : 'tac'}"/></svg>${buy ? 'ETH' : 'TAC'}`)}
    ${amtChips('tamt')}
    <div id="plan"></div>
    <div id="ack"></div>
    <button class="btn" id="go" type="button" data-act="go">Connect wallet</button>`;
}
function paintTicket() {
  // the ticket is drawn again from its shell: whatever the keyboard was on (a segment, a field) gets the focus back
  const on = document.activeElement, was = on && on !== host && host.contains(on) ? { seg: on.closest('[data-seg]')?.dataset.seg, v: on.dataset.v, f: on.dataset.f, id: on.id } : null;
  host.innerHTML = S.tab === 'place' ? placeShell() : takeShell();
  host.querySelectorAll('#sum, #ack, #pin, #plan, #rec-s, [id$="-h"]').forEach(still);
  const P = S.P, T = S.T, i = (f) => host.querySelector(`[data-f="${f}"]`);
  if (S.tab === 'place') {
    if (i('amt')) i('amt').value = P.amt;
    if (i('recip')) i('recip').value = P.recip;
    if (i('stop')) i('stop').checked = P.stop;
    if (i('partial')) i('partial').checked = P.partial;
  } else if (i('tamt')) i('tamt').value = T.amt;
  updateTicket();
  if (was) host.querySelector(was.seg ? `[data-seg="${was.seg}"] [data-v="${was.v}"]` : was.f ? `[data-f="${was.f}"]` : was.id ? `#${was.id}` : ':not(*)')?.focus({ preventScroll: true });
}

// The nudges: a field that has not been touched follows the pool.
function defaults() {
  const P = S.P, sell = P.side === 'sell';
  if (!S.amm) return;
  if (!P.touched.price) P.price = atPct(0);
  if (!P.touched.from) P.from = atPct(sell ? 10 : -10);
  if (!P.touched.to) P.to = atPct(0);
  if (unitNow() === 'usd' && S.ethUsd) for (const f of ['price', 'from', 'to']) if (P.typed[f]) P[f] = fromUsd(P.typed[f]);      // dollars that were typed, at the rate there is now
}
function setBand(f, pc) {
  if (!S.amm) return;
  const P = S.P, el = host.querySelector(`[data-f="${f}"]`);
  P[f] = atPct(pc); P.typed[f] = ''; P.touched[f] = true; P.ack = false;
  if (el) el.value = shownPrice(f);
}
// Dollars or ETH per TAC in the price fields: the price stays, rounded the way the field now shows it.
function switchUnit() {
  const P = S.P, to = unitNow() === 'usd' ? 'eth' : 'usd';
  for (const f of ['price', 'from', 'to']) if (P.touched[f] && P[f]) P[f] = to === 'eth' ? roundSig(P[f], 6) : fromUsd(digits4(f18(P[f]) * (S.ethUsd || 0))) || P[f];
  P.unit = to; P.typed = { price: '', from: '', to: '' }; keep(); updateTicket();
}

function placeView() {
  const P = S.P, amt = parseUnits(P.amt, 18);
  if (!amt || amt <= 0n) return null;
  const sell = P.side === 'sell';
  try {
    if (P.type === 'curve') {
      if (!P.from || !P.to || P.from <= 0n || P.to <= 0n) return null;
      const bad = sell ? P.to > P.from : P.to < P.from;
      if (bad) return { bad: sell ? 'The end price is above the start. A descending order only falls.' : 'The end price is below the start. A climbing bid only rises.' };
      const legs = curveLegs({ side: P.side, amount: amt, fromE18: P.from, toE18: P.to });
      return { amt, legs, curve: true, sell };
    }
    if (!P.price || P.price <= 0n) return null;
    const legs = legsFromPrice({ side: P.side, amount: amt, priceE18: P.price });
    if (legs.want <= 0n) return null;
    return { amt, legs, curve: false, sell };
  } catch (e) { return { bad: e.message }; }
}
const worseBps = (p, side) => (S.amm ? Math.round(((side === 'sell' ? f18(p) / S.amm : S.amm / f18(p)) - 1) * 10000) : null);   // negative: worse for the maker than the pool

function placeGo() {
  const P = S.P;
  if (!me()) return { text: 'Connect wallet', off: false };
  if (S.busy) return { text: 'Working…', off: true };
  if (S.amm == null) return { text: 'Reading the pool price…', off: true };
  const v = placeView();
  if (!v) return { text: 'Enter an amount', off: true };
  if (v.bad) return { text: 'Check the prices', off: true };
  if (S.bal && S.bal[v.sell ? 'tac' : 'eth'] != null && v.amt > S.bal[v.sell ? 'tac' : 'eth']) return { text: `Not enough ${v.sell ? 'TAC' : 'ETH'}`, off: true };
  if (S.bal?.eth != null && S.gas && (v.sell ? 0n : v.amt) + S.gas * 400000n > S.bal.eth) return { text: 'Leave ETH for the network fee', off: true };
  if (P.type === 'otc') {
    if (P.recBusy) return { text: 'Looking up the name…', off: true };
    if (!P.rec) return { text: 'Enter who it is for', off: true };
    if (lc(P.rec.address) === lc(me())) return { text: 'Choose someone other than you', off: true };
  }
  if (worseNeeded(v) && !P.ack) return { text: 'Confirm the price above', off: true };
  const verb = P.type === 'curve' ? (v.sell ? 'Place descending sell' : 'Place climbing buy') : P.type === 'otc' ? (v.sell ? 'Offer TAC privately' : 'Bid privately') : v.sell ? 'Place limit sell' : 'Place limit buy';
  return { text: verb, off: false };
}
const WORSE = 100;      // bps the order is worse for its maker than the pool before it is asked to be confirmed
function worseNeeded(v) {
  const p = S.P.type === 'curve' ? S.P.to : S.P.price;
  if (!p || v.bad) return false;
  const d = worseBps(p, S.P.side);
  return d != null && d <= -WORSE;
}

function updateTicket() {
  if (S.tab === 'place') updatePlace(); else updateTake();
  const g = host.querySelector('#go');
  if (g) { const s = S.tab === 'place' ? placeGo() : takeGo(); g.textContent = s.text; g.disabled = s.off; }
  const bal = host.querySelector('#bal'), b = S.bal;
  if (bal) {
    const key = S.tab === 'place' ? (S.P.side === 'sell' ? 'tac' : 'eth') : (S.T.side === 'buy' ? 'eth' : 'tac');
    bal.hidden = !b || b[key] == null;
    if (b && b[key] != null) bal.textContent = `Balance ${fmtUnits(b[key], 18, 4)} ${key === 'tac' ? 'TAC' : 'ETH'} · Max`;
  }
  host.querySelectorAll('[data-chips] [data-share]').forEach((c) => { c.disabled = !b; });
  paintWeth();
}
function updatePlace() {
  defaults();
  const P = S.P, v = placeView(), unit = unitNow();
  for (const f of ['price', 'from', 'to']) {
    const el = host.querySelector(`[data-f="${f}"]`);
    if (!el) continue;
    const box = el.closest('.amt'), turned = box.dataset.unit !== unit;
    if (turned) {      // the field reads another unit than it did (or is new)
      const sw = box.querySelector('.sw'), usdNow = unit === 'usd';
      box.dataset.unit = unit; sw.firstElementChild.textContent = usdNow ? 'USD' : 'ETH';
      el.setAttribute('aria-label', `${f === 'price' ? 'Price' : f === 'from' ? 'Price it starts at' : 'Price it ends at'} in ${usdNow ? 'dollars' : 'ETH'} per TAC`);
      sw.setAttribute('aria-label', usdNow ? 'Type the price in ETH instead' : 'Type the price in dollars instead'); sw.title = sw.getAttribute('aria-label');
      sw.disabled = !usdNow && S.marketRead && !S.ethUsd;      // (no dollar price of ETH to turn it over at)
    }
    if (turned || (document.activeElement !== el && !P.touched[f])) { const t = shownPrice(f); if (el.value !== t) el.value = t; }
    const chips = host.querySelector(`[data-chips="${f}"]`);
    if (chips && S.amm && P[f]) chips.querySelectorAll('[data-band]').forEach((c) => { c.setAttribute('aria-pressed', String(Math.abs(pctFrom(f18(P[f]), S.amm) - Number(c.dataset.band)) < 0.11)); });
    const h = host.querySelector(`#${f}-h`);
    if (h) {
      if (P[f] && S.amm) { const pc = pctFrom(f18(P[f]), S.amm), t = tone((P.side === 'sell' ? 1 : -1) * pc), other = unit === 'usd' ? `${pxTxt(P[f])} ETH` : usdPx(P[f]); h.innerHTML = `<span class="px-r ${t}">${other ? `<b class="num">${other}</b> · ` : ''}${vsPool(pc)}</span>`; } else h.innerHTML = '';
    }
  }
  const rs = host.querySelector('#rec-s');
  if (rs) rs.innerHTML = P.recBusy ? 'Looking up…' : P.recErr ? `<span class="err">${esc(P.recErr)}</span>` : P.rec ? `<span class="ok">${P.rec.name ? `${esc(P.rec.name)} → ` : ''}${esc(short(P.rec.address, 6))}</span>` : '';
  const kv = (k, val) => `<div class="kv"><span>${k}</span><b>${val}</b></div>`;
  let h = '';
  if (v?.bad) h = `<p class="note err">${esc(v.bad)}</p>`;
  else if (v) {
    const sell = v.sell, fee = worth(S.gas ? S.gas * 400000n : 0n);
    if (v.curve) h += kv('You get', sell ? `${ethTxt(v.legs.endPrice)} to ${ethTxt(v.legs.startPrice)} ETH` : `${tacTxt(v.legs.endPrice)} to ${tacTxt(v.legs.startPrice)} TAC`);
    else h += kv('You get once filled', sell ? `${ethTxt(v.legs.want)} ETH${S.ethUsd ? ` · ${usdOf(Number(v.legs.want) / 1e18)}` : ''}` : `${tacTxt(v.legs.want)} TAC`);
    if (!v.curve && unit === 'usd' && P.price) h += kv('Fixed in ETH', `${pxTxt(P.price)} ETH per TAC`);      // (the order is a price in ETH: its dollars move with ETH's)
    h += kv('You lock', `${sell ? tacTxt(v.amt) + ' TAC' : ethTxt(v.amt) + ' ETH'}, back when you cancel`);
    if (fee) h += kv('Network fee', `about ${fee}`);
    if (sell && !v.curve) h += '<p class="note">You are paid in WETH, which is wrapped ETH: unwrap it here any time.</p>';
  }
  host.querySelector('#sum').innerHTML = h;
  // (the box is written without its tick and ticked here: its markup then does not change when it is ticked, so ticking it does not replace it under the finger)
  if (P.ack && v && !v.bad && worseNeeded(v)) { const w = worseBps(P.type === 'curve' ? P.to : P.price, P.side); if (w == null || P.ackAt == null || Math.abs(w - P.ackAt) > 50) P.ack = false; }      // the pool moved more than half a point since it was ticked: ask again
  host.querySelector('#ack').innerHTML = v && !v.bad && worseNeeded(v) ? `<label class="ack"><input type="checkbox" data-f="ack"><span>This price is ${(Math.abs(worseBps(P.type === 'curve' ? P.to : P.price, P.side)) / 100).toFixed(1)}% worse than the pool, so anyone can take your ${P.side === 'sell' ? 'TAC' : 'ETH'} at it. I mean it.</span></label>` : '';
  const box = host.querySelector('#ack [data-f="ack"]');
  if (box) box.checked = P.ack;
  const pv = host.querySelector('#prev');
  if (pv) {
    const ps = previewSeries();
    if (ps && S.amm && P.type === 'curve') {
      const t = chainNow(), others = filtered().filter((r) => r.live && r.venue !== 'btc').slice(0, 40).map((r) => ({ ...seriesOf(r, t), ghost: false, faint: true }));
      const all = [...others, ps], drawn = [q4(S.amm), ...all.map(drawnAs)].join('|');
      if (pv.__sig !== drawn) { pv.__sig = drawn; drawCurves(pv, { series: all, amm: S.amm, horizon: horizonFor([ps], 3600), mini: true, width: 320, height: 70, focus: 'new', span: Math.max(12, Math.abs(pctFrom(ps.p0, S.amm)) * 1.3, Math.abs(pctFrom(ps.p1, S.amm)) * 1.3) }); }
    } else if (pv.__sig) { pv.__sig = ''; pv.replaceChildren(); }
  }
  paintMap();
}

// ── taking ─────────────────────────────────────────────────────────────────────
const takeBudget = () => parseUnits(S.T.amt, 18);
function takeRows() {
  const T = S.T, pinned = T.pin ? S.rows.find((r) => r.key === T.pin) : null;
  return pinned ? [pinned] : visible().filter((r) => r.live);
}
function computePlan() {
  const T = S.T, b = takeBudget();
  if (!b || b <= 0n) { T.plan = null; return; }
  T.plan = bestPlan({ rows: takeRows(), side: T.side, budget: b, me: me() });
}
// The pool's quote comes from the venues module (36 KB and the guard it brings), which only the Take tab asks for: it is fetched a few seconds after the page
// starts and when the Take tab is first opened, not with the page. Its links are in the page's #warm template (written by the build).
let venuesP = null;
function venuesModule() {
  return (venuesP ||= (async () => {
    const t = $('#warm');
    if (t) { document.head.append(t.content.cloneNode(true)); t.remove(); }      // (once: a second try adds no second set of links)
    return import('/evm-trade-venues.js?cb=a71bcd61');
  })().catch((e) => { venuesP = null; throw e; }));
}
let poolTimer = 0;
function askPool() {
  const T = S.T, b = takeBudget(), key = `${T.side}:${b}`;
  if (!b || b <= 0n) { clearTimeout(poolTimer); T.pool = null; T.poolKey = ''; return; }
  if (T.poolKey === key) return;      // this amount is asked for already (or its timer is running): a repaint must not cancel that timer
  clearTimeout(poolTimer);
  T.pool = null; T.poolKey = key;
  poolTimer = setTimeout(async () => {
    const seq = ++S.seq;
    try {
      const { makeEvmTradeVenues } = await venuesModule();
      const v = makeEvmTradeVenues({ ethCall });
      const q = await v.quoteAll({ dir: T.side === 'buy' ? 'ETH_TO_TAC' : 'TAC_TO_ETH', amountIn: b, account: me() || '0x000000000000000000000000000000000000dEaD', includeZQuoter: false, includeBoards: false, includeV4: false });
      if (seq === S.seq && T.poolKey === key) { T.pool = q.best ? { out: q.best.amountOut } : { none: true }; if (S.tab === 'take') updateTicket(); }
    } catch { if (seq === S.seq && T.poolKey === key) { T.pool = { none: true }; if (S.tab === 'take') updateTicket(); } }
  }, 350);
}
function updateTake() {
  const T = S.T, buy = T.side === 'buy';
  computePlan(); askPool();
  const pin = T.pin ? S.rows.find((r) => r.key === T.pin) : null;
  host.querySelector('#pin').innerHTML = pin ? `<div class="callout"><span>Taking one ${typeOf(pin).toLowerCase()} order at <b class="num">${priceTxt(pin.priceNow)}</b></span><button class="linkbtn" type="button" data-act="unpin">Use best price</button></div>` : '';
  askTake();
  const plan = T.plan, el = host.querySelector('#plan');
  const gotUnit = buy ? 'TAC' : 'ETH', payUnit = buy ? 'ETH' : 'TAC', fmtG = buy ? tacTxt : ethTxt, fmtP = buy ? ethTxt : tacTxt;
  if (!S.loaded) { el.innerHTML = '<p class="note">Reading the order boards…</p>'; return; }
  if (!plan) { el.innerHTML = standing(buy); return; }
  if (!plan.legs.length) { el.innerHTML = `<p class="note">${pin && !canTake(pin, me()) ? 'This order cannot be taken by this wallet.' : `No ${buy ? 'asks' : 'bids'} that fit this amount.`}${buy && !pin ? ' The pool can still fill it.' : ''}</p>`; if (!pin) renderPool(el, null); return; }
  const rowsHtml = plan.legs.map((l) => {
    const r = l.row, e = edge(r);
    return `<tr><td>${typeOf(r)}<small>${priceTxt(r.priceNow)}${S.amm ? ` · ${vsShort(pctFrom(f18(r.priceNow), S.amm))}` : ''}</small></td><td class="r num">${fmtG(l.get)} ${gotUnit}<small>${fmtP(l.pay)} ${payUnit}</small></td></tr>`;
  }).join('');
  const avg = buy ? Number(plan.spent) / Number(plan.got) : Number(plan.got) / Number(plan.spent);
  const avgPc = S.amm ? pctFrom(avg, S.amm) : null;
  const fee = worth(S.gas ? S.gas * 200000n * BigInt(plan.legs.length) : 0n);
  el.innerHTML = `${pin ? '' : `<table class="table plan"><thead><tr><th>Order</th><th class="r">You get</th></tr></thead><tbody>${rowsHtml}</tbody></table>`}
    <div class="kv tot"><span>You get</span><b class="num">${fmtG(plan.got)} ${gotUnit}</b></div>
    <div class="kv"><span>You ${buy ? 'pay' : 'sell'}</span><b class="num">${fmtP(plan.spent)} ${payUnit}${plan.left > 0n ? ` <i class="mute">(${fmtP(plan.left)} left over)</i>` : ''}</b></div>
    ${avgPc != null ? `<div class="kv"><span>Average price</span><b class="num">${S.ethUsd ? usd(avg * S.ethUsd) : `${sig(avg, 4)} ETH per TAC`} · <span class="${Math.abs(avgPc) < 0.5 ? '' : (buy ? avgPc <= 0 : avgPc >= 0) ? 'ok' : 'err'}">${vsPool(avgPc)}</span></b></div>` : ''}
    ${fee ? `<div class="kv"><span>Network fee</span><b>about ${fee}${plan.legs.length > 1 ? `, ${plan.legs.length} transactions` : ''}</b></div>` : ''}
    <div class="poolcmp" id="poolcmp"></div>`;
  renderPool(el, plan);
}
// What stands on a side before an amount is typed: how much there is, from what price, and when the pool has the better one, a way to it.
function standing(buy) {
  const rows = visible().filter((r) => r.kind === (buy ? 'sell' : 'buy') && canTake(r, me())), top = topOfBook(rows, me())[buy ? 'ask' : 'bid'];
  const pool = S.amm && S.ethUsd ? usd(S.amm * S.ethUsd) : null, toPool = `<a href="/trade/tac/">${buy ? 'Buy' : 'Sell'} at the pool →</a>`;
  if (!rows.length || !top) return `<p class="note">${buy ? 'Nobody is selling' : 'Nobody is bidding'} here right now. ${toPool}</p>`;
  const pc = S.amm ? pctFrom(f18(top), S.amm) : 0, better = buy ? pc <= -0.5 : pc >= 0.5;
  return `<div class="kv"><span>${buy ? 'For sale here' : 'Waiting to buy'}</span><b class="num">${buy ? `${tacTxt(sum(rows, 'tac'))} TAC` : `${ethTxt(sum(rows, 'eth'))} ETH`}</b></div>
    <div class="kv"><span>Best price</span><b class="num">${priceTxt(top)} · <span class="${better ? 'ok' : ''}">${vsPool(pc)}</span></b></div>
    ${!better && pool ? `<p class="note">The pool is at ${pool}. ${toPool}</p>` : ''}`;
}
// Orders can be far from the market, and a press takes them as they are: past 2% less than the pool gives for the same amount, the person is asked first.
// (The pool's own quote when it has answered, which counts what the trade would move its price; until then, its price.)
const TAKE_WORSE = 2;
function takeWorse() {
  const T = S.T, plan = T.plan;
  if (!plan?.legs.length || !(plan.got > 0n) || !(plan.spent > 0n)) return null;
  if (T.pool?.out > 0n && plan.spent === takeBudget()) return (1 - Number(plan.got) / Number(T.pool.out)) * 100;
  if (!S.amm) return null;
  return (1 - (T.side === 'buy' ? (S.amm * Number(plan.got)) / Number(plan.spent) : Number(plan.got) / Number(plan.spent) / S.amm)) * 100;
}
function askTake() {
  const T = S.T, w = takeWorse(), ask = w != null && w >= TAKE_WORSE;
  if (T.ack && (!ask || Math.abs(w - T.ackAt) > 1)) T.ack = false;      // the price moved since it was ticked: ask again
  const el = host.querySelector('#ack');
  el.innerHTML = ask ? `<label class="ack"><input type="checkbox" data-f="ack"><span>The pool has the better price right now. Fill ${T.plan.legs.length > 1 ? 'these orders' : 'this order'} anyway.</span></label>` : '';
  const box = el.querySelector('[data-f="ack"]');
  if (box) box.checked = T.ack;
}
function renderPool(el, plan) {
  const T = S.T, buy = T.side === 'buy', box = still(el.querySelector('#poolcmp') || (() => { const d = document.createElement('div'); d.id = 'poolcmp'; d.className = 'poolcmp'; el.append(d); return d; })());
  if (!T.pool) { box.innerHTML = '<p class="note">Checking the pool…</p>'; return; }
  if (T.pool.none) { box.innerHTML = '<p class="note">The pool did not answer a quote for this amount.</p>'; return; }
  const gotUnit = buy ? 'TAC' : 'ETH', fmtG = buy ? tacTxt : ethTxt;
  const orders = plan && plan.spent === takeBudget() ? plan.got : null, toPool = `<p class="note"><a href="/trade/tac/">${buy ? 'Buy' : 'Sell'} at the pool →</a></p>`;
  if (orders == null) { box.innerHTML = `<div class="kv"><span>The pool gives</span><b class="num">${fmtG(T.pool.out)} ${gotUnit}</b></div>${plan && plan.left > 0n ? '<p class="note">The orders cover only part of this amount. The pool can fill all of it.</p>' : ''}${toPool}`; return; }
  const a = Number(orders), b = Number(T.pool.out), diff = a >= b ? (a / b - 1) * 100 : -(b / a - 1) * 100;      // how much more the better one gives, of what the other gives
  box.innerHTML = `<div class="kv"><span>The pool gives</span><b class="num">${fmtG(T.pool.out)} ${gotUnit} <span class="${diff >= 0 ? 'ok' : 'err'}">${diff >= 0 ? 'orders pay' : 'pool pays'} ${Math.abs(diff).toFixed(Math.abs(diff) < 10 ? 2 : 1)}% more</span></b></div>${diff < 0 ? toPool : ''}`;
}
function takeGo() {
  const T = S.T, buy = T.side === 'buy';
  if (!me()) return { text: 'Connect wallet', off: false };
  if (S.busy) return { text: 'Working…', off: true };
  const b = takeBudget();
  if (!b || b <= 0n) return { text: 'Enter an amount', off: true };
  const have = S.bal?.[buy ? 'eth' : 'tac'];
  if (have != null && b > have) return { text: `Not enough ${buy ? 'ETH' : 'TAC'}`, off: true };
  if (S.bal?.eth != null && S.gas && (buy ? b : 0n) + S.gas * 300000n > S.bal.eth) return { text: 'Leave ETH for the network fee', off: true };
  if (!T.plan || !T.plan.legs.length) return { text: 'Nothing to fill', off: true };
  if (!T.ack && (takeWorse() ?? 0) >= TAKE_WORSE) return { text: 'Confirm the price above', off: true };
  return { text: `${buy ? 'Buy' : 'Sell'} at the best price${T.plan.legs.length > 1 ? ` · ${T.plan.legs.length} orders` : ''}`, off: false };
}

// ── sending ────────────────────────────────────────────────────────────────────
let approved = false;      // an approval was sent in the send under way
async function allowanceOk(token, spender, amount, from) {
  const have = async () => BigInt((await ethCall(token, '0xdd62ed3e' + word(BigInt(from)) + word(BigInt(spender)))) || '0x0');
  if ((await have()) >= amount) return;
  say('Approve your TAC in your wallet.');
  const h = await wallet.sendTx({ to: token, data: '0x095ea7b3' + word(BigInt(spender)) + word(amount), from });
  say(`Waiting for the approval ${txLink(h)}`);
  if ((await wallet.receipt(h)).status !== '0x1') throw new Error('The approval did not go through.');
  approved = true;      // (only now: a receipt that failed, or never came, must not be followed by a line that says the approval went through)
  // the node that answers next can be a block behind the one that showed the approval: wait (eight seconds at most, whatever the nodes' own timeouts) until the
  // allowance is there to be seen, so the check that follows is not refused for want of it
  for (const until = Date.now() + 8000; Date.now() < until;) {
    const seen = await Promise.race([have().catch(() => 0n), new Promise((r) => setTimeout(() => r(0n), Math.max(0, until - Date.now())))]);      // (a slow read cannot run past the eight seconds)
    if (seen >= amount) break;
    await new Promise((r) => setTimeout(r, 750));
  }
}
const NO_NET = 'Could not reach the network, so nothing was sent. Try again.';
const BUSY_NODE = /rate.?limit|quota|capacity|too many|request units|\b429\b|timed? ?out|unavailable|overload|header not found|missing trie node|limit exceeded|not synced|syncing|bad gateway/i;      // a node that is busy has said nothing about the order
// A node that answered with a refusal (a revert, an error) and a network that did not answer are different things to tell a person.
async function dryRun(b, from) {
  try { await rpc('eth_call', [{ to: b.to, data: b.data, from, value: b.value ? '0x' + b.value.toString(16) : undefined }, 'latest']); }
  catch (e) {
    if (/insufficient funds/i.test(String(e?.message))) throw new Error('Not enough ETH for this and its network fee.');
    throw new Error(e?.revert || (e?.rpc && !BUSY_NODE.test(String(e?.message))) ? 'The board would refuse this right now, so nothing was sent.' : NO_NET);
  }
}
async function sendAndWait(b, from, what) {
  say(`Confirm ${what} in your wallet.`);
  const hash = await wallet.sendTx({ to: b.to, data: b.data, value: b.value || 0n, from });
  say(`Sent ${txLink(hash)}. Waiting for it to land…`);
  const rc = await wallet.receipt(hash);
  if (rc.status !== '0x1') throw new Error(`It failed (${hash.slice(0, 10)}…). Nothing was lost but the network fee.`);
  return hash;
}
// A send that stops after its approval went through must not say that nothing was sent: the approval was, and it stays.
const notSent = (m, what) => m.replace(/\b(n)othing was sent/i, (_, n) => `${n === 'N' ? 'The' : 'the'} ${what} was not sent`);
const afterApproval = (m) => (approved ? `${notSent(m, 'order')} Your approval went through.` : m);
const work = async (fn) => {
  if (S.busy) return;
  S.busy = true; approved = false;
  try { updateTicket(); paintCards(); await fn(); }
  catch (e) { const m = afterApproval(String(e?.message || e).slice(0, 240)); say(e?.userStopped && !e.quick ? esc(m) : `<span class="err">${esc(m)}</span>`); }      // a person's own "no" is not an error
  finally {
    // The balances and the boards are read again before the buttons come back, so nothing is pressed on an order that has just gone (a slow node cannot hold them long:
    // past eight seconds the buttons come back, and the answer, when it lands, is painted then).
    const reads = Promise.allSettled([readBalances(), readBook()]);
    let late = true;
    await Promise.race([reads.then(() => { late = false; }), new Promise((r) => setTimeout(r, 8000))]);
    S.busy = false; repaintAll();
    if (late) reads.then(() => { if (!S.busy) repaintAll(true); });
  }
};

async function place() {
  const from = me();
  if (!from) { connect.connect(); return; }
  const live = S.P, v = placeView();
  if (!v || v.bad) return;
  const P = { ...live };      // the ticket as it was pressed: what is built and said below is this, whatever is typed while the wallet is open
  const had = new Set(mineRows().filter((r) => r.private && r.board === 'swap').map((r) => r.key));      // the private orders there already were: the new one is not among them
  const hadAll = new Set(mineRows().map((r) => r.key));
  let placed = false;
  await work(async () => {
    const t = Number(await (async () => { try { return BigInt(await ethCall(MULTICALL3, '0x0f28c97d')); } catch { return BigInt(chainNow()); } })());
    let built;
    if (P.type === 'curve') {
      built = buildPlaceCurve({ account: from, side: P.side, sell: v.legs.sell, startPrice: v.legs.startPrice, endPrice: v.legs.endPrice, durationSecs: Number(P.dur), expirySecs: P.stop ? Number(P.dur) : 0, now: t });
    } else {
      built = buildPlaceOrder({ account: from, side: P.side, sell: v.legs.sell, want: v.legs.want, partial: P.partial, expirySecs: Number(P.exp), now: t, counterparty: P.type === 'otc' ? P.rec.address : undefined });
    }
    if (built.approval) await allowanceOk(built.approval.token, built.approval.spender, built.approval.amount, from);
    say('Checking it first…');
    await dryRun(built, from);
    const hash = await sendAndWait(built, from, 'the order');
    live.amt = ''; live.ack = false; placed = true;
    const what = P.side === 'sell' ? `${tacTxt(v.amt)} TAC` : `${ethTxt(v.amt)} ETH`;
    say(`<span class="ok">Order placed.</span> ${what}${P.type === 'curve' ? `, ${P.side === 'sell' ? 'falling' : 'climbing'} over ${durText(Number(P.dur))}` : ''}${P.type === 'otc' ? `, for ${esc(P.rec.name || short(P.rec.address, 6))}` : ''} · ${txLink(hash)}`);
    paintTicket();
  });
  const born = placed && mineRows().find((r) => !hadAll.has(r.key));
  if (born) { S.fresh = born.key; paintCards(); setTimeout(() => { S.fresh = null; }, 4000); }      // the boards are read again by now: the new row lights up
  if (placed && P.type === 'otc') {
    const sellTac = P.side === 'sell', wantTac = sellTac ? v.legs.sell : v.legs.want, wantEth = sellTac ? v.legs.want : v.legs.sell;
    shareLast(had, (r) => r.kind === (sellTac ? 'sell' : 'buy') && lc(r.counterparty) === lc(P.rec.address) && r.tac === wantTac && r.eth === wantEth).catch(() => {});
  }
}
// A private order is for one person to find: its link opens the page on it. It is the link of the order just placed (a private order that was not there before and
// that has this ticket's side, recipient and amounts), looked for again for a few seconds if the boards have not shown it yet; with none to be found no link is
// offered, rather than the link of another order, and the line says the board has not listed it yet.
async function shareLast(had, same) {
  const fresh = () => mineRows().filter((r) => r.private && r.board === 'swap' && !had.has(r.key) && same(r)).sort((a, b) => (a.id < b.id ? 1 : -1))[0];
  const line = $('#status').innerHTML;
  let mine = fresh();
  for (let i = 0; !mine && i < 6 && !S.busy && $('#status').innerHTML === line; i++) { await new Promise((r) => setTimeout(r, 2500)); await readBook(); mine = fresh(); if (mine) repaintAll(true); }
  if (S.busy || $('#status').innerHTML !== line) return;      // (a status line that has moved on is not this order's any more)
  if (!mine) { say(`${line}<br>The board has not listed it yet: reload in a moment and it will be under Mine.`); return; }
  const url = `${location.origin}/trade/tac/orders/?o=${mine.key}`;
  say(`${line}<br>Send them <button class="linkbtn" type="button" data-copy="${esc(url)}">this link</button>: it opens on the order.`);
}

async function take() {
  const from = me();
  if (!from) { connect.connect(); return; }
  const T = S.T, buy = T.side === 'buy';
  computePlan();
  const plan = T.plan, budget = takeBudget(), sameSide = () => (T.side === 'buy') === buy;
  if (!plan || !plan.legs.length) return;
  const gone = () => Object.assign(new Error('That order was taken or closed. Refreshing.'), { gone: true });
  await work(async () => {
    let got = 0n, spent = 0n, n = 0;
    try {
      for (const leg of plan.legs) {
        const r = leg.row;
        say(`Order ${n + 1} of ${plan.legs.length}: checking the price…`);
        let b, give, get;
        if (r.board === 'dutch') {
          const q = decTakeFor(await ethCall(DUTCHBOARD, encTakeFor(r.id, leg.pay)));
          if (!q) throw gone();
          b = buildDutchFill({ row: r, take: q.take, maxCost: q.cost, to: from });
          give = q.cost; get = q.take;       // an ask: ETH paid for the TAC taken. A bid: TAC paid for the ETH (as WETH) taken.
        } else {
          let pay = leg.pay, gt = leg.get;
          if (r.partial && !leg.whole) { const q = decQuoteFill(await ethCall(SWAPBOARD, encQuoteFill(r.id, leg.pay))); if (!q) throw gone(); pay = q.pay; gt = q.get; }
          else { pay = r.raw.aB; gt = r.raw.aA; }
          b = buildSwapFill({ order: r.raw, pay, get: gt, now: Math.floor(chainNow()) }); give = pay; get = gt;
        }
        if (b.approval) await allowanceOk(b.approval.token, b.approval.spender, b.approval.amount, from);
        await dryRun(b, from);
        await sendAndWait(b, from, `order ${n + 1} of ${plan.legs.length}`);
        n++; spent += give; got += get;
      }
    } catch (e) {
      if (!n) throw e;
      // The orders before this one went through: say what they did, and take it off the amount so pressing again does not spend it twice.
      if (sameSide()) T.amt = plain(budget > spent ? budget - spent : 0n, 18);      // (a person who has gone to the other side meanwhile has another unit in that field)
      paintTicket();
      const why = e.gone ? 'An order was taken or closed.' : e.userStopped ? 'The next one was cancelled in your wallet.' : notSent(String(e?.message || e), 'next order');
      throw Object.assign(new Error(`${buy ? `Bought ${tacTxt(got)} TAC for ${ethTxt(spent)} ETH` : `Sold ${tacTxt(spent)} TAC for ${ethTxt(got)} ETH`}. Stopped after ${n} of ${plan.legs.length} orders. ${why}`), { userStopped: !!e.userStopped && !e.quick });
    }
    if (sameSide()) T.amt = '';
    paintTicket();
    say(`<span class="ok">Done.</span> ${buy ? `Bought ${tacTxt(got)} TAC for ${ethTxt(spent)} ETH` : `Sold ${tacTxt(spent)} TAC for ${ethTxt(got)} ETH, paid in WETH by a bid`} across ${n} order${n === 1 ? '' : 's'}.`);
  });
}

async function cancel(key) {
  const r = S.rows.find((x) => x.key === key), from = me();
  if (!from) return;
  if (!r) { if (!S.busy) say('That order is no longer open.'); paintCards(); return; }      // (a card that stayed under a resting hand after its order went)
  if (lc(r.maker) !== lc(from)) return;
  await work(async () => {
    const b = r.board === 'dutch' ? buildDutchCancel({ id: r.id, row: r }) : buildCancel({ id: r.id, order: r.raw });
    say('Checking it first…');
    try { await rpc('eth_call', [{ to: b.to, data: b.data, from }, 'latest']); }
    catch (e) { throw new Error(e?.revert || (e?.rpc && !BUSY_NODE.test(String(e?.message))) ? 'This order can no longer be cancelled. It may already be filled. Refreshing.' : NO_NET); }
    const hash = await sendAndWait({ ...b, value: 0n }, from, 'the cancel');
    say(`<span class="ok">Order cancelled.</span> The ${r.kind === 'sell' ? 'TAC' : 'ETH'} is back in your wallet · ${txLink(hash)}`);
  });
}

function paintWeth() {
  const el = $('#weth');
  if (!el) return;
  const show = me() && S.weth >= 10n ** 12n;
  el.hidden = !show;
  if (show) el.innerHTML = `<span>You hold <b class="num">${ethTxt(S.weth)}</b> WETH, what filled orders pay in.</span><button class="linkbtn" type="button" data-act="unwrap"${S.busy ? ' disabled' : ''}>Unwrap to ETH</button>`;
}
async function unwrap() {
  const from = me(), amount = S.weth;
  if (!from || amount <= 0n) return;
  await work(async () => {
    const b = { to: WETH, data: '0x2e1a7d4d' + word(amount), value: 0n };
    await dryRun(b, from);
    const hash = await sendAndWait(b, from, 'the unwrap');
    say(`<span class="ok">Unwrapped.</span> ${ethTxt(amount)} ETH · ${txLink(hash)}`);
  });
}

// ── recipient (private orders) ─────────────────────────────────────────────────
let recTimer = 0, recSeq = 0;
function onRecipient(text) {
  const P = S.P, seq = ++recSeq;
  P.recip = text; P.rec = null; P.recErr = ''; P.ack = false;
  clearTimeout(recTimer);
  const k = kindOf(text);
  if (k === 'empty') { P.recBusy = false; return updateTicket(); }
  if (k === 'bad') { P.recBusy = false; P.recErr = 'Enter an Ethereum address or a .wei name.'; return updateTicket(); }
  if (k === 'address') { P.recBusy = false; P.rec = { address: text.trim().toLowerCase(), name: null }; return updateTicket(); }
  P.recBusy = true; updateTicket();
  recTimer = setTimeout(async () => {
    try { const r = await resolveRecipient(text); if (seq === recSeq) { P.rec = r; P.recErr = ''; } }
    catch (e) { if (seq === recSeq) P.recErr = e.message; }
    if (seq === recSeq) { P.recBusy = false; updateTicket(); }
  }, 450);
}

// ── events ─────────────────────────────────────────────────────────────────────
function repaintAll(auto = false) { reprice(); paintHero(); paintCards(auto); if (host.firstChild) updateTicket(); else paintTicket(); paintMap(); }
const share = (name) => (S.bal ? S.bal[name] : null);
host.addEventListener('click', (e) => {
  const sg = e.target.closest('[data-seg] [data-v]'), band = e.target.closest('[data-band]'), sh = e.target.closest('[data-share]'), act = e.target.closest('[data-act]');
  if (sg) {
    const name = sg.parentElement.dataset.seg, v = sg.dataset.v;
    if (name === 'tab') { S.tab = v; if (v === 'take') venuesModule().catch(() => {}); paintTicket(); }
    else if (name === 'side') { if (S.P.side !== v) S.P.amt = ''; S.P.side = v; S.P.touched = { price: false, from: false, to: false }; S.P.typed = { price: '', from: '', to: '' }; S.P.price = S.P.from = S.P.to = null; S.P.ack = false; keep(); paintTicket(); }      // (the amount was in the other coin)
    else if (name === 'type') { S.P.type = v; S.P.partial = v !== 'otc'; keep(); paintTicket(); }
    else if (name === 'dur') { S.P.dur = v; keep(); host.querySelectorAll('[data-seg="dur"] button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === v))); updateTicket(); }
    else if (name === 'exp') { S.P.exp = v; keep(); host.querySelectorAll('[data-seg="exp"] button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === v))); updateTicket(); }
    else if (name === 'tside') { S.T.side = v; S.T.amt = ''; S.T.pin = null; S.T.ack = false; S.T.pool = null; S.T.poolKey = ''; paintTicket(); paintCards(); }
    return;
  }
  if (band) { const f = band.parentElement.dataset.chips; setBand(f, Number(band.dataset.band)); updateTicket(); return; }
  if (sh) {
    const buy = S.tab === 'place' ? S.P.side === 'buy' : S.T.side === 'buy', have = share(buy ? 'eth' : 'tac');
    if (have == null) return;
    let amt = (have * BigInt(sh.dataset.share)) / 100n;
    if (buy && sh.dataset.share === '100' && S.gas) amt = amt > S.gas * 500000n ? amt - S.gas * 500000n : 0n;
    const text = plain(amt, 18), el = host.querySelector(S.tab === 'place' ? '[data-f="amt"]' : '[data-f="tamt"]');
    el.value = text; if (S.tab === 'place') S.P.amt = text; else S.T.amt = text;
    updateTicket(); return;
  }
  if (act) {
    const a = act.dataset.act;
    if (a === 'go') { if (S.tab === 'place') place(); else take(); }
    else if (a === 'max') host.querySelector('[data-share="100"]')?.click();
    else if (a === 'unpin') { S.T.pin = null; S.T.ack = false; paintCards(); updateTicket(); }
    else if (a === 'unit') switchUnit();
  }
});
host.addEventListener('input', (e) => {
  const f = e.target.dataset.f;
  if (!f || e.target.type === 'checkbox') return;      // a box is read on `change`; repainting here would replace it before it is
  const P = S.P;
  if (f === 'amt') { P.amt = e.target.value; P.ack = false; }
  else if (f === 'tamt') { S.T.amt = e.target.value; S.T.pool = null; S.T.poolKey = ''; S.T.ack = false; }
  else if (f === 'recip') return onRecipient(e.target.value);
  else if (f === 'price' || f === 'from' || f === 'to') { P.typed[f] = unitNow() === 'usd' ? e.target.value : ''; P[f] = readPrice(e.target.value); P.touched[f] = true; P.ack = false; }
  updateTicket();
});
host.addEventListener('change', (e) => {
  const f = e.target.dataset.f;
  if (f === 'ack' && S.tab === 'take') { S.T.ack = e.target.checked; S.T.ackAt = takeWorse(); }
  else if (f === 'ack') { S.P.ack = e.target.checked; S.P.ackAt = S.P.ack ? worseBps(S.P.type === 'curve' ? S.P.to : S.P.price, S.P.side) : null; }
  else if (f === 'stop') S.P.stop = e.target.checked;
  else if (f === 'partial') S.P.partial = e.target.checked;
  updateTicket();
});
host.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing && e.target.matches('input[type="text"],input:not([type])')) host.querySelector('#go')?.click(); });
// To the ticket when a card's button is pressed, unless it is already in view at the top (beside the cards, it is: it stays put there); a person who asked the
// system for less motion is not scrolled smoothly.
function toTicket() {
  const top = host.getBoundingClientRect().top;
  if (top >= 0 && top <= 120) return;
  host.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
document.addEventListener('click', (e) => {
  const f = e.target.closest('[data-filter]'), act = e.target.closest('#cards [data-act], #cards-more [data-act], #status [data-copy]'), cp = e.target.closest('[data-copy]');
  press(false);
  if (f) { S.filter = f.dataset.filter; keep(); paintCards(); paintMap(); return; }
  if (cp) { navigator.clipboard?.writeText(cp.dataset.copy).then(() => { const was = cp.textContent; cp.textContent = 'Copied'; setTimeout(() => { cp.textContent = was; }, 1600); }, () => {}); return; }
  if (e.target.closest('#weth [data-act="unwrap"]')) { unwrap(); return; }      // (the unwrap line sits under the ticket, not in it)
  if (act) {
    const a = act.dataset.act, key = act.dataset.key;
    if (a === 'take') { const r = S.rows.find((x) => x.key === key); if (!r) { if (!S.busy) say('That order is no longer open.'); paintCards(); return; } setVenue('eth', { save: false }); S.tab = 'take'; S.T.pin = key; S.T.side = r.kind === 'sell' ? 'buy' : 'sell'; S.T.amt = plain(S.T.side === 'buy' ? r.eth : r.tac, 18); S.T.pool = null; S.T.poolKey = ''; S.T.ack = false; venuesModule().catch(() => {}); paintTicket(); paintCards(); toTicket(); }
    else if (a === 'cancel') { setVenue('eth', { save: false }); cancel(key); }      // (what it says is said under the Ethereum ticket)
    else if (a === 'btc') takeBtc(key);
    else if (a === 'reload') { S.failed = false; paintCards(); readBook().then(repaintAll); }
  }
});
document.addEventListener('pointerup', () => press(false));
document.addEventListener('pointercancel', () => press(false));
const cardsEl = $('#cards');
cardsEl.addEventListener('pointerdown', () => press(true));
for (const ev of ['pointermove', 'pointerdown', 'keydown', 'focusin', 'wheel', 'touchmove']) cardsEl.addEventListener(ev, () => { if (!restoring) touchedAt = performance.now(); }, { passive: true });
cardsEl.addEventListener('pointerover', (e) => { const c = e.target.closest('.oc'); setHover(c ? c.dataset.key : null); });
cardsEl.addEventListener('pointerleave', () => setHover(null));
cardsEl.addEventListener('focusin', (e) => { const c = e.target.closest('.oc'); setHover(c ? c.dataset.key : null); });
cardsEl.addEventListener('focusout', () => setHover(null));

btcTicket = mountBtcTicket($('#btc-ticket'), { buy: S.P.side !== 'sell', wallet: () => connect.here(), notify: toast, onEth: () => setVenue('eth'),
  onData: () => { setTimeout(lots.read, 1500); if (!S.loaded && !S.failed) return; paintHero(); paintCards(true); paintMap(); } });
btcTicket.watch(btcOn());      // the book is on the map and in the list whichever ticket is up
$('#tk-venue').addEventListener('click', (e) => { const b = e.target.closest('[data-venue]'); if (b) setVenue(b.dataset.venue); });

// ── start ──────────────────────────────────────────────────────────────────────
// A link can open the page on one order: ?o=d12 (a sliding one) or ?o=s7 (a fixed one). Only an order this visitor can see counts: a dust one, an expired one that is
// not theirs or a private one for someone else leaves the page as it is. A private order is for one wallet and that wallet may not be back yet when the boards are
// read, so for the first moments the link is looked for again each time the wallet changes (as long as the ticket has not been touched).
let link = new URLSearchParams(location.search).get('o');
function openLink() {
  if (!link || !S.loaded) return;
  const r = visible().find((x) => x.key === link);
  if (!r || S.tab !== 'place' || S.P.amt) { if (performance.now() > 20000 || S.P.amt) link = null; return; }
  link = null;
  if (canTake(r, me()) || !me()) { S.tab = 'take'; S.T.pin = r.key; S.T.side = r.kind === 'sell' ? 'buy' : 'sell'; S.T.amt = plain(S.T.side === 'buy' ? r.eth : r.tac, 18); paintTicket(); paintCards(); }
  setTimeout(() => pickRow(r.key), 200);
}
// The pool, the dollar price and the boards are read again every half minute and when the tab comes back after a while (one pass at a time, none while something is
// being sent: the pass after it reads them anyway).
let refreshing = null, refreshedAt = Date.now();
function refresh() {
  if (refreshing || S.busy) return refreshing;
  refreshing = Promise.allSettled([readMarket(), readBook(), readBalances()]).then(() => { refreshedAt = Date.now(); repaintAll(true); }).finally(() => { refreshing = null; });
  return refreshing;
}
// ?lane=btc opens the page on the Bitcoin order book, ?lane=eth on zSwap's boards (the price page's links say the same); a link to one order is a link to Ethereum's.
{ const q = new URLSearchParams(location.search), lane = q.get('lane'); setVenue(q.get('o') ? 'eth' : ['btc', 'bitcoin'].includes(lane) ? 'btc' : ['eth', 'ethereum'].includes(lane) ? 'eth' : S.venue, { save: false }); $('#tk-venue').hidden = !btcOn(); }
(async () => {
  paintTicket(); paintCards(); paintMap();
  still($('#weth'));
  if (window.ResizeObserver) new ResizeObserver(() => requestAnimationFrame(paintMap)).observe($('#map'));      // a chart is drawn to the size it has: again when that changes
  // The pool and the clock, the two boards and the wallet's balances are asked for together: none of them waits on another.
  const market = readMarket().then(() => { paintHero(); updateTicket(); });
  await Promise.allSettled([market, readBook(), readBalances()]);      // (one that fails must not stop the page's own clock from starting)
  refreshedAt = Date.now();
  repaintAll();
  openLink();
  setTimeout(() => { venuesModule().catch(() => {}); }, 4000);
  // prices slide with the chain's clock: redraw them every few seconds; read the pool and the boards again every half minute
  setInterval(() => { if (document.hidden) return; reprice(); paintHero(); paintCards(true); paintMap(); if (S.tab === 'take') updateTicket(); }, 8000);
  setInterval(() => { if (!document.hidden) refresh(); }, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - refreshedAt > 30000) refresh(); });
})();
