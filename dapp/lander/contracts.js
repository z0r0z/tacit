// contracts.js: what the front page's story says is live. The ONE place to change when a V2 contract goes live.
//
// A part with no address reads "Soon". Put its mainnet address in and the same label turns into a link: to the
// page named in `page` if there is one, else to the contract on Etherscan. Then run `npm run build`.
//   name     what the label calls it
//   address  the contract on Ethereum mainnet, or null while it is not deployed
//   page     where people use it on this site, or null
//   word     what the label says once there is an address
//   open     true for a part that is no contract of ours and is in use already: its label is always the link
export const PARTS = {
  txbtc: { name: 'txBTC', address: null, page: null, word: 'Live' },
  bridge: { name: 'V2 bridge', address: null, page: null, word: 'Live' },
  pool: { name: 'Bitcoin pool', address: null, page: null, word: 'Live' },
  starfish: { name: 'Starfish', address: '0x000000000000001a8f86d612db457d7c0252a282', page: '/starfish/', word: 'Beta' },
  taxis: { name: 'Taxis', address: null, page: '/taxis/', word: 'Demos', open: true },
};

// Starfish IS V2's pool for ETH, TAC, DAI and wstETH, and is live; `pool` is the one txBTC and Tacit's own assets go into (contracts/poolv2), which is not.

// The two buttons under the story. Point them at other pages once those are open; `note` says what can move today.
export const MOVES = {
  deposit: '/starfish/',
  from: '/starfish/?move=tac',
  note: 'Each coin has a deposit cap, raised in steps as deposits come in. Moving from V1 works for TAC today.',
};

const ADDRESS = /^0x(?!0{40}$)[0-9a-fA-F]{40}$/;
/** What a part's label shows: { live, text, href }. An address that is not one counts as none, so a slip never links to nowhere. */
export function labelOf(part) {
  const live = part.open === true || ADDRESS.test(part.address || '');
  return { live, text: live ? part.word : 'Soon', href: live ? part.page || `https://etherscan.io/address/${part.address}` : null };
}
