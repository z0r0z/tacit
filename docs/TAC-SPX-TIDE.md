# TAC/SPX Tide Pool proposal

Open `/spx/?pool=tac-spx` to preview both routes. The configuration is deliberately null. The existing SPX/ETH deployment and migration remain separate.

## What is held

The [Uniswap V2 factory](https://etherscan.io/address/0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f) returns [this pair](https://etherscan.io/address/0x213bc9633cb834926ae1728bf427b1c69ca9bc4c) for TAC (token0, 18 decimals) and SPX (token1, 8 decimals). TacSpxPool checks that binding on Ethereum and uses raw LP in slot 2. One value unit represents 10^10 LP base units. The other three addresses have no transfer implementation. A separate chain domain, leader, wallet storage namespace and anonymity set are required.

The MIT-licensed TidePool.sol is the unmodified source from [the verified Tide deployment](https://etherscan.io/address/0x0000000042f1e6b752c846853c337fa0d767004d#code), which was absent from this checkout. TacSpxPool specializes its constructor. Review the constructor inputs, verifier compatibility and runtime independently before deployment.

## Entry and recovery

1. A holder of existing LP approves the zap and deposits exact whole value units. Any fractional remainder stays in the wallet.
2. A V1 holder first unbonds any farm position in V1. Choose a free SPX/TAC liquidity note. Removing it leaves private TAC and SPX notes. Review each withdrawal individually, including its fee and recipient. The selectors include earlier free notes as well. The connected Ethereum address and amounts become public and linkable. Once settled, withdrawals cannot be reversed. Either leg can be resumed separately.
3. The last step works from the public wallet. Check the two amounts received. The quote fits them to current reserves without swapping. The wallet caps both approvals at the fitted amounts. The proof fixes the LP minimum at 99.5% of quoted liquidity rounded down to whole value units. The call expires after 20 minutes. A thin market can have a distorted price. Check the ratio before signing.
4. The zap pulls from the caller directly into the pair, mints, deposits the fixed amount and returns excess LP to the caller in one transaction. A revert rolls back this transaction only. Prior approvals may remain and can be revoked. Unspent TAC and SPX remain with the caller. The leader still has to include the deposit. Check pending deposits and reclaim eligible LP if inclusion fails. A private exit credits the connected account, which collects raw LP after settlement.

## Before activation

- Review and deploy the pool with verified Tide-compatible verifier, turns, governance, genesis and forced-entry parameters. Deploy a compatible boxes contract for wallet key derivation and TacSpxZap with the pool address. Check runtime sizes and publish verified sources.
- Provision the independent chain indexer, prover and leader. Verify block production, fees, forced inclusion, refunds, exits and recovery against a fork and a staging chain. Test V1 relay and self-settlement paths with both tokens. Local fixture tests do not prove these integrations.
- Set the reviewed deployment in dapp/spx/tac-spx.js with chain, boxes, zap, tokens (all four addresses in order), born (deployment block) and node (dedicated HTTPS endpoint). Rebuild frontend cache keys. Verify token getters and the zap binding before enabling. Do not use the existing Tide node.

## Leader operation and gas

Use a dedicated leader key, archive and node. The private transfer asset is TAC/SPX LP. Public swaps continue on Uniswap V2. Private sends and exits use the Tide spend path without an Ethereum transaction from the user. A normal exit transfers LP at landing. For a refused transfer the leader retries outstanding credits from its exit ledger, including small amounts. The existing bounded backoff stops after repeated failures. The manual claim checks for a credit before prompting for gas. Monitor failed payouts and replay the archive if needed.

Enable only on Ethereum with `TAC_SPX_TIDE=1`. The leader checks the four token bindings and uses the uncapped Tide block format. Keep the beta lens off, exit payouts on, soft limits off, and FEE_TO equal to the dedicated leader. Use a separate account for non-fee LP. The refill loop considers the entire LP balance of this key available for sale.

| Setting | Operator input |
| --- | --- |
| TAC_SPX_REFILL, TAC_SPX_REFILL_HASH | Reviewed TacSpxRefill deployment and Keccak hash of its deployed runtime, both 0x-prefixed |
| LP_MIN_WEI, LP_MAX_WEI | Independent lower and upper limits in wei per whole LP, reviewed as liquidity and prices move |
| REFILL_MAX_LP | Maximum LP base units per sale, additionally capped at 0.1% of supply |
| MIN_BALANCE_WEI, REFILL_BELOW_WEI, REFILL_TO_WEI | Hard reserve for ordinary builds, refill threshold, and target in increasing order. Fund above target before starting |
| PROOF_COST_WEI, PAYOUT_GAS_FLOOR | Estimated proving cost per block in wei and gas allowance per spend for payout retries |
| SUBSIDY_BUDGET_WEI | Explicit rolling daily loss budget. Zero requires ordinary blocks to cover estimated costs |
| FEE_BATCH, FEE_REFRESH_SECS | Assumed spends per quote (default one), refresh interval (5–180 seconds, default 60) |

Quotes account for block gas, proof cost, per-spend gas and retry allowance. The engine estimates a burn and two swaps from same-block reserves, applies a 3% haircut, and publishes LP tips and weights. Check the reference bounds against independent prices. They are operator limits, not an oracle. The node prices the ready queue before proving. Actual costs and final block composition can differ. Small sends may exceed the wallet's 5% fee cap. Larger assumed batches can stall low-volume periods when subsidies run out. Due forced entries retain priority.

Forward JSON alert events to operator monitoring. TAC_SPX_LOW_ETH reports the refill threshold and escalation at the reserve. TAC_SPX_REFILL_FAILED, TAC_SPX_UNPRICED, feeNotQuoted and TAC_SPX_WAITING_FOR_PRICE_OR_RESERVE require investigation. After a stale or failed price read, ordinary builds stop until pricing recovers. A dry wallet cannot buy its own gas. Top up externally if necessary.

Below threshold the leader checks at most once every five minutes, pins helper bytecode, approves the exact LP amount, simulates the sale and estimates gas. The helper burns LP and converts TAC to SPX, then SPX to WETH and ETH atomically. It enforces a three-minute deadline and a minimum return of 99% of the modeled proceeds, subject to the configured floor. If the pair already holds LP for a burn the helper refuses to sweep it. Failed conversions can leave a prior approval. No private pool principal is approved or sold.

Run the local tests with Foundry and Node. For the optional live-code test, set TAC_SPX_FORK=true and run forge test --match-contract TacSpxRefillForkTest --fork-url with a mainnet RPC URL. This test synthesizes an LP balance only on the fork. Before activation, exercise the deployed leader through a full proof, private send, automatic payout, failed-payout retry and low-reserve refill on staging.
