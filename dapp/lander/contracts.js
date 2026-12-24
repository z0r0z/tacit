// contracts.js: what the front page says is live. The ONE file to change when a V2 contract goes live:
//
//   1. paste its mainnet address in `address` below (and, if it has a page on this site, name it in `page`)
//   2. npm run build
//
// The build (build/live.mjs) writes the page from this: "Soon" turns into a link, and the part gets its "Open ..." line. An
// address that is not one stops the build. The page itself never reads this file.
//   name     what the label calls it
//   address  the contract on Ethereum mainnet, or null while it is not deployed
//   page     where people use it on this site, or null: the label then opens the contract on Etherscan
//   word     what the label says once there is an address
//   open     true for a part that is no contract of ours and is in use already: its label is always the link
//   tile     its line under "What you can hold": what it says, and the link it has until it is live
export const PARTS = {
  // Starfish IS V2's pool for ETH, TAC, DAI and wstETH, and is live; `pool` is the one txBTC and Tacit's own assets go into (contracts/poolv2), which is not
  starfish: { name: 'Starfish', address: '0x000000000000001a8f86d612db457d7c0252a282', page: '/starfish/', word: 'Live' },
  // the Tide Pool is Starfish's design holding liquidity (dapp/spx/tide.js has its addresses); its way in from here is the SPX page, the launch slot
  tide: { name: 'Tide Pool', address: '0x0000000042f1e6b752c846853c337fa0d767004d', page: '/spx/', word: 'Live' },
  txbtc: { name: 'txBTC', address: null, page: null, word: 'Live',
    tile: { text: 'Bitcoin that Ethereum programs can hold.', until: ['Try the demo', '/praxis/signet/'] } },
  bridge: { name: 'V2 bridge', address: null, page: null, word: 'Live' },
  pool: { name: 'Bitcoin pool', address: null, page: null, word: 'Live' },
  taxis: { name: 'Taxis', address: null, page: '/taxis/', word: 'Demos', open: true },
};

// The two buttons under the story. Point them at other pages once those are open; `note` says what can move today.
export const MOVES = {
  deposit: '/starfish/',
  from: '/starfish/?move=tac',
  note: 'Moving from V1 works for TAC today.',
};
