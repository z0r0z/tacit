# TacitBlocks v2: launch settings for the leader

The goals: value to the protocol and to TAC, and a chain ETH holders (and Tornado and Railgun users) find cheaper and safer to move
to. Everything here is a leader setting on the Render service, changed without a redeploy.

## Tips

| Setting | Launch value | Why |
|---|---|---|
| `MIN_TIP_ETH`, `MIN_TIP_TAC`, `MIN_TIP_DAI`, `MIN_TIP_WSTETH` | `0` | No floor: a spend pays its share of the block and no more |
| Deposit-only spends | tip-free (built in) | Getting in costs only the deposit's own gas |
| `PRICE_DAI`, `PRICE_WSTETH` | market, refreshed daily | These tips are sold to pay gas |
| `PRICE_TAC` | **half the market rate** (TAC per ETH × 0.5), refreshed daily | TAC tips are kept, never sold: a spend tipping in TAC pays half, so TAC is the cheapest way to use v2 and every TAC tip stays with the protocol |
| `FEE_BATCH` | `16` (default) | The tip assumes a full block; the leader carries the difference while blocks are emptier |
| `FEE_BLOCK_GAS` | default (20.4M under `ZIREN_LAND`) | The measured cost of a block on the streaming Ziren path: 19,951,281 gas for the three settlement transactions (`begin` 11,641,140, `step0` 2,960,100, `step1` 5,350,041; Q6 with 30-round Poseidon2, `docs/V2-AUDIT-GUIDE.md` and `docs/V2-README.md`) plus 403,218 for `land` (`contracts/starfish/e2e/README.md`) = 20,354,499, on a local Osaka node that enforces the 16,777,216-gas transaction cap. The earlier 19.85M came from the older 19,441,127 settlement figure |

## Batching

| Setting | Launch value | Why |
|---|---|---|
| `BATCH_GWEI` | `0` (default) | Batch at any gas price |
| `BATCH_TARGET` | `4` (default) | A block waits for four spends... |
| `BATCH_WAIT_SECS` | `90` (default) | ...or 90 seconds, whichever comes first |

At today's gas a block below about 13 spends costs the leader more than its tips. Batching to four roughly halves that launch
subsidy without charging users more. Raise `BATCH_TARGET` to spend less; lower it for faster blocks.

## Where the value goes

- **Holders of each pool:** every least fee and every 0.1% exit fee, in that pool's asset. TAC notes earn the TAC pool's fees.
- **The leader (the protocol at launch):** every tip, in the asset it was paid. ETH, DAI and wstETH tips are sold for gas as needed;
  TAC tips are kept.
- **Users:** deposits free, exits 0.1% (Railgun: 0.25% in and 0.25% out; Privacy Pools v2: no deposit fee on its yield pools, a share of their yield kept, a relayer fee on withdrawals), no minimum tip.

## Before launch

- The first block must land within 30 days of deployment, or one junk entry lets anyone freeze the chain.
- Pilot caps: 10 ETH, 100,000 TAC, 25,000 DAI, 10 wstETH.
