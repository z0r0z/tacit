# Pool v2 swap provider

The other side of a BTC <-> private ETH swap on pool v2. One process (`server.mjs`): it quotes, locks its leg, gives its half of
the Bitcoin signature, and takes or refunds what is due on every pass.

Run it from the repository root with `FB2_LP_KEY` (64 hex, its own key, used for nothing else) and `FB2_LP_CONFIG`
(see `config.example.json`). It prints three addresses to fund: ETH for gas, private ETH in pool v2 for what it sells, and sats.
Its Bitcoin address must hold plain sats only.

It has to stay up while it has open swaps: its refunds are time-limited. Keep `dataDir` on a disk that survives a restart and back it
up: it holds what was sent, the signatures given and the next deposit number.

The page reaches it only through the private route, so it sits behind the relay API: set `SWAP_LP_URL` (its https address) and
`SWAP_LP_PROXY_SECRET` on the API, the same secret as `FB2_LP_PROXY_SECRET` here, keep `clientIp` as in the example, and list it in
`dapp/pool-v2/swap-providers.js` with `base: SWAP_LP_BASE`. A provider at any other address is not asked.
