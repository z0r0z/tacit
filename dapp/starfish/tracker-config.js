// STARFISH tracker config: what z fills at deploy time. While `live` is false the page shows "not live yet" and sends nothing.
// The chain address below is the CREATE3 place in contracts/starfish/script/create3.json (TacitBlocksV2); it is fixed before the
// deployment, but the page treats the chain as live only when `live` is true AND the address has code.
export const TRACKER = {
  live: false,                      // DEPLOY: set true once the chain is deployed and the values below are checked
  chainId: 1,
  chain: '0x0000000000000c9e1d42cbd694a1dd3715e22d83',   // TacitBlocksV2 (create3.json)
  startBlock: 0,                    // DEPLOY: the block TacitBlocksV2 was deployed in (log scans start here)
  rpc: ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org', 'https://1rpc.io/eth'],   // read through the private route first (walletRpcFetch)
  legs: {                           // the verifier legs by address (create3.json), to name the chain's verifier set
    '0x000000000001a487b4bf52ac31f5f678f6375644': 'Ziren',
    '0x0000000000014948b52365a4bf3456aa6cd4a5a1': 'SP1',
  },
  // the launch caps shown while a read of the chain's own caps() is not in yet; the page prefers the chain's numbers
  caps: { ETH: '10', TAC: '100,000', DAI: '25,000', wstETH: '10' },
  explorer: 'https://etherscan.io',
  pollMs: 13000,
  strip: 14,                        // blocks drawn in the strip
  bounty: {
    token: null,                    // DEPLOY: the TAC token address; null reads the chain's tacToken()
    pot: null,                      // DEPLOY: the address whose TAC balance is the pot; null uses the chain itself
    rules: null,                    // DEPLOY: the bounty rules text (array of lines); null shows a marked placeholder. Not invented here.
  },
};
