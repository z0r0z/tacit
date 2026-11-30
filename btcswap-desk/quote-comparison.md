# Stuck TAC desk with pledged inputs and competing quotes

A Bitcoin TAC holder can exchange an unbridgeable note for tracked TAC at an independently funded desk. The Bridge tab offers **Compare desk quotes** when preflight finds a long or unprovable history. Desks see only the requested amount during comparison. The holder sees the desk URL, exact input, net output, discount, quote expiry and refund delay before choosing **Swap it**. A CLI uses the same selection rules.

**Operator.** Each pledger runs their own desk and keeps their own key. In `btcswap-desk/config.example.json`, set `pledge.outpoints` to confirmed, tracked `txid:vout` entries in this wallet. The empty example offers zero capacity. Set the minimum TAC discount in `pledge.minDiscountBps` and the maximum Bitcoin fee for the initial lock pair in `pledge.maxLockFeeSats`. Set the advertised discount in `quote.feeBps` and `quote.flatFee`. An old quote must still meet the floor at admission and before the desk commits funds. Only named, tracked inputs fund new swaps. Any change requires another explicit pledge. Previously configured desks without a `pledge` field keep their existing inventory policy.

**Self-hosted Bridge tab.** Set `DESK_POLICY` in `dapp/btcswap-page.js` to the object below, with the operator's real URL and independently verified compressed public key. Add one entry for each desk. A same-origin reverse proxy can expose different desks under different paths. Cross-origin desks need the host page's CSP and the desk's CORS configuration to permit the specific origin. Run `npm run build` after editing. The upstream default contacts no desks. Existing single-desk setups and their stored swaps continue to work.

```js
{
  desks: [{ url: 'https://desk.example', deskPub: '<operator public key>' }],
  maxDiscountBps: 600, maxLockFeeSats: 10000,
  maxHolderBlocks: 288, minValiditySecs: 1800
}
```

The example allows at most a 6% TAC discount and 10,000 sats for the holder's initial lock. Configure a corresponding quote lifetime on each desk, e.g. `quote.validSecs: 3600`. A holder may still wait for a Bitcoin confirmation after sending. For the CLI, supply a JSON file with the same `desks`, `maxHolderBlocks` and `minValiditySecs`, plus `"amount":"10000000000"` and `"minOut":"9400000000"` (100 TAC in, at least 94 TAC out). Run `node btcswap-desk/compare-quotes.mjs config.json`. Exit 0 returns qualifying quotes, 2 means none qualified, and 1 indicates a configuration or invocation error.

**Inventory after 20 bridges, in TAC.** The provider starts with 1,000 Ethereum TAC. In this scenario every bridge is for 100 TAC, every tenth receipt is stuck, and clean receipts return at par before the next bridge. Each desk offers two pledged 100-TAC notes. For the filled scenarios, the first desk quotes 93 TAC and the best quotes 95. The desk columns describe the selected desk (one idle desk in the hold case). The model assumes fills and prompt bridging home. It excludes Bitcoin fees, latency and resale proceeds.

| Outcome | Provider on Ethereum | Provider stuck | Desk tracked | Desk stuck |
| --- | ---: | ---: | ---: | ---: |
| Hold stuck receipts | 800 | 200 | 200 | 0 |
| First desk fills twice | 986 | 0 | 14 | 200 |
| Highest net quote fills twice | 990 | 0 | 10 | 200 |

**Limits.** A quote reserves no inventory. Confirmation delays, changes in inventory or a fee cap can leave a holder waiting for the existing timelocked refund and paying Bitcoin fees. A desk carries the stuck note's resale risk. A script-path desk refund can also return untracked TAC. The initial fee caps cover lock creation. Claims and refunds follow the existing fee policy. Open swaps need their stored state and the selected desk endpoint. The receipt keeps its route on restart.

**Verification.** From the repository root with its existing dependencies and Node 24:

```sh
node --test tests/compare-desk-quotes.test.mjs tests/btcswap-pledge.test.mjs tests/compare-desk-quotes.integration.mjs
node tests/btcswap-sim.test.mjs
node tests/btcswap-reflect.test.mjs
npm run build:verify
```

For the full Bitcoin settlement test, use a local Bitcoin Core private Signet (`-signet -signetchallenge=51 -networkactive=0 -listen=0 -txindex=1 -fallbackfee=0.0001`) and mine 105 blocks to a disposable wallet. Set `BITCOIN_CLI` if needed. Run `node tests/btcswap-pledge-signet.mjs PRIVATE_DATADIR RPC_PORT TEST_WALLET`. It etches a test asset, confirms the split, selects a quote, restarts the holder, and confirms both parties' claims through Core. The TAC validator reads the resulting ancestry. Tracking labels and the Ethereum consumption check are fixtures on this private chain. Public liquidity, mainnet settlement, and the subsequent Ethereum bridge were untested.
