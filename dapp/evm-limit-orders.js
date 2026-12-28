// TAC limit orders on Ethereum: resting orders on zSwap's Swapboard (the fixed-price order
// board the zSwap page runs), placed from this page's own ticket. Pure calldata + decoding, no
// DOM and no wallet: evm-trade-tile.js drives it, tests/evm-limit-orders-fork.mjs runs it
// against a mainnet fork.
//
// How an order lands. The Swapboard escrows the maker's side and lets anyone fill it at the
// stated price. Placing goes through zRouter's `snwap`, which hands the funds and an
// `orderFixed` call to the order adapter (the board never takes a bare transfer):
//   ERC20 side:  zRouter.multicall([checkpoint, snwap(token, amount, …, adapter, orderFixed)])
//                after a one-time allowance of the token to zRouter
//   ETH side:    zRouter.snwap(ETH, 0, …, adapter, orderFixed) with the ETH as msg.value
// The board holds ETH as WETH, and an order asking for ETH is an order asking for WETH, so a
// filled "sell TAC" order pays WETH and a cancelled/expired "buy TAC" order returns WETH
// unless the unwrap variant of cancel is used (it is, for ETH-side orders).
//
// Reads: `getOrders(uint256[])` on the board, 11 words a row — maker, live, partialFill,
// expiry, nftA, nftB, counterparty, tokenA (what the maker sells), amountA left, tokenB (what
// the maker wants), amountB left. `initial(id)` gives the order's opening amountB, which is how
// fill progress is read.

// Self-contained on purpose: the trade page loads its modules under cache-bust tokens, and a relative import
// of the venues module would load a second copy of it. The addresses are the ones evm-trade-venues.js names.
export const TAC_ERC20 = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279';
export const SWAPBOARD = '0x000000dA7bb4B2A9E3e80e9A4D4157E26CA6189b';
export const ORDER_ADAPTER = '0x000000e6c7a12C80525ee74e7434aAb919447D95';
export const ZROUTER = '0x000000000000FB114709235f1ccBFfb925F600e4';
export const WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';
export const ZERO_ADDR = '0x0000000000000000000000000000000000000000';

const SEL = {
  orderFixed: 'bcdb7936',    // adapter: (board, maker, owner, tokenIn, amountIn, quote, quoteAmount, partial, expiry, counterparty, deadline)
  snwap: '5f3bd1c8',         // zRouter.snwap(tokenIn, amountIn, recipient, tokenOut, minOut, executor, data)
  checkpoint: 'a972985e',    // adapter checkpoint(token), run through snwap before the funds move
  multicall: 'ac9650d8',
  nextId: '2a58b330',
  getOrders: '03652027',
  initial: '878ea250',
  cancel: '514fcac7',
  cancelUnwrap: '21dd76f9',
  quoteFill: 'f325beda',     // board view: (id, pay) -> (get, pay) for a part-fill, rounded the board's way
  fillEth: '6f608bab',       // fill paying native ETH as msg.value: (id, deadline, get, recipient=0)
  fillUnwrap: '3987baf4',    // fill whose WETH payout comes back as ETH: (id, deadline, pay, get, recipient=0)
};

const strip0x = (h) => String(h || '').replace(/^0x/i, '');
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const addrWord = (a) => strip0x(a).toLowerCase().padStart(64, '0');
const lc = (a) => String(a || '').toLowerCase();
const MAX_U96 = (1n << 96n) - 1n;

// What the ticket offers for how long an order rests (seconds; 0 = until cancelled), and how
// long the placement transaction itself may sit unmined before the adapter refuses it.
export const EXPIRY_CHOICES = [
  ['86400', '1 day'], ['604800', '7 days'], ['2592000', '30 days'], ['0', 'Until cancelled'],
];
export const PLACEMENT_WINDOW_SECS = 1800;

// ── placing ────────────────────────────────────────────────────────────────────
function encBytes(hexData) {
  const d = strip0x(hexData);
  return word(d.length / 2) + d.padEnd(Math.ceil(d.length / 64) * 64, '0');
}
function encSnwap(tokenIn, amountIn, recipient, tokenOut, minOut, executor, data) {
  return '0x' + SEL.snwap + addrWord(tokenIn) + word(amountIn) + addrWord(recipient)
    + addrWord(tokenOut) + word(minOut) + addrWord(executor) + word(224n) + encBytes(data);
}
function encMulticall(calls) {
  const n = calls.length;
  let head = '', tail = '', off = BigInt(n * 32);
  for (const c of calls) {
    const d = strip0x(c);
    const body = word(d.length / 2) + d.padEnd(Math.ceil(d.length / 64) * 64, '0');
    head += word(off); tail += body; off += BigInt(body.length / 2);
  }
  return '0x' + SEL.multicall + word(32n) + word(n) + head + tail;
}

// A limit order's two legs. `side` is the ticket's side: 'sell' escrows TAC and asks for ETH
// (settled as WETH); 'buy' escrows ETH and asks for TAC. `sell` and `want` are raw amounts of
// the escrowed token and the asked-for token.
export function legsOf(side) {
  return side === 'sell'
    ? { tokenIn: TAC_ERC20, quote: WETH, escrowIsEth: false }
    : { tokenIn: ZERO_ADDR, quote: TAC_ERC20, escrowIsEth: true };
}

// `counterparty` (an address) makes the order private: the board lets only that address fill it. The zero address, the default, is anyone.
export function buildPlaceOrder({ account, side, sell, want, partial = true, expirySecs = 0, now, board = SWAPBOARD, counterparty = ZERO_ADDR }) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(account || ''))) throw new Error('connect a wallet first');
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(counterparty || ''))) throw new Error('that is not an address');
  if (lc(counterparty) === lc(account)) throw new Error('an order for yourself cannot be filled by anyone else');
  if (side !== 'sell' && side !== 'buy') throw new Error('side must be buy or sell');
  sell = BigInt(sell); want = BigInt(want);
  if (sell <= 0n || want <= 0n) throw new Error('an order needs an amount and a price');
  if (sell > MAX_U96 || want > MAX_U96) throw new Error('that amount is too large for an order');
  const t = BigInt(now == null ? Math.floor(Date.now() / 1000) : now);
  const expiry = expirySecs > 0 ? t + BigInt(expirySecs) : 0n;
  const deadline = t + BigInt(PLACEMENT_WINDOW_SECS);
  const { tokenIn, quote, escrowIsEth } = legsOf(side);
  const orderData = '0x' + SEL.orderFixed + addrWord(board) + addrWord(account) + addrWord(account)
    + addrWord(tokenIn) + word(sell) + addrWord(quote) + word(want) + word(partial ? 1n : 0n)
    + word(expiry) + addrWord(counterparty) + word(deadline);
  if (escrowIsEth) {
    return {
      to: ZROUTER, value: sell, expiry, tokenIn, quote, approval: null,
      data: encSnwap(ZERO_ADDR, 0n, account, ZERO_ADDR, 0n, ORDER_ADAPTER, orderData),
    };
  }
  const checkpoint = encSnwap(ZERO_ADDR, 0n, account, ZERO_ADDR, 0n, ORDER_ADAPTER, '0x' + SEL.checkpoint + addrWord(tokenIn));
  return {
    to: ZROUTER, value: 0n, expiry, tokenIn, quote,
    approval: { token: tokenIn, spender: ZROUTER, amount: sell },
    data: encMulticall([checkpoint, encSnwap(tokenIn, sell, account, ZERO_ADDR, 0n, ORDER_ADAPTER, orderData)]),
  };
}

// What the tile calls the amount the other side must pay: sell side asks `ethPerTac` ETH per
// TAC for `tac` TAC; buy side spends `eth` ETH at `ethPerTac`. Everything BigInt, price is
// scaled 1e18, results round DOWN against the maker's own favour only on the asked-for leg
// (they are never asked to accept less than they typed).
const E18 = 10n ** 18n;
export function legsFromPrice({ side, amount, priceE18 }) {
  amount = BigInt(amount); priceE18 = BigInt(priceE18);
  if (side === 'sell') return { sell: amount, want: (amount * priceE18) / E18 };           // TAC in, ETH asked
  return { sell: amount, want: priceE18 > 0n ? (amount * E18) / priceE18 : 0n };            // ETH in, TAC asked
}

// ── cancelling ─────────────────────────────────────────────────────────────────
// An order whose escrow is WETH (an ETH-side order) comes back as ETH with the unwrap variant.
export function buildCancel({ id, order, board = SWAPBOARD }) {
  const unwrap = !!order && lc(order.tA) === lc(WETH);
  return { to: board, value: 0n, data: '0x' + (unwrap ? SEL.cancelUnwrap : SEL.cancel) + word(id), unwrap };
}

// ── filling (taking someone else's order) ──────────────────────────────────────
// Straight against the board, no router. A 'sell' order (maker sells TAC for WETH) is bought
// with native ETH sent as the call's value — no wrapping, no allowance. A 'buy' order (maker
// sells WETH for TAC) is sold into with TAC after a one-time allowance to the board, and its
// WETH payout is unwrapped to ETH. `pay` is in the order's asked-for token, `get` in the one
// it sells; both come from quoteFill (or the order's full remaining amounts for a whole fill).
export const encQuoteFill = (id, pay) => '0x' + SEL.quoteFill + word(id) + word(pay);
export function decQuoteFill(raw) {
  const h = strip0x(raw);
  if (h.length < 128) return null;
  const get = BigInt('0x' + h.slice(0, 64)), pay = BigInt('0x' + h.slice(64, 128));
  return get > 0n && pay > 0n ? { get, pay } : null;
}
export function buildFill({ order, pay, get, now, board = SWAPBOARD }) {
  const o = order, k = o.kind;
  pay = BigInt(pay); get = BigInt(get);
  if (pay <= 0n || get <= 0n) throw new Error('nothing to fill');
  if (pay > o.aB || get > o.aA) throw new Error('that is more than the order has left');
  const deadline = BigInt(now == null ? Math.floor(Date.now() / 1000) : now) + BigInt(PLACEMENT_WINDOW_SECS);
  if (k === 'sell') {
    return { to: board, value: pay, approval: null, spendsEth: true,
      data: '0x' + SEL.fillEth + word(o.id) + word(deadline) + word(get) + addrWord(ZERO_ADDR) };
  }
  return { to: board, value: 0n, spendsEth: false,
    approval: { token: TAC_ERC20, spender: board, amount: pay },
    data: '0x' + SEL.fillUnwrap + word(o.id) + word(deadline) + word(pay) + word(get) + addrWord(ZERO_ADDR) };
}

// ── reading ────────────────────────────────────────────────────────────────────
export const encNextId = () => '0x' + SEL.nextId;
export const encInitial = (id) => '0x' + SEL.initial + word(id);
export const encGetOrders = (ids) => '0x' + SEL.getOrders + word(32n) + word(ids.length) + ids.map(word).join('');
export function decUint(raw) { const h = strip0x(raw); return h.length >= 64 ? BigInt('0x' + h.slice(0, 64)) : 0n; }

const ROW_WORDS = 11;
export function decOrders(raw, ids) {
  const h = strip0x(raw);
  if (h.length < 128) return [];
  const w = (i) => h.slice(128 + i * 64, 128 + (i + 1) * 64);
  const hasW = (h.length - 128) / 64;
  let n = Number(BigInt('0x' + h.slice(64, 128)));
  if (!Number.isFinite(n) || n * ROW_WORDS > hasW) n = Math.floor(hasW / ROW_WORDS);
  const out = [];
  for (let r = 0; r < n && r < ids.length; r++) {
    const g = (k) => BigInt('0x' + w(r * ROW_WORDS + k));
    const a = (k) => '0x' + w(r * ROW_WORDS + k).slice(24);
    if (g(1) !== 1n) continue; // not live
    out.push({
      id: ids[r], maker: a(0), partial: g(2) === 1n, expiry: g(3), nftA: g(4) === 1n, nftB: g(5) === 1n,
      counterparty: a(6), tA: a(7), aA: g(8), tB: a(9), aB: g(10),
    });
  }
  return out;
}

// The order as the TAC market sees it, or null if it isn't a plain TAC/ETH order.
//   kind 'sell': maker sells TAC for WETH   — price = ETH asked per TAC
//   kind 'buy':  maker sells WETH for TAC   — price = ETH offered per TAC
export function classify(o) {
  if (!o || o.nftA || o.nftB) return null;
  const A = lc(o.tA), B = lc(o.tB), tac = lc(TAC_ERC20), weth = lc(WETH);
  if (o.aA <= 0n || o.aB <= 0n) return null;
  if (A === tac && B === weth) return { kind: 'sell', tac: o.aA, eth: o.aB, priceE18: (o.aB * E18) / o.aA };
  if (A === weth && B === tac) return { kind: 'buy', tac: o.aB, eth: o.aA, priceE18: (o.aA * E18) / o.aB };
  return null;
}

// Every live TAC/ETH order on the board, newest first. `ethCall(to, data)` → hex. Reads the
// newest `window` ids in chunks so a board with a long history stays a few calls.
// A maker's money stays in a board until they close the order, however many orders came after it: the ids older than a read window are read for that
// maker too. A stretch found to hold nothing of theirs is not read again by this page. `read(a, b)` -> the rows of ids [a, b); `own` picks theirs.
const NONE_OF = new Set();
export async function olderOwn({ key, lo, chunk, read, own }) {
  const out = [];
  for (let a = 0; a < lo; a += chunk) {
    const b = Math.min(lo, a + chunk), k = `${key}:${a}:${b}`;
    if (NONE_OF.has(k)) continue;
    const rows = await read(a, b), mine = rows.filter(own);
    if (mine.length) out.push(...mine); else if (rows.length) NONE_OF.add(k);
  }
  return out;
}

export async function readTacOrders({ ethCall, board = SWAPBOARD, window = 600, chunk = 150, maker = null }) {
  const total = Number(decUint(await ethCall(board, encNextId())));
  const lo = Math.max(0, total - window);
  const ranges = [];
  for (let hi = total; hi > lo; hi -= chunk) ranges.push([Math.max(lo, hi - chunk), hi]);
  const parts = await Promise.all(ranges.map(async ([a, b]) => {
    const ids = []; for (let i = b - 1; i >= a; i--) ids.push(i);
    return decOrders(await ethCall(board, encGetOrders(ids)), ids);
  }));
  const rows = [];
  const me = String(maker || '').toLowerCase();
  const older = !me ? [] : await olderOwn({ key: `${board}:${me}`, lo, chunk, own: (o) => String(o.maker).toLowerCase() === me && !!classify(o),
    read: async (a, b) => { const ids = []; for (let i = b - 1; i >= a; i--) ids.push(i); return decOrders(await ethCall(board, encGetOrders(ids)), ids); } });
  for (const o of [...parts.flat(), ...older]) { const c = classify(o); if (c) rows.push({ ...o, ...c }); }
  return { rows, total, truncated: lo > 0 };
}

// Opening amountB of an order, for fill progress.
export async function readInitial({ ethCall, id, board = SWAPBOARD }) {
  try { return decUint(await ethCall(board, encInitial(id))); } catch { return 0n; }
}

// Share of an order already taken, in basis points (0..10000).
export function filledBps(initialB, leftB) {
  if (!initialB || initialB <= leftB) return 0;
  return Number(((initialB - leftB) * 10000n) / initialB);
}
