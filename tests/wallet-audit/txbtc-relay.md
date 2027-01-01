# Relaying txBTC after attachment

Run from the repository root with Node 20 or later.

    node tests/wallet-audit/txbtc-relay.test.mjs

For a class attached after pool deployment, use the decimal asset ID returned
by the adapter's `asset()` and verify it against the pool's listing for the
class token. The constructor-time example ID `5` is not a default for this
path. Keep the ID as a decimal string across JSON boundaries. A JavaScript
Number can lose digits.

Check that the wallet entry's `txbtcAsset` and the sender's fee terms name the
same ID on the same chain. The hosted sender reads both settings in
[Classic’s hosted watchtower](https://github.com/z0r0z/tacit/blob/3cc798e8a90f334ba1bc49375947f18f77a810f4/fulfiller/hosted-watchtower.mjs#L141-L157).
The sender needs the adapter address in
`POOL_V2_RELAY_CONTRACTS.adapter` and, for feed pricing, the exact ID as a key
in `POOL_V2_RELAY_RATES`. The sender publishes the price in wei per satoshi
while the rate is available. A listed adapter alone does not enable quotes.
Check the published terms for both the adapter and the asset. The wallet
also requires a fee ceiling in sats and enough txBTC to cover the lock plus
the fee.

The test uses an in-memory chain, synthetic terms and stub proof bytes. It
runs the wallet, JSON client and shared relay checks through submission
validation. It does not run a live feed, hosted worker, sender, proof system
or settlement. A queued response is simulated.
