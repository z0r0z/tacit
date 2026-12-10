# TacitBlocks v2: launch settings for the leader

The goals: value to the protocol and to TAC, and a chain ETH holders (and Tornado and Railgun users) find cheaper and safer to move
to. Everything here is a leader setting on the Render service, changed without a redeploy.

## Tips

| Setting | Launch value | Why |
|---|---|---|
| `MIN_TIP_BPS` | `5000` | The least a spend that touches a note tips, in every asset: half the suggested tip at the gas of the moment, so the floor follows the base fee (at 1.1 gwei it is about 88,900 units, 0.00089 ETH; at 0.09 gwei about 8,400 units, 0.000084 ETH). A cheaper spend is refused with the floor named. See "Gas drain" below |
| `MIN_TIP_ETH` | `5000` (0.00005 ETH) | A lower bound for the live floor, so it never falls to nothing when the base fee does |
| `MIN_TIP_DAI`, `MIN_TIP_WSTETH`, `MIN_TIP_TAC` | unset (0) | Each asset's floor is `MIN_TIP_BPS` of its own suggested tip, from its `PRICE_*`; these are lower bounds only. TAC's floor is half as many TAC as the market rate gives, because its tip is discounted (below) |
| Deposit-only spends | tip-free (built in) | Getting in costs only the deposit's own gas. The floor applies to every spend that also spends a note, so a deposit cannot carry a free spend |
| `PRICE_DAI`, `PRICE_WSTETH` | market, set at deploy and again after a move of about 20% (the leader reads them once at start: restart it with new values; the day's subsidy spending is kept across it) | These tips are sold to pay gas |
| `PRICE_TAC` | **the market rate** (TAC per ETH), set at deploy and again after a move of about 20% | The price TAC tips are counted at |
| `TAC_TIP_DISCOUNT_BPS` | `5000` | TAC tips are kept, never sold: a spend tipping in TAC is asked half the market amount (and its floor is half), so TAC is the cheapest way to use v2 and every TAC tip stays with the protocol. The leader still counts a TAC tip at the market price, so a block of discounted TAC tips is judged on half of what its ETH equivalent pays and the rest draws the daily subsidy budget: the discount is the leader's gift, and it is metered. (Earlier the discount was `PRICE_TAC` at half the market rate, which the block-pays check counted as full value: a hidden loss of about 1 USD a full all-TAC block at 0.1 gwei, 12 USD at 1.1 gwei)|
| `FEE_BATCH` | `16` (default) | The tip assumes a full block; the leader carries the difference while blocks are emptier |
| `FEE_BLOCK_GAS` | default (20.4M under `ZIREN_LAND`) | The measured cost of a block on the streaming Ziren path: 19,951,281 gas for the three settlement transactions (`begin` 11,641,140, `step0` 2,960,100, `step1` 5,350,041; Q6 with 30-round Poseidon2, `docs/V2-AUDIT-GUIDE.md` and `docs/V2-README.md`) plus 403,218 for `land` (`contracts/starfish/e2e/README.md`) = 20,354,499, on a local Osaka node that enforces the 16,777,216-gas transaction cap. The earlier 19.85M came from the older 19,441,127 settlement figure |

## Batching

| Setting | Launch value | Why |
|---|---|---|
| `BATCH_GWEI` | `0` (default) | Batch at any gas price |
| `BATCH_TARGET` | `4` (default) | A block waits for four spends... |
| `MIN_SPENDS` | `4` | ...and never builds for fewer, until one has waited `MAX_WAIT_SECS` |
| `MAX_WAIT_SECS` | `900` | A lone spend waits at most 15 minutes for company, then gets its own block (within the budget below) |
| `BATCH_WAIT_SECS` | `90` (default) | Applies to a block that has its `MIN_SPENDS`; a lone spend's wait is `MAX_WAIT_SECS` |

At 1.1 gwei (the planning price here; the base fee on 2026-12-10 was about 0.09 gwei) a block below about 13 spends costs the leader more than its tips. Batching to four roughly halves that launch
subsidy without charging users more. With `MIN_SPENDS` at 4 the longest a user waits alone is 15 minutes, and the most blocks a
single sender can make the leader build is one per 15 minutes (96 a day) instead of one per 90 seconds (960 a day).

## Gas drain: what the leader pays out of its own pocket

A block costs the leader `FEE_BLOCK_GAS` (20.4M) at the base fee plus its tip, before proving: 0.0224 ETH at 1.1 gwei (0.0204 ETH for each gwei of base
fee and tip). The tips of the spends in it are what pays that back. Three settings and a node limit keep
a stranger from making the leader pay for blocks that tip next to nothing; the launch values:

| Setting | Launch value | What it does |
|---|---|---|
| `SUBSIDY_BUDGET_WEI` | `250000000000000000` (0.25 ETH a day) | A block whose spends' tips (as the leader values them, `readyWorth` on the node's `/mempool`) cover its landing cost is always built. One that does not draws its shortfall on this budget over a sliding 24 hours and is not built once the budget is spent: the leader says `notBuilt` in its log and waits until the day's spending falls out of the window or the waiting tips grow. About 11 blocks that tip nothing at 1.1 gwei. A forced entry that is due is built whatever the budget says (a chain nothing lands on opens its exodus), and counts against it. The day's spending is kept in `$ARCHIVE_DIR/subsidy.json` (the persistent disk), so a restart for a new price does not hand the budget back. A block's cost counts its `FEE_SPEND_GAS` for every ready spend as well as `FEE_BLOCK_GAS`. What it does not count: proving, a block that fails after it is built, the landing wallet's own payouts, and a batch that ends smaller than `readyWorth` assumed |
| `MIN_BALANCE_WEI` | `50000000000000000` (0.05 ETH) for the first days' public demo, topped up by hand; raise to `500000000000000000` (0.5 ETH) at the public launch | The leader builds nothing while its wallet holds less. The landing's own wallet check (`LAND_GAS` 45M at twice the base fee and the tip) is about 0.1 ETH at 1 gwei and falls with the gas price, so at 0.05 ETH the leader is only stopped before a landing it could not pay at a low base fee: watch the balance and the gas price, and refill before a block waits. Refill it, or the leader stays idle (blocks already proven still land) |
| `SOFT_LIMITS` | `1` for the first days of the public demo, unset at the public launch | The budget and the minimum balance only log a `softLimit` warning, so costs and subsidies can be worked out by hand without the usual blocker. Three stops stay hard: the operator pause, the wallet's own check that it can pay for a landing, and a block that does not pay for itself is not built once the wallet holds less than three blocks' cost (kept for due forced entries) or four times the daily budget is spent. A due forced entry is always served. Watch the `softLimit` lines and the balance, and top up by hand |
| `PAUSE_FILE` (default `ARCHIVE_DIR/PAUSE`) or `LEADER_PAUSED=1` | not set | The kill switch: while the file exists (or the variable is `1`) the leader builds no block. A block already proven is still landed and exits are still paid. `touch` the file to stop, delete it to resume |
| node `TACIT_NODE_PENDING_PER_CLIENT` | `8` (code default 16) | How many spends one client address may have waiting; the next is refused until one lands |
| node `TACIT_NODE_SUBMITS_PER_HOUR` | `60` (code default 120) | Spends one client address may submit in an hour, each checked, proof and all, before it can be refused |
| node `TACIT_NODE_CLIENT_HEADER` and `TACIT_NODE_PROXY_SECRET` (the same secret on the API server) | `x-tacit-v2-client` and a long random secret | Without them the node counts every page user behind the API server as one client address, so the per-client limits above are shared by all of them. See `V2-DEPLOY-RUNBOOK.md`, "Client identity"; `starfish-leader/start.sh` warns at start when the secret is unset |

What this leaves. Before: `MIN_TIP_*` at 0 and a block after 90 seconds for one waiting spend let one cheap spend per 90 seconds cost the leader a
full block each: a spend could tip nothing against 0.0224 ETH of block cost, an amplification the audit's reviewer put at about 2,000 times
what the spend paid. Now each spend that touches a
note pays at least half the suggested tip (0.00088 ETH at 1.1 gwei), so a lone one funds 3.9% of its block (about 25 times its cost) and four funding one block pay 15.7% (about
6 times); and whatever the amplification, the leader's loss is capped at the daily budget. Deposit-only spends still tip nothing by design and
draw on the same budget. A sender with many addresses can still spend the whole budget: the cost is the budget a day, after which blocks
pay for themselves or wait, so honest spends that tip the suggested amount keep landing (their tips cover a block as soon as about 16 of them
wait) and tip-free deposits wait for the budget to roll. Watch the `notBuilt` lines and the wallet balance; raise the budget only with a
reason.

With `MIN_TIP_BPS` the floor is a function of the base fee, so it follows the gas without a restart. `PRICE_*` are still numbers set at start: when a token's price moves for good, restart the leader with the new one (a stale TAC price misstates its floor and what a TAC tip is counted at).

## Where the value goes

- **Holders of each pool:** every least fee and every 0.1% exit fee, in that pool's asset. TAC notes earn the TAC pool's fees.
- **The leader (the protocol at launch):** every tip, in the asset it was paid. ETH, DAI and wstETH tips are sold for gas as needed;
  TAC tips are kept.
- **Users:** deposits free, exits 0.1% (Railgun: 0.25% in and 0.25% out; Privacy Pools v2: no deposit fee on its yield pools, a share of their yield kept, a relayer fee on withdrawals), no minimum tip.

## Before launch

- The first block must land within 30 days of deployment, or one junk entry lets anyone freeze the chain.
- Pilot caps: 10 ETH, 100,000 TAC, 25,000 DAI, 10 wstETH.
