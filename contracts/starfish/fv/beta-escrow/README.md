# Forced ETH escrow in the Starfish beta

[Escrow.lean](Escrow.lean) models the ETH accounting effects of forced queue
fees in [TacitBlocksV2.sol](../../src/TacitBlocksV2.sol) at
`18df60f57215585ec21bdb00e00256c12668ec95`. Run from this directory with
Lean 4.19.0 as specified in [lean-toolchain](../lean/lean-toolchain).

```sh
echo '5b31bf4c558990120d06c7d1ecae8038098113ce13130a8ef9b6de113980f857  ../../src/TacitBlocksV2.sol' | shasum -a 256 -c - &&
lean Escrow.lean
```

## What stays backed

The queue stores fees in units of 10¹⁰ wei. The balance and aggregate
withdrawal credit are in wei. Starting with a balanced snapshot,
`history_balance` preserves both equations through every finite sequence
of modeled steps.

```text
forcedEscrow = retained + sum(waiting)
cash = (pendingIn + forcedEscrow) × 10¹⁰ + totalOwed + free
```

Here `waiting` contains the fees from queueDone up to but excluding queued.
The model records a running sum called `retained` for entries passed over.
Those entries can no longer be refunded or taken, but their fees still count
toward forcedEscrow. The nonnegative `free` balance can back other obligations.
It is constant only when isolating these fee effects.

| Contract lines | Modeled effect |
| --- | --- |
| 942–970 | A whole-unit payment increases cash and appends the fee to the reserve. |
| 1166–1185, 1215–1229 | Split the queue into skipped, taken and remaining entries. The taken sum leaves escrow exactly once. A successful push reduces cash. Otherwise the same amount becomes credit. |
| 1373–1379 | The ETH exodus allocation is capped by both pool worth and cash after reserves. Even skipped fees stay outside it. |
| 1016–1026 | After freeze a positive fee at a waiting index becomes credit. Clearing its slot leaves the other offsets intact. |
| 1310–1318 | A successful withdrawal decreases cash and credit equally. |

The reimbursement step assumes the chain is frozen and the selected waiting
slot has a positive fee, matching the Solidity guards. Under those assumptions,
`refund_guard` identifies the refundable offset in the waiting list.
`no_second_refund` proves that the same offset cannot qualify again, even
after intervening refunds and withdrawals. Once frozen the head stays fixed.
`exodus_reserve` evaluates the allocation formula on a snapshot. It does
not model later consumption of the saved allocation.

The final examples follow the amounts in the two passed-over escrow tests
in [TacitBlocksV2.t.sol](../../test/TacitBlocksV2.t.sol) at lines 1800–1878.
The second uses a positive hypothetical pool to exercise the reserve cap
even when pool worth exceeds available ETH.

## Limits

This is a handwritten aggregate projection. It assumes correctly decoded
fees, valid queue partitions, representable arithmetic and the stated ETH
transfer outcome. It omits recipient identity, authorization, callbacks,
reverts, fee pricing, timing, non-fee settlement flows and donations.
A withdrawal can use any amount covered by aggregate credit in this model.
The proofs do not establish per-address payout correctness, full contract
solvency or bytecode equivalence. This standalone file is outside the
historical Lean workflow and leaves its source lock unchanged.
