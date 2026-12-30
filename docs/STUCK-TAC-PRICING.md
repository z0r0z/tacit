# Class-aware pricing for stuck TAC

Fast bridge providers pay Ethereum liquidity and receive TAC on Bitcoin. Pool exits and long histories may not be bridgeable home, leaving that liquidity unavailable. This opt-in policy charges by independently verified input class; it does not sell inventory, restore Ethereum liquidity, or impose a stuck-inventory cap.

## Pricing and classification

For Bitcoin amount `a`, base fee rate `b`, flat fee `f`, class haircut `h`, risk buffer `r`, class cost `c`, and quote rate `num/den`, the integer calculation is:

`fee = floor(a*b/10000) + f + ceil(a*(h+r)/10000) + c`

`payout = floor((a-fee)*num/den)`

All fee components and `a` use Bitcoin TAC base units; payout uses the quote's Ethereum units. The provider sets all parameters. The implementation validates widths, rates and positive payout; the haircut and buffer are not market data or a guarantee of recovery.

The provider traces every input: `clean` requires a completed history with a conservative bound of 256 total transfer nodes including three extra for lock, claim and burn-home; `long` requires a completed history of more than 255 transfers; `poolExit` requires the tracer to identify opcode `0x6d`. Unknown, incomplete, ambiguous or mixed long/pool-exit histories are refused; opcode `0x6c` alone is not a pool exit. A trace is bounded to 512 nodes, so longer or interrupted histories can remain unknown. Summing input histories conservatively can reject shared ancestors near the boundary.

## Quotes and configuration

The user selects inputs before requesting a v03 quote. Its authenticated terms bind the input outpoints, class and price. The provider traces the requested inputs for the quote, checks the actual Bitcoin lock inputs independently before committing, and rejects legacy quotes and quote reuse in this mode. Reservations and accepted swaps use the existing durable stores and settlement checks. Existing providers keep their existing behavior when the policy is disabled; old clients cannot use the new isolated mode without v03 support.

Enable only on a **new isolated TAC provider**, with a separate key, quote authentication and durable storage, and separately allocated liquidity. Set `stuckPolicy.enabled`, `stuckPolicy.isolated`, `workerBase`, `maxDepth`, and `pricing.classes` in its JSON config; see the example in [fastbridge-lp/README.md](../fastbridge-lp/README.md). Operators must ensure isolation: the flag cannot prove that keys, storage or funds are not shared. No hot migration is supported.

The configured worker and its Bitcoin sources are trusted for lineage and opcode responses; the provider checks response shape but does not independently verify the entire proof. Missing, malformed, incomplete or timed-out results fail closed. No new oracle or external pricing feed is introduced.

## Illustrative simulation

Run `node tools/stuck-tac-economics.mjs`. It calls the repository's `priceStuck`: starting liquidity 10,000 TAC; 10 TAC per request; 70% clean, 20% long, 10% pool exit; 1% base fee; no flat fee, costs, operating expenses, time value or rebalancing. Expected haircuts are 0%, 10%, 25%; stress haircuts are 0%, 20%, 40%. The class-aware policy adds risk buffers of 0%, 2%, 5%; the uniform comparison charges a 30% surcharge on either stuck class. These are hypothetical scenario inputs, not observed market rates. All requests in this scenario are accepted; inventory values and P&L are estimates, not realized proceeds.

| Requests | Policy | Ethereum liquidity | Bitcoin inventory, expected value | Stuck inventory, face value | Expected P&L | Stress P&L |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 100 | Base | 9,010 | 955 | 300 | -35 | -70 |
| 100 | Uniform | 9,100 | 955 | 300 | 55 | 20 |
| 100 | Class-aware | 9,064 | 955 | 300 | 19 | -16 |
| 500 | Base | 5,050 | 4,775 | 1,500 | -175 | -350 |
| 500 | Uniform | 5,500 | 4,775 | 1,500 | 275 | 100 |
| 500 | Class-aware | 5,320 | 4,775 | 1,500 | 95 | -80 |
| 1,000 | Base | 100 | 9,550 | 3,000 | -350 | -700 |
| 1,000 | Uniform | 1,000 | 9,550 | 3,000 | 550 | 200 |
| 1,000 | Class-aware | 640 | 9,550 | 3,000 | 190 | -160 |

## Tests and limits

The real-tracer end-to-end fixture uses locally generated transactions and mocked network transport; it traces a clean input at quote and offer and completes a simulated settlement. Separate real-tracer fixtures cover long histories, branching and `0x6d`/`0x6c`. Settlement simulations for long and pool exit use mocked classification results, not full real-tracer settlements. There is no dedicated v03 end-to-end board test, live-chain or signet settlement test, multi-process safety guarantee, inventory cap or automated rebalance. No contract is changed or deployed. These tests do not establish production readiness.
