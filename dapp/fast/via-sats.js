// The way round for TAC the fast bridge cannot carry (a history no provider takes): sell it for sats on Bitcoin, swap the sats to ETH, and buy TAC on
// Ethereum. Each step is a page that already exists, so this only says them in order, with a link for each. No DOM, no network.
//
//   viaSats({ tac, dest })  ->  [{ n, title, text, href }]
//     tac   the amount said in the refusal (a string such as '1,038.0364'), or '' for none
//     dest  where the TAC should arrive: 'private' (the confidential pool, the default) or 'wallet' (public TAC in the Ethereum wallet)

const BTC_BOOK = '/trade/tac/?lane=btc';
const BTC_TO_ETH = '/?from=BTC&to=ETH&from-at=btc';       // pays the ETH into the private balance unless the lane's "Receive as" says otherwise
// the swap card's own link forms (tests/swap-link.test.mjs): private=to is private out of a private tETH, private=from is private in and public out
const BUY = { private: '/?from=tETH&to=TAC&private=to', wallet: '/?from=ETH&to=TAC&private=from' };

export const DESTS = [
  { id: 'private', label: 'Private on Tacit', hint: 'the confidential pool' },
  { id: 'wallet', label: 'Public TAC', hint: 'in your Ethereum wallet' },
];
export const destOf = (id) => (BUY[id] ? id : 'private');

export function viaSats({ tac = '', dest = 'private' } = {}) {
  const of = String(tac).trim() ? `${String(tac).trim()} TAC` : 'your TAC', d = destOf(dest);
  return [
    { n: 1, title: 'Sell on Bitcoin', text: `Sell ${of} for sats on the Bitcoin market. You confirm the price there before anything is sold.`, href: BTC_BOOK },
    { n: 2, title: 'Swap the sats to ETH', text: 'The Bitcoin and ETH swap pays the ETH into your private balance, in a few minutes.', href: BTC_TO_ETH },
    { n: 3, title: 'Buy TAC on Ethereum', text: d === 'private' ? 'Buy TAC with that private ETH. It stays in the confidential pool.' : 'Buy TAC with that private ETH. It arrives as public TAC in your Ethereum wallet.', href: BUY[d] },
  ];
}

// The sentence the card shows under the steps, from sellEstimate (via-estimate.js): calm, about what is possible, with the way to ask for more. Nothing here compares prices or
// speaks of a loss: the market pays what it pays, and a price of one's own can be set.
//   estimateText(e, { fmtTac })  e: { sats, filledUnits, whole, usd? } | { none: true } | null (nothing is said when the bids could not be read)
export function estimateText(e, { fmtTac = (v) => String(v) } = {}) {
  if (!e) return '';
  const sats = (n) => `${Number(n).toLocaleString('en-US')} sats`, usd = (x) => (x >= 1 ? `$${x.toFixed(2)}` : `$${x.toFixed(3)}`);
  const own = 'Want to wait for more? List it at a price of your own on the Bitcoin market, and it sells when a buyer agrees.';
  if (e.none) return `No buyer is waiting for this amount just now. ${own}`;
  const worth = e.usd != null ? ` (about ${usd(e.usd)})` : '';
  return e.whole
    ? `Right now buyers on the Bitcoin market would take all of it for about ${sats(e.sats)}${worth}, and that moves with the market. ${own}`
    : `Right now buyers would take ${fmtTac(e.filledUnits)} TAC of it for about ${sats(e.sats)}${worth}. ${own}`;
}
