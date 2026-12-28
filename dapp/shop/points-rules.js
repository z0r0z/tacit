// What the NFT shop's TAC rewards pay: one set of rules for the page (what it shows as earned) and the API (what is paid: worker/src/shop-points.js).
// Buying with TAC leads: a share of the price back. A card kept on sale for TAC at a fair price earns a little each day, the same at any fair price, so asking more
// never earns more. Amounts are whole points, a thousandth of a TAC each; a day that would pay more than its pot shares the pot by points instead
// (worker-relay/src/lib/points-mine-service.js).
const POINT_WEI = 10n ** 15n, tac = (n) => Math.round(n * 1000);
export const BUY_PERCENT = 20;                 // of the price back, for a card bought with TAC
export const BUY_MAX = tac(10);                // the most for one card
export const BUY_NEW = tac(5);                 // the most while its kind has too few sales to say what a card is worth
export const BUY_NAME = tac(1.5);              // the most for a name: less than registering one costs
export const BUY_ETH = tac(0.5);               // a card bought with ETH
export const LIST_PERCENT = 1;                 // of what its kind goes for, for each full day on sale for TAC
export const LIST_MAX = tac(0.5);              // the most for one card, a day
export const LIST_NAME = tac(0.02);            // a name, a day
export const LIST_PER_WALLET = 10;             // cards a wallet, a day
export const LIST_DAY = tac(15);               // every listing together, a day: the rest of the pot is the buyers'
// Bad Habits pays more (the collection is the one most aligned with Tacit: its cards were airdropped to Tacit users): the full share of the price from its first sale, to a
// higher limit, and twice the most for a listing.
export const BUY_HABIT = tac(35);              // the most for one nun bought with TAC
export const LIST_HABIT = tac(1);              // the most for one nun on sale, a day
export const REPEAT_DAYS = 30;                 // one card earns its buyer something once in this many days
export const HOLD_DAYS = 3;                    // a buy is paid once the buyer has kept the card this long
const MIN_SALES = 3;

// The kinds of card (shop/cards.js kindOf) that earn. Vanity addresses are free to make, so they do not; nor does a name under another name (isSubname), for the same reason.
export const KINDS_PAID = ['zombi', 'zorgified', 'zorgz', 'milady', 'aeon', 'face', 'habit', 'normies', 'wns', 'gns'];
export const isName = (kind) => kind === 'wns' || kind === 'gns';

// What a kind of card goes for: the middle of its last ten TAC sales (`prices`, oldest first), or while it has fewer than three, its cheapest TAC listing.
// { wei, known } or null when there is neither.
export function fairPrice(prices, cheapest = null) {
  const p = prices.slice(-10).map(BigInt).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (p.length >= MIN_SALES) return { wei: p[p.length >> 1], known: true };
  return cheapest == null ? null : { wei: BigInt(cheapest), known: false };
}
// The most a price counts for, and the dearest a listing can be and still earn: one and a half times what the kind goes for.
export const topPrice = (fair) => (fair.wei * 3n) / 2n;
const share = (wei, percent) => Number((wei * BigInt(percent)) / 100n / POINT_WEI);

export function buyPoints({ kind, price, eth = false, fair = null }) {
  if (!KINDS_PAID.includes(kind)) return 0;
  if (eth) return BUY_ETH;
  let p = BigInt(price);
  if (fair?.known && p > topPrice(fair)) p = topPrice(fair);
  return Math.min(share(p, BUY_PERCENT), kind === 'habit' ? BUY_HABIT : isName(kind) ? BUY_NAME : fair?.known ? BUY_MAX : BUY_NEW);
}
// `price`: the listing's TAC price (0 when it has none)
export function listPoints({ kind, price, fair = null }) {
  const p = BigInt(price);
  if (!KINDS_PAID.includes(kind) || !fair || p <= 0n || p > topPrice(fair)) return 0;
  return isName(kind) ? LIST_NAME : Math.min(share(fair.wei, LIST_PERCENT), kind === 'habit' ? LIST_HABIT : LIST_MAX);
}
// points as TAC to read: 750 -> "0.75", 37 -> "0.037", 10000 -> "10"
export const asTac = (points) => String(+(points / 1000).toFixed(points < 100 ? 3 : 2));
