// The way round for TAC the fast bridge cannot carry (a history no provider takes): sell it for sats on Bitcoin, swap the sats to ETH, and buy TAC on
// Ethereum. Each step is a page that already exists, so this only says them in order, with a link for each. No DOM, no network.
//
//   viaSats({ tac })  ->  [{ n, title, text, href }]   `tac` is the amount said in the refusal (a string such as '1,038.0364'), or '' for none

const BTC_BOOK = '/trade/tac/?lane=btc';
const BTC_TO_ETH = '/?from=BTC&to=ETH&from-at=btc';
const ETH_POOLS = '/trade/tac/?lane=eth';

export function viaSats({ tac = '' } = {}) {
  const of = String(tac).trim() ? `${String(tac).trim()} TAC` : 'your TAC';
  return [
    { n: 1, title: 'Sell on Bitcoin', text: `Sell ${of} for sats on the Bitcoin market.`, href: BTC_BOOK },
    { n: 2, title: 'Swap the sats to ETH', text: 'The Bitcoin and ETH swap pays ETH to your private balance.', href: BTC_TO_ETH },
    { n: 3, title: 'Buy TAC on Ethereum', text: 'Buy TAC with that ETH on Ethereum. It costs two spreads, and no provider has to take your TAC.', href: ETH_POOLS },
  ];
}
