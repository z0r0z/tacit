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
