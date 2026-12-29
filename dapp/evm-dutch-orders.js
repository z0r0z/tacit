// TAC orders that move: zSwap's Dutchboard lists a lot whose total price slides in a straight line from a start price to an end price over a
// duration, and anyone may take it, whole or in part, at the price of the moment. This is the calldata, the reads and the pricing for it, and the
// one place that lines its orders up with the Swapboard's fixed ones (evm-limit-orders.js) so a page can show a single book and find the best
// price across both. Pure: no DOM, no wallet; the page hands it `ethCall(to, data)`.
//
//   Sell TAC, descending:  the lot is TAC, priced in native ETH. The price starts high and falls to a floor; a buyer pays raw ETH.
//   Buy TAC, climbing:     the lot is ETH (the board holds it as WETH), priced in TAC. The price asked in TAC falls, so the ETH offered per TAC
//                          rises: a bid that reaches up to the market. A seller of TAC takes it and is paid in WETH.
//
// Placing goes through zRouter's `snwap` to the order adapter, exactly as a fixed order does (evm-limit-orders.js); the adapter checks the
// listing it made against the terms it was given before it returns. Filling and cancelling are straight against the board.
import { olderOwn, SWAPBOARD, ORDER_ADAPTER, ZROUTER, WETH, TAC_ERC20, ZERO_ADDR, PLACEMENT_WINDOW_SECS, classify, buildFill as buildSwapFill } from '/evm-limit-orders.js?cb=2ac64ba4';

export const DUTCHBOARD = '0x000000a213b430D14Bae6062c176289B05e04489';
export { TAC_ERC20, WETH, ZERO_ADDR, ZROUTER };

const SEL = {
  placeDutch: 'bbd94e1a',   // adapter: (board, seller, refundTo, token, quote, amount, startPrice, endPrice, startTime, duration, expiry, deadline)
  snwap: '5f3bd1c8',
  checkpoint: 'a972985e',
  multicall: 'ac9650d8',
  nextId: '61b8ce8c',
  getListings: 'c4b04518',  // (start, end) end excluded -> ListingView[]
  fill: 'ae7a8260',         // (id, take, to, maxCost) payable
  cancel: '40e58ee5',
  cancelUnwrap: '8382de65',
  takeFor: 'ed25cb25',      // (id, maxSpend) -> (take, cost)
  quoteFill: '5ff4d8ec',    // (id, take) -> (fillable, cost)
};

const strip0x = (h) => String(h || '').replace(/^0x/i, '');
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const addrWord = (a) => strip0x(a).toLowerCase().padStart(64, '0');
const lc = (a) => String(a || '').toLowerCase();
export const E18 = 10n ** 18n;
const MAX_U96 = (1n << 96n) - 1n, MAX_U128 = (1n << 128n) - 1n;
const ceilDiv = (a, b) => (a + b - 1n) / b;

// How long a curve may run. The board takes any duration; the page offers these (seconds).
export const DURATION_CHOICES = [['3600', '1 hour'], ['21600', '6 hours'], ['86400', '1 day'], ['259200', '3 days'], ['604800', '7 days']];

// ── calldata plumbing (the same encoders the fixed orders use) ──────────────────
function encBytes(hexData) { const d = strip0x(hexData); return word(d.length / 2) + d.padEnd(Math.ceil(d.length / 64) * 64, '0'); }
function encSnwap(tokenIn, amountIn, recipient, tokenOut, minOut, executor, data) {
  return '0x' + SEL.snwap + addrWord(tokenIn) + word(amountIn) + addrWord(recipient) + addrWord(tokenOut) + word(minOut) + addrWord(executor) + word(224n) + encBytes(data);
}
function encMulticall(calls) {
  const n = calls.length;
  let head = '', tail = '', off = BigInt(n * 32);
  for (const c of calls) {
    const d = strip0x(c), body = word(d.length / 2) + d.padEnd(Math.ceil(d.length / 64) * 64, '0');
    head += word(off); tail += body; off += BigInt(body.length / 2);
  }
  return '0x' + SEL.multicall + word(32n) + word(n) + head + tail;
}

// ── the terms ───────────────────────────────────────────────────────────────────
// A curve is typed as prices, ETH per TAC, scaled 1e18, and turned into the board's totals for the whole lot.
//   sell: `amount` TAC; the total asked in ETH goes from amount*from to amount*to (from >= to: it falls).
//   buy:  `amount` ETH; the total asked in TAC goes from amount/from to amount/to, and `to >= from` so the TAC asked falls.
// A buyer is never asked for more than the price typed: totals round DOWN on the start and the end alike, which is the maker's price slipping
// by at most one wei of the quote, not the taker's.
export function curveLegs({ side, amount, fromE18, toE18 }) {
  amount = BigInt(amount); fromE18 = BigInt(fromE18); toE18 = BigInt(toE18);
  if (amount <= 0n || fromE18 <= 0n || toE18 <= 0n) throw new Error('a curve needs an amount and two prices');
  if (side === 'sell') {
    if (toE18 > fromE18) throw new Error('a sell curve falls: its end price cannot be above its start');
    return { sell: amount, startPrice: (amount * fromE18) / E18, endPrice: (amount * toE18) / E18 };
  }
  if (side !== 'buy') throw new Error('side must be buy or sell');
  if (toE18 < fromE18) throw new Error('a buy curve climbs: its end price cannot be below its start');
  return { sell: amount, startPrice: (amount * E18) / fromE18, endPrice: (amount * E18) / toE18 };
}

// The placing transaction for a curve. Same shape as buildPlaceOrder's: { to, value, data, approval, expiry }.
//   expirySecs: a hard stop on the fill window, counted from placing (0 = the order rests at its end price until cancelled).
export function buildPlaceCurve({ account, side, sell, startPrice, endPrice, durationSecs, expirySecs = 0, now, board = DUTCHBOARD }) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(account || ''))) throw new Error('connect a wallet first');
  if (side !== 'sell' && side !== 'buy') throw new Error('side must be buy or sell');
  sell = BigInt(sell); startPrice = BigInt(startPrice); endPrice = BigInt(endPrice);
  if (sell <= 0n || startPrice <= 0n) throw new Error('an order needs an amount and a price');
  if (endPrice <= 0n) throw new Error('the end price cannot be zero: that would give the lot away');
  if (startPrice < endPrice) throw new Error('the price can only fall');
  if (sell > MAX_U128 || startPrice > MAX_U96) throw new Error('that amount is too large for an order');
  if (!(durationSecs > 0)) throw new Error('choose how long the price takes to move');
  const t = BigInt(now == null ? Math.floor(Date.now() / 1000) : now);
  const expiry = expirySecs > 0 ? t + BigInt(expirySecs) : 0n;
  const deadline = t + BigInt(PLACEMENT_WINDOW_SECS);
  const ask = side === 'sell';
  const token = ask ? TAC_ERC20 : ZERO_ADDR, quote = ask ? ZERO_ADDR : TAC_ERC20;
  const orderData = '0x' + SEL.placeDutch + addrWord(board) + addrWord(account) + addrWord(account) + addrWord(token) + addrWord(quote)
    + word(sell) + word(startPrice) + word(endPrice) + word(0n) + word(BigInt(durationSecs)) + word(expiry) + word(deadline);
  if (!ask) return { to: ZROUTER, value: sell, expiry, approval: null, data: encSnwap(ZERO_ADDR, 0n, account, ZERO_ADDR, 0n, ORDER_ADAPTER, orderData) };
  const checkpoint = encSnwap(ZERO_ADDR, 0n, account, ZERO_ADDR, 0n, ORDER_ADAPTER, '0x' + SEL.checkpoint + addrWord(token));
  return {
    to: ZROUTER, value: 0n, expiry, approval: { token, spender: ZROUTER, amount: sell },
    data: encMulticall([checkpoint, encSnwap(token, sell, account, ZERO_ADDR, 0n, ORDER_ADAPTER, orderData)]),
  };
}

// ── cancelling and filling ─────────────────────────────────────────────────────
// An ETH-side lot is held as WETH and comes back as ETH with the unwrap variant.
export function buildDutchCancel({ id, row, board = DUTCHBOARD }) {
  const unwrap = !!row && row.kind === 'buy';
  return { to: board, value: 0n, unwrap, data: '0x' + (unwrap ? SEL.cancelUnwrap : SEL.cancel) + word(id) };
}
// Taking `take` units of the lot (TAC for an ask, WETH for a bid), paying at most `maxCost` of the quote. A price that only falls cannot cost more
// by the time the transaction lands, so the cost read a moment ago is a bound that holds.
export function buildDutchFill({ row, take, maxCost, to, board = DUTCHBOARD }) {
  take = BigInt(take); maxCost = BigInt(maxCost);
  if (take <= 0n || take > MAX_U128) throw new Error('nothing to fill');
  if (take > row.remaining) throw new Error('that is more than the order has left');
  const data = '0x' + SEL.fill + word(row.id) + word(take) + addrWord(to) + word(maxCost);
  if (row.kind === 'sell') return { to: board, value: maxCost, approval: null, spendsEth: true, data };       // an ask is paid in ETH; what is not used comes back
  return { to: board, value: 0n, spendsEth: false, approval: { token: TAC_ERC20, spender: board, amount: maxCost }, data };
}
export const encTakeFor = (id, maxSpend) => '0x' + SEL.takeFor + word(id) + word(maxSpend);
export function decTakeFor(raw) { const h = strip0x(raw); if (h.length < 128) return null; const take = BigInt('0x' + h.slice(0, 64)), cost = BigInt('0x' + h.slice(64, 128)); return take > 0n ? { take, cost } : null; }
export const encQuoteDutch = (id, take) => '0x' + SEL.quoteFill + word(id) + word(take);
export function decQuoteDutch(raw) { const h = strip0x(raw); if (h.length < 128) return null; return BigInt('0x' + h.slice(0, 64)) === 1n ? { cost: BigInt('0x' + h.slice(64, 128)) } : null; }

// ── reading ────────────────────────────────────────────────────────────────────
export const encNextId = () => '0x' + SEL.nextId;
export const encGetListings = (a, b) => '0x' + SEL.getListings + word(a) + word(b);
const HEAD = 15;     // words in a ListingView's head: id, seller, token, quote, isNFT, startTime, duration, startPrice, endPrice, initial, remaining, expiry, ids offset, price, takeable
export function decListings(raw) {
  const h = strip0x(raw);
  if (h.length < 128) return [];
  const words = Math.floor(h.length / 64);
  const wordsBig = BigInt(words);
  const W = (i) => (h.length >= (i + 1) * 64 ? BigInt('0x' + h.slice(i * 64, (i + 1) * 64)) : 0n);
  const nBig = W(1);
  if (nBig > 5000n) return [];
  const n = Number(nBig);
  if (2 + n > words) return [];
  const out = [];
  for (let i = 0; i < n; i++) {
    const off = W(2 + i);                                       // an element's offset counts from the first word after the length
    if (off % 32n !== 0n) continue;
    const baseBig = 2n + off / 32n;
    if (baseBig + BigInt(HEAD) > wordsBig) continue;
    const base = Number(baseBig);
    const g = (k) => W(base + k), a = (k) => '0x' + h.slice((base + k) * 64 + 24, (base + k + 1) * 64);
    if (g(1) === 0n) continue;                                  // a slot that never existed or has closed
    out.push({
      id: g(0), seller: a(1), token: a(2), quote: a(3), isNFT: g(4) === 1n, startTime: g(5), duration: g(6), startPrice: g(7), endPrice: g(8),
      initial: g(9), remaining: g(10), expiry: g(11), price: g(13), takeable: g(14) === 1n,
    });
  }
  return out;
}

// What a TAC order on this board is, or null: an ask (TAC for native ETH) or a bid (WETH for TAC). Anything else on the board is not ours to show.
export function classifyDutch(l) {
  if (!l || l.isNFT || l.remaining <= 0n || l.initial <= 0n) return null;
  const tok = lc(l.token), q = lc(l.quote);
  if (tok === lc(TAC_ERC20) && q === lc(ZERO_ADDR)) return 'sell';
  if (tok === lc(WETH) && q === lc(TAC_ERC20)) return 'buy';
  return null;
}

// The listing's total price for the whole initial lot at time `t` (seconds), as the board computes it.
export function priceAt(l, t) {
  const at = BigInt(Math.floor(t)), start = l.startTime;
  if (at <= start) return l.startPrice;
  const el = at - start;
  if (el >= l.duration) return l.endPrice;
  return l.startPrice - ((l.startPrice - l.endPrice) * el) / l.duration;
}

// Every live TAC listing, newest first.
export async function readDutchListings({ ethCall, board = DUTCHBOARD, window = 400, chunk = 100, maker = null }) {
  const total = Number(BigInt(await ethCall(board, encNextId())));
  const lo = Math.max(0, total - window), ranges = [];
  for (let hi = total; hi > lo; hi -= chunk) ranges.push([Math.max(lo, hi - chunk), hi]);
  const parts = await Promise.all(ranges.map(async ([a, b]) => decListings(await ethCall(board, encGetListings(a, b)))));
  const rows = [];
  const me = String(maker || '').toLowerCase();
  const older = !me ? [] : await olderOwn({ key: `${board}:${me}`, lo, chunk, own: (l) => String(l.seller).toLowerCase() === me && !!classifyDutch(l),
    read: async (a, b) => decListings(await ethCall(board, encGetListings(a, b))) });
  for (const l of [...parts.flat(), ...older]) { const kind = classifyDutch(l); if (kind) rows.push({ ...l, kind }); }
  rows.sort((x, y) => (x.id < y.id ? 1 : -1));
  return { rows, total, truncated: lo > 0 };
}

// ── one book ───────────────────────────────────────────────────────────────────
// A row from either board, in the one shape the page draws. Prices are ETH per TAC scaled 1e18. `priceNow` is the price at `now`; `curve` is
// null for a fixed order, else the line it follows: { t0, t1, from, to } (unit prices at the start and the end of the slide).
//   kind 'sell': the maker sells TAC (an ask), 'buy': the maker offers ETH for TAC (a bid).
//   tac / eth: what is left, in TAC and in ETH at the price now (the whole of what a taker could take).
// The unit price (ETH per TAC, 1e18) a listing's total price comes to: an ask's total is ETH for the TAC lot, a bid's is TAC for the ETH lot.
const unitOf = (l, kind, total) => (kind === 'sell' ? (total * E18) / l.initial : total > 0n ? (l.initial * E18) / total : 0n);
// A row's unit price at time `t`: the slide for a Dutch row, the one price for a fixed row.
export const unitAt = (row, t) => (row.board === 'dutch' ? unitOf(row.raw, row.kind, priceAt(row.raw, t)) : row.priceNow);
export function dutchRow(l, kind, now) {
  const P = (t) => priceAt(l, t);
  const unit = (total) => unitOf(l, kind, total);
  const totalNow = P(now);
  const remainingCost = ceilDiv(totalNow * l.remaining, l.initial);
  const end = Number(l.startTime + l.duration);
  return {
    board: 'dutch', key: `d${l.id}`, id: l.id, kind, maker: l.seller, counterparty: ZERO_ADDR, private: false, partial: true,
    priceNow: unit(totalNow), curve: { t0: Number(l.startTime), t1: end, from: unit(l.startPrice), to: unit(l.endPrice) },
    tac: kind === 'sell' ? l.remaining : remainingCost, eth: kind === 'sell' ? remainingCost : l.remaining,
    expiry: l.expiry, remaining: l.remaining, initial: l.initial, filledBps: Number(((l.initial - l.remaining) * 10000n) / l.initial),
    started: BigInt(Math.floor(now)) >= l.startTime, live: l.expiry === 0n || BigInt(Math.floor(now)) <= l.expiry, raw: l,
  };
}
export function swapRow(o, now) {
  const c = classify(o);
  if (!c) return null;
  const priv = lc(o.counterparty) !== lc(ZERO_ADDR);
  return {
    board: 'swap', key: `s${o.id}`, id: BigInt(o.id), kind: c.kind, maker: o.maker, counterparty: o.counterparty, private: priv, partial: o.partial,
    priceNow: c.priceE18, curve: null, tac: c.tac, eth: c.eth, expiry: o.expiry, filledBps: o.filled || 0,
    started: true, live: o.expiry === 0n || BigInt(Math.floor(now)) <= o.expiry, raw: o,
  };
}

// What `me` may see and take: a private order is for its maker and its one counterparty only. (The board refuses anyone else's fill in any case.)
export const visibleTo = (row, me) => !row.private || lc(row.maker) === lc(me) || lc(row.counterparty) === lc(me);
export const canTake = (row, me) => row.live && row.started && lc(row.maker) !== lc(me) && (!row.private || lc(row.counterparty) === lc(me));

// ── the best price ─────────────────────────────────────────────────────────────
// Buying TAC with `budget` wei of ETH: the asks, cheapest first, taken until the budget is spent. A whole-order-only ask is taken whole or not at
// all. Selling `budget` TAC: the bids, dearest first. Each leg says what it would spend and get now; the page asks the boards again just before it
// sends, so this is the plan, not the promise. Returns { legs, spent, got, left } in the unit of each side (buy: ETH spent, TAC got).
export function bestPlan({ rows, side, budget, me = null, maxLegs = 6 }) {
  budget = BigInt(budget);
  const buying = side === 'buy';
  const pool = rows.filter((r) => r.kind === (buying ? 'sell' : 'buy') && (me == null || canTake(r, me)) && r.tac > 0n && r.eth > 0n);
  pool.sort((a, b) => (a.priceNow === b.priceNow ? 0 : (a.priceNow < b.priceNow) === buying ? -1 : 1));
  const legs = [];
  let left = budget, spent = 0n, got = 0n;
  for (const r of pool) {
    if (left <= 0n || legs.length >= maxLegs) break;
    const fullPay = buying ? r.eth : r.tac, fullGet = buying ? r.tac : r.eth;      // what a whole fill costs and yields, in the taker's units
    let pay, get;
    if (left >= fullPay) { pay = fullPay; get = fullGet; }
    else if (r.partial) { pay = left; get = (fullGet * left) / fullPay; }
    else continue;
    if (pay <= 0n || get <= 0n) continue;
    legs.push({ row: r, pay, get, whole: pay === fullPay });
    left -= pay; spent += pay; got += get;
  }
  return { legs, spent, got, left };
}

// The best asking price standing for TAC and the best bid, in ETH per TAC (1e18), or null.
export function topOfBook(rows, me = null) {
  let ask = null, bid = null;
  for (const r of rows) {
    if (me != null && !canTake(r, me)) continue;
    if (r.kind === 'sell' && (ask == null || r.priceNow < ask)) ask = r.priceNow;
    if (r.kind === 'buy' && (bid == null || r.priceNow > bid)) bid = r.priceNow;
  }
  return { ask, bid };
}

// A fill off either board: the page asks the board for the leg's exact amounts, then builds from them.
export { buildSwapFill };
