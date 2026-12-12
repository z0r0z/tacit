// STARFISH tracker config: what z fills at deploy time. While `live` is false the page shows "not live yet" and sends nothing.
// The chain address below is the CREATE3 place in contracts/starfish/script/create3.json (TacitBlocksV2); it is fixed before the
// deployment, but the page treats the chain as live only when `live` is true AND the address has code.
export const TRACKER = {
  live: true,                       // the chain is deployed (block 26599069) and its values are checked
  chainId: 1,
  chain: '0x0000000000000c9e1d42cbd694a1dd3715e22d83',   // TacitBlocksV2 (create3.json)
  startBlock: 26599069,             // the block TacitBlocksV2 was deployed in (log scans start here)
  // no node list here: the page reads Ethereum through the site's shared list (eth-nodes.js ETH_NODES, our own node first), by the private route first (walletRpcFetch)
  legs: {                           // the verifier legs by address (create3.json), to name the chain's verifier set
    '0x000000000001a487b4bf52ac31f5f678f6375644': 'Ziren',
    '0x0000000000014948b52365a4bf3456aa6cd4a5a1': 'SP1',
  },
  // the launch caps shown while a read of the chain's own caps() is not in yet; the page prefers the chain's numbers
  caps: { ETH: '10', TAC: '100,000', DAI: '25,000', wstETH: '10' },
  explorer: 'https://etherscan.io',
  sourcify: 'https://repo.sourcify.dev/1',   // verified source for each contract below
  contracts: [                      // the deployed set (create3.json / starfish-v2.js), every one verified on Sourcify
    { name: 'Chain', note: 'blocks, deposits, exits', addr: '0x0000000000000c9e1d42cbd694a1dd3715e22d83' },
    { name: 'Seats', note: 'who may land a block, and when', addr: '0x000000000001d9435df37952cec1fa0745303698' },
    { name: 'Boxes', note: 'deposit and exit boxes', addr: '0x000000000000405778dce503380cfc52cd3b4116' },
    { name: 'Zap', note: 'one-step deposit', addr: '0x0000000000002b78a4b9cdfc4578cd47576b6d16' },
    { name: 'Ziren leg', note: 'hash-based proof check', addr: '0x000000000001a487b4bf52ac31f5f678f6375644' },
    { name: 'Ziren verifier', note: 'checks the Ziren proof', addr: '0x00000000000142412d89f92d9bb215f96cf8741d' },
    { name: 'SP1 leg', note: 'second proof check', addr: '0x0000000000014948b52365a4bf3456aa6cd4a5a1' },
    { name: 'SP1 verifier', note: 'checks the SP1 proof', addr: '0x0000000000018f42cc24fb231a34e79ab7a88ff4' },
    { name: 'Hasher', note: 'the pool hash', addr: '0x000000000001ff6d6228b14c7120565e801fbc0e' },
  ],
  pollMs: 13000,
  strip: 14,                        // blocks drawn in the strip
  bounty: {
    token: null,                    // DEPLOY: the TAC token address; null reads the chain's tacToken()
    pot: null,                      // DEPLOY: the address whose TAC balance is the pot; null shows no pot (the chain's own balance is depositors' TAC, not a bounty)
    rules: null,                    // DEPLOY: the bounty rules text (array of lines); null shows a marked placeholder. Not invented here.
  },
};
